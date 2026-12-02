import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { harness } from './harness.mjs';
import { zip } from './fixtures.mjs';
import { moveDrive } from '../../scripts/move-in-drive.mjs';

const fixture = new URL('./fixtures/northstar-drive-api.zip', import.meta.url);
const root = 'drive-root-northstar';
const started = '2019-11-03T01:15:47-04:00';
const modified = '2026-03-29T04:35:11+05:45';
const longDescription = 'Field note & coordination <retain exactly>.\n'.repeat(220) + 'End of file description.';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const h = await harness({ bindings: { OWNER_EMAIL: 'owner@example.com' } });
const counts = receipt => Object.fromEntries(Object.entries(receipt.entities).map(([kind, value]) =>
 [kind, [value.in, value.carried, value.reportedNotCarried]]));

async function readTree(owner, space) {
 const result = { files: 0, folders: 0 };
 async function read(path) {
  for (const child of (await h.api(path, owner)).children) {
   if (child.type === 'folder') {
    result.folders++;
    await read('/items/' + child.id);
   } else result.files++;
  }
 }
 await read('/spaces/' + space);
 return result;
}

try {
 assert.equal((await h.raw('/auth/bootstrap', null, { token: h.vars.SETUP_TOKEN, displayName: 'Robin Vale' })).status, 303);
 const owner = await h.signIn('owner@example.com');
 assert.equal((await h.fetch('/setup', { method: 'POST', headers: { cookie: owner, origin: h.origin,
  'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' })).status, 303);
 const { id: space } = await h.api('/spaces', owner, { name: 'Northstar Instruments Drive' });
 const file = await openAsBlob(fileURLToPath(fixture));
 const request = (path, init) => h.fetch(path, { ...init, headers: { ...init.headers, cookie: owner, origin: h.origin } });
 const input = { file, root, space, request };
 const mailsBefore = h.mails.length;
 const preview = await moveDrive(input);
 assert.equal(preview.mode, 'preview');
 assert.equal(preview.entities.files.ready, 105);
 assert.equal(preview.entities.people.ready, 28);
 assert.deepEqual(await readTree(owner, space), { files: 0, folders: 0 });
 assert.equal((await h.api('/library', owner)).people.length, 1);
 await assert.rejects(moveDrive({ ...input, apply: '0'.repeat(64) }), /approved_plan_changed/);
 const incomplete = zip([['files.json', JSON.stringify({ kind: 'drive#fileList', nextPageToken: 'another-page', files: [] })]]);
 await assert.rejects(moveDrive({ ...input, file: new Blob([incomplete]) }), /incomplete_google_response/);

 const applied = await moveDrive({ ...input, apply: preview.fingerprint });
 assert.deepEqual(counts(applied), {
  people: [28, 28, 0], folders: [18, 18, 0], files: [110, 105, 5], shortcuts: [2, 0, 2], trash: [3, 3, 0],
  permissions: [239, 225, 14], revisions: [2, 1, 1], comments: [2, 0, 2], replies: [2, 0, 2],
  links: [1, 0, 1], archiveEntries: [0, 0, 0]
 });
 assert.equal(applied.issues.length, 0);
 assert.equal(h.mails.length, mailsBefore, 'applying sends no mail, including with a working provider');
 assert.equal(applied.outcomes.filter(r => r.outcome === 'not_carried').every(r => r.id && r.reason), true);
 for (const datum of Object.values(applied.entities)) assert.equal(datum.in, datum.carried + datum.reportedNotCarried);
 assert.deepEqual(applied.outcomes.filter(x => x.kind === 'files' && x.reason).map(x => x.reason).sort(),
  ['content_missing', 'drive_checksum_mismatch', 'empty_file_unsupported', 'parent_folder_not_in_export', 'unsupported_google_native_type']);
 const items = new Map(applied.outcomes.filter(o => ['files', 'folders'].includes(o.kind) && o.destination).map(o => [o.id, o]));
 assert.deepEqual(await readTree(owner, space), { files: 103, folders: 17 });
 const diagnostic = items.get('file-04-01');
 const diagnosticFile = await h.api('/items/' + diagnostic.destination, owner);
 assert.equal(diagnosticFile.versions[0].size, 9 * 1024 ** 2 + 31, 'multipart original is intact');
 const trash = await h.api('/trash', owner);
 assert.equal(trash.length, 2);
 assert.equal(trash.find(t => t.id === items.get('file-explicit-trash').destination).trashedAt, '2026-11-28T00:30:00.000Z');
 assert.ok(trash.some(t => t.id === items.get('folder-archive').destination));
 await h.api('/items/' + items.get('file-inherited-trash').destination, owner, undefined, 404);
 const people = (await h.api('/library', owner)).people.map(p => p.payload);
 assert.equal(people.length, 28);
 assert.equal(people.filter(p => p.status === 'active').length, 26);
 assert.equal(people.filter(p => p.status === 'inactive').length, 2);
 assert.ok(people.some(p => p.name === 'María Núñez' && p.status === 'active'));
 const adminPage = await h.raw('/app/admin', owner);
 assert.equal(adminPage.status, 200);
 assert.match(await adminPage.text(), /María Núñez/);

 // An imported customer signs in through the ordinary door after the no-mail assertion.
 const customer = await h.signIn('staff01@example.com');
 const samples = [
  ['file-unicode', 'Récapitulatif 東京 🌐.txt', 'Récapitulatif 東京 🌐.txt', 'viewer', longDescription, 'All references include Björk, São Paulo and 東京.\n'],
  ['file-duplicate-a', 'Customer estimate.txt', 'Customer estimate.txt', 'viewer', undefined, 'Original Northstar estimate'],
  ['file-duplicate-b', 'Customer estimate.txt', `Customer estimate [${sha('file-duplicate-b').slice(0, 10)}].txt`, 'viewer', undefined, 'Amended Northstar estimate'],
  ['file-doc-export', 'Service playbook', 'Service playbook.docx', 'commenter', 'Converted from a Workspace document.', null],
  ['file-01-08', 'Operations handover 08.txt', 'Operations handover 08.txt', 'commenter', undefined,
   'Operations handover 08\nNorthstar Instruments\n' + 'Open issues, account notes and supplies.\n'.repeat(8)]
 ];
 const archive = await globalThis.ChestZip.entries(file);
 for (const [sourceId, original, name, role, description, expectedText] of samples) {
  const { destination, version } = items.get(sourceId);
  let expected = expectedText === null ? null : Buffer.from(expectedText);
  if (!expected) {
   const { stream, check } = await globalThis.ChestZip.open(file, archive.find(e => e.name === 'content/' + sourceId));
   expected = Buffer.from(await new Response(stream).arrayBuffer());
   check();
  }
  for (const [cookie, expectedRole] of [[owner, 'manager'], [customer, role]]) {
   const path = '/items/' + destination;
   const item = await h.api(path, cookie);
   assert.equal(item.item.name, name);
   assert.equal(item.item.driveSource.name, original);
   assert.equal(item.item.driveSource.description, description);
   assert.deepEqual(item.item.driveSource.owners, ['Robin Vale']);
   assert.equal(item.item.driveSource.createdTime, started);
   assert.equal(item.item.driveSource.modifiedTime, modified);
   assert.equal(item.item.createdAt, new Date(started).toISOString());
   assert.equal(item.item.updatedAt, new Date(modified).toISOString());
   assert.deepEqual(item.path.map(folder => folder.name), ['Operations', '2026']);
   assert.equal(item.role, expectedRole);
   assert.equal(item.versions[0].id, version);
   assert.equal(item.versions[0].checksum, sha(expected));
   assert.equal(item.versions[0].size, expected.length);
   const bytes = await h.raw('/api/chest' + path + '/bytes/' + version + '?download=true', cookie);
   assert.equal(bytes.status, 200);
   assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), expected);
   const page = await h.raw('/app' + path, cookie);
   assert.equal(page.status, 200);
   const html = await page.text();
   for (const label of [name, original, started, modified, 'From Google Drive']) assert.ok(html.includes(label));
   if (description) assert.ok(html.includes(sourceId === 'file-unicode' ? 'Field note &amp; coordination &lt;retain exactly&gt;.' : description));
  }
 }
 const denied = items.get('file-confidential');
 await h.api('/items/' + denied.destination, customer, undefined, 403);
 const concealed = await h.raw('/app/items/' + denied.destination, customer);
 assert.match(await concealed.text(), /Request access/);
 assert.equal((await h.api('/search?q=Sealed%20finance', customer)).count, 0);
 const restricted = items.get('file-no-download');
 assert.equal((await h.api('/items/' + restricted.destination, customer)).can.download, false);
 assert.equal((await h.raw(`/api/chest/items/${restricted.destination}/bytes/${restricted.version}`, customer)).status, 403);
 const shared = await h.raw('/app/shared', customer);
 assert.match(await shared.text(), /Récapitulatif 東京 🌐/);
 assert.equal((await h.raw('/api/chest/drive-move-in/' + space, customer)).status, 403);
 assert.equal((await h.raw('/api/chest/drive-move-in/' + space)).status, 401);
 const rejectedOrigin = await h.fetch(`/api/chest/drive-move-in/${space}/person`, {
  method: 'POST', headers: { cookie: owner, origin: 'https://other.invalid', 'content-type': 'application/json' }, body: '{}'
 });
 assert.equal(rejectedOrigin.status, 403);

 await h.stop();
 await h.start();
 const beforeRerun = h.mails.length;
 const repeated = await moveDrive({ ...input, apply: preview.fingerprint });
 assert.deepEqual(counts(repeated), counts(applied));
 assert.equal(Object.values(repeated.entities).reduce((n, e) => n + e.added, 0), 0);
 const identities = receipt => receipt.outcomes.filter(row => row.destination).map(row => [row.kind, row.id, row.destination, row.version]);
 assert.deepEqual(identities(repeated), identities(applied));
 assert.deepEqual(await readTree(owner, space), { files: 103, folders: 17 });
 assert.deepEqual(await h.api('/trash', owner), trash);
 assert.equal(h.mails.length, beforeRerun);
 assert.deepEqual(await h.api('/notices', customer), []);

 await h.api('/items/' + items.get('folder-archive').destination + '/restore', owner, {});
 const inherited = await h.api('/items/' + items.get('file-inherited-trash').destination, owner);
 assert.equal(inherited.item.name, 'Account wind-down.txt');
 assert.equal(inherited.versions[0].checksum, sha('Closed account'));
 await h.api(`/drive-move-in/${space}/trash`, owner, { root, id: 'folder-archive' }, 409);
 console.log(JSON.stringify({ source: 'northstar-drive-api.zip', counts: counts(applied), previewMs: preview.elapsedMs, applyMs: applied.elapsedMs,
  rerunMs: repeated.elapsedMs, rerunAdded: 0, migrationMail: 0, ownerAndCustomerSamples: samples.map(s => s[0]) }));
} finally {
 await h.close();
}
