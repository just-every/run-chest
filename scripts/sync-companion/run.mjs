import { client, CLIENT_VERSION, SyncError, reasonFor } from './api.mjs';
import { openDisk } from './disk.mjs';
import { folderFiles, versionOf } from './tree.mjs';
import { measure, newRecord, readState, reportFiles, status } from './state.mjs';
import { synchronize } from './synchronize.mjs';
import { enumerateTree } from './enumeration.mjs';

export { CLIENT_VERSION } from './api.mjs';

// No background process is installed. Each run inspects actual files and current
// authorization, records the queue, performs permitted work and reports receipts.
export async function runCompanion(options) {
  if (!options || typeof options.folder !== 'string' || !options.folder || options.pause && options.resume) throw new SyncError('invalid_sync_options');
  const api = client(options), disk = await openDisk(options.root), unlock = await disk.lock();
  let state;
  try {
    state = readState(await disk.load(), api.origin, options.folder);
    const save = () => disk.save(state);
    const remoteFiles = async () => {
      const files = folderFiles(await enumerateTree(api), state.folder);
      if (new Set([...state.files.map(file => file.item), ...files.map(file => file.id)]).size > 500) {
        throw new SyncError('folder_exceeds_companion_limit');
      }
      return files;
    };
    const report = async () => {
      await save();
      const result = await api.report({ folder: state.folder, clientVersion: CLIENT_VERSION,
        cache: { freeBytes: await disk.freeBytes() }, files: reportFiles(state) });
      if (result?.accepted !== true) throw new SyncError('report_not_accepted');
    };
    if (options.pause) { state.paused = true; await save(); }
    const policy = await api.policy(state.folder);
    if (typeof policy?.paused !== 'boolean' || !(policy.grant === null || typeof policy.grant?.resume === 'boolean')) throw new SyncError('invalid_repair_policy');
    if (options.pause) state.paused = true;
    else if (options.resume || policy.grant?.resume) state.paused = false;
    else if (policy.paused) state.paused = true;

    let remote;
    try { remote = await remoteFiles(); }
    catch (error) {
      for (const record of state.files) {
        try { await measure(disk, record); } catch { /* Preserve previous observation on unsafe paths. */ }
        status(record, 'failed', reasonFor(error));
      }
      await report(); return { paused: state.paused, files: reportFiles(state), error: reasonFor(error) };
    }
    const byId = new Map(remote.map(file => [file.id, file]));
    const existing = new Map(state.files.map(file => [file.item, file]));
    for (const item of remote) if (!existing.has(item.id)) { const record = newRecord(item); state.files.push(record); existing.set(item.id, record); }
    const occupied = new Map(), collisions = new Set();
    for (const record of state.files) {
      const path = record.path.normalize('NFC').toLowerCase();
      if (occupied.has(path)) { collisions.add(record.item); collisions.add(occupied.get(path)); }
      occupied.set(path, record.item);
    }

    // Publish the actual interrupted/offline queue before performing any content PUT.
    for (const record of state.files) {
      const item = byId.get(record.item);
      try {
        await measure(disk, record);
        if (!item) status(record, 'failed', 'access_or_scope_changed');
        else if (collisions.has(record.item)) status(record, 'failed', 'local_path_collision');
        else if (item.problem) status(record, 'failed', item.problem);
        else if (item.path !== record.path) status(record, 'failed', 'remote_path_changed');
        else if (!item.download) status(record, 'failed', 'download_denied');
        else if (record.conflictItem || record.state === 'conflicted') status(record, 'conflicted', record.reason);
        else if (record.inflight) status(record, 'conflicted', 'upload_outcome_uncertain');
        else if (state.paused) status(record, 'paused', 'queue_paused');
        else status(record, 'queued', record.localChecksum !== record.baseChecksum && record.baseVersion ? 'local_change' : 'verify_remote_bytes');
      } catch (error) { status(record, 'failed', reasonFor(error)); }
    }
    await report();
    if (state.paused) return { paused: true, files: reportFiles(state) };

    for (const record of state.files) {
      if (record.state !== 'queued') continue;
      try {
        // Refresh current access/version immediately before each transfer. Earlier
        // tree snapshots and cached authorization never grant a later operation.
        const current = (await remoteFiles()).find(item => item.id === record.item);
        if (!current || !current.download) throw new SyncError('access_or_scope_changed', 403);
        if (current.problem || current.path !== record.path) throw new SyncError(current.problem ?? 'remote_path_changed');
        await synchronize(disk, api, record, current, save, async () => (await remoteFiles()).find(item => item.id === record.item));
      } catch (error) {
        if (record.inflight) status(record, 'conflicted', 'upload_outcome_uncertain');
        else status(record, 'failed', reasonFor(error));
      }
      await save();
    }
    // A local editor or remote collaborator may have changed a file while another
    // transfer ran. Only receipts still matching both current ends survive.
    let finalTree;
    try { finalTree = new Map((await remoteFiles()).map(file => [file.id, file])); }
    catch (error) {
      for (const record of state.files) if (record.state === 'up-to-date') status(record, 'failed', reasonFor(error));
      await report();
      return { paused: false, files: reportFiles(state), error: reasonFor(error) };
    }
    for (const record of state.files) {
      if (record.state !== 'up-to-date') continue;
      try {
        const local = await measure(disk, record), remote = finalTree.get(record.item);
        if (!remote || !remote.download) throw new SyncError('access_or_scope_changed', 403);
        const version = versionOf(remote);
        if (!local || local.checksum !== record.receipt.localChecksum || local.size !== record.receipt.size || version.id !== record.receipt.version || version.checksum !== local.checksum || remote.path !== record.path) status(record, 'queued', 'changed_after_verification');
      } catch (error) { status(record, 'failed', reasonFor(error)); }
    }
    await report();
    return { paused: false, files: reportFiles(state) };
  } finally { await unlock(); }
}

