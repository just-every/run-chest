// MOBILE-002 through the Files, Sync devices and Android device HTTP doors.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { harness } from './harness.mjs';
import { mobileFixture } from './mobile-uploads-flow.mjs';

export const offlineOriginals = [
  { name: 'Field notes.txt', content: 'Chest offline original, café and rain.\nSecond line: 42.' },
  { name: 'Site checklist.txt', content: 'Offline checklist: gloves, lamps, spare batteries.' },
];

export async function offlineFixture(h) {
  const fixture = await mobileFixture(h);
  const add = (parent, { name, content }) => h.api('/items', fixture.owner, {
    parent, name, base64: Buffer.from(content).toString('base64'),
  });
  const files = [];
  for (const original of offlineOriginals) {
    const file = await add(fixture.parent, original);
    files.push({ ...original, id: file.id, version: file.payload.current });
  }
  const hidden = await add(fixture.privateFolder, { name: 'Private site plans.txt', content: 'Private fixture' });
  return { ...fixture, files, hidden, device: async name => {
    const token = await fixture.enroll(name);
    const row = (await h.api('/devices', fixture.staff)).find(device => device.name === name);
    assert.ok(row, 'the Android device is listed for its owner');
    return { id: row.id, token };
  } };
}

export async function mobileOfflineFlow() {
  const h = await harness();
  try {
    const { owner, staff, files, hidden, device, setRole, space } = await offlineFixture(h);
    const android = await device('Offline test phone');
    const peer = await device('Another phone');
    const desktop = await h.api('/devices', staff, { name: 'Laptop', platform: 'windows' });
    const sync = (path, credential = android, method = 'GET') => h.fetch('/api/chest/sync' + path, {
      method, headers: { authorization: `Bearer ${credential.token}` },
    });
    const [file, other] = files;
    const pin = (item, version, action = '') => `/items/${item}/offline${action}?version=${version}`;
    const page = async () => (await h.raw('/app/devices', staff)).text();
    const status = async path => (await sync(path)).status;

    assert.match(await page(), /pin files for offline reading/);
    assert.equal(await status('/offline'), 200);
    assert.equal((await h.raw('/api/chest/sync/offline', staff)).status, 401);
    assert.equal((await sync('/offline', desktop)).status, 403);
    assert.equal((await sync(pin(file.id, file.version), desktop)).status, 403);
    assert.equal(await status(pin(hidden.id, hidden.payload.current)), 403);
    assert.equal(await status(pin(file.id, other.version)), 404);
    const candidates = await (await sync('/tree?offline=1')).json();
    assert.deepEqual(candidates.items.map(row => row.offlinePath).sort(),
      files.map(row => 'Field work / Site photos / ' + row.name).sort());

    await h.api(`/items/${file.id}/versions`, owner, { base64: Buffer.from('Online replacement').toString('base64') });
    const result = await sync(pin(file.id, file.version));
    assert.equal(result.status, 200);
    const issued = Number(result.headers.get('x-chest-offline-issued-at'));
    const expiry = Number(result.headers.get('x-chest-offline-expires-at'));
    assert.ok(issued > Date.now() - 30_000 && issued <= Date.now());
    assert.equal(expiry - issued, 86_400_000);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), Buffer.from(file.content));
    assert.equal(await status(pin(file.id, file.version, '/check')), 200);

    await h.api(`/spaces/${space}/settings`, owner, { noDownload: true });
    await setRole('viewer');
    assert.equal(await status(pin(file.id, file.version)), 403);
    assert.equal(await status(pin(file.id, file.version, '/check')), 403);
    assert.deepEqual((await (await sync('/tree?offline=1')).json()).items, []);
    assert.equal((await sync('/offline/wipe', android, 'POST')).status, 401);

    await h.api(`/devices/${android.id}/revoke`, staff, {});
    assert.equal(await status('/offline'), 401);
    assert.equal(await status(pin(file.id, file.version)), 401);
    assert.equal(await status(pin(file.id, file.version, '/check')), 401);
    assert.match(await page(), /Offline cache wipe unconfirmed/);
    assert.equal((await sync('/offline/wipe', peer, 'POST')).status, 401);
    assert.match(await page(), /Offline cache wipe unconfirmed/);
    await h.api(`/devices/${desktop.device.id}/revoke`, staff, {});
    assert.equal((await sync('/offline/wipe', desktop, 'POST')).status, 401);

    assert.equal((await sync('/offline/wipe', android, 'POST')).status, 200);
    const wiped = async () => (await h.api('/devices', staff)).find(row => row.id === android.id).offlineWipedAt;
    const at = await wiped();
    assert.ok(at);
    assert.equal((await sync('/offline/wipe', android, 'POST')).status, 200);
    assert.equal(await wiped(), at);
    assert.match(await page(), /Offline cache wipe confirmed/);
    assert.equal(await status('/offline'), 401);
    assert.equal((await sync('/offline', peer)).status, 200);
    console.log('MOBILE-002 exact-version grants, permission checks and scoped wipe receipts passed');
  } finally {
    await h.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await mobileOfflineFlow();
