import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { client, SyncError, reasonFor } from './api.mjs';
import { openDisk } from './disk.mjs';
import { measure, newRecord, readState } from './state.mjs';
import { synchronize } from './synchronize.mjs';
import { versionOf } from './tree.mjs';

const safeId = value => typeof value === 'string' && /^[a-z0-9_-]{1,200}$/i.test(value);
function desktopPath(item, name) {
  if (!safeId(item) || typeof name !== 'string' || !name || /[<>:"/\\|?*\x00-\x1f\x7f]|[ .]$/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(name)) throw new SyncError('unsafe_desktop_filename');
  return `${item}/${name}`;
}

async function launch(editor, file) {
  // Only a local setting names the executable. A remote file is a data argument.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'CHEST_DEVICE_TOKEN'));
  const child = spawn(editor, [file], { env, stdio: 'ignore', detached: true, windowsHide: true });
  await once(child, 'spawn');
  child.unref();
}

export async function runDesktop(options, signal, notify) {
  if (!isAbsolute(options.editor)) throw new SyncError('absolute_editor_path_required');
  const editor = await realpath(options.editor);
  if (!(await stat(editor)).isFile()) throw new SyncError('editor_file_required');
  const api = client({ ...options, timeout: 30_000 });
  const { device } = await api.desktopDevice();
  if (!safeId(device)) throw new SyncError('invalid_server_response');
  const disk = await openDisk(options.root), unlock = await disk.lock();
  try {
    const state = readState(await disk.load(), api.origin, `desktop:${device}`);
    for (const record of state.files) {
      if (desktopPath(record.item, record.path.split('/').at(-1)) !== record.path) throw new SyncError('invalid_sync_state');
    }
    const save = () => disk.save(state);
    const observed = new Map(), failures = new Map();
    const blocked = record => record.inflight || record.state === 'conflicted';
    const currentItem = async id => {
      const item = await api.desktopFile(id);
      if (item?.id !== id) throw new SyncError('invalid_server_response');
      return { ...item, download: true };
    };
    const sync = async (record, item) => {
      const base = record.baseVersion;
      await synchronize(disk, api, record, { ...item, download: true }, save, () => currentItem(record.item));
      await save();
      if (record.state === 'conflicted') notify(`Conflict copy kept: ${record.conflictItem}`);
      else if (base && record.baseVersion !== base) notify(`Version synced: ${record.item}`);
    };

    notify('Ready for desktop open requests.');
    while (!signal.aborted) {
      try {
        const { item } = await api.takeDesktopOpen();
        if (item) {
          const path = desktopPath(item.id, item.name);
          versionOf(item);
          let record = state.files.find(file => file.item === item.id);
          if (!record) {
            if (state.files.length >= 500) throw new SyncError('desktop_cache_limit');
            record = newRecord({ id: item.id, path });
            state.files.push(record);
          }
          if (blocked(record)) throw new SyncError(record.inflight ? 'upload_outcome_uncertain' : record.reason);
          await sync(record, item);
          if (record.state === 'up-to-date') {
            await launch(editor, await disk.path(record.path));
            notify(`Opened in desktop editor: ${item.id}`);
          }
        }
      } catch (error) {
        if (error instanceof SyncError && [401, 423].includes(error.status)) throw error;
        const reason = reasonFor(error);
        if (failures.get('open') !== reason) notify(`Desktop open: ${reason}`);
        failures.set('open', reason);
      }

      for (const record of state.files) {
        if (signal.aborted) break;
        if (!record.baseVersion || blocked(record)) continue;
        try {
          const local = await measure(disk, record);
          if (!local || local.checksum === record.baseChecksum) { observed.delete(record.item); continue; }
          // Give in-place writes time to finish. A rename-based save is read at the same path.
          const previous = observed.get(record.item);
          observed.set(record.item, local.checksum);
          if (previous !== local.checksum) continue;
          await sync(record, await currentItem(record.item));
          failures.delete(record.item);
        } catch (error) {
          if (error instanceof SyncError && [401, 423].includes(error.status)) throw error;
          const reason = record.inflight ? 'upload_outcome_uncertain' : reasonFor(error);
          if (failures.get(record.item) !== reason) notify(`Desktop save for ${record.item}: ${reason}`);
          failures.set(record.item, reason);
        }
      }
      await wait(2000, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
    }
  } finally { await unlock(); }
}
