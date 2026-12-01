import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { DOMParser } from '@xmldom/xmldom';
import { unzipSync, strFromU8 } from 'fflate';
import { command, devSession, json, key, serving } from './local.mjs';

export async function collaboraSetupFlow(stage) {
 assert.equal(process.env.CHEST_TEST_CHECKOUT, '1', 'Use a disposable fresh git clone for local setup');
 const root = process.cwd();
 await assert.rejects(access('.dev.vars'), { code: 'ENOENT' }, 'setup starts without private settings');
 await assert.rejects(access('.wrangler/state'), { code: 'ENOENT' }, 'setup starts without application data');
 assert.equal(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim(), '', 'verify the committed candidate');

 const socket = createServer();
 await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
 const port = socket.address().port, origin = `http://127.0.0.1:${port}`;
 await new Promise(resolve => socket.close(resolve));
 const container = 'chest-editor-' + createHash('sha256').update(root).digest('hex').slice(0, 16);
 assert.notEqual(spawnSync('docker', ['container', 'inspect', container], { stdio: 'ignore' }).status, 0, 'no prior editor exists for this checkout');
 const owner = 'owner@example.test', member = 'member@dev.localhost';
 let server, browser;
 try {
  await mkdir('.seed', { recursive: true });
  const answers = join('.seed', 'collabora-test-answers.json');
  await writeFile(answers, JSON.stringify({ OWNER_EMAIL: owner, CHEST_LOCAL_EDITOR: 'collabora' }), { mode: 0o600 });
  await command(root, ['install']);
  await command(root, ['setup', '--answers', answers, '--non-interactive', '--port', String(port)]);
  stage('fresh rer install and setup provisioned bundled CODE');
  server = await serving(root, 'dev', port);
  const devKey = await key(root);
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--use-mock-keychain', '--password-store=basic'] });

 const signIn = async (as, width = 1440) => {
   const cookie = await devSession(origin, devKey, as);
   const mobile = width === 390 ? { isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36' } : {};
   const context = await browser.newContext({ viewport: { width, height: 1000 }, ...mobile });
   await context.addCookies(cookie.split('; ').map(pair => {
    const split = pair.indexOf('=');
    return { name: pair.slice(0, split), value: pair.slice(split + 1), url: origin };
   }));
   return context.newPage();
  };
  const a = await signIn('owner'), b = await signIn('member', 390);
  await a.goto(origin + '/setup');
  await a.getByRole('checkbox').check();
  await a.getByRole('button', { name: 'Finish setup' }).click();
  await a.waitForURL('**/app/setup/editor');
  assert.equal((await json(a, origin, '/administration/editor')).settings, null);
  await b.goto(origin + '/app/setup/editor');
  assert.equal(await b.getByRole('button', { name: 'Use Collabora as the default' }).count(), 0);
  await a.getByLabel(/I acknowledge CODE/).check();
  await a.getByLabel(/I confirm the edition/).check();
  await a.getByRole('button', { name: 'Use Collabora as the default' }).click();
  await a.waitForURL('**/app/files');
  const settings = (await json(a, origin, '/administration/editor')).settings;
  assert.equal(settings.edition, 'CODE');
  assert.equal(settings.enabled, true);
  const subscription = await a.request.post(origin + '/api/chest/administration/editor', {
   headers: { origin }, data: { ...settings, edition: 'subscription', annualUsd: 100, confirm: true },
  });
  assert.equal(subscription.status(), 409);
  assert.equal((await subscription.json()).error, 'bundled_editor_requires_code');
  stage('owner confirmed CODE and its local limits during browser setup');

  const space = await json(a, origin, '/spaces', { name: 'Harbor operations' });
  await a.goto(origin + '/app/spaces/' + space.id);
  await a.getByText('New', { exact: true }).click();
  await a.getByRole('button', { name: 'Create spreadsheet', exact: true }).click();
  const connected = page => page.getByRole('status').filter({ hasText: 'Editor connected' }).waitFor({ timeout: 60000 });
  await connected(a);
  const fileLink = await a.getByRole('link', { name: 'Back to file' }).getAttribute('href');
  const id = fileLink.split('/').at(-1), itemPath = '/items/' + id;
  const item = () => json(a, origin, itemPath);
  const initial = await item();
  assert.equal(initial.item.name, 'Untitled spreadsheet.xlsx');
  assert.deepEqual(initial.versions.map(v => [v.actor, v.arrival]), [[owner, 'created']]);
  const builtInSave = await a.request.post(origin + '/api/chest' + itemPath + '/office', {
   headers: { origin }, data: { version: initial.item.current },
  });
  assert.equal(builtInSave.status(), 409);
  assert.equal((await builtInSave.json()).error, 'collabora_is_default');
  await b.goto(origin + fileLink);
  assert.equal(await b.getByRole('button', { name: 'Open in Collabora Online' }).count(), 0);
  await json(a, origin, '/spaces/' + space.id + '/members', {
   members: [{ principal: owner, role: 'manager' }, { principal: member, role: 'contributor' }],
  });
  await b.goto(origin + '/app/spaces/' + space.id);
  await b.getByRole('link', { name: 'Untitled spreadsheet.xlsx', exact: true }).click();
  await connected(b);

  const fillCell = async (page, value, secondRow = false) => {
   const frame = page.frameLocator('iframe[name="chest-collabora"]');
   const welcome = frame.locator('.iframe-welcome-wrap');
   if (await welcome.isVisible()) {
    await page.keyboard.press('Escape');
    await welcome.waitFor({ state: 'hidden' });
   }
   const canvas = frame.locator('#document-container'), mobileEdit = frame.locator('#mobile-edit-button');
   await expect(canvas.or(mobileEdit).filter({ visible: true }).first()).toBeVisible({ timeout: 30000 });
   if (await mobileEdit.isVisible()) await mobileEdit.click();
   await canvas.click({ position: { x: 250, y: 220 } });
   await page.keyboard.press('Control+Home');
   if (secondRow) await page.keyboard.press('ArrowDown');
   await page.keyboard.type(value);
   await page.keyboard.press('Enter');
   await page.keyboard.press('Control+s');
  };
  const awaitSave = actor => expect.poll(async () =>
   (await item()).versions.some(v => v.actor === actor && v.arrival === 'browser edit'),
  { timeout: 60000, intervals: [1000] }).toBe(true);

  await fillCell(a, 'Owner forecast 147');
  await awaitSave(owner);
  await fillCell(b, 'Member forecast 261', true);
  await awaitSave(member);
  const edited = await item();
  const download = async (version, url = `/api/chest${itemPath}/bytes/${version}?download=true`) => {
   const response = await a.request.get(origin + url);
   assert.equal(response.status(), 200, 'original remains available through the authorized download door');
   return response.body();
  };
  const original = await download(initial.versions[0].id), saved = await download(edited.item.current);
  const workbook = unzipSync(saved), xml = part => new DOMParser().parseFromString(strFromU8(workbook[part]), 'application/xml');
  const cells = Array.from(xml('xl/worksheets/sheet1.xml').getElementsByTagName('c'));
  const strings = xml('xl/sharedStrings.xml').getElementsByTagName('si');
  for (const [address, expected] of [['A1', 'Owner forecast 147'], ['A2', 'Member forecast 261']]) {
   const cell = cells.find(element => element.getAttribute('r') === address);
   assert.equal(cell?.getAttribute('t'), 's');
   const index = Number(cell.getElementsByTagName('v').item(0).textContent);
   assert.equal(strings.item(index)?.textContent, expected);
  }
  assert.equal(edited.id, id);
  assert.deepEqual((await json(a, origin, '/spaces/' + space.id)).children.map(child => child.id), [id]);
  stage('two local identities saved both edits to one spreadsheet');

  execFileSync('docker', ['stop', container], { stdio: 'ignore' });
  const outage = 'Collabora Online is unavailable';
  await a.getByRole('status').filter({ hasText: outage }).waitFor({ timeout: 30000 });
  const refused = await a.request.post(origin + '/api/chest' + itemPath + '/collabora', { headers: { origin }, data: {} });
  assert.equal(refused.status(), 503);
  assert.equal((await refused.json()).error, 'collabora_unavailable');
  await a.goto(origin + fileLink);
  await a.getByRole('alert').filter({ hasText: outage }).waitFor();
  assert.deepEqual(await download(edited.item.current, await a.getByRole('link', { name: 'Download', exact: true }).getAttribute('href')), saved);
  assert.deepEqual(await download(initial.versions[0].id), original);
  assert.deepEqual((await item()).versions.map(v => v.id), edited.versions.map(v => v.id));
  await a.goto(origin + '/app/administration/costs');
  await a.getByRole('alert').filter({ hasText: outage }).waitFor();
  stage('editor outage is shown on the file and in Administration; retained bytes are unchanged');

  await server.stop();
  server = undefined;
  await writeFile(answers, JSON.stringify({ OWNER_EMAIL: owner, CHEST_LOCAL_EDITOR: 'skip' }), { mode: 0o600 });
  await command(root, ['setup', '--answers', answers, '--non-interactive', '--port', String(port)]);
  server = await serving(root, 'dev', port);
  const recovered = await signIn('owner');
  await recovered.goto(origin + '/app/administration/costs');
  await recovered.getByRole('status').filter({ hasText: 'Collabora Online is reachable' }).waitFor();
  assert.deepEqual((await json(recovered, origin, '/administration/editor')).settings, settings);
  await recovered.goto(origin + '/app/files/search?q=Untitled+spreadsheet');
  await recovered.getByRole('link', { name: 'Untitled spreadsheet.xlsx', exact: true }).click();
  await connected(recovered);
  stage('keeping the current setup restarted CODE and preserved the confirmed default');
 } finally {
  await browser?.close();
  try { await server?.stop(); }
  finally { spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' }); }
 }
}
