#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { client, reasonFor, SyncError } from '../api.mjs';
import { readFolder } from './tree.mjs';

const executable = fileURLToPath(new URL('./bin/Release/net8.0-windows10.0.22621.0/ChestExplorer.exe', import.meta.url));
const usage = `Chest Explorer companion (Windows 11, Node 22 or later)
  node scripts/sync-companion/windows/cli.mjs mount --origin HTTPS_ORIGIN --folder ID --root NEW_PATH
  node scripts/sync-companion/windows/cli.mjs list --origin HTTPS_ORIGIN --folder ID

Mount a read-only snapshot until Ctrl+C. List previews the names and sizes without mounting.
Supply the enrolled key in CHEST_DEVICE_TOKEN. For local tests, --allow-http permits loopback HTTP.
`;

async function frame(stream, value) {
  const header = Buffer.alloc(4);
  header.writeInt32LE(typeof value === 'number' ? value : value.byteLength);
  const buffer = typeof value === 'number' ? header : Buffer.concat([header, value]);
  await new Promise((done, fail) => stream.write(buffer, error => error ? fail(error) : done()));
}

async function hydrate(api, folder, entry, stream, signal) {
  try {
    if (!entry?.version) throw new SyncError('invalid_placeholder');
    const { id, path, version } = entry;
    // Membership and download permission can change while Explorer stays open.
    const current = (await readFolder(api, folder, signal)).find(item => item.id === id);
    if (current?.path !== path || current.version?.id !== version.id ||
        current.version.size !== version.size || current.version.checksum !== version.checksum) {
      throw new SyncError('snapshot_changed');
    }
    const response = await api.hydrate(id, version.id, 0, { signal, snapshot: { folder, path } });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new SyncError('invalid_download_response');
    }
    let size = 0;
    const hash = createHash('sha256');
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > version.size) throw new SyncError('remote_size_mismatch');
      hash.update(chunk);
      for (let offset = 0; offset < chunk.byteLength; offset += 64 * 1024) {
        await frame(stream, chunk.subarray(offset, offset + 64 * 1024));
      }
    }
    if (size !== version.size || hash.digest('hex') !== version.checksum) {
      throw new SyncError('remote_checksum_mismatch');
    }
  } catch (error) {
    await frame(stream, -1);
    process.stderr.write(`Chest Explorer hydration: ${reasonFor(error)}\n`);
    return;
  }
  await frame(stream, 0);
}

async function mount(api, folder, root) {
  if (process.platform !== 'win32') throw new SyncError('windows_11_required');
  try { await access(executable); } catch { throw new SyncError('build_explorer_companion_first'); }
  const entries = await readFolder(api, folder, AbortSignal.timeout(120_000));
  if (root.length >= 260 || entries.some(entry => join(root, entry.path).length >= 260)) {
    throw new SyncError('windows_path_too_long');
  }
  const manifest = Buffer.from(JSON.stringify(entries.map(({ path, version }) => ({ path, size: version?.size ?? null }))));
  if (manifest.length > 32 * 1024 * 1024) throw new SyncError('windows_manifest_too_large');

  const env = { ...process.env };
  delete env.CHEST_DEVICE_TOKEN;
  const child = spawn(executable, ['mount', root], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const abort = new AbortController();
  const exited = once(child, 'close');
  // Closing the private pipe asks the native provider to disconnect and unregister.
  const stop = () => { abort.abort(); child.stdin.end(); };
  const commands = createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.stdin.on('error', () => abort.abort());
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    await frame(child.stdin, manifest);
    for await (const line of commands) {
      if (abort.signal.aborted) break;
      if (line === 'ready') process.stdout.write(`Mounted read-only at ${root}\n`);
      else if (/^fetch \d+$/.test(line)) {
        await hydrate(api, folder, entries[Number(line.slice(6))], child.stdin,
          AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)]));
      } else throw new SyncError('invalid_provider_message');
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    commands.close();
    stop();
    const [code] = await exited;
    if (code !== 0) throw new SyncError('windows_provider_failed');
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { help: { type: 'boolean' }, origin: { type: 'string' }, folder: { type: 'string' },
      root: { type: 'string' }, 'allow-http': { type: 'boolean' } },
  });
  if (values.help) { process.stdout.write(usage); return; }
  const [command] = positionals;
  if (positionals.length !== 1 || !values.origin || !values.folder ||
      !(command === 'mount' && values.root || command === 'list' && !values.root)) {
    throw new SyncError('invalid_cli_arguments');
  }
  const api = client({ origin: values.origin, token: process.env.CHEST_DEVICE_TOKEN, allowHttp: values['allow-http'] });
  if (command === 'mount') await mount(api, values.folder, resolve(values.root));
  else {
    const entries = await readFolder(api, values.folder, AbortSignal.timeout(120_000));
    process.stdout.write(JSON.stringify(entries.map(({ path, version }) => ({ path, size: version?.size ?? null }))) + '\n');
  }
}

try { await main(); }
catch (error) {
  process.stderr.write(`Chest Explorer: ${reasonFor(error)}\n`);
  process.exitCode = 1;
}
