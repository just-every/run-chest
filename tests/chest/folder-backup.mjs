import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCompanion } from '../../scripts/sync-companion/cli.mjs';
import { harness } from './harness.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function treeHashes(root, dir = '') {
 const entries = [];
 for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
  if (entry.isDirectory() && entry.name === '.chest-sync') continue;
  const path = dir ? `${dir}/${entry.name}` : entry.name;
  if (entry.isDirectory()) entries.push([path, 'folder'], ...await treeHashes(root, path));
  else entries.push([path, sha(await readFile(join(root, path)))]);
 }
 return entries.sort((a, b) => a[0].localeCompare(b[0]));
}

export async function folderBackupFlow() {
 const h = await harness();
 try {
  assert.equal((await h.raw('/auth/bootstrap', null, { token: h.vars.SETUP_TOKEN, displayName: 'Owner' })).status, 303);
  const owner = await h.signIn(h.vars.OWNER_EMAIL);
  assert.equal((await h.fetch('/setup', { method: 'POST', headers: { cookie: owner, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes' })).status, 303);
  const email = 'backup-member@example.test';
  await h.api('/people', owner, { action: 'invite', email, name: 'Backup member' });
  const member = await h.signIn(email, true);
  const { personal } = await h.api('/files', member);
  const device = (cookie, name) => h.api('/devices', cookie, { name, platform: 'linux' });
  const source = await device(member, 'Source laptop'), target = await device(member, 'Replacement laptop'), other = await device(owner, 'Other account');
  const root = join(h.directory, 'Documents'), destination = join(h.directory, 'restored');
  await mkdir(join(root, 'projects', 'empty'), { recursive: true });
  await mkdir(join(root, 'projects', '.chest-sync'));
  await writeFile(join(root, 'projects', '.chest-sync', 'state.json'), JSON.stringify({ root: join(root, 'projects') }));
  await mkdir(join(root, 'obsolete'));
  const first = 'original text', second = 'edited text', deleted = 'recover me';
  const workingFile = join(root, 'projects', 'plan.txt');
  await writeFile(workingFile, first);
  await writeFile(join(root, 'obsolete', 'old.txt'), deleted);
  await writeFile(join(root, 'deleted.txt'), deleted);
  await writeFile(join(root, 'empty.txt'), '');

  const workerFetch = (url, init) => {
   const endpoint = new URL(url);
   if (endpoint.pathname.endsWith('/tree')) endpoint.searchParams.set('limit', '2');
   return h.fetch(endpoint.pathname + endpoint.search, init);
  };
  let failAfterUpload = false;
  const fetch = async (url, init) => {
   const { pathname } = new URL(url);
   assert.ok((init.method ?? 'GET') !== 'GET' || !pathname.endsWith('/content'), 'upload-only backup must never hydrate local data');
   const response = await workerFetch(url, init);
   if (failAfterUpload && init.method === 'PUT' && response.ok) {
    failAfterUpload = false;
    throw Error('synthetic interrupted response');
   }
   return response;
  };
  const backup = (token = source.token) => runCompanion({ origin: h.origin, token, root, backup: true, fetch });
  const restore = (token, folder, root = destination, transform = response => response) => runCompanion({
   origin: h.origin, token, root, restore: folder,
   fetch: async (url, init) => transform(await workerFetch(url, init), new URL(url).pathname),
  });
  const devicesPage = async cookie => {
   const response = await h.raw('/app/devices', cookie);
   assert.equal(response.status, 200);
   return response.text();
  };
  const saved = await backup(), folder = saved.folder;
  assert.equal(saved.files, 4);
  const myFiles = await h.api(`/spaces/${personal}`, member);
  const container = myFiles.children.find(item => item.name === 'Source laptop');
  assert.equal((await h.api(`/items/${container.id}`, member)).children.find(item => item.name === 'Documents').id, folder);
  const page = await devicesPage(member);
  assert.ok(page.includes(`/app/items/${folder}`) && page.includes(`Last successful backup <time datetime="${saved.lastSuccess}"`));
  assert.ok(!page.includes(root), 'local source paths stay on the device');
  assert.ok(!(await devicesPage(owner)).includes(folder), 'another account cannot see the backup or its status');
  assert.equal((await h.raw(`/app/items/${folder}`, member)).status, 200);
  await assert.rejects(restore(other.token, folder), { code: 'not_found', status: 404 });
  await assert.rejects(backup(target.token), { code: 'backup_state_scope_mismatch', status: 409 });
  assert.ok(!(await h.api(`/spaces/${personal}`, member)).children.some(item => item.name === 'Replacement laptop'));
  await assert.rejects(backup(other.token), { code: 'backup_state_scope_mismatch', status: 409 });
  assert.ok(!(await devicesPage(owner)).includes('No successful backup yet'));
  const foreignWrite = await h.fetch(`/api/chest/sync/items?backup=${encodeURIComponent(folder)}&parent=${encodeURIComponent(folder)}&name=intruder.txt`, {
   method: 'POST', headers: { authorization: `Bearer ${target.token}` }, body: 'second device must only restore',
  });
  assert.equal(foreignWrite.status, 404);

  const children = (await h.api(`/items/${folder}`, member)).children;
  const trashedFile = children.find(item => item.name === 'deleted.txt').id;
  const trashedFolder = children.find(item => item.name === 'obsolete').id;
  const projects = children.find(item => item.name === 'projects').id;
  const projectItems = (await h.api(`/items/${projects}`, member)).children;
  assert.ok(!projectItems.some(item => item.name === '.chest-sync'), 'nested companion state stays local');
  const plan = projectItems.find(item => item.name === 'plan.txt').id;
  await writeFile(workingFile, second);
  await rm(join(root, 'deleted.txt'));
  await rm(join(root, 'obsolete'), { recursive: true });
  const extra = await h.api('/items', member, { parent: folder, name: 'Browser-only.txt', base64: Buffer.from('independent work').toString('base64') });
  await assert.rejects(backup(), { code: 'backup_path_occupied' });
  assert.equal((await h.api(`/items/${plan}`, member)).versions[0].checksum, sha(first));
  assert.ok(!(await h.api('/trash', member)).some(item => item.id === trashedFile));
  assert.ok((await devicesPage(member)).includes(`datetime="${saved.lastSuccess}"`));
  await h.api(`/items/${extra.id}/trash`, member, {});
  failAfterUpload = true;
  await assert.rejects(backup(), { code: 'network_interrupted' });
  assert.ok((await devicesPage(member)).includes(`datetime="${saved.lastSuccess}"`), 'an interrupted run keeps the last success');
  const next = await backup();
  assert.equal(next.folder, folder);
  assert.ok(next.lastSuccess > saved.lastSuccess);
  assert.deepEqual((await h.api(`/items/${plan}`, member)).versions.map(v => v.checksum), [sha(second), sha(first)]);
  const trash = await h.api('/trash', member);
  assert.ok(trash.some(item => item.id === trashedFile) && trash.some(item => item.id === trashedFolder));

  await h.stop();
  await h.start();
  assert.ok((await devicesPage(member)).includes(`datetime="${next.lastSuccess}"`));
  assert.equal((await restore(target.token, folder)).files, 2);
  assert.deepEqual(await treeHashes(destination), await treeHashes(root), 'the second device restores every relative path and exact original SHA-256');
  assert.equal((await restore(target.token, folder)).files, 2, 'retry reuses verified files');
  const occupied = join(h.directory, 'occupied');
  await mkdir(occupied);
  await writeFile(join(occupied, 'unrelated.txt'), 'keep me');
  await assert.rejects(restore(target.token, folder, occupied), { code: 'restore_destination_occupied' });
  assert.deepEqual(await treeHashes(occupied), [['unrelated.txt', sha('keep me')]]);
  await writeFile(join(destination, 'projects', 'plan.txt'), 'independent local work');
  await assert.rejects(restore(target.token, folder), { code: 'restore_destination_occupied' });
  assert.equal(await readFile(join(destination, 'projects', 'plan.txt'), 'utf8'), 'independent local work');
  await h.api(`/items/${trashedFile}/restore`, member, {});
  const restored = await h.api(`/items/${trashedFile}`, member);
  assert.equal(restored.versions[0].checksum, sha(deleted));
  await assert.rejects(backup(), { code: 'backup_item_changed' });
  assert.equal((await h.api(`/items/${trashedFile}`, member)).versions[0].checksum, sha(deleted));
  await h.api(`/items/${trashedFile}/trash`, member, {});
  const damaged = join(h.directory, 'damaged');
  await assert.rejects(restore(target.token, folder, damaged, async (response, path) => {
   if (!path.endsWith(`/${plan}/content`)) return response;
   await response.body.cancel();
   return new Response('x'.repeat(second.length));
  }), { code: 'remote_checksum_mismatch' });
  assert.deepEqual(await readdir(join(damaged, '.chest-sync', 'transfers')), []);
  assert.equal((await restore(target.token, folder, damaged)).files, 2);
  assert.deepEqual(await treeHashes(damaged), await treeHashes(root));
  // A new local deletion cannot erase a browser edit made since the prior backup.
  const browserEdit = 'independent browser work';
  await h.api(`/items/${plan}/versions`, member, { base64: Buffer.from(browserEdit).toString('base64') });
  await rm(workingFile);
  await assert.rejects(backup(), { code: 'backup_item_changed' });
  assert.equal((await h.api(`/items/${plan}`, member)).versions[0].checksum, sha(browserEdit));
  assert.ok((await devicesPage(member)).includes(`datetime="${next.lastSuccess}"`));
  await h.api(`/devices/${target.device.id}/revoke`, member, {});
  await assert.rejects(restore(target.token, folder), { code: 'authentication_required', status: 401 });
  console.log('SYNC-006 passed: versions, reversible Trash, last success, device scope and byte-verified restore');
 } finally { await h.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await folderBackupFlow();
