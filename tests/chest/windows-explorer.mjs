// Public device enrollment and sync routes, the companion CLI, and optionally
// Windows Explorer and NTFS. The loopback relay measures the real Worker's bytes.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { harness } from './harness.mjs';

const exec = promisify(execFile);
const cli = 'scripts/sync-companion/windows/cli.mjs';
const provider = join('scripts', 'sync-companion', 'windows', 'bin', 'Release',
  'net8.0-windows10.0.22621.0', 'ChestExplorer.exe');
const fileName = 'quarterly proof.chest-fixture';
const neighborName = 'unopened.chest-fixture';
const scopedContent = (item, folder, path) => `/api/chest/sync/items/${item.id}/content?` +
  new URLSearchParams({ version: item.payload.current, folder, path });

async function waitFor(check, message, timeout = 20_000) {
  const expires = Date.now() + timeout;
  while (!await check()) {
    assert.ok(Date.now() < expires, message);
    await delay(250);
  }
}

async function shell(root, script) {
  return (await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference = 'Stop'
    $shell = New-Object -ComObject Shell.Application
    $folder = $shell.NameSpace($env:CHEST_EXPLORER_TEST_ROOT)
    if ($null -eq $folder) { throw 'Explorer cannot enumerate the mount' }
    ${script}`],
  { env: { ...process.env, CHEST_EXPLORER_TEST_ROOT: root }, timeout: 15_000 })).stdout.trim();
}

async function windowsMount(args, env, content, expected, written, other, manualFree) {
  const directory = await mkdtemp(join(tmpdir(), 'chest-explorer-'));
  const root = join(directory, 'mount');
  const child = spawn(process.execPath, [cli, 'mount', ...args, '--root', root], { env, windowsHide: true });
  const exit = once(child, 'close');
  const stdout = createInterface({ input: child.stdout });
  child.stderr.pipe(process.stderr, { end: false });
  try {
    const ready = once(stdout, 'line', { signal: AbortSignal.timeout(30_000) });
    await Promise.race([ready, exit.then(([code]) => { throw new Error(`Mount exited with ${code}`); })]);
    assert.equal((await ready)[0], `Mounted read-only at ${root}`);
    assert.deepEqual((await readdir(root)).sort(), ['Empty', 'Nested', fileName].sort());

    const listed = JSON.parse(await shell(root, '@($folder.Items() | ForEach-Object { $_.Path }) | ConvertTo-Json -Compress'));
    assert.deepEqual(listed.sort(), ['Empty', 'Nested', fileName].map(name => join(root, name)).sort());

    const target = join(root, fileName), neighbor = join(root, 'Nested', neighborName);
    const onDisk = async path => Number((await exec(provider, ['inspect', path], { timeout: 5000 })).stdout.trim());
    assert.equal((await stat(target)).size, expected.length);
    assert.equal(await onDisk(target), 0);
    assert.equal(await onDisk(neighbor), 0);
    assert.deepEqual(content, [], 'Explorer listing requests no file contents');

    assert.deepEqual(await readFile(target), expected);
    assert.deepEqual(content, [written], 'exactly one immutable version was fetched, with no range or neighboring bytes');
    assert.ok(await onDisk(target) > 0, 'the opened placeholder holds local data');
    assert.equal(await onDisk(neighbor), 0);
    await assert.rejects(writeFile(target, 'refused'));
    await assert.rejects(rename(target, join(root, 'renamed.chest-fixture')));
    assert.deepEqual(content, [written]);

    if (manualFree) {
      assert.ok(process.stdin.isTTY, 'Run --manual-free from a Windows console');
      console.log(`In Explorer, open ${root} and choose Free up space for ${fileName}.`);
    } else {
      await shell(root, `
        $item = $folder.ParseName('${fileName}')
        $verb = $item.Verbs() | Where-Object { $_.Name.Replace('&', '').Trim() -eq 'Free up space' } | Select-Object -First 1
        if ($null -eq $verb) { throw 'Free up space was not exposed through Shell automation. Run with --manual-free.' }
        $verb.DoIt()
      `);
    }
    await waitFor(async () => await onDisk(target) === 0, 'Free up space must release resident bytes', manualFree ? 120_000 : 20_000);
    assert.equal((await stat(target)).size, expected.length);
    assert.ok((await readdir(root)).includes(fileName));
    assert.deepEqual(content, [written], 'eviction and relisting transfer no content');

    // Revoke at the actual enrollment door and try reading the now-online-only
    // file. Local NTFS cannot satisfy this read from a cached copy.
    await other();
    await assert.rejects(readFile(target));
    assert.equal(await onDisk(target), 0);
    assert.deepEqual(content, [written], 'revoked device cannot fetch the evicted bytes');
    console.log('SYNC-008 Explorer listing, exact hydration, Free up space and revoked read passed.');
  } finally {
    stdout.close();
    if (child.exitCode === null) child.kill();
    await exit;
    // The provider observes the closed private pipe and unregisters the root.
    await waitFor(async () => {
      try { return !(await readdir(join(root, 'Nested'))).includes(neighborName); }
      catch (error) { if (error.code === 'ENOENT') return true; throw error; }
    }, 'The provider must unregister after its command exits');
    await rm(directory, { recursive: true, force: true });
  }
}

export async function windowsExplorerFlow({ native = false, manualFree = false } = {}) {
  if (native) assert.equal(process.platform, 'win32', 'Native Explorer verification requires Windows 11');
  const h = await harness();
  const content = [];
  let relayError;
  const relay = createServer(async (request, reply) => {
    try {
      const path = request.url;
      assert.equal(request.method, 'GET', 'the read-only companion uses GET');
      assert.ok(path.startsWith('/api/chest/sync/tree') || /^\/api\/chest\/sync\/items\/[^/]+\/content\?/.test(path));
      const headers = { authorization: request.headers.authorization };
      if (request.headers.range) headers.range = request.headers.range;
      const response = await h.fetch(path, { headers });
      const bytes = Buffer.from(await response.arrayBuffer());
      if (path.includes('/content?')) content.push({ path, size: bytes.length, range: headers.range });
      reply.writeHead(response.status, { 'content-type': response.headers.get('content-type'), 'content-length': bytes.length });
      reply.end(bytes);
    } catch (error) {
      relayError = error;
      reply.writeHead(500).end();
    }
  });
  try {
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    assert.equal((await h.raw('/auth/bootstrap', null, { token: h.vars.SETUP_TOKEN, displayName: 'Owner' })).status, 303);
    const owner = await h.signIn(h.vars.OWNER_EMAIL);
    assert.equal((await h.fetch('/setup', { method: 'POST', headers: {
      cookie: owner, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded',
    }, body: 'confirm=yes' })).status, 303);
    const email = 'explorer@example.test';
    await h.api('/people', owner, { action: 'invite', email, name: 'Explorer Reader' });
    const reader = await h.signIn(email, true);
    const { id: space } = await h.api('/spaces', owner, { name: 'Operations' });
    await h.api(`/spaces/${space}/members`, owner, { members: [
      { principal: h.vars.OWNER_EMAIL, role: 'manager' }, { principal: email, role: 'viewer' },
    ] });
    const folder = (name, parent = null) => h.api('/items', owner, { space, parent, name, type: 'folder' });
    const file = (name, parent, bytes) => h.api('/items', owner, {
      space, parent, name, type: 'file', base64: bytes.toString('base64'),
    });
    const chosen = await folder('Chosen'), outside = await folder('Elsewhere'), nested = await folder('Nested', chosen.id);
    await folder('Empty', chosen.id);
    const expected = randomBytes(128 * 1024 + 17), neighbor = randomBytes(8007);
    const selected = await file(fileName, chosen.id, expected);
    await file(neighborName, nested.id, neighbor);
    await file('unrelated.chest-fixture', outside.id, Buffer.from('Other folder'));
    const concealed = await file('restricted.chest-fixture', chosen.id, Buffer.from('Restricted'));
    await h.api(`/items/${concealed.id}/settings`, owner, { restricted: true });
    const viewOnly = await file('view-only.chest-fixture', chosen.id, Buffer.from('No download'));
    await h.api(`/items/${viewOnly.id}/settings`, owner, { noDownload: true });
    const screen = await h.fetch('/app/devices', { headers: { cookie: reader } });
    assert.equal(screen.status, 200);
    const page = await screen.text();
    assert.match(page, /Connect Windows Explorer/);
    assert.match(page, /name="platform" value="windows"/);
    assert.match(page, /\/docs\/windows-explorer/);
    const name = 'Explorer test';
    const receipt = await h.fetch('/app/action', {
      method: 'POST', headers: { cookie: reader, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ path: '/devices', returnTo: '/app/devices', name, platform: 'windows' }).toString(),
    });
    assert.equal(receipt.status, 200);
    const token = /<pre class="receipt">(chest_dev_[A-Za-z0-9_-]{43})<\/pre>/.exec(await receipt.text())?.[1];
    assert.ok(token, 'The enrollment form shows the device key once');
    const device = (await h.api('/devices', reader)).find(device => device.name === name);
    assert.equal(device?.platform, 'windows');
    const origin = `http://127.0.0.1:${relay.address().port}`;
    const env = { ...process.env, CHEST_DEVICE_TOKEN: token };
    const args = ['--allow-http', '--origin', origin, '--folder', chosen.id];
    const runList = () => exec(process.execPath, [cli, 'list', ...args], { env, timeout: 20_000 });
    const planned = JSON.parse((await runList()).stdout);
    assert.deepEqual(planned.sort((a, b) => a.path.localeCompare(b.path)), [
      { path: 'Empty', size: null }, { path: 'Nested', size: null },
      { path: 'Nested\\' + neighborName, size: neighbor.length }, { path: fileName, size: expected.length },
    ]);
    assert.deepEqual(content, [], 'folder preflight fetches metadata only');

    const path = scopedContent(selected, chosen.id, fileName);
    const download = url => h.fetch(url, { headers: { authorization: `Bearer ${token}` } });
    const expectStatus = async (url, status) => {
      const response = await download(url);
      assert.equal(response.status, status);
      return response;
    };
    assert.deepEqual(Buffer.from(await (await expectStatus(path, 200)).arrayBuffer()), expected);
    await expectStatus(scopedContent(viewOnly, chosen.id, viewOnly.payload.name), 403);
    await expectStatus(scopedContent(concealed, chosen.id, concealed.payload.name), 403);

    await h.api(`/items/${selected.id}/move`, owner, { parent: outside.id });
    await expectStatus(path, 409);
    await h.api(`/items/${selected.id}/move`, owner, { parent: chosen.id });
    await h.api(`/items/${selected.id}/rename`, owner, { name: 'Moved name.chest-fixture' });
    await expectStatus(path, 409);
    await h.api(`/items/${selected.id}/rename`, owner, { name: fileName });

    const unrelated = await file('version proof.chest-fixture', outside.id, Buffer.from('Original'));
    const retained = scopedContent(unrelated, outside.id, unrelated.payload.name);
    await h.api(`/items/${unrelated.id}/versions`, owner, { base64: Buffer.from('Replacement').toString('base64') });
    await expectStatus(retained, 409);
    const unscoped = retained.split('&')[0];
    assert.equal(await (await expectStatus(unscoped, 200)).text(), 'Original', 'existing clients can still fetch retained versions');

    const revoke = () => h.api(`/devices/${device.id}/revoke`, reader, {});
    if (native) await windowsMount(args, env, content, expected, {
      path,
      size: expected.length, range: undefined,
    }, revoke, manualFree);
    else await revoke();
    await expectStatus(path, 401);
    await assert.rejects(runList(), error => error.code === 1 && /authentication_required/.test(error.stderr));
    assert.ifError(relayError);
    console.log('SYNC-008 Windows enrollment and metadata-only CLI listing passed.');
  } finally {
    if (relay.listening) await new Promise(resolve => relay.close(resolve));
    await h.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await windowsExplorerFlow({ native: process.argv.includes('--native'), manualFree: process.argv.includes('--manual-free') });
}
