// Native MOBILE-001 journey against the built Worker, on a disposable Android emulator.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { harness } from './harness.mjs';
import { checksum, mobileFixture } from './mobile-uploads-flow.mjs';

const serial = process.env.ANDROID_SERIAL;
assert.match(serial ?? '', /^emulator-\d+$/, 'Set ANDROID_SERIAL to a disposable Android emulator');
const adb = async (...args) => (await promisify(execFile)(process.env.ADB ?? 'adb', ['-s', serial, ...args], {
  timeout: 250_000, maxBuffer: 1_500_000,
})).stdout;
const app = 'com.runeditrun.chest.debug';
const start = () => adb('shell', 'am', 'start', '-W', '-n', app + '/com.runeditrun.chest.MainActivity');
const stop = () => adb('shell', 'am', 'force-stop', app);
const wifi = value => adb('shell', 'svc', 'wifi', value);
const dump = async () => {
  await adb('shell', 'uiautomator', 'dump', '/sdcard/chest-queue.xml');
  return adb('shell', 'cat', '/sdcard/chest-queue.xml');
};
async function until(check, reason, timeout = 180_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await check()) return; } catch (error) { if (!error.cmd) throw error; }
    await delay(1_000);
  }
  assert.fail(reason);
}

function png(color) {
  const word = number => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(number); return bytes; };
  const chunk = (kind, content) => {
    const bytes = Buffer.concat([Buffer.from(kind), content]);
    return Buffer.concat([word(content.length), bytes, word(crc32(bytes))]);
  };
  const width = 1600, height = 2000, stride = 1 + width * 3;
  const rows = Buffer.alloc(height * stride, color);
  for (let y = 0; y < height; y++) rows[y * stride] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.concat([word(width), word(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rows, { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const photos = new Map([['chest-photo-a.png', png(56)], ['chest-photo-b.png', png(131)]]);
const expectedPercent = Math.floor(100 * (8 * 1024 * 1024) / photos.values().next().value.length);
const workspace = await mkdtemp(join(tmpdir(), 'chest-android-'));
const h = await harness();
const { owner, parent, enroll } = await mobileFixture(h);
const token = await enroll('Android emulator');
const enrollment = '/fixture-enrollment-' + randomUUID();
let enrollmentServed = false;
let firstPart = null;
let acceptedPart = false;
let offline = false;
let reconnect = false;
let lostCompletion = false;
const replayedParts = [], partRequestsOffline = [], proxyErrors = [];
const relay = createServer(async (request, reply) => {
  try {
    if (request.url === enrollment && !enrollmentServed) {
      enrollmentServed = true;
      reply.setHeader('Cache-Control', 'no-store');
      reply.end(token);
      return;
    }
    const path = request.url;
    assert.ok(path.startsWith('/api/chest/sync/'));
    const isPart = request.method === 'PUT' && path.includes('/parts/');
    if (isPart && offline) partRequestsOffline.push(path);
    if (isPart && !reconnect) {
      if (firstPart !== null) { reply.destroy(); return; }
      firstPart = path;
    } else if (isPart && path === firstPart) {
      replayedParts.push(path);
    }
    if (path.endsWith('/complete') && !reconnect) { reply.destroy(); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const result = await h.fetch(path, {
      method: request.method,
      headers: { authorization: request.headers.authorization ?? '', 'content-type': request.headers['content-type'] ?? '' },
      ...(body.length ? { body } : {}),
    });
    if (isPart && path === firstPart && !reconnect) {
      assert.equal(result.status, 200, 'the first actual part was stored');
      acceptedPart = true;
    }
    if (path.endsWith('/complete') && result.ok && !lostCompletion) {
      lostCompletion = true;
      reply.destroy(); // Simulate a lost response after atomic publication.
      return;
    }
    reply.writeHead(result.status, { 'content-type': result.headers.get('content-type') });
    reply.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    proxyErrors.push('Failed to relay a request to the built Worker.');
    reply.destroy();
  }
});

try {
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  const origin = 'http://10.0.2.2:' + relay.address().port;
  await adb('shell', 'getprop', 'sys.boot_completed').then(value => assert.equal(value.trim(), '1'));
  await adb('shell', 'wm', 'size', '540x960');
  await adb('shell', 'wm', 'density', '160');
  await adb('shell', 'svc', 'power', 'stayon', 'true');
  await adb('install', '-r', 'android/app/build/outputs/apk/debug/app-debug.apk');
  await adb('install', '-r', 'android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk');
  await adb('shell', 'pm', 'clear', app);
  await adb('shell', 'mkdir', '-p', '/sdcard/Download');
  for (const [name, photo] of photos) {
    const path = join(workspace, name);
    await writeFile(path, photo);
    await adb('push', path, '/sdcard/Download/' + name);
    await adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE',
      '-d', 'file:///sdcard/Download/' + name);
  }
  await wifi('enable');
  await adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
  await adb('shell', 'wm', 'dismiss-keyguard');
  const test = await adb('shell', 'am', 'instrument', '-w', '-e', 'origin', origin, '-e', 'enrollment', enrollment,
    '-e', 'class', 'com.runeditrun.chest.SelectPhotosTest', app + '.test/androidx.test.runner.AndroidJUnitRunner');
  assert.ok(test.includes('OK (1 test)'), test);
  await start();

  const pausedPercent = page => page.includes(expectedPercent + '%');
  await until(async () => acceptedPart && pausedPercent(await dump()), 'the queue shows the first acknowledged part');
  await wifi('disable');
  await until(async () => {
    const page = await dump();
    return pausedPercent(page) && page.includes('Waiting for Wi-Fi');
  }, 'the queue waits for Wi-Fi');
  offline = true;
  await stop();
  await start();
  await until(async () => {
    const page = await dump();
    return pausedPercent(page) && (page.match(/Waiting for Wi-Fi/g) ?? []).length >= 2
      && [...photos.keys()].every(name => page.includes(name));
  }, 'both photos and the acknowledged percentage survived a force-stop');
  const listing = async () => (await h.api('/items/' + parent, owner)).children;
  await delay(12_000);
  assert.deepEqual(await listing(), [], 'no file published while Wi-Fi was disabled');
  assert.deepEqual(partRequestsOffline, [], 'no part was sent while Wi-Fi-only jobs were waiting');

  offline = false;
  reconnect = true;
  await wifi('enable');
  await until(async () => ((await dump()).match(/100% · Uploaded/g) ?? []).length >= 2, 'both photos finish after Wi-Fi returns');
  assert.deepEqual(replayedParts, [], 'the acknowledged part was not sent again');
  assert.equal(lostCompletion, true, 'a published response was deliberately lost');
  assert.deepEqual(proxyErrors, []);
  const files = await listing();
  assert.deepEqual(files.map(row => row.name).sort(), [...photos.keys()]);
  for (const row of files) {
    const file = await h.api('/items/' + row.id, owner);
    assert.equal(file.versions.length, 1, 'the queued photo produced exactly one version');
    const original = await h.raw(`/api/chest/items/${row.id}/bytes/${file.versions[0].id}?download=true`, owner);
    assert.equal(original.status, 200);
    assert.equal(checksum(Buffer.from(await original.arrayBuffer())), checksum(photos.get(row.name)));
  }
  console.log('MOBILE-001 Android picker, Wi-Fi interruption, process restart and exactly-once originals passed');
} finally {
  await stop().catch(() => {});
  await wifi('enable').catch(() => {});
  relay.closeAllConnections();
  await new Promise(resolve => relay.close(resolve));
  await h.close();
  await rm(workspace, { recursive: true, force: true });
}
