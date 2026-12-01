// PREVIEW-001 through the built file page, version history and two real staff sessions.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { harness } from './harness.mjs';

const eml = Buffer.from([
 'From: =?UTF-8?Q?Andr=C3=A9?= <andre@example.test>', 'Subject: Delivery update',
 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="delivery"', '',
 '--delivery', 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '',
 '<p>Arrives Thursday &amp; Friday.</p><img src=3D"https://mail-image.example.test/pixel">',
 '--delivery', 'Content-Type: application/pdf', "Content-Disposition: attachment; filename*=UTF-8''pi%C3%A8ce.pdf",
 'Content-Transfer-Encoding: base64', '', 'cHJpdmF0ZSBhdHRhY2htZW50', '--delivery--', ''
].join('\r\n'));
// Synthetic Outlook compound file with Unicode MAPI fields, HTML in a regular
// FAT stream and a named attachment in a separate storage in the mini stream.
const msg = await readFile(new URL('./invoice.msg', import.meta.url));
const h = await harness();
let browser;
try {
 await h.raw('/auth/bootstrap', null, { token: h.vars.SETUP_TOKEN, displayName: 'Owner' });
 const owner = await h.signIn(h.vars.OWNER_EMAIL);
 await h.fetch('/setup', { method: 'POST', headers: { cookie: owner, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' });
 const principal = 'reader@example.test';
 await h.api('/people', owner, { action: 'invite', email: principal, name: 'Reader' });
 const reader = await h.signIn(principal, true);
 const space = (await h.api('/files', owner)).personal;
 const upload = (name, bytes) => h.api('/items', owner, { space, name, base64: bytes.toString('base64') });
 browser = await chromium.launch();
 const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
 await ctx.addCookies(reader.split('; ').map(cookie => {
  const i = cookie.indexOf('=');
  return { name: cookie.slice(0, i), value: cookie.slice(i + 1), url: h.origin };
 }));
 const external = [];
 await ctx.route('https://mail-image.example.test/**', route => { external.push(route.request().url()); return route.abort(); });
 const page = await ctx.newPage();
 const frame = page.frameLocator('iframe[title="Email preview"]');
 async function message(scope, subject, from, body, attachment) {
  await scope.getByRole('heading', { name: subject, exact: true }).waitFor();
  assert.ok((await scope.locator('body').innerText()).includes(from));
  assert.equal((await scope.locator('pre').innerText()).trim(), body);
  assert.deepEqual(await scope.locator('li').allTextContents(), [attachment]);
  assert.equal(await scope.locator('img, script, link, object, iframe, [src], a:not([href$="download=true"])').count(), 0);
  assert.ok(await scope.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth));
 }
 const grant = id => h.api(`/items/${id}/shares`, owner, { principal, role: 'viewer' });
 for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 900 });
  const item = await upload(`Delivery ${width}.eml`, eml);
  await grant(item.id);
  await page.goto(h.origin + '/app/items/' + item.id);
  const checkEml = scope => message(scope, 'Delivery update', 'André <andre@example.test>', 'Arrives Thursday & Friday.', 'pièce.pdf');
  await checkEml(frame);
  const replacement = await h.api(`/items/${item.id}/versions`, owner, { filename: 'Invoice.MSG', base64: msg.toString('base64') });
  await page.reload();
  await message(frame, 'Quarterly résumé', 'Zoë Hart <zoe@example.test>', 'The invoice is ready & approved.', 'invoice & terms.pdf');
  const retained = page.locator('.ver').filter({ has: page.getByRole('heading', { name: /Version 1/ }) }).getByRole('link', { name: 'Open email preview' });
  const [previous] = await Promise.all([page.waitForEvent('popup'), retained.click()]);
  await checkEml(previous);
  assert.match(await previous.locator('body').innerText(), /Retained version/);
  const path = version => `/api/chest/items/${item.id}/email-preview/${version}`;
  const versions = [item.payload.current, replacement.payload.current];
  assert.equal(new URL(previous.url()).pathname, path(versions[0]));
  assert.match((await page.request.get(previous.url())).headers()['cache-control'], /\bno-store\b/);
  await previous.close();
  await h.api(`/items/${item.id}/settings`, owner, { noDownload: true });
  assert.equal((await page.request.get(h.origin + path(versions[0]))).status(), 403);
  await h.api(`/items/${item.id}/settings`, owner, { noDownload: false });
  assert.equal((await page.request.get(h.origin + path(versions[1]))).status(), 200);
  await h.api(`/items/${item.id}/unshare`, owner, { principal });
  for (const version of versions) {
   const denied = await page.goto(h.origin + path(version));
   assert.equal(denied.status(), 403);
   assert.doesNotMatch(await denied.text(), /Thursday|invoice &amp; terms/);
  }
 }
 // Large textual EMLs go through ordinary Files custody without storing the entire MIME source in D1.
 const longBody = 'Subject: Long plain text\r\nFrom: Ada <ada@example.test>\r\n\r\n' + 'Delivery note. '.repeat(40000);
 const longFile = await upload('Long.eml', Buffer.from(longBody));
 await grant(longFile.id);
 await page.goto(h.origin + '/app/items/' + longFile.id);
 await frame.getByRole('status').filter({ hasText: '65,536' }).waitFor();
 assert.equal((await frame.locator('pre').textContent()).length, 65536);
 for (const [name, original, reason] of [
  ['Broken.eml', Buffer.from('no email headers'), /damaged/],
  ['Broken.msg', msg.subarray(0, 600), /damaged/],
  ['Too many parts.eml', Buffer.from('Subject: Parts\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n' + '--x\r\n\r\npart\r\n'.repeat(130) + '--x--\r\n'), /MIME structure limit/],
  ['Large.eml', Buffer.from(longBody.repeat(4)), /2 MiB/]
 ]) {
  const item = await upload(name, original);
  await grant(item.id);
  await page.goto(h.origin + '/app/items/' + item.id);
  await frame.getByRole('status').filter({ hasText: reason }).waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), frame.getByRole('link', { name: 'Download original' }).click()]);
  assert.deepEqual(await readFile(await download.path()), original);
 }
 assert.deepEqual(external, [], 'saved email opened without any request to the remote image or stylesheet');
 console.log('EML and Outlook MSG browser previews passed at 1440 and 390, including retained versions, remote content, original downloads and revocation.');
} finally { await browser?.close(); await h.close(); }
