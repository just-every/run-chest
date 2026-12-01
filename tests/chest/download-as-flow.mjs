import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { extractText } from 'unpdf';
import { harness } from './harness.mjs';
import { docx, pptx, xlsx } from './office-fixtures.mjs';

const odtType = 'application/vnd.oasis.opendocument.text';
const mediaTypes = { pdf: 'application/pdf', odt: odtType };
const markers = { 1: 'Harbor renewal agreement', 2: 'Current replacement agreement' };
const sourceName = 'Accord été.docx';
const filename = (number, format) => `Accord été - version ${number}.${format}`;
const b64 = bytes => Buffer.from(bytes).toString('base64');

async function forwardConversion(url, request) {
 const body = Buffer.from(await request.arrayBuffer());
 return new Promise((resolve, reject) => {
  const outgoing = httpRequest(url, { method: 'POST', headers: {
   'content-type': request.headers.get('content-type'), 'content-length': body.length,
  } }, response => {
   const chunks = [];
   response.on('data', chunk => chunks.push(chunk));
   response.on('error', reject);
   response.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode })));
  });
  outgoing.on('error', reject);
  outgoing.end(body);
 });
}

async function checkContent(bytes, number, format) {
 let text;
 if (format === 'pdf') {
  text = (await extractText(bytes, { mergePages: true })).text;
 } else {
  const entries = unzipSync(bytes);
  assert.equal(strFromU8(entries.mimetype), odtType);
  text = strFromU8(entries['content.xml']);
 }
 assert.ok(text.includes(markers[number]), `the ${format} contains version ${number} text`);
 assert.ok(!text.includes(markers[number === 1 ? 2 : 1]));
}

async function liveFormatPairs(h, owner, viewer, space) {
 for (const [office, odf, fixture, xmlType, marker] of [
  ['docx', 'odt', docx, 'text', markers[1]],
  ['xlsx', 'ods', xlsx, 'spreadsheet', 'Harbor logistics'],
  ['pptx', 'odp', pptx, 'presentation', 'Harbor quarterly review'],
 ]) {
  const upload = async (format, bytes) => {
   const file = await h.api('/items', owner, { space, name: `Format proof.${format}`, base64: b64(bytes) });
   return `/items/${file.id}`;
  };
  const convert = async (item, format) => {
   const response = await h.raw(`/api/chest${item}/download-as?format=${format}`, viewer);
   assert.equal(response.status, 200, response.status === 200 ? '' : `${format}: ${await response.text()}`);
   return new Uint8Array(await response.arrayBuffer());
  };
  const officeItem = await upload(office, fixture());
  const odfBytes = await convert(officeItem, odf), odfArchive = unzipSync(odfBytes);
  assert.equal(strFromU8(odfArchive.mimetype), `application/vnd.oasis.opendocument.${xmlType}`);
  assert.ok(strFromU8(odfArchive['content.xml']).includes(marker), `${office} to ${odf} keeps document content`);
  const odfItem = await upload(odf, odfBytes);
  const roundTrip = unzipSync(await convert(odfItem, office));
  assert.ok(Object.entries(roundTrip).some(([name, bytes]) => name.endsWith('.xml') && strFromU8(bytes).includes(marker)), `${odf} to ${office} keeps document content`);
  for (const [item, format] of [[officeItem, odf], [odfItem, office]]) {
   const pdf = await PDFDocument.load(await convert(item, 'pdf'));
   assert.ok(pdf.getPageCount() > 0, `${item} exports a PDF with pages`);
   await h.api(item + '/settings', owner, { noDownload: true });
   for (const output of ['pdf', format]) {
    const refusal = await h.api(`${item}/download-as?format=${output}`, viewer, undefined, 403);
    assert.equal(refusal.error, 'download_restricted');
   }
  }
 }
 console.log('EDIT-011 live Office/OpenDocument round trips and PDF exports passed for documents, spreadsheets and presentations');
}

// The regular suite replaces only the provider edge. The live journey uses the same
// public route and browser actions with real Collabora output.
export async function downloadAsFlow({ browserProof = false, collaboraUrl } = {}) {
 const provider = collaboraUrl ? new URL(collaboraUrl).origin : 'https://synthetic-chest-export.test';
 const original = docx(), replacement = unzipSync(original);
 replacement['word/document.xml'] = strToU8(strFromU8(replacement['word/document.xml']).replace(markers[1], markers[2]));
 const currentBytes = zipSync(replacement);
 let conversions = 0, beforeConvert;
 const h = await harness({ bindings: { COLLABORA_URL: provider }, edge: async request => {
  const url = new URL(request.url);
  if (url.origin !== provider) return;
  const format = url.pathname.split('/').at(-1);
  const forward = () => forwardConversion(new URL(url.pathname, collaboraUrl), request);
  if (format === 'png') return collaboraUrl ? forward() : new Response(await readFile('tests/chest/scan-nda.png'));
  assert.equal(url.pathname, `/cool/convert-to/${format}`);
  assert.equal(request.method, 'POST');
  const data = (await request.clone().formData()).get('data');
  if (collaboraUrl && data.name.startsWith('Format proof.')) return forward();
  assert.ok(Object.hasOwn(mediaTypes, format));
  assert.ok(data.name.endsWith('.docx'));
  const bytes = Buffer.from(await data.arrayBuffer());
  const number = bytes.equals(Buffer.from(original)) ? 1 : 2;
  assert.deepEqual(bytes, Buffer.from(number === 1 ? original : currentBytes));
  conversions++;
  if (beforeConvert) { const change = beforeConvert; beforeConvert = undefined; await change(); }
  if (collaboraUrl) return forward();
  if (format === 'odt') return new Response(zipSync({ mimetype: strToU8(odtType), 'content.xml': strToU8(`<text>${markers[number]}</text>`) }));
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText(markers[number]);
  return new Response(await pdf.save());
 } });
 let browser;
 try {
  await h.raw('/auth/bootstrap', null, { token: h.vars.SETUP_TOKEN, displayName: 'Owner' });
  const owner = await h.signIn(h.vars.OWNER_EMAIL);
  await h.fetch('/setup', { method: 'POST', headers: { cookie: owner, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' });
  const email = 'export-viewer@example.test';
  await h.api('/people', owner, { action: 'invite', email, name: 'Export Viewer' });
  const viewer = await h.signIn(email, true);
  const browserContext = async (options = {}) => {
   const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
   await context.addCookies(viewer.split('; ').map(cookie => {
    const i = cookie.indexOf('=');
    return { name: cookie.slice(0, i), value: cookie.slice(i + 1), url: h.origin };
   }));
   return context;
  };
  const space = await h.api('/spaces', owner, { name: 'Office exports' });
  await h.api(`/spaces/${space.id}/members`, owner, { members: [{ principal: h.vars.OWNER_EMAIL, role: 'manager' }, { principal: email, role: 'viewer' }] });
  const file = await h.api('/items', owner, { space: space.id, name: sourceName, base64: b64(original) });
  const item = `/items/${file.id}`, retained = file.payload.current;
  await h.api(item + '/versions', owner, { base64: b64(currentBytes) });
  const before = await h.api(item, owner), current = before.item.current;
  const path = (format, version) => `/api/chest${item}/download-as${version ? `/${version}` : ''}?format=${format}`;
  const settings = noDownload => h.api(item + '/settings', owner, { noDownload });
  const denied = async (format, version) => {
   const response = await h.raw(path(format, version), viewer);
   assert.equal(response.status, 403);
   assert.equal((await response.json()).error, 'download_restricted');
  };
  const expectedAudit = [];
  for (const [number, version] of [[1, retained], [2, undefined]]) for (const format of ['pdf', 'odt']) {
   const response = await h.raw(path(format, version), viewer);
   assert.equal(response.status, 200, response.status === 200 ? '' : `version ${number} as ${format}: ${await response.text()}`);
   assert.equal(response.headers.get('cache-control'), 'no-store');
   assert.equal(response.headers.get('content-type'), mediaTypes[format]);
   assert.equal(response.headers.get('content-disposition'), `attachment; filename*=UTF-8''${encodeURIComponent(filename(number, format))}`);
   await checkContent(new Uint8Array(await response.arrayBuffer()), number, format);
   expectedAudit.push([version ?? current, number, format]);
  }

  const unseen = await h.api('/items', owner, { space: (await h.api('/files', owner)).personal, name: 'Private.docx', base64: b64(original) });
  assert.equal((await h.raw(path('pdf', retained))).status, 401);
  await h.api(item + `/download-as/${unseen.payload.current}?format=pdf`, viewer, undefined, 404);
  await h.api(`/items/${unseen.id}/download-as?format=pdf`, viewer, undefined, 403);
  await h.api(item + '/download-as?format=ods', viewer, undefined, 415);
  assert.equal(conversions, 4);

  await settings(true);
  for (const format of ['pdf', 'odt']) {
   await denied(format, retained);
   await denied(format);
  }
  assert.equal(conversions, 4, 'denied downloads never send bytes to the converter');
  await settings(false);
  beforeConvert = () => settings(true);
  await denied('pdf', retained);
  assert.equal(conversions, 5, 'an in-flight conversion is discarded after access changes');
  await settings(false);

  if (browserProof) {
   const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
   browser = await chromium.launch({ headless: true, executablePath, args: ['--use-mock-keychain', '--password-store=basic'] });
   for (const width of [1440, 390]) {
    const context = await browserContext({ viewport: { width, height: 900 } });
    try {
     const page = await context.newPage();
     await page.goto(h.origin + '/app' + item);
     const currentMenu = page.locator('.doc-actions details').filter({ hasText: 'Download as' });
     const retainedMenu = page.locator('.versions article').filter({ has: page.getByRole('heading', { name: /^Version 1 ·/ }) }).locator('details').filter({ hasText: 'Download as' });
     for (const [menu, number, version] of [[currentMenu, 2, current], [retainedMenu, 1, retained]]) {
      await menu.getByText('Download as', { exact: true }).click();
      for (const format of ['pdf', 'odt']) {
       const [download] = await Promise.all([page.waitForEvent('download'), menu.getByRole('link', { name: format.toUpperCase(), exact: true }).click()]);
       assert.equal(download.suggestedFilename(), filename(number, format));
       await checkContent(new Uint8Array(await readFile(await download.path())), number, format);
       expectedAudit.push([version, number, format]);
      }
     }
     await settings(true);
     await page.reload();
     await expect(page.getByText('Download as', { exact: true })).toHaveCount(0);
     await expect(page.getByText('Downloads are turned off for your role.')).toHaveCount(2);
     await settings(false);
    } finally { await context.close(); }
   }
  }

  const after = await h.api(item, owner);
  assert.equal(after.item.current, current);
  assert.deepEqual(after.versions, before.versions);
  const audit = await h.api(`/audit?paginate=true&action=version.download&object=${file.id}`, owner);
  const actual = audit.rows.map(row => {
   const { version, versionNumber, format } = JSON.parse(row.detail);
   assert.equal(row.actor, email);
   return [version, versionNumber, format];
  });
  assert.deepEqual(actual.sort(), expectedAudit.sort());

  const linkSpace = await h.api('/spaces', owner, { name: 'Scoped exports' });
  const scoped = await h.api('/items', owner, { space: linkSpace.id, name: sourceName, base64: b64(original) });
  const scopedPath = `/items/${scoped.id}`;
  const newer = await h.api(scopedPath + '/versions', owner, { base64: b64(currentBytes) });
  const { link, url } = await h.api(scopedPath + '/links', owner, {
   audience: 'organisation', role: 'viewer', versionMode: 'pinned', version: scoped.payload.current, limit: 1,
  });
  await h.api('/links/open', viewer, { token: new URL(url).pathname.split('/').at(-1) });
  const beforeScoped = conversions;
  await h.api(`${scopedPath}/download-as/${newer.payload.current}?format=odt`, viewer, undefined, 404);
  const pinned = await h.raw(`/api/chest${scopedPath}/download-as?format=odt`, viewer);
  assert.equal(pinned.status, 200, pinned.status === 200 ? '' : await pinned.text());
  await checkContent(new Uint8Array(await pinned.arrayBuffer()), 1, 'odt');
  assert.equal((await h.api(scopedPath, owner)).links.find(row => row.id === link.id).downloads, 1);
  await h.api(`${scopedPath}/download-as?format=pdf`, viewer, undefined, 403);
  assert.equal((await h.api('/links/open', viewer, { token: new URL(url).pathname.split('/').at(-1) }, 410)).error, 'link_download_limit_reached');
  await h.api('/links/' + link.id, owner, { remove: true });
  await h.api(`${scopedPath}/download-as?format=odt`, viewer, undefined, 403);
  assert.equal(conversions, beforeScoped + 1, 'a scoped link can only convert its selected version within its download limit');
  const attempts = await h.api(`/audit?paginate=true&action=get.items.download-as&object=${scoped.id}`, owner);
  assert.equal(JSON.parse(attempts.rows.find(row => JSON.parse(row.detail).outcome === 'succeeded').detail).version, null);
  const scopedAudit = await h.api(`/audit?paginate=true&action=version.download&object=${scoped.id}`, owner);
  assert.equal(JSON.parse(scopedAudit.rows[0].detail).version, scoped.payload.current);

  if (browserProof) {
   const keep = await h.api('/items', owner, { space: space.id, name: 'Keep.docx', base64: b64(original) });
   const duplicate = await h.api('/items', owner, { space: space.id, name: 'Duplicate.docx', base64: b64(original) });
   await h.api('/filing/duplicates/merge', owner, { keep: keep.id, duplicate: duplicate.id });
   const context = await browserContext();
   try {
    const page = await context.newPage();
    await page.goto(`${h.origin}/app/items/${keep.id}`);
    const source = page.locator('.versions article').filter({ hasText: 'Duplicate.docx' });
    await source.getByText('Download as', { exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), source.getByRole('link', { name: 'ODT', exact: true }).click()]);
    assert.equal(download.suggestedFilename(), 'Duplicate - version 1.odt');
    await checkContent(new Uint8Array(await readFile(await download.path())), 1, 'odt');
    await h.api(`/items/${duplicate.id}/settings`, owner, { noDownload: true });
    await page.reload();
    await expect(source.getByRole('heading')).toBeVisible();
    await expect(source.getByText('Download as', { exact: true })).toHaveCount(0);
    await h.api(`/items/${duplicate.id}/download-as?format=odt`, viewer, undefined, 403);
   } finally { await context.close(); }
  }

  if (collaboraUrl) await liveFormatPairs(h, owner, viewer, space.id);
  console.log(`EDIT-011 retained and current PDF and ODT downloads, audit, unchanged versions and no-download passed (${collaboraUrl ? 'live Collabora' : 'provider edge'}${browserProof ? ', browser 1440/390' : ''})`);
 } finally {
  await browser?.close();
  await h.close();
 }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 await downloadAsFlow({ browserProof: process.argv.includes('--browser'), collaboraUrl: process.env.CHEST_COLLABORA_URL });
}
