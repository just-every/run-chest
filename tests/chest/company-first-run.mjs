import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from '@playwright/test';
import {PDFDocument} from 'pdf-lib';
import {browserSignIn, command, json, key, serving} from './local.mjs';
import {harness} from './harness.mjs';

async function claim(h) {
 const response = await h.raw('/auth/bootstrap', null, {token: h.vars.SETUP_TOKEN, displayName: 'Owner'});
 assert.equal(response.status, 303);
 return response.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
}

async function publicRequest(h) {
 const response = await h.raw('/');
 assert.equal(response.status, 200);
 const path = /href="(\/r\/[A-Za-z0-9_-]+)"/.exec(await response.text())?.[1];
 assert.ok(path, 'the company home offers its public request');
 assert.equal((await h.raw(path)).status, 200);
 return path;
}

export async function hostedFirstRunReadiness() {
 const h = await harness({bindings: {MAIL_PROVIDER: 'none'}});
 try {
  assert.equal((await h.raw('/health')).status, 200);
  assert.equal((await h.raw('/setup/state')).status, 200);
  const owner = await claim(h);
  assert.equal((await h.raw('/health')).status, 200);
  await h.scheduled();
  const {results: [before]} = await h.sql('SELECT (SELECT COUNT(*) FROM chest_records) + (SELECT COUNT(*) FROM chest_audit) AS n');
  assert.equal(before.n, 0, 'readiness, automatic owner claim and cron leave a fresh hosted target restorable');
  assert.equal((await h.raw('/app/files', owner)).status, 200, 'the claimed owner opens Files without another setup form');
  await publicRequest(h);
 } finally { await h.close(); }
}

export async function hostedFirstRunCapability() {
 const h = await harness({bindings: {MAIL_PROVIDER: 'none'}});
 try {
  await claim(h);
  const path = await publicRequest(h);
  const second = await harness({bindings: {MAIL_PROVIDER: 'none', SESSION_SECRET: h.vars.SESSION_SECRET, OWNER_EMAIL: 'other-owner@example.test'}});
  try {
   await claim(second);
   await publicRequest(second);
   assert.equal((await second.raw(path)).status, 404, 'another installation cannot accept the first installation’s request URL');
  } finally { await second.close(); }
 } finally { await h.close(); }
}

export async function hostedFirstRunRotation() {
 const h = await harness({bindings: {MAIL_PROVIDER: 'none'}});
 try {
  await claim(h);
  const path = await publicRequest(h);
  await h.stop();
  h.vars.SESSION_SECRET = randomBytes(32).toString('base64url');
  await h.start();
  assert.ok(await publicRequest(h) === path, 'rotating sign-in secrets keeps the published request address');
 } finally { await h.close(); }
}

export async function companyFirstRunJourney(root, port) {
 const origin = `http://127.0.0.1:${port}`;
 const answers = '.rer/local/company-proof.json';
 const company = {
  name: 'Alder Survey Co.', website: 'alder-survey.example', timeZone: 'America/Denver',
  fileRequest: {title: 'Send documents to Alder Survey Co.', message: 'Upload a PDF of your site plan or signed survey brief.'},
 };
 const writeAnswers = input => writeFile(join(root, answers), JSON.stringify({
  OWNER_EMAIL: 'owner@alder-survey.example', company: input,
 }), {mode: 0o600});
 const setup = () => command(root, ['setup', '--answers', answers, '--port', String(port)]);
 const tracked = ['src/branding.json', 'src/first-run.json'];
 const files = () => Promise.all(tracked.map(path => readFile(join(root, path), 'utf8')));
 const original = await files();
 let browser, server;
 try {
  await mkdir(join(root, '.rer/local'), {recursive: true, mode: 0o700});
  await writeAnswers(company);
  await setup();
  const first = await files();
  const branding = JSON.parse(first[0]);
  assert.equal(branding.name, company.name);
  assert.equal(branding.timeZone, company.timeZone);
  assert.equal(branding.contact.website, 'https://alder-survey.example');
  await setup();
  assert.deepEqual(await files(), first, 'identical answers keep source bytes');
  await command(root, ['build']);
  await hostedFirstRunReadiness();
  await hostedFirstRunCapability();
  await hostedFirstRunRotation();
  console.log('Hosted first run leaves recovery targets empty through readiness and owner claim. Public intake is scoped to its installation and survives session secret rotation.');

  server = await serving(root, 'dev', port);
  browser = await chromium.launch({channel: 'chromium', headless: true});
  const owner = await browser.newPage({viewport: {width: 1440, height: 900}});
  try {
   await owner.goto((await readFile(join(root, '.rer/local/open-url'), 'utf8')).trim());
   await owner.waitForURL('**/app/files');
  } catch { throw Error('Company owner did not open Files directly; private navigation details withheld'); }
  const spaces = owner.getByRole('list', {name: 'Spaces'});
  const spaceLink = spaces.getByRole('link', {name: company.name, exact: true});
  await spaceLink.waitFor();
  assert.equal(await spaceLink.count(), 1);
  const spacePath = await spaceLink.getAttribute('href');
  const spaceId = spacePath.split('/').at(-1);
  await spaceLink.click();
  const incoming = owner.getByRole('link', {name: 'Incoming files', exact: true}).first();
  await incoming.waitFor();
  const folder = await incoming.getAttribute('href');
  const folderId = folder.split('/').at(-1);
  const applications = await json(owner, origin, '/audit?action=first_run.applied');
  assert.equal(applications.length, 1);
  const [application] = applications;
  assert.equal(application.actor, 'chest:installer');
  assert.equal(JSON.parse(application.detail).folder, folderId);

  let requestPath;
  for (const width of [1440, 390]) {
   const customer = await browser.newPage({viewport: {width, height: 900}});
   try {
    await customer.goto(origin);
    await customer.getByRole('heading', {name: company.name, exact: true}).waitFor();
    const send = customer.getByRole('link', {name: 'Send files', exact: true});
    requestPath = await send.getAttribute('href');
    await send.click();
    await customer.getByRole('heading', {name: company.fileRequest.title}).waitFor();
    await customer.getByText(company.fileRequest.message, {exact: true}).waitFor();
    assert.ok(!(await customer.locator('main').innerText()).includes('owner@alder-survey.example'));
    assert.ok(await customer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal((await customer.request.get(origin + '/api/chest/items/' + folderId)).status(), 401);
    if (width === 390) {
     const pdf = await PDFDocument.create();
     pdf.addPage();
     await customer.getByLabel('Files', {exact: true}).setInputFiles({
      name: 'site-plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
     });
     await customer.getByRole('button', {name: 'Upload', exact: true}).click();
     await customer.getByRole('heading', {name: 'Files received', exact: true}).waitFor();
    }
   } catch { throw Error('The signed-out upload journey failed; private request details withheld'); }
   finally { await customer.close(); }
  }
  await owner.goto(origin + folder);
  await owner.getByText('site-plan.pdf', {exact: true}).first().waitFor();
  const staff = await browser.newPage();
  await browserSignIn(staff, origin, await key(root), 'member');
  assert.equal(await staff.getByRole('list', {name: 'Spaces'}).getByRole('link', {name: company.name}).count(), 0);
  await json(owner, origin, `/spaces/${spaceId}/member`, {action: 'add', principal: 'member@dev.localhost', role: 'viewer'});
  await staff.goto(origin + folder);
  await staff.getByText('site-plan.pdf', {exact: true}).first().waitFor();
  await json(owner, origin, `/items/${folderId}/rename`, {name: 'Reviewed intake'});
  await owner.goto(origin + '/app/links');
  await owner.getByRole('button', {name: 'Close request', exact: true}).click();
  await owner.getByText('closed', {exact: false}).first().waitFor();
  assert.equal((await fetch(origin + requestPath)).status, 410);
  await server.stop();
  server = undefined;

  await writeAnswers({...company, fileRequest: {...company.fileRequest, title: 'A different published title'}});
  await setup();
  server = await serving(root, 'dev', port);
  await owner.goto(origin + spacePath);
  await owner.getByRole('link', {name: 'Reviewed intake', exact: true}).first().waitFor();
  assert.equal((await json(owner, origin, '/audit?action=first_run.applied')).length, 1);
  assert.ok(!(await (await fetch(origin)).text()).includes('>Send files<'));
  assert.equal((await fetch(origin + requestPath)).status, 410);
  console.log('Company Files opened directly; signed-out file request passed at 1440 and 390, and the owner and granted staff saw the submission.');
  console.log('Identical setup kept source bytes. Revised setup kept the renamed folder, closed request and single installer audit event.');
  await server.stop();
  server = undefined;
  const plan = await command(root, ['deploy', '--dry-run']);
  assert.match(plan, /Worker: chest-production .*environment production/);
  assert.match(plan, /local dry run complete.*no Cloudflare requests were made/);
  console.log('Alder Survey Co. deployment dry run built chest-production and made no Cloudflare requests.');
 } finally {
  await browser?.close();
  await server?.stop();
  await Promise.all(tracked.map((path, index) => writeFile(join(root, path), original[index])));
 }
 await command(root, ['reset', '--yes']);
}
