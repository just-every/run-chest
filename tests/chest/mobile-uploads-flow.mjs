// MOBILE-001 through signed-in device enrollment and the built Worker's device and Files routes.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { harness } from './harness.mjs';

export const checksum = bytes => createHash('sha256').update(bytes).digest('hex');

export async function mobileFixture(h) {
  assert.equal((await h.raw('/auth/bootstrap', null, {
    token: h.vars.SETUP_TOKEN, displayName: 'Owner',
  })).status, 303);
  const owner = await h.signIn(h.vars.OWNER_EMAIL);
  assert.equal((await h.fetch('/setup', {
    method: 'POST', headers: { cookie: owner, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'confirm=yes',
  })).status, 303);
  const email = 'photos@example.test';
  await h.api('/people', owner, { action: 'invite', email, name: 'Photo contributor' });
  const staff = await h.signIn(email, true);
  const space = (await h.api('/spaces', owner, { name: 'Field work' })).id;
  const setRole = role => h.api(`/spaces/${space}/members`, owner, {
    members: [{ principal: h.vars.OWNER_EMAIL, role: 'manager' }, { principal: email, role }],
  });
  await setRole('contributor');
  const parent = (await h.api('/items', owner, { space, name: 'Site photos', type: 'folder' })).id;
  const privateFolder = (await h.api('/items', owner, { space, name: 'Private plans', type: 'folder' })).id;
  await h.api(`/items/${privateFolder}/settings`, owner, { restricted: true });
  const enroll = async name => {
    const response = await h.fetch('/app/action', {
      method: 'POST', headers: { cookie: staff, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ path: '/devices', returnTo: '/app/devices', name, platform: 'android' }),
    });
    assert.equal(response.status, 200);
    const receipt = await response.text();
    assert.match(receipt, /Android device key created/);
    const token = receipt.match(/chest_dev_[A-Za-z0-9_-]{43}/)?.[0];
    assert.ok(token, 'the receipt contains a one-time Android credential');
    return token;
  };
  return { owner, staff, space, parent, privateFolder, setRole, enroll };
}

export async function mobileUploadsFlow() {
  const h = await harness();
  try {
    const { owner, staff, space, parent, privateFolder, setRole, enroll } = await mobileFixture(h);
    assert.match(await (await h.raw('/app/devices', staff)).text(), /Create Android device key/);
    const token = await enroll('Android upload test');
    const other = (await h.api('/devices', staff, { name: 'Other Android', platform: 'android' })).token;
    const headers = { authorization: `Bearer ${token}` };
    const device = async (path, method = 'GET', body, status = 200, use = headers) => {
      const response = await h.fetch('/api/chest/sync' + path, { method, headers: use, body });
      assert.equal(response.status, status, `${method} ${path}`);
      return response.json();
    };
    const list = async () => (await h.api(`/items/${parent}`, owner)).children;
    const destinations = await device('/upload-destinations');
    assert.ok(destinations.destinations.some(d => d.parent === parent && d.label === 'Field work / Site photos'));
    assert.ok(destinations.destinations.some(d => d.label === 'My files'));
    assert.ok(!destinations.destinations.some(d => d.parent === privateFolder));
    await device('/upload-destinations', 'GET', undefined, 401, { cookie: staff });

    // An image signature and two full/short parts exercise streaming SHA-256 and exact original custody.
    const photo = Buffer.alloc(8 * 1024 * 1024 + 21, 71);
    photo.set([0xff, 0xd8, 0xff, 0xe0]);
    const name = 'field-original.jpg';
    const payload = { queueId: randomUUID(), space, parent, name, size: photo.length, checksum: checksum(photo) };
    const begin = (data = payload, status = 200) => device('/uploads', 'POST', JSON.stringify(data), status);
    await begin({ ...payload, parent: privateFolder }, 403);
    await begin({ ...payload, queueId: 'invalid' }, 400);
    const started = await begin(), resource = `/uploads/${started.id}`;
    assert.equal((await begin()).id, started.id, 'a lost begin receipt uses the same reservation');
    await begin({ ...payload, name: 'different.jpg' }, 409);
    await device(resource, 'GET', undefined, 404, { authorization: `Bearer ${other}` });
    assert.equal((await h.raw('/api/chest' + resource, staff)).status, 404, 'a browser session cannot open a device reservation');
    assert.deepEqual(await list(), []);
    const first = await device(resource + '/parts/1', 'PUT', photo.subarray(0, started.partSize));
    assert.equal(first.received, started.partSize);
    await device(resource + '/complete', 'POST', undefined, 409);

    // Access is evaluated again for each operation even after the device has sent part of the original.
    await setRole('viewer');
    await device(resource, 'GET', undefined, 403);
    await device(resource + '/parts/2', 'PUT', photo.subarray(started.partSize), 403);
    await device(resource + '/complete', 'POST', undefined, 403);
    assert.ok(!(await device('/upload-destinations')).destinations.some(d => d.parent === parent));
    await setRole('contributor');

    await h.stop();
    await h.start();
    const resumed = await begin();
    assert.equal(resumed.received, started.partSize);
    assert.deepEqual(resumed.parts, [1]);
    await device(resource + '/parts/2', 'PUT', photo.subarray(started.partSize));
    const finish = () => h.fetch('/api/chest/sync' + resource + '/complete', { method: 'POST', headers });
    const attempts = await Promise.all([finish(), finish()]);
    assert.ok(attempts.some(result => result.ok), 'a concurrent completion published the file');
    const receipt = await device(resource + '/complete', 'POST');
    assert.equal(receipt.received, photo.length);
    for (const result of attempts) {
      if (result.ok) assert.deepEqual((await result.json()).result, receipt.result);
      else assert.equal(result.status, 503, 'an unfinished racing response is retryable');
    }
    assert.deepEqual((await begin()).result, receipt.result, 'a lost completion response cannot publish twice');
    const published = await list();
    assert.deepEqual(published.map(item => item.name), [name]);
    const original = await h.raw(`/api/chest/items/${receipt.result.item}/bytes/${receipt.result.version}?download=true`, owner);
    assert.equal(original.status, 200);
    assert.equal(checksum(Buffer.from(await original.arrayBuffer())), payload.checksum);
    assert.equal((await h.api(`/items/${receipt.result.item}`, owner)).versions.length, 1);

    const heldOriginal = photo.subarray(0, 32), heldName = 'held.jpg';
    const held = await begin({ ...payload, queueId: randomUUID(), name: heldName, size: heldOriginal.length, checksum: checksum(heldOriginal) });
    await h.api(`/spaces/${space}/quota`, owner, { storageLimitBytes: photo.length + 1 });
    await device(`/uploads/${held.id}/parts/1`, 'PUT', heldOriginal);
    const limit = await device(`/uploads/${held.id}/complete`, 'POST', undefined, 413);
    assert.equal(limit.error, 'storage_limit_exceeded');
    assert.equal(limit.scope, 'space');
    assert.equal(limit.usedBytes, photo.length);
    assert.equal(limit.limitBytes, photo.length + 1);
    assert.match(limit.message, /Space storage limit/);
    await h.api(`/spaces/${space}/quota`, owner, { storageLimitBytes: photo.length + 64 });
    assert.equal((await device(`/uploads/${held.id}/complete`, 'POST')).state, 'complete');

    const paused = await begin({ ...payload, queueId: randomUUID(), name: 'revoked.jpg' });
    await device(`/uploads/${paused.id}/parts/1`, 'PUT', photo.subarray(0, paused.partSize));
    const enrolled = (await h.api('/devices', staff)).find(row => row.name === 'Android upload test');
    await h.api(`/devices/${enrolled.id}/revoke`, staff, {});
    await device(`/uploads/${paused.id}/parts/2`, 'PUT', photo.subarray(paused.partSize), 401);
    await device(`/uploads/${paused.id}/complete`, 'POST', undefined, 401);
    assert.deepEqual((await list()).map(item => item.name).sort(), [name, heldName]);
    console.log('MOBILE-001 device enrollment, ACL, durable parts and exact-once publication passed');
  } finally {
    await h.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await mobileUploadsFlow();
