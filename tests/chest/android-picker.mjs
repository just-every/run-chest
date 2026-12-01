// MOBILE-003: use the platform picker from a separate Android app, backed by the built Chest Worker.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {setTimeout as pause} from 'node:timers/promises';
import {promisify} from 'node:util';
import {harness} from './harness.mjs';

const adb = async (...args) => (await promisify(execFile)(process.env.ADB ?? 'adb', args, {timeout: 240_000})).stdout;
const [device] = (await adb('get-serialno')).trim().split(/\s+/);
assert.ok(device.startsWith('emulator-'), 'Use a disposable Android emulator');
const chest = 'com.runeditrun.chest.debug', test = 'com.runeditrun.chest.pickertest';
await adb('install', '-r', 'android/app/build/outputs/apk/debug/app-debug.apk');
await adb('install', '-r', 'android/picker-test/build/outputs/apk/debug/picker-test-debug.apk');
await adb('shell', 'pm', 'clear', chest);
await adb('shell', 'pm', 'clear', test);
await adb('shell', 'wm', 'dismiss-keyguard');

const h = await harness();
let bridge, port, bridged = false;
try {
  const editorEmail = 'android-editor@example.test', name = 'Picker fixture.txt';
  const original = 'Original from Chest.\n', edit = 'Saved on Android.\n';
  const checksum = text => createHash('sha256').update(text).digest('hex');
  assert.equal((await h.raw('/auth/bootstrap', null, {token: h.vars.SETUP_TOKEN, displayName: 'Owner'})).status, 303);
  const owner = await h.signIn(h.vars.OWNER_EMAIL);
  assert.equal((await h.fetch('/setup', {
    method: 'POST', headers: {cookie: owner, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded'},
    body: 'confirm=yes',
  })).status, 303);
  await h.api('/people', owner, {action: 'invite', email: editorEmail, name: 'Android editor'});
  const editor = await h.signIn(editorEmail, true);
  const space = await h.api('/spaces', owner, {name: 'Picker team'});
  await h.api(`/spaces/${space.id}/members`, owner, {members: [
    {principal: h.vars.OWNER_EMAIL, role: 'manager'}, {principal: editorEmail, role: 'viewer'},
  ]});
  const folder = await h.api('/items', owner, {space: space.id, type: 'folder', name: 'Project files'});
  const upload = (name, text) => h.api('/items', owner, {
    parent: folder.id, name, type: 'file', base64: Buffer.from(text).toString('base64'),
  });
  const item = await upload(name, original);
  const hidden = await upload('Hidden fixture.txt', 'Restricted original');
  await h.api(`/items/${item.id}/settings`, owner, {restricted: true});
  await h.api(`/items/${hidden.id}/settings`, owner, {restricted: true});
  await h.api(`/items/${item.id}/shares`, owner, {principal: editorEmail, role: 'editor'});

  const devicesPage = await h.raw('/app/devices', editor);
  assert.equal(devicesPage.status, 200);
  assert.match(await devicesPage.text(), /Create Android key/);
  const enrollment = await h.fetch('/app/action', {
    method: 'POST', headers: {cookie: editor, origin: h.origin},
    body: new URLSearchParams({path: '/devices', returnTo: '/app/devices', name: 'Android emulator', platform: 'android'}),
  });
  assert.equal(enrollment.status, 200);
  const receipt = await enrollment.text();
  assert.ok(receipt.includes('Android key created'), 'The web form returned an Android key receipt');
  const key = receipt.match(/<pre class="receipt">(chest_dev_[A-Za-z0-9_-]{43})<\/pre>/)?.[1];
  assert.ok(key, 'The receipt contains a one-time device key');
  const device = (await h.api('/devices', editor)).find(row => row.name === 'Android emulator');
  assert.equal(device?.platform, 'android');

  const witness = () => h.api(`/items/${item.id}`, owner);
  const originalVersion = item.payload.current;
  let version;
  let refusedWrites = 0;
  const verifySaved = async () => {
    const file = await witness();
    assert.equal(file.id, item.id);
    assert.equal(file.item.name, name);
    assert.equal(file.versions.length, 2);
    const saved = file.versions.find(v => v.id !== originalVersion);
    assert.equal(file.item.current, saved.id);
    assert.equal(saved.actor, editorEmail);
    assert.equal(saved.device, device.id);
    assert.equal(saved.arrival, 'sync client');
    assert.equal(saved.checksum, checksum(edit));
    assert.equal(file.versions.find(v => v.id === originalVersion).checksum, checksum(original));
    const bytes = await h.raw(`/api/chest/items/${item.id}/bytes/${saved.id}?download=true`, owner);
    assert.equal(bytes.status, 200);
    assert.equal(await bytes.text(), edit);
    return saved.id;
  };
  const steps = {
    fixture: async () => ({key, item: item.id, original, edit}),
    saved: async () => {
      // An editor can close without fsync. Wait for the actual Worker publication before reopening.
      for (let attempt = 0; attempt < 60 && (await witness()).versions.length === 1; attempt++) await pause(200);
      version = await verifySaved();
      return {};
    },
    revoke: async () => {
      assert.ok(version, 'The first version was verified before revocation');
      await h.api(`/items/${item.id}/unshare`, owner, {principal: editorEmail});
      return {};
    },
    refused: async () => {
      assert.equal(refusedWrites, 1, 'The second save reached the sync API and was refused');
      assert.equal(await verifySaved(), version, 'Revocation left the same two versions on the same file');
      return {};
    },
  };

  // adb reverse hands the debug app's loopback requests to this process. All sync authorization and
  // persistence run in the real Worker. The listener cannot be reached from the host network.
  let failure;
  bridge = createServer(async (request, response) => {
    try {
      if (request.url.startsWith('/api/chest/sync/')) {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const headers = Object.fromEntries(['authorization', 'if-match', 'content-type', 'content-length']
          .filter(key => key in request.headers).map(key => [key, request.headers[key]]));
        const result = await h.fetch(request.url, {
          method: request.method, headers, ...(chunks.length ? {body: Buffer.concat(chunks)} : {}),
        });
        if (request.method === 'PUT' && result.status === 403) refusedWrites++;
        response.writeHead(result.status, {'content-type': result.headers.get('content-type')});
        response.end(Buffer.from(await result.arrayBuffer()));
      } else {
        const step = request.url.slice('/__test/'.length);
        const action = request.url.startsWith('/__test/') && Object.hasOwn(steps, step) && steps[step];
        if (!action) return response.writeHead(404).end();
        response.writeHead(200, {'content-type': 'application/json'});
        response.end(JSON.stringify(await action()));
      }
    } catch (error) {
      failure ??= error;
      response.destroy();
    }
  });
  await new Promise((resolve, reject) => bridge.once('error', reject).listen(0, '127.0.0.1', resolve));
  port = bridge.address().port;
  await adb('reverse', `tcp:${port}`, `tcp:${port}`);
  bridged = true;
  const result = await adb('shell', 'am', 'instrument', '-w', '-r', '-e', 'port', String(port), `${test}/.PickerTest`);
  if (failure) throw failure;
  assert.match(result, /MOBILE-003 picker journey passed/);
  assert.match(result, /INSTRUMENTATION_CODE: -1/);
  console.log('MOBILE-003 Android system picker opened permitted bytes, saved an attributed version on the same item, and refused a save after revocation');
} finally {
  try {
    if (bridged) await adb('reverse', '--remove', `tcp:${port}`);
  } finally {
    bridge?.closeAllConnections();
    if (bridge) await new Promise(resolve => bridge.close(resolve));
    await h.close();
  }
}
