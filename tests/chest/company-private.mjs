import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from '@playwright/test';
import {command, json, serving} from './local.mjs';

export async function privateCompanyJourney(root, port) {
 const origin = `http://127.0.0.1:${port}`;
 const company = {name: 'Aspen Survey Co.'};
 const answers = '.rer/local/private-company.json';
 const sources = ['src/branding.json', 'src/first-run.json'].map(file => join(root, file));
 const original = await Promise.all(sources.map(file => readFile(file)));
 let browser, server;
 try {
  await mkdir(join(root, '.rer/local'), {recursive: true, mode: 0o700});
  await writeFile(join(root, answers), JSON.stringify({OWNER_EMAIL: 'owner@aspen.example', company}), {mode: 0o600});
  await command(root, ['setup', '--answers', answers, '--non-interactive', '--port', String(port)]);
  const plan = await command(root, ['deploy', '--dry-run']);
  assert.match(plan, /Worker: chest-production .*environment production/);
  assert.match(plan, /local dry run complete.*no Cloudflare requests were made/);

  server = await serving(root, 'dev', port);
  browser = await chromium.launch({channel: 'chromium', headless: true});
  const owner = await browser.newPage();
  try {
   await owner.goto((await readFile(join(root, '.rer/local/open-url'), 'utf8')).trim());
   await owner.waitForURL('**/app/files');
  } catch { throw Error('Private company owner did not open Files directly'); }
  await owner.getByRole('list', {name: 'Spaces'}).getByRole('link', {name: company.name, exact: true}).click();
  const folder = owner.getByRole('link', {name: 'Incoming files', exact: true}).first();
  await folder.waitFor();
  const folderId = (await folder.getAttribute('href')).split('/').at(-1);
  assert.deepEqual((await json(owner, origin, '/items/' + folderId)).fileRequests, []);
  const visitor = await browser.newPage();
  assert.equal((await visitor.goto(origin)).status(), 200);
  const signIn = visitor.getByRole('link', {name: 'Sign in', exact: true});
  assert.equal(new URL(await signIn.getAttribute('href'), origin).pathname, '/signin');
  assert.equal(await visitor.locator('a[href^="/r/"]').count(), 0);
  assert.equal((await fetch(origin + '/api/chest/items/' + folderId)).status, 401);
 } finally {
  await browser?.close();
  await server?.stop();
  await Promise.all(sources.map((file, index) => writeFile(file, original[index])));
 }
 await command(root, ['reset', '--yes']);
 console.log('Name-only company setup opened private Files and passed the production dry run with no public request.');
}
