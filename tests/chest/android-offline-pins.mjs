// MOBILE-002 on a disposable Android emulator against the built Worker.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { harness } from './harness.mjs';
import { offlineFixture } from './mobile-offline-flow.mjs';

const serial = process.env.ANDROID_SERIAL;
assert.match(serial ?? '', /^emulator-\d+$/, 'Set ANDROID_SERIAL to a disposable Android emulator');
const adb = async (...args) => (await promisify(execFile)(process.env.ADB ?? 'adb', ['-s', serial, ...args], {
  timeout: 210_000, maxBuffer: 1_500_000,
})).stdout.trim();
const app = 'com.runeditrun.chest.debug';
const stop = () => adb('shell', 'am', 'force-stop', app);
const airplane = async enabled => {
  await adb('shell', 'cmd', 'connectivity', 'airplane-mode', enabled ? 'enable' : 'disable');
  await adb('shell', 'svc', 'wifi', enabled ? 'disable' : 'enable');
  assert.equal(await adb('shell', 'settings', 'get', 'global', 'airplane_mode_on'), enabled ? '1' : '0');
};
const clock = async time => {
  const result = await adb('shell', 'cmd', 'alarm', 'set-time', String(time));
  assert.doesNotMatch(result, /error|failed|exception/i);
  const observed = Number(await adb('shell', 'date', '+%s')) * 1_000;
  assert.ok(Math.abs(observed - time) < 15_000, 'the emulator wall clock changed');
};
const cached = async () => (await adb('shell', 'run-as', app, 'find', 'no_backup', '-name', "'*.pin*'")).split('\n').filter(Boolean);
const instrument = async (phase, ...args) => {
  const result = await adb('shell', 'am', 'instrument', '-w', ...args,
    '-e', 'class', 'com.runeditrun.chest.OfflinePinsTest#' + phase, app + '.test/androidx.test.runner.AndroidJUnitRunner');
  assert.match(result, /OK \(1 test\)/, phase + '\n' + result);
};

async function until(check, reason, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(1_000);
  }
  assert.fail(reason);
}

const h = await harness();
const { staff, files, device } = await offlineFixture(h);
const enrolled = await device('Android offline emulator');
const enrollment = '/fixture-enrollment-' + randomUUID();
const pinWindow = 600_000;
const requests = [];
let served = false;
let clockChanged = false;
let autoTime;
const relay = createServer(async (request, response) => {
  try {
    if (request.url === enrollment && !served) {
      served = true;
      response.setHeader('Cache-Control', 'no-store');
      response.end(enrolled.token);
      return;
    }
    const path = request.url;
    assert.ok(path.startsWith('/api/chest/sync/'));
    requests.push(path);
    const result = await h.fetch(path, { method: request.method, headers: {
      authorization: request.headers.authorization ?? '',
    } });
    const headers = Object.fromEntries(result.headers);
    if (result.ok && path.startsWith('/api/chest/sync/items/' + files[0].id + '/offline?')) {
      // Exercise the unchanged Android expiry logic without advancing the clock past the other pin.
      const issued = Number(headers['x-chest-offline-issued-at']);
      assert.equal(Number(headers['x-chest-offline-expires-at']) - issued, 86_400_000);
      headers['x-chest-offline-expires-at'] = String(issued + pinWindow);
    }
    response.writeHead(result.status, headers);
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    response.destroy();
  }
});

try {
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  assert.equal(await adb('shell', 'getprop', 'sys.boot_completed'), '1');
  await adb('root');
  await adb('wait-for-device');
  await adb('shell', 'wm', 'size', '540x960');
  await adb('shell', 'wm', 'density', '160');
  await adb('shell', 'svc', 'power', 'stayon', 'true');
  await adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
  await adb('shell', 'wm', 'dismiss-keyguard');
  await adb('shell', 'locksettings', 'set-pin', '1738');
  await adb('install', '-r', 'android/app/build/outputs/apk/debug/app-debug.apk');
  await adb('install', '-r', 'android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk');
  await adb('shell', 'pm', 'clear', app);
  await airplane(false);
  await instrument('pinFiles', '-e', 'origin', 'http://10.0.2.2:' + relay.address().port, '-e', 'enrollment', enrollment);
  const stored = await cached();
  assert.equal(stored.length, 2, 'two encrypted files were stored');
  for (const path of stored) {
    const encoded = await adb('shell', 'run-as', app, 'base64', path);
    const disk = Buffer.from(encoded, 'base64');
    for (const file of files) {
      assert.ok(!disk.includes(Buffer.from(file.content)), 'original bytes are encrypted on disk');
      assert.ok(!disk.includes(Buffer.from(file.name)), 'file names are encrypted on disk');
    }
  }
  console.log('Android cached two encrypted pins.');

  await airplane(true);
  await stop();
  const beforeOffline = requests.length;
  await instrument('openAfterRestart');
  console.log('Android opened the exact pinned text after a force-stop in airplane mode.');
  await h.api('/devices/' + enrolled.id + '/revoke', staff, {});
  const page = async () => (await h.raw('/app/devices', staff)).text();
  assert.match(await page(), /Offline cache wipe unconfirmed/);

  const emulatorWall = Number(await adb('shell', 'date', '+%s')) * 1_000;
  autoTime = await adb('shell', 'settings', 'get', 'global', 'auto_time');
  await adb('shell', 'settings', 'put', 'global', 'auto_time', '0');
  clockChanged = true;
  await clock(emulatorWall + pinWindow + 60_000);
  await stop();
  await instrument('refuseExpiredGrant');
  assert.equal(requests.length, beforeOffline, 'all reads and the expiry refusal happened in airplane mode');
  assert.equal((await cached()).length, 2, 'the unreachable device has not confirmed deletion');
  console.log('Android refused the expired pin offline and opened the other pin.');

  await airplane(false);
  await adb('shell', 'am', 'start', '-W', '-n', app + '/com.runeditrun.chest.MainActivity');
  await until(async () => /Offline cache wipe confirmed/.test(await page()), 'reconnection confirmed the wipe');
  assert.deepEqual(await cached(), [], 'reconnection removed both encrypted cache files');
  await instrument('showCleanCache');
  console.log('MOBILE-002 Android pin, airplane-mode restart, exact text, expiry and reconnect wipe passed');
} finally {
  await stop().catch(() => {});
  if (clockChanged) await clock(Date.now()).catch(() => {});
  if (autoTime === 'null') await adb('shell', 'settings', 'delete', 'global', 'auto_time').catch(() => {});
  else if (autoTime != null) await adb('shell', 'settings', 'put', 'global', 'auto_time', autoTime).catch(() => {});
  await airplane(false).catch(() => {});
  await adb('shell', 'locksettings', 'clear', '--old', '1738').catch(() => {});
  relay.closeAllConnections();
  await new Promise(resolve => relay.close(resolve));
  await h.close();
}
