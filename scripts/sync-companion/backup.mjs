import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { client, SyncError } from './api.mjs';
import { openDisk } from './disk.mjs';
import { enumerateTree } from './enumeration.mjs';
import { safeRelative, versionOf } from './tree.mjs';
import { download } from './transfer.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const backupId = /^backup:[a-f0-9-]{36}:[a-f0-9-]{36}$/;
const parentOf = path => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const byPath = entries => new Map(entries.map(entry => [entry.path, entry]));
const sameBytes = (a, b) => a && b && a.checksum === b.checksum && a.size === b.size;
const sameItem = (record, entry) => record?.id === entry.id && record.type === entry.type;

function backupName(name) {
  if (safeRelative(name).length !== 1 || name.trim() !== name || name.length > 240 ||
      /[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new SyncError('unsupported_backup_name');
  }
  return name;
}

function validatePaths(entries) {
  const paths = new Set();
  for (const entry of entries) {
    const parts = safeRelative(entry.path);
    for (const part of parts) backupName(part);
    const path = entry.path.normalize('NFC').toLowerCase();
    if (parts.some(part => part.toLowerCase() === '.chest-sync') || paths.has(path)) throw new SyncError('backup_path_collision');
    paths.add(path);
  }
}

async function remoteTree(api, folder) {
  const { cursor, items } = await enumerateTree(api, { backup: folder });
  const root = items.find(item => item.id === folder);
  if (root?.type !== 'folder') throw new SyncError('invalid_backup_tree');
  const entries = [], children = new Map(), seen = new Set([folder]);
  for (const item of items) {
    if (item === root) continue;
    if (!children.has(item.parent)) children.set(item.parent, []);
    children.get(item.parent).push(item);
  }
  function walk(parent, prefix = '') {
    for (const item of children.get(parent) ?? []) {
      if (seen.has(item.id) || !uuid.test(item.revision) || !['folder', 'file'].includes(item.type)) throw new SyncError('invalid_backup_tree');
      seen.add(item.id);
      const path = prefix + backupName(item.name);
      entries.push({ ...item, path });
      if (item.type === 'folder') walk(item.id, path + '/');
      else versionOf(item);
    }
  }
  walk(folder);
  if (seen.size !== items.length) throw new SyncError('invalid_backup_tree');
  validatePaths(entries);
  return { cursor, entries };
}

function sameLocalTree(before, after) {
  const fresh = byPath(after);
  return before.length === fresh.size && before.every(entry => {
    const current = fresh.get(entry.path);
    return current?.type === entry.type && (entry.type === 'folder' || sameBytes(entry, current));
  });
}

function checkBackupChanges(local, remote, tracked) {
  for (const [path, entry] of remote) {
    const file = local.get(path), record = tracked.get(path);
    if (!entry.managed) throw new SyncError('backup_path_occupied');
    if (record && !sameItem(record, entry)) throw new SyncError('backup_item_changed');
    if (file?.type === entry.type && (entry.type === 'folder' || sameBytes(file, entry.version))) continue;
    if (!sameItem(record, entry) || record.version !== (entry.version?.id ?? null)) throw new SyncError('backup_item_changed');
  }
  for (const [path, record] of tracked) {
    if (local.get(path)?.type === record.type && !remote.has(path)) throw new SyncError('backup_item_changed');
  }
}

export async function backUp(options) {
  const api = client(options), disk = await openDisk(options.root, { create: false }), unlock = await disk.lock();
  try {
    const name = backupName(options.name ?? (basename(disk.root) || 'Computer files'));
    const state = await disk.load() ?? { format: 2, origin: api.origin, root: disk.root, name, source: randomUUID(), items: [] };
    if (state.format !== 2 || state.origin !== api.origin || state.root !== disk.root || state.name !== name ||
        !uuid.test(state.source) || (state.folder !== undefined && !backupId.test(state.folder)) || !Array.isArray(state.items)) {
      throw new SyncError('backup_state_scope_mismatch');
    }
    if (state.items.some(item => !item || !uuid.test(item.id) ||
        !(item.type === 'file' && uuid.test(item.version) || item.type === 'folder' && item.version === null))) {
      throw new SyncError('invalid_backup_state');
    }
    validatePaths(state.items);
    const tracked = byPath(state.items);
    async function save() {
      state.items = [...tracked.values()];
      await disk.save(state);
    }
    const local = await disk.scan(), localPaths = byPath(local);
    validatePaths(local);
    if (local.some(entry => entry.size > 8_000_000)) throw new SyncError('backup_file_too_large');
    if (!state.folder) await save();
    const backup = await api.enrolBackup(state.source, name, state.folder);
    if (!backupId.test(backup?.id) || state.folder && state.folder !== backup.id) throw new SyncError('backup_state_scope_mismatch');
    const folder = state.folder = backup.id;
    await save();
    const remote = byPath((await remoteTree(api, folder)).entries);
    checkBackupChanges(localPaths, remote, tracked);

    // Only remove paths previously recorded by this local root that still point
    // at the same Chest item and version. Empty folders go after their children.
    const removed = [...tracked.values()].filter(item => localPaths.get(item.path)?.type !== item.type)
      .sort((a, b) => b.path.length - a.path.length);
    if (removed.length && !sameLocalTree(local, await disk.scan())) throw new SyncError('local_tree_changed');
    for (const item of removed) {
      const entry = remote.get(item.path);
      if (entry) {
        await api.trashBackupItem(folder, entry.id, entry.revision);
        remote.delete(item.path);
      }
      tracked.delete(item.path);
      await save();
    }

    for (const entry of local) {
      const current = remote.get(entry.path), known = tracked.get(entry.path);
      let result = current && { id: current.id, version: current.version?.id ?? null };
      if (!current || entry.type === 'file' && !sameBytes(entry, current.version)) {
        const bytes = entry.type === 'file' ? await disk.inspect(entry.path, true) : null;
        if (entry.type === 'file' && !sameBytes(entry, bytes)) throw new SyncError('local_tree_changed');
        if (current) result = await api.updateBackupItem(folder, current.id, current.revision, bytes.bytes);
        else {
          const parent = parentOf(entry.path);
          const target = parent ? tracked.get(parent)?.id : folder;
          if (!target) throw new SyncError('invalid_backup_tree');
          result = await api.createBackupItem(folder, target, entry.path.slice(parent ? parent.length + 1 : 0), entry.type, bytes?.bytes);
        }
      }
      if (!uuid.test(result?.id) || (entry.type === 'file' ? !uuid.test(result.version) : result.version !== null)) throw new SyncError('invalid_server_response');
      if (result.id !== known?.id || result.version !== known?.version) {
        tracked.set(entry.path, { path: entry.path, type: entry.type, id: result.id, version: result.version });
        await save();
      }
    }

    if (!sameLocalTree(local, await disk.scan())) throw new SyncError('local_tree_changed');
    const final = await remoteTree(api, folder), current = byPath(final.entries);
    if (current.size !== local.length) throw new SyncError('backup_tree_changed');
    for (const entry of local) {
      const received = current.get(entry.path), record = tracked.get(entry.path);
      if (!received?.managed || received.id !== record.id || received.type !== entry.type ||
          (received.version?.id ?? null) !== record.version ||
          (entry.type === 'file' && !sameBytes(entry, received.version))) throw new SyncError('backup_tree_changed');
    }
    const complete = await api.completeBackup(folder, final.cursor);
    if (complete?.id !== folder || !Number.isFinite(Date.parse(complete.lastSuccess))) throw new SyncError('invalid_server_response');
    return { folder, lastSuccess: complete.lastSuccess, files: local.filter(entry => entry.type === 'file').length };
  } finally { await unlock(); }
}

export async function restoreBackup(options) {
  const folder = options.restore;
  if (!backupId.test(folder)) throw new SyncError('invalid_backup_folder');
  const api = client(options), { entries } = await remoteTree(api, folder);
  if (entries.some(entry => entry.type === 'file' && !entry.download)) throw new SyncError('download_denied');
  const disk = await openDisk(options.root), unlock = await disk.lock();
  try {
    // Detect collisions before writing. A restarted restore can reuse files
    // already verified at the destination.
    const local = await disk.scan(), expected = byPath(entries);
    for (const existing of local) {
      const entry = expected.get(existing.path);
      if (entry?.type !== existing.type || (entry.type === 'file' && !sameBytes(existing, entry.version))) {
        throw new SyncError('restore_destination_occupied');
      }
    }
    const present = byPath(local);
    const scoped = { hydrate: (item, version, offset) => api.hydrate(item, version, offset, { backup: folder }) };
    for (const entry of entries) {
      if (entry.type === 'folder') await disk.makeFolder(entry.path);
      else if (!present.has(entry.path)) {
        const record = { item: entry.id };
        let staging;
        try {
          const transfer = await download(disk, scoped, record, entry.version, async () => { staging ??= record.transfer?.path; });
          await disk.install(entry.path, transfer, null);
        } finally {
          if (staging) await disk.discardTransfer(staging);
        }
      }
    }
    const restored = byPath(await disk.scan()), final = byPath((await remoteTree(api, folder)).entries);
    if (final.size !== entries.length || restored.size !== entries.length || entries.some(entry => {
      const current = final.get(entry.path), localEntry = restored.get(entry.path);
      return current?.id !== entry.id || current.revision !== entry.revision || localEntry?.type !== entry.type ||
        (entry.type === 'file' && (!current.download || !sameBytes(localEntry, entry.version)));
    })) throw new SyncError('restore_tree_changed');
    return { folder, files: entries.filter(entry => entry.type === 'file').length };
  } finally { await unlock(); }
}
