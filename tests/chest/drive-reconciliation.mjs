import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { moveDrive } from '../../scripts/move-in-drive.mjs';
import { zip } from './fixtures.mjs';
import { harness } from './harness.mjs';

const root = 'my-drive';
const when = '2024-01-01T12:00:00Z';
const folderType = 'application/vnd.google-apps.folder';
const row = (id, extra = {}) => ({
 id, name: id, parents: [root], mimeType: 'text/plain', createdTime: when, modifiedTime: when, ...extra
});
const user = (id, email = id + '@example.test') => ({
 id, primaryEmail: email, name: { fullName: id }, suspended: false
});
function snapshot(files, users = [], extra = []) {
 return new Blob([zip([
  ['files.json', JSON.stringify({ kind: 'drive#fileList', files })],
  ['users.json', JSON.stringify({ kind: 'admin#directory#users', users })],
  ...extra
 ])]);
}
let h, owner;
before(async () => {
 h = await harness();
 assert.equal((await h.raw('/auth/bootstrap', null, { token: h.vars.SETUP_TOKEN, displayName: 'Owner' })).status, 303);
 owner = await h.signIn(h.vars.OWNER_EMAIL);
 assert.equal((await h.fetch('/setup', { method: 'POST', headers: { cookie: owner, origin: h.origin,
  'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' })).status, 303);
});
after(async () => { await h?.close(); });
const newSpace = async name => (await h.api('/spaces', owner, { name })).id;
const request = (path, init) => h.fetch(path, { ...init, headers: { ...init.headers, cookie: owner, origin: h.origin } });
async function apply(space, file) {
 const input = { root, space, file, request };
 const plan = await moveDrive(input);
 return moveDrive({ ...input, apply: plan.fingerprint });
}
const entries = (receipt, kind) => receipt.outcomes.filter(o => o.kind === kind);

test('an upload stays in its approved space when a manager moves the parent during transfer', async () => {
 const space = await newSpace('Approved space'), other = await newSpace('Other space');
 const target = '/drive-move-in/' + space + '/item';
 const item = (id, parent, mimeType) => ({ root, id, parent, name: id, source: {
  id, name: id, mimeType, fingerprint: '1'.repeat(64), owners: [], createdTime: when, modifiedTime: when,
  trashed: false, explicitlyTrashed: false, noDownload: false
 } });
 const folder = await h.api(target, owner, item('folder', root, folderType));
 const bytes = Buffer.from('pending');
 const { upload } = await h.api(target, owner, { ...item('pending', 'folder', 'text/plain'),
  size: bytes.length, checksum: createHash('sha256').update(bytes).digest('hex') });
 assert.equal((await request('/api/chest/uploads/' + upload.id + '/parts/1', { method: 'PUT', body: bytes })).status, 200);
 await h.api('/items/' + folder.id + '/move', owner, { space: other });
 const complete = await h.raw('/api/chest/uploads/' + upload.id + '/complete', owner, {});
 const newChild = await h.raw('/api/chest' + target, owner, item('child', 'folder', folderType));
 assert.deepEqual([complete.status, newChild.status], [409, 409]);
 assert.deepEqual((await h.api('/items/' + folder.id, owner)).children, []);
});

test('view-scoped permissions do not become whole-item grants', async () => {
 const space = await newSpace('Scoped views');
 const users = [user('catalogue'), user('publication')];
 const permissions = users.map((u, i) => ({ id: u.id, role: 'reader', type: 'user',
  emailAddress: u.primaryEmail, view: i ? 'published' : 'metadata' }));
 const receipt = await apply(space, snapshot([row('folder', { mimeType: folderType, permissions })], users));
 assert.deepEqual(entries(receipt, 'permissions').map(r => [r.id, r.outcome]), users.map(u => [u.id, 'not_carried']));
 const folder = await h.api('/items/' + entries(receipt, 'folders')[0].destination, owner);
 assert.deepEqual(folder.grants, []);
});

test('ambiguous and deleted directory identities stay out of the active roster', async () => {
 const space = await newSpace('Directory');
 const users = [user('first', 'duplicate@example.test'), user('second', 'duplicate@example.test'),
  { ...user('departed'), deletionTime: when }];
 const receipt = await apply(space, snapshot([], users));
 assert.deepEqual(entries(receipt, 'people').map(r => [r.id, r.outcome]), users.map(u => [u.id, 'not_carried']));
 const roster = (await h.api('/library', owner)).people.map(p => p.payload.email);
 assert.ok(users.every(u => !roster.includes(u.primaryEmail)));
});

test('malformed or conflicting inventories fail before any directory changes', async () => {
 const space = await newSpace('Inventory');
 const f = row('f', { mimeType: folderType, permissions: [{ id: 'p', type: 'user', role: 'reader' }] });
 const candidate = user('inventory-only');
 for (const list of [{ kind: 'drive#commentList', comments: [] }, { kind: 'drive#permissionList', permissions: [] }]) {
  const file = snapshot([f], [candidate], [['permissions/f.json', JSON.stringify(list)]]);
  await assert.rejects(moveDrive({ file, space, root, request }), /permission|google_response/);
 }
 assert.ok(!(await h.api('/library', owner)).people.some(p => p.payload.email === candidate.primaryEmail));
});

test('binary originals honor Drive SHA-1 and exported documents use their converted byte size', async () => {
 const space = await newSpace('File integrity');
 const doc = zip([['[Content_Types].xml', '<Types/>'], ['word/document.xml', '<document/>']]);
 const receipt = await apply(space, snapshot([
  row('binary', { sha1Checksum: createHash('sha1').update('original').digest('hex') }),
  row('doc', { mimeType: 'application/vnd.google-apps.document', size: '12345' })
 ], [], [['content/binary', 'modified'], ['content/doc', doc]]));
 const items = entries(receipt, 'files');
 assert.deepEqual(items.map(r => [r.id, r.outcome]), [['binary', 'not_carried'], ['doc', 'added']]);
 const response = await h.raw('/api/chest/items/' + items[1].destination + '/bytes/' + items[1].version + '?download=true', owner);
 assert.equal(response.status, 200);
 assert.deepEqual(Buffer.from(await response.arrayBuffer()), doc);
});

test('inherited trash must trace to a trashed ancestor', async () => {
 const space = await newSpace('Unresolved trash');
 const receipt = await apply(space, snapshot([row('folder', { mimeType: folderType }),
  row('hidden', { parents: ['folder'], trashed: true, explicitlyTrashed: false })], [], [['content/hidden', 'archived']]));
 assert.equal(entries(receipt, 'trash')[0].outcome, 'not_carried');
 const folder = await h.api('/items/' + entries(receipt, 'folders')[0].destination, owner);
 assert.deepEqual(folder.children, []);
});

test('replay reports a native trash change and a new current version with identical bytes', async () => {
 const space = await newSpace('Native changes');
 const file = snapshot([row('a'), row('b')], [], [['content/a', 'same'], ['content/b', 'same']]);
 const first = entries(await apply(space, file), 'files');
 await h.api('/items/' + first[0].destination + '/trash', owner, {});
 await h.api('/items/' + first[1].destination + '/versions', owner, { base64: Buffer.from('same').toString('base64') });
 const repeated = entries(await apply(space, file), 'files');
 assert.deepEqual(repeated.map(r => r.outcome), ['not_carried', 'not_carried']);
 assert.equal((await h.api('/items/' + first[1].destination, owner)).versions.length, 2);
});

test('an existing native grant reconciled on first apply stays revoked on replay', async () => {
 const space = await newSpace('Native grant');
 const u = user('reviewer');
 const seed = snapshot([row('folder', { mimeType: folderType })], [u]);
 const folder = entries(await apply(space, seed), 'folders')[0].destination;
 const grant = { principal: u.primaryEmail, role: 'viewer' };
 await h.api('/items/' + folder + '/shares', owner, grant);
 const post = () => h.raw('/api/chest/drive-move-in/' + space + '/permission', owner,
  { root, id: 'folder', permission: 'google-reader', email: u.primaryEmail, role: 'viewer' });
 assert.equal((await post()).status, 200);
 await h.api('/items/' + folder + '/unshare', owner, { principal: grant.principal });
 assert.equal((await post()).status, 409);
 assert.deepEqual((await h.api('/items/' + folder, owner)).grants, []);
});

test('the agent can preview, apply and replay the Takeout ZIP layout used by the browser importer', async () => {
 const space = await newSpace('Takeout');
 const file = new Blob([zip([['Takeout/archive_browser.html', '<p>Index</p>'],
  ['Takeout/Drive/Clients/Renewal.txt', 'Annual renewal']])]);
 const plan = await moveDrive({ file, space, root, request });
 assert.equal(plan.entities.files.ready, 1);
 assert.deepEqual((await h.api('/spaces/' + space, owner)).children, []);
 const receipt = await moveDrive({ file, space, root, request, apply: plan.fingerprint });
 const [item] = entries(receipt, 'files');
 assert.equal(item.outcome, 'added');
 const response = await h.raw('/api/chest/items/' + item.destination + '/bytes/' + item.version + '?download=true', owner);
 assert.equal(await response.text(), 'Annual renewal');
 assert.equal(entries(await apply(space, file), 'files')[0].outcome, 'already_present');
});

test('an import across the space warning threshold sends no mail', async () => {
 const space = await newSpace('Quiet import');
 await h.api('/spaces/' + space + '/quota', owner, { storageLimitBytes: 10 });
 const before = h.mails.length;
 const receipt = await apply(space, snapshot([row('budget')], [], [['content/budget', '123456789']]));
 assert.equal(entries(receipt, 'files')[0].outcome, 'added');
 assert.equal(h.mails.length - before, 0);
});

test('the receipt flags a destination grant missing from a refreshed source inventory', async () => {
 const space = await newSpace('Changed permissions');
 const u = user('past-reader'), permissions = [{ id: 'p', role: 'reader', type: 'user', emailAddress: u.primaryEmail }];
 const first = await apply(space, snapshot([row('folder', { mimeType: folderType, permissions })], [u]));
 assert.equal(entries(first, 'permissions')[0].outcome, 'added');
 const next = await apply(space, snapshot([row('folder', { mimeType: folderType, permissions: [] })], [u]));
 assert.ok(next.issues.some(i => i.item === 'folder' && i.principal === u.primaryEmail));
});

test('preview identifies the name, byte digest, destination parent and named access the owner would approve', async () => {
 const space = await newSpace('Plan');
 const u = user('planned'), p = { id: 'p', type: 'user', role: 'commenter', emailAddress: u.primaryEmail };
 const file = snapshot([row('file', { name: 'Plan.txt', permissions: [p] })], [u], [['content/file', 'plan']]);
 const plan = await moveDrive({ file, space, root, request });
 const [f] = entries(plan, 'files'), [g] = entries(plan, 'permissions'), [person] = entries(plan, 'people');
 assert.deepEqual([f.name, f.parent, f.size, f.checksum], ['Plan.txt', root, 4, createHash('sha256').update('plan').digest('hex')]);
 assert.deepEqual([g.principal, g.role, person.principal], [u.primaryEmail, 'commenter', u.primaryEmail]);
});

test('a lost reply after the first multipart write resumes against the same upload', async () => {
 const space = await newSpace('Resume');
 const bytes = Buffer.alloc(8 * 1024 ** 2 + 11, 37);
 const file = snapshot([row('large')], [], [['content/large', bytes]]);
 const plan = await moveDrive({ file, space, root, request });
 const parts = [];
 let disconnect = true;
 async function interrupted(path, init) {
  const response = await request(path, init);
  if (init.method === 'PUT') {
   assert.equal(response.status, 200);
   parts.push(path);
   if (disconnect) {
    disconnect = false;
    await response.arrayBuffer();
    throw new Error('connection lost after write');
   }
  }
  return response;
 }
 const input = { file, space, root, apply: plan.fingerprint, request: interrupted };
 await assert.rejects(moveDrive(input), /connection lost after write/);
 assert.deepEqual((await h.api('/spaces/' + space, owner)).children, []);
 const [item] = entries(await moveDrive(input), 'files');
 assert.equal(item.outcome, 'added');
 assert.equal(parts.length, 2);
 assert.equal(parts[1], parts[0].replace(/\/parts\/1$/, '/parts/2'));
 const downloaded = await h.raw('/api/chest/items/' + item.destination + '/bytes/' + item.version + '?download=true', owner);
 assert.equal(downloaded.status, 200);
 assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
});
