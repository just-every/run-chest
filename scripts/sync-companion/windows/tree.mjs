import { SyncError } from '../api.mjs';
import { enumerateTree } from '../enumeration.mjs';
import { safeRelative, versionOf } from '../tree.mjs';

const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *$/iu;

function windowsName(name) {
  if (typeof name !== 'string' || name.length > 255 || /[<>:"|?*]|[ .]$/u.test(name) ||
      deviceName.test(name.split('.')[0]) || safeRelative(name).length !== 1 ||
      Buffer.from(name, 'utf8').toString('utf8') !== name) {
    throw new SyncError('unsupported_windows_name');
  }
  return name;
}

export async function readFolder(api, folder, signal) {
  const { items } = await enumerateTree(api, { signal });
  const selected = items.find(item => item.id === folder && item.type === 'folder');
  if (!selected) throw new SyncError('folder_access_denied', 403);

  const children = new Map();
  for (const item of items) {
    if (item.space !== selected.space) continue;
    if (!children.has(item.parent)) children.set(item.parent, []);
    children.get(item.parent).push(item);
  }

  const entries = [], seen = new Set([folder]);
  const queue = [{ id: folder, path: '' }];
  for (const parent of queue) {
    const names = new Set();
    for (const item of children.get(parent.id) ?? []) {
      const directory = item.type === 'folder';
      if (!directory && (item.type !== 'file' || item.download !== true)) continue;
      const name = windowsName(item.name), folded = name.normalize('NFC').toUpperCase();
      if (seen.has(item.id) || names.has(folded)) throw new SyncError('windows_path_collision');
      seen.add(item.id);
      names.add(folded);
      const entry = { id: item.id, path: parent.path + name, version: directory ? null : versionOf(item) };
      entries.push(entry);
      if (directory) queue.push({ id: item.id, path: entry.path + '\\' });
    }
  }
  return entries;
}
