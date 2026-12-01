// BULK-002 through the built Worker, with real multipart custody and verified guest admission.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {unzipSync} from 'fflate';
import {harness} from './harness.mjs';

const h = await harness();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const post = (path, body, cookie) => h.fetch(path, {
 method: 'POST', headers: {origin: h.origin, ...(cookie ? {cookie} : {})}, body: new URLSearchParams(body),
});
const cookieOf = response => response.headers.get('set-cookie').split(';')[0];
try {
 await h.raw('/auth/bootstrap', null, {token: h.vars.SETUP_TOKEN, displayName: 'Owner'});
 const owner = await h.signIn(h.vars.OWNER_EMAIL);
 await post('/setup', {confirm: 'yes'}, owner);
 const space = (await h.api('/files', owner)).personal;
 const mkdir = (name, parent) => h.api('/items', owner, {space, parent, name, type: 'folder'});
 const write = (parent, name, text) => h.api('/items', owner, {parent, name, base64: Buffer.from(text).toString('base64')});
 const brief = await mkdir("Vendor's weekly brief (draft)");
 const note = await write(brief.id, 'Schedule.txt', 'Original schedule.');
 const publicLink = await h.api(`/items/${brief.id}/links`, owner, {audience: 'public', limit: 1});
 const publicArchive = new URL(publicLink.url).pathname + '/archive';
 const revised = 'Revised schedule.';
 await h.api(`/items/${note.id}/versions`, owner, {base64: Buffer.from(revised).toString('base64')});
 const rule = {scope: 'organization', files: 1, bytes: 5_000_000_000, deletions: 200, pause: true};
 await h.api('/content-security/rule', owner, rule);
 const contenders = await Promise.all([h.fetch(publicArchive), h.fetch(publicArchive)]);
 assert.deepEqual(contenders.map(response => response.status).sort(), [200, 410]);
 const accepted = contenders.find(response => response.ok);
 assert.equal(accepted.headers.get('content-disposition'), "attachment; filename*=UTF-8''Vendor%27s%20weekly%20brief%20%28draft%29.zip");
 const currentZip = await accepted.arrayBuffer();
 assert.equal(Buffer.from(unzipSync(new Uint8Array(currentZip))["Vendor's weekly brief (draft)/Schedule.txt"]).toString(), revised);
 await contenders.find(response => !response.ok).text();

 const pausedLink = await h.api(`/items/${brief.id}/links`, owner, {audience: 'public', limit: 1});
 const nextArchive = new URL(pausedLink.url).pathname + '/archive';
 const paused = await h.fetch(nextArchive);
 assert.equal(paused.status, 423);
 assert.match(await paused.text(), /activity_downloads_paused/);
 assert.equal((await h.api(`/items/${brief.id}`, owner)).publicLinks.find(link => link.id === pausedLink.link.id).downloads, 0);
 await h.api('/content-security/rule', owner, {...rule, files: 500, pause: false});
 await h.api('/content-security/resume', owner, {subject: 'account:anyone with the link', reason: 'Reviewed the archive activity'});

 const empty = await mkdir('Empty delivery');
 const emptyLink = await h.api(`/items/${empty.id}/links`, owner, {audience: 'public', limit: 1});
 const emptyBase = new URL(emptyLink.url).pathname;
 assert.ok(!(await (await h.fetch(emptyBase)).text()).includes('Download folder ZIP'));
 const noFiles = await h.fetch(emptyBase + '/archive');
 assert.equal(noFiles.status, 410);
 assert.match(await noFiles.text(), /No files available to download/);
 await write(empty.id, 'Ready.txt', 'The first file in this delivery.');
 const filled = await h.fetch(emptyBase + '/archive');
 assert.equal(filled.status, 200);
 await filled.arrayBuffer();

 const previewLink = await h.api(`/items/${brief.id}/links`, owner, {audience: 'public', download: false});
 const previewBase = new URL(previewLink.url).pathname;
 assert.ok(!(await (await h.fetch(previewBase)).text()).includes('Download folder ZIP'));
 assert.equal((await h.fetch(previewBase + '/archive')).status, 410);
 const delivery = await h.api('/transfers', owner, {item: brief.id, limit: 1});
 assert.equal((await h.fetch(new URL(delivery.url).pathname + '/archive')).status, 404);

 const root = await mkdir('Vendor handover');
 const originals = await mkdir('Études', root.id);
 const nested = await mkdir('Past surveys', originals.id);
 const privateFolder = await mkdir('Confidential budget', root.id);
 const privateFile = await write(privateFolder.id, 'Internal forecast.txt', 'A restricted descendant.');
 const previewFolder = await mkdir('Review only', root.id);
 const previewFile = await write(previewFolder.id, 'Terms.txt', 'A downloadable-looking file under a preview-only folder.');
 await write((await mkdir('Other project')).id, 'Outside folder.txt', 'This file belongs to another project.');
 const guide = await write(root.id, 'Read me.txt', 'The version shared with the guest.');

 const size = 2_000_000_000;
 const upload = await h.api('/uploads', owner, {parent: originals.id, name: 'Site survey.bin', size});
 const digest = createHash('sha256');
 for (let part = 1, sent = 0; sent < size; part++) {
  const bytes = randomBytes(Math.min(upload.partSize, size - sent));
  digest.update(bytes);
  const response = await h.fetch(`/api/chest/uploads/${upload.id}/parts/${part}`, {
   method: 'PUT', headers: {origin: h.origin, cookie: owner, 'content-type': 'application/octet-stream'}, body: bytes,
  });
  assert.equal(response.status, 200);
  await response.json();
  sent += bytes.length;
 }
 const checksum = digest.digest('hex');
 const published = (await h.api(`/uploads/${upload.id}/complete`, owner, {})).result;
 const survey = (await h.api(`/items/${published.item}`, owner)).versions[0];
 assert.equal(survey.size, size);
 assert.equal(survey.checksum, checksum);
 const copies = [];
 for (const name of ['West survey.bin', 'East survey.bin']) {
  const copy = await h.api(`/items/${published.item}/copy`, owner, {parent: nested.id, name});
  copies.push({path: `Vendor handover/Études/Past surveys/${name}`, version: copy.payload.current, size, sha256: checksum});
 }
 console.log('BULK-002 prepared 6 GB of originals through the upload and copy APIs');

 const guest = 'vendor@example.test', password = 'synthetic-chest-archive';
 const link = await h.api(`/items/${root.id}/links`, owner, {audience: 'guests', guests: [guest], password, limit: 1, versionMode: 'pinned'});
 const base = new URL(link.url).pathname;
 const archive = base + '/archive';
 const revoke = () => h.api(`/public-links/${link.link.id}/revoke`, owner, {});
 // Tighten ACLs after sharing. A pinned snapshot does not freeze permission.
 await h.api(`/items/${privateFolder.id}/settings`, owner, {restricted: true});
 await h.api(`/items/${previewFolder.id}/settings`, owner, {noDownload: true});
 await h.api(`/items/${guide.id}/versions`, owner, {base64: Buffer.from('A replacement outside the pinned grant.').toString('base64')});
 await write(root.id, 'Added later.txt', 'New files are outside the pinned grant.');

 const noGuest = await h.fetch(archive);
 assert.equal(noGuest.status, 403);
 assert.match(await noGuest.text(), /Verify your email/);
 await post(base + '/verify', {email: guest});
 const message = h.mails.findLast(m => [m.to].flat().includes(guest) && m.text.includes('/verify?'));
 const challenge = new URL(message.text.match(/https?:\/\/[^\s]+/)[0]);
 const confirmed = await post(base + '/confirm', {token: challenge.searchParams.get('token')});
 assert.equal(confirmed.status, 303);
 const guestCookie = cookieOf(confirmed);
 assert.equal((await h.fetch(archive, {headers: {cookie: guestCookie}})).status, 401);
 const unlocked = await post(base, {password}, guestCookie);
 assert.equal(unlocked.status, 303);
 const headers = {cookie: guestCookie + '; ' + cookieOf(unlocked)};
 const page = await (await h.fetch(base, {headers})).text();
 assert.ok(page.includes(`href="${archive}" download>Download folder ZIP</a>`));
 assert.ok(page.includes('Terms.txt'));
 assert.ok(!page.includes(`/f/${previewFile.id}`));
 assert.ok(!/Confidential budget|Internal forecast|Outside folder|Added later/.test(page), 'the link page hides ungranted file names');
 assert.equal((await h.fetch(base + '/f/' + privateFile.id, {headers})).status, 404);
 assert.equal((await h.fetch(base + '/f/' + previewFile.id, {headers})).status, 404);

 const response = await h.fetch(archive, {headers});
 assert.equal(response.status, 200);
 assert.equal(response.headers.get('content-type'), 'application/zip');
 assert.match(response.headers.get('content-disposition'), /^attachment; .*Vendor%20handover\.zip$/);
 const zip = join(h.directory, 'guest.zip');
 await pipeline(response.body, createWriteStream(zip));
 const length = (await stat(zip)).size;
 assert.ok(length > 6_000_000_000);
 // Use an independent ZIP64 reader. zipfile checks CRC while the test hashes
 // each entry in bounded reads and verifies offsets past the ZIP32 boundary.
 const parsed = JSON.parse(execFileSync('python3', ['-c', `
import hashlib, json, sys, zipfile

with zipfile.ZipFile(sys.argv[1]) as archive:
    manifest = json.loads(archive.read('chest-manifest.json'))
    members = []
    for entry in archive.infolist():
        if entry.filename == 'chest-manifest.json':
            assert entry.header_offset > 0xffffffff
            assert entry.extract_version >= 45
            continue
        digest = hashlib.sha256()
        with archive.open(entry) as original:
            for chunk in iter(lambda: original.read(1024 * 1024), b''):
                digest.update(chunk)
        members.append(dict(path=entry.filename, size=entry.file_size, sha256=digest.hexdigest()))
    print(json.dumps(dict(manifest=manifest, members=members)))
`, zip], {encoding: 'utf8'}));
 const originalGuide = guide.payload.versions[0];
 const expected = [
  ...copies,
  {path: 'Vendor handover/Études/Site survey.bin', version: survey.id, size, sha256: checksum},
  {path: 'Vendor handover/Read me.txt', version: originalGuide.id, size: originalGuide.size, sha256: sha('The version shared with the guest.')},
 ];
 const byPath = (a, b) => a.path.localeCompare(b.path);
 assert.deepEqual(parsed.members.sort(byPath), expected.map(({version, ...file}) => file).sort(byPath));
 assert.deepEqual(parsed.manifest.included.sort(byPath), expected.sort(byPath));
 assert.equal(parsed.manifest.complete, false);
 assert.deepEqual(parsed.manifest.excluded, [{path: 'Vendor handover/Review only/Terms.txt', reason: 'download_restricted'}]);
 assert.doesNotMatch(JSON.stringify(parsed.manifest), /Confidential budget|Internal forecast|Outside folder|Added later/);
 const egress = (await h.api('/administration/egress', owner)).rows.filter(row => row.door === 'shared folder archive' && row.item === root.id);
 assert.equal(egress.length, 1);
 assert.equal(egress[0].bytes, length);
 assert.equal(egress[0].outcome, 'complete');
 const limited = await h.fetch(archive, {headers});
 assert.equal(limited.status, 410);
 assert.match(await limited.text(), /Download limit reached/);
 await revoke();
 const revoked = await h.fetch(archive, {headers});
 assert.equal(revoked.status, 410);
 assert.match(await revoked.text(), /Link turned off/);

 console.log('BULK-002 verified a 6 GB guest ZIP64, member paths and SHA-256, inherited exclusions, one download slot and revocation');
} finally {
 await h.close();
}
