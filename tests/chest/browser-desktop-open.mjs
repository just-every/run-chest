import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { harness } from './harness.mjs';

const directory = await mkdtemp(join(tmpdir(), 'chest-desktop-'));
const root = join(directory, 'cache'), editor = join(directory, 'test-editor');
const key = join(directory, 'tls.key'), cert = join(directory, 'tls.pem');
const original = 'First draft for the desktop test.\n';
const revised = 'New draft saved by the local editor.\n';
const filename = 'Desktop draft.txt';
let h, browser, companion, exit, output = '';
try {
 execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
  '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
 h = await harness({ tls: { key: await readFile(key, 'utf8'), cert: await readFile(cert, 'utf8') } });
 assert.equal((await h.raw('/auth/bootstrap', null, { token: h.vars.SETUP_TOKEN, displayName: 'Test owner' })).status, 303);
 const owner = await h.signIn(h.vars.OWNER_EMAIL), email = 'desktop-editor@example.test';
 assert.equal((await h.fetch('/setup', { method: 'POST', headers: {
  cookie: owner, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded',
 }, body: 'confirm=yes' })).status, 303);
 await h.api('/people', owner, { action: 'invite', email, name: 'Desktop editor' });
 const member = await h.signIn(email, true);
 const { id: space } = await h.api('/spaces', owner, { name: 'Desktop test space' });
 const role = role => h.api(`/spaces/${space}/members`, owner, { members: [
  { principal: h.vars.OWNER_EMAIL, role: 'manager' }, { principal: email, role },
 ] });
 await role('contributor');
 const file = await h.api('/items', owner, { space, name: filename, base64: Buffer.from(original).toString('base64') });
 await h.api('/items', owner, { space, name: 'Unrelated.txt', base64: Buffer.from('Leave this file in Chest').toString('base64') });
 const item = `/items/${file.id}`, first = file.payload.current;
 const enrolled = await h.api('/devices', member, { name: 'Paired workstation', platform: 'other' });
 const other = await h.api('/devices', owner, { name: 'Other workstation', platform: 'other' });
 await h.api(item + '/desktop-open', member, { device: other.device.id }, 404);
 assert.equal((await h.fetch('/api/chest' + item + '/desktop-open', { method: 'POST', headers: {
  cookie: member, origin: 'https://other.example.test', 'content-type': 'application/json',
 }, body: JSON.stringify({ device: enrolled.device.id }) })).status, 403);

 browser = await chromium.launch({
  headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic', '--ignore-certificate-errors'],
 });
 const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 900 } });
 await context.addCookies(member.split('; ').map(cookie => {
  const at = cookie.indexOf('=');
  return { name: cookie.slice(0, at), value: cookie.slice(at + 1), url: h.origin };
 }));
 const page = await context.newPage();
 await page.goto(h.origin + '/app' + item);
 await page.getByText('Open in desktop app', { exact: true }).click();
 const chooser = page.locator('select[name="device"]');
 assert.deepEqual(await chooser.locator('option').allTextContents(), ['Paired workstation']);
 assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
 await page.getByRole('button', { name: 'Open on device', exact: true }).click();
 await page.getByRole('heading', { name: 'Desktop open requested', exact: true }).waitFor();

 const poll = async token => {
  const response = await h.fetch('/api/chest/sync/desktop', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  return response.json();
 };
 assert.equal((await poll(other.token)).item, null, 'only the selected device can claim this open');
 await writeFile(editor, `#!/usr/bin/env node
const fs = require('node:fs');
const file = process.argv[2];
if (process.env.CHEST_DEVICE_TOKEN || fs.readFileSync(file, 'utf8') !== ${JSON.stringify(original)}) process.exit(1);
fs.writeFileSync(file + '.tmp', ${JSON.stringify(revised)});
fs.renameSync(file + '.tmp', file);
`, { mode: 0o700 });
 companion = spawn(process.execPath, ['scripts/sync-companion/cli.mjs', '--origin', h.origin,
  '--desktop', '--root', root, '--editor', editor], {
  env: { PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: cert, CHEST_DEVICE_TOKEN: enrolled.token },
  stdio: ['ignore', 'pipe', 'pipe'],
 });
 exit = once(companion, 'exit');
 for (const stream of [companion.stdout, companion.stderr]) stream.on('data', chunk => { output += chunk; });
 await expect.poll(() => output, { timeout: 15_000 }).toContain(`Version synced: ${file.id}`);
 assert.ok(output.includes(`Opened in desktop editor: ${file.id}`));
 assert.equal((await poll(enrolled.token)).item, null, 'a claimed request is delivered once');
 const local = join(root, file.id, filename);
 assert.equal(await readFile(local, 'utf8'), revised);
 assert.deepEqual((await readdir(root)).sort(), ['.chest-sync', file.id].sort());

 const after = await h.api(item, owner);
 assert.equal(after.id, file.id);
 assert.notEqual(after.item.current, first);
 assert.deepEqual(after.versions.map(version => version.id), [after.item.current, first]);
 const bytes = async id => {
  const response = await h.raw(`/api/chest${item}/bytes/${id}?download=true`, owner);
  assert.equal(response.status, 200);
  return response.text();
 };
 assert.equal(await bytes(after.item.current), revised);
 assert.equal(await bytes(first), original);
 await page.getByRole('link', { name: 'Back to the file', exact: true }).click();
 await page.getByRole('heading', { name: 'Version history', exact: true }).waitFor();
 assert.equal(await page.getByRole('link', { name: 'Download this version' }).count(), 2);

 await role('viewer');
 await page.reload();
 assert.equal(await page.getByText('Open in desktop app', { exact: true }).count(), 0);
 await h.api(item + '/desktop-open', member, { device: enrolled.device.id }, 403);
 await writeFile(local, 'An edit after write access was revoked.\n');
 await expect.poll(() => output, { timeout: 12_000 }).toContain(`Desktop save for ${file.id}: contribute_refused`);
 assert.equal(await bytes(after.item.current), revised);
 assert.equal((await h.api(item, owner)).item.current, after.item.current);
 assert.equal(await readFile(local, 'utf8'), 'An edit after write access was revoked.\n');
 console.log('SYNC-004 point 4: browser handoff to the paired device, local editor save, stable file ID and prior bytes verified.');
} finally {
 if (companion) {
  companion.kill('SIGTERM');
  const force = setTimeout(() => companion.kill('SIGKILL'), 5000);
  try { await exit; } finally { clearTimeout(force); }
 }
 await browser?.close();
 await h?.close();
 await rm(directory, { recursive: true, force: true });
}
