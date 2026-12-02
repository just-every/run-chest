import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import '../public/chest-zip.js';

const zip = globalThis.ChestZip;
const drive = 'application/vnd.google-apps.';
const nativeExtensions = new Map([[drive + 'document', '.docx'], [drive + 'spreadsheet', '.xlsx'], [drive + 'presentation', '.pptx']]);
const listKinds = { files: 'drive#fileList', users: 'admin#directory#users', permissions: 'drive#permissionList',
 revisions: 'drive#revisionList', comments: 'drive#commentList', replies: 'drive#replyList' };
const roles = new Map([['reader', 'viewer'], ['commenter', 'commenter']]);
const kinds = ['people', 'folders', 'files', 'shortcuts', 'trash', 'permissions', 'revisions', 'comments', 'replies', 'links', 'archiveEntries'];
const maxBytes = 4 * 1024 ** 3;
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');

function required(test, reason) {
 if (!test) throw new Error(reason);
}

class DriveRequestError extends Error {
 constructor(status, code) {
  super(/^[a-z][a-z0-9_]{0,100}$/i.test(code ?? '') ? code : `http_${status}`);
  this.status = status;
 }
}

async function api(request, method, path, data, binary = false) {
 const response = await request('/api/chest' + path, {
  method,
  ...(data === undefined ? {} : {
   headers: { 'content-type': binary ? 'application/octet-stream' : 'application/json' },
   body: binary ? data : JSON.stringify(data)
  })
 });
 if (!response.ok) throw new DriveRequestError(response.status, (await response.json().catch(() => null))?.error);
 return response.json();
}

async function readArchive(file) {
 const entries = new Map();
 const list = await zip.entries(file);
 for (const entry of list) {
  required(!entries.has(entry.name), 'duplicate_zip_path');
  required(Number.isSafeInteger(entry.size) && entry.size >= 0, 'invalid_zip_size');
  entries.set(entry.name, entry);
 }
 const used = new Set();
 async function json(path, mandatory = false) {
  const entry = entries.get(path);
  if (!entry && !mandatory) return;
  required(entry && !entry.folder && entry.size <= 32 * 1024 ** 2, 'missing_or_large_json_entry');
  used.add(path);
  const { stream, check } = await zip.open(file, entry);
  const bytes = Buffer.alloc(entry.size);
  let offset = 0;
  for await (const chunk of stream) {
   required(offset + chunk.length <= bytes.length, 'incorrect_zip_size');
   bytes.set(chunk, offset);
   offset += chunk.length;
  }
  required(offset === bytes.length, 'incorrect_zip_size');
  check();
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
 }
 function content(id) {
  const path = `content/${id}`, entry = entries.get(path);
  if (entry) used.add(path);
  return entry && !entry.folder ? entry : undefined;
 }
 return { json, content, unused: () => list.filter(e => !e.folder && !used.has(e.name)) };
}

function records(resource, key, optional = false) {
 if (resource === undefined && optional) return [];
 required(resource && typeof resource === 'object' && !Array.isArray(resource) && !resource.nextPageToken && !resource.incompleteSearch, 'incomplete_google_response');
 required(resource.kind === undefined || resource.kind === listKinds[key], 'invalid_google_response');
 const rows = resource[key] === undefined && resource.kind === listKinds[key] ? [] : resource[key];
 required(Array.isArray(rows), 'invalid_google_response');
 const seen = new Set();
 for (const row of rows) {
  required(validId(row?.id) && !seen.has(row.id), 'invalid_or_duplicate_google_id');
  seen.add(row.id);
 }
 return rows;
}

function permissionsFor(file, listed) {
 const inline = file.permissions === undefined ? [] : records({ permissions: file.permissions }, 'permissions');
 if (listed === undefined) return inline;
 const permissions = records(listed, 'permissions');
 const byId = new Map(permissions.map(p => [p.id, p]));
 for (const p of inline) {
  const full = byId.get(p.id);
  required(full, 'conflicting_permission_inventory');
  for (const field of ['type', 'role', 'emailAddress', 'view', 'expirationTime', 'pendingOwner', 'deleted']) {
   required(full[field] === undefined || p[field] === undefined || full[field] === p[field], 'conflicting_permission_inventory');
  }
  byId.set(p.id, { ...p, ...full });
 }
 return [...byId.values()];
}

function filename(file, part, used) {
 const original = file.name;
 if (typeof original !== 'string') return null;
 const extension = nativeExtensions.get(file.mimeType) ?? '';
 const appendExtension = extension && !original.toLowerCase().endsWith(extension);
 const clean = original.trim().replace(/[\x00-\x1f/\\]/g, '_');
 const base = clean && clean !== '.' && clean !== '..' ? clean : 'Untitled';
 const bounded = (value, max) => {
  const cut = value.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
 };
 const ext = appendExtension ? extension : /\.[^./]{1,12}$/.exec(base)?.[0] ?? '';
 const stem = !appendExtension && ext ? base.slice(0, -ext.length) : base;
 let output = bounded(stem, 240 - ext.length) + ext;
 let n = 0;
 while (used.has(part + '/' + output.toLowerCase())) {
  const suffix = ` [${hash(file.id).slice(0, 10)}${n ? '-' + n : ''}]`;
  output = bounded(stem, 240 - suffix.length - ext.length) + suffix + ext;
  n++;
 }
 used.add(part + '/' + output.toLowerCase());
 return output;
}

async function checksum(file, entry, source) {
 const { stream, check } = await zip.open(file, entry);
 const digest = createHash('sha256');
 const checks = ['md5', 'sha1'].filter(algorithm => source[algorithm + 'Checksum'] !== undefined)
  .map(algorithm => [createHash(algorithm), source[algorithm + 'Checksum']]);
 let size = 0;
 for await (const bytes of stream) {
  size += bytes.length;
  required(size <= entry.size, 'incorrect_zip_size');
  digest.update(bytes);
  for (const [check] of checks) check.update(bytes);
 }
 check();
 const value = digest.digest('hex');
 required(size === entry.size, 'incorrect_zip_size');
 required(source.sha256Checksum === undefined || source.sha256Checksum === value, 'drive_checksum_mismatch');
 required(checks.every(([check, expected]) => check.digest('hex') === expected), 'drive_checksum_mismatch');
 required(nativeExtensions.has(source.mimeType) || source.size === undefined || Number(source.size) === size, 'drive_size_mismatch');
 return value;
}

async function uploadContent(request, file, entry, upload) {
 const { stream, check } = await zip.open(file, entry);
 const sent = new Set(upload.parts);
 let partNumber = 1, filled = 0, total = 0;
 let part = Buffer.alloc(Math.min(entry.size, upload.partSize));
 for await (const chunk of stream) {
  let offset = 0;
  while (offset < chunk.length) {
   const take = Math.min(part.length - filled, chunk.length - offset);
   required(take > 0, 'incorrect_zip_size');
   part.set(chunk.subarray(offset, offset + take), filled);
   offset += take;
   filled += take;
   total += take;
   if (filled === part.length) {
    if (!sent.has(partNumber)) await api(request, 'PUT', `/uploads/${upload.id}/parts/${partNumber}`, part, true);
    partNumber++;
    filled = 0;
    part = Buffer.alloc(Math.min(entry.size - total, upload.partSize));
   }
  }
 }
 check();
 required(total === entry.size && filled === 0, 'incorrect_zip_size');
 const { result } = await api(request, 'POST', `/uploads/${upload.id}/complete`, {});
 return { status: 'added', id: result.item, version: result.version };
}

function permissionGap(p, node, file) {
 const downloads = file.downloadRestrictions;
 if (downloads?.itemDownloadRestriction?.restrictedForWriters || downloads?.effectiveDownloadRestrictionWithContext?.restrictedForWriters) {
  return 'writer_download_restriction_cannot_be_matched';
 }
 if (p.view !== undefined) return 'view_scoped_permission_requires_review';
 if (p.deleted) return 'deleted_principal';
 if (node.trashed) return 'trashed_item_access_withheld';
 if (p.type !== 'user') return `unsupported_${['group', 'domain', 'anyone'].includes(p.type) ? p.type : 'unknown'}_permission`;
 if (p.expirationTime) return 'expiring_permission_requires_review';
 if (p.pendingOwner || p.role === 'owner' || ['organizer', 'fileOrganizer'].includes(p.role)) return 'ownership_or_manager_role_requires_review';
 if (p.role === 'writer') return 'writer_rights_cannot_be_matched';
 if (!roles.has(p.role) || typeof p.emailAddress !== 'string') return 'unmapped_role_or_principal';
 return null;
}

export async function moveDrive({ file, root, space, request, apply, progress = () => {} }) {
 required(validId(root) && validId(space), 'invalid_root_or_space');
 const start = performance.now();
 const target = `/drive-move-in/${space}`;
 const { owner } = await api(request, 'GET', target);
 const bytes = createHash('sha256');
 for await (const chunk of file.stream()) bytes.update(chunk);
 const fingerprint = hash(JSON.stringify([root, space, bytes.digest('hex')]));
 required(apply === undefined || apply === fingerprint, 'approved_plan_changed');
 const archive = await readArchive(file);
 const entries = records(await archive.json('files.json', true), 'files').sort((a, b) => a.id.localeCompare(b.id, 'en'));
 const directory = await archive.json('users.json');
 const users = records(directory, 'users', true);
 const metadata = new Map();
 for (const f of entries) {
  const listedPermissions = await archive.json(`permissions/${f.id}.json`);
  const hasPermissions = listedPermissions !== undefined || Array.isArray(f.permissions);
  const permissions = permissionsFor(f, listedPermissions);
  const revisions = await archive.json(`revisions/${f.id}.json`);
  const comments = await archive.json(`comments/${f.id}.json`);
  metadata.set(f.id, {
   hasPermissions, permissions, hasRevisions: revisions !== undefined, revisions: records(revisions, 'revisions', true),
   hasComments: comments !== undefined, comments: records(comments, 'comments', true).map(c => ({ ...c, replies: c.replies === undefined ? [] : records({ replies: c.replies }, 'replies') }))
  });
 }
 const receipt = { fingerprint, mode: apply ? 'apply' : 'preview', entities: {}, outcomes: [], changes: [], issues: [], elapsedMs: 0 };
 for (const kind of kinds) receipt.entities[kind] = { in: 0, carried: 0, reportedNotCarried: 0, ready: 0, added: 0 };
 function record(kind, id, outcome, details = {}) {
  const row = receipt.entities[kind];
  row.in++;
  if (outcome === 'ready') row.ready++;
  else if (outcome === 'not_carried') row.reportedNotCarried++;
  else {
   row.carried++;
   if (outcome === 'added') row.added++;
  }
  receipt.outcomes.push({ kind, id, outcome, ...details });
 }
 const missed = (kind, id, reason, item) => record(kind, id, 'not_carried', { reason, ...(item ? { item } : {}) });
 const post = (action, body) => api(request, 'POST', target + '/' + action, body);
 async function perform(kind, id, action, item, details = {}) {
  if (!apply) {
   record(kind, id, 'ready', { ...details, ...(item ? { item } : {}) });
   return true;
  }
  try {
   const result = await action();
   if (result.change) receipt.changes.push({ kind, id, reason: result.change });
   record(kind, id, result.status, { ...details, ...(item ? { item } : {}), ...(result.id ? { destination: result.id } : {}), ...(result.version ? { version: result.version } : {}) });
   return true;
  } catch (error) {
   if (!(error instanceof DriveRequestError) || error.status === 401) throw error;
   missed(kind, id, error.message, item);
   return false;
  }
 }

 const tree = new Map();
 const byId = new Map(entries.map(f => [f.id, f]));
 function trace(file, trail = new Set()) {
  if (tree.has(file.id)) return tree.get(file.id);
  if (trail.has(file.id) || trail.size >= 199) return { gap: 'invalid_drive_tree' };
  const parent = file.parents?.length === 1 && file.parents[0];
  if (file.id === root || !validId(parent)) return { gap: 'missing_or_ambiguous_parent' };
  const inheritsTrash = file.trashed === true && file.explicitlyTrashed === false;
  if (parent === root) {
   if (inheritsTrash) return { gap: 'trashed_ancestor_missing' };
   const result = { parent, depth: 0, trashed: file.trashed === true, explicitlyTrashed: file.explicitlyTrashed ?? file.trashed === true };
   tree.set(file.id, result);
   return result;
  }
  const previous = byId.get(parent);
  if (previous?.mimeType !== drive + 'folder') return { gap: 'parent_folder_not_in_export' };
  const above = trace(previous, new Set([...trail, file.id]));
  if (inheritsTrash && !above.gap && !above.trashed) return { gap: 'trashed_ancestor_missing' };
  const result = above.gap ? { gap: above.gap } : {
   parent, depth: above.depth + 1, trashed: above.trashed || file.trashed === true,
   explicitlyTrashed: file.explicitlyTrashed ?? (file.trashed === true && !above.trashed)
  };
  tree.set(file.id, result);
  return result;
 }

 progress('Inventorying people and files');
 const primaryEmail = user => typeof user.primaryEmail === 'string' ? user.primaryEmail.toLowerCase() : '';
 const emailCounts = new Map(), unavailableEmails = new Set();
 for (const u of users) {
  const email = primaryEmail(u);
  emailCounts.set(email, (emailCounts.get(email) ?? 0) + 1);
 }
 if (directory === undefined) receipt.issues.push({ kind: 'people', reason: 'directory_users_not_in_export' });
 for (const user of users) {
  const email = primaryEmail(user);
  if (!email || emailCounts.get(email) !== 1 || user.deletionTime) {
   missed('people', user.id, user.deletionTime ? 'deleted_workspace_user' : 'missing_or_duplicate_primary_email');
   unavailableEmails.add(email);
   continue;
  }
  if (!await perform('people', user.id, () => post('person', user), undefined,
   { principal: email, active: !user.suspended && !user.archived }) || user.suspended || user.archived) unavailableEmails.add(email);
  if (user.aliases?.length || user.nonEditableAliases?.length) receipt.issues.push({ kind: 'people', id: user.id, reason: 'workspace_aliases_not_activated' });
 }

 const inOrder = entries.map(f => ({ f, node: trace(f) })).sort((a, b) => (a.node.depth ?? Infinity) - (b.node.depth ?? Infinity));
 const names = new Set(), imported = new Set(), permissionJobs = [], trashJobs = [], inheritedTrash = [];
 for (const { f, node } of inOrder) {
  const kind = f.mimeType === drive + 'folder' ? 'folders' : f.mimeType === drive + 'shortcut' ? 'shortcuts' : 'files';
  const itemMetadata = metadata.get(f.id);
  const entry = kind !== 'folders' ? archive.content(f.id) : undefined;
  const destinationName = filename(f, node.parent, names);
  let gap = node.gap;
  if (kind === 'shortcuts') gap = 'shortcut_target_requires_relink';
  else if (typeof f.mimeType === 'string' && f.mimeType.startsWith(drive) && kind === 'files' && !nativeExtensions.has(f.mimeType)) gap = 'unsupported_google_native_type';
  else if (!gap && node.parent !== root && !imported.has(node.parent)) gap = 'parent_not_carried';
  else if (!gap && !destinationName) gap = 'missing_name';
  else if (!gap && kind === 'files' && !entry) gap = 'content_missing';
  else if (!gap && kind === 'files' && !entry.size) gap = 'empty_file_unsupported';
  else if (!gap && kind === 'files' && entry.size > maxBytes) gap = 'file_too_large';

  if (!gap && (typeof f.mimeType !== 'string' || typeof f.createdTime !== 'string' ||
   typeof f.modifiedTime !== 'string' || !Number.isFinite(Date.parse(f.createdTime)) || !Number.isFinite(Date.parse(f.modifiedTime)))) {
   gap = 'missing_or_invalid_source_metadata';
  }
  let digest;
  if (!gap && kind === 'files') {
   try { digest = await checksum(file, entry, f); }
   catch (error) { gap = ['drive_checksum_mismatch', 'drive_size_mismatch', 'incorrect_zip_size'].includes(error.message) ? error.message : 'invalid_zip_content'; }
  }
  if (!gap) {
   const source = {
    id: f.id, name: f.name, description: f.description, mimeType: f.mimeType,
    owners: (f.owners ?? []).map(o => o.displayName).filter(n => typeof n === 'string'),
    createdTime: f.createdTime, modifiedTime: f.modifiedTime, trashed: node.trashed, explicitlyTrashed: node.explicitlyTrashed,
    trashedTime: f.trashedTime, noDownload: f.copyRequiresWriterPermission === true ||
     f.downloadRestrictions?.itemDownloadRestriction?.restrictedForReaders === true ||
     f.downloadRestrictions?.effectiveDownloadRestrictionWithContext?.restrictedForReaders === true
   };
   source.fingerprint = hash(JSON.stringify([source, destinationName, node.parent, digest]));
   if (destinationName !== f.name) receipt.changes.push({ kind, id: f.id, reason: nativeExtensions.has(f.mimeType) ? 'office_export_or_name_adjustment' : 'destination_name_adjusted' });
   const complete = await perform(kind, f.id, async () => {
    const result = await post('item', { root, id: f.id, parent: node.parent, source, name: destinationName, ...(digest ? { size: entry.size, checksum: digest } : {}) });
    if (result.grants?.length) {
     const expected = itemMetadata.permissions.filter(p => !permissionGap(p, node, f) &&
      !unavailableEmails.has(p.emailAddress.toLowerCase()));
     for (const grant of result.grants) {
      if (!expected.some(p => p.emailAddress.toLowerCase() === grant.principal && roles.get(p.role) === grant.role)) {
       receipt.issues.push({ kind: 'permissions', item: f.id, principal: grant.principal, reason: 'destination_grant_requires_review' });
      }
     }
    }
    return result.status === 'upload' ? uploadContent(request, file, entry, result.upload) : result;
   }, undefined, { name: destinationName, parent: node.parent, ...(digest ? { size: entry.size, checksum: digest } : {}) });
   if (complete) imported.add(f.id);
  } else missed(kind, f.id, gap);
  if (node.trashed || f.trashed === true) {
   if (!imported.has(f.id)) missed('trash', f.id, 'item_not_carried');
   else if (node.explicitlyTrashed) trashJobs.push(f.id);
   else inheritedTrash.push(f.id);
  }
  for (const [field, reason] of [
   ['properties', 'custom_properties_not_imported'], ['labelInfo', 'drive_labels_not_imported'], ['originalFilename', 'original_upload_filename_not_imported']
  ]) if (f[field] !== undefined) receipt.issues.push({ kind, id: f.id, reason });
  if (f.webViewLink) missed('links', f.id, 'google_url_requires_cutover');
  if (f.webContentLink) missed('links', f.id, 'google_download_url_requires_cutover');

  if (!itemMetadata.hasPermissions && kind !== 'shortcuts') {
   receipt.issues.push({ kind: 'permissions', id: f.id, reason: 'permission_inventory_missing_item_remains_private' });
  }
  if (kind === 'files' && !itemMetadata.hasRevisions) receipt.issues.push({ kind: 'revisions', id: f.id, reason: 'revision_inventory_missing' });
  if (kind === 'files' && !itemMetadata.hasComments) receipt.issues.push({ kind: 'comments', id: f.id, reason: 'comment_inventory_missing' });
  for (const p of itemMetadata.permissions) {
   const email = typeof p.emailAddress === 'string' ? p.emailAddress.toLowerCase() : '';
   const reason = !imported.has(f.id) ? 'item_not_carried' :
    unavailableEmails.has(email) ? 'workspace_principal_unavailable' : permissionGap(p, node, f);
   permissionJobs.push({ fileId: f.id, permission: p, email, reason });
  }
  for (const r of itemMetadata.revisions) {
   if (r.id === f.headRevisionId && imported.has(f.id)) {
    const carried = receipt.outcomes.find(o => o.id === f.id && o.kind === kind);
    record('revisions', r.id, carried.outcome, { item: f.id, ...(carried.version ? { destination: carried.version } : {}) });
   } else missed('revisions', r.id, 'historical_revision_not_imported', f.id);
  }
  for (const c of itemMetadata.comments) {
   missed('comments', c.id, c.deleted ? 'deleted_comment' : 'drive_comment_not_imported', f.id);
   for (const reply of c.replies) missed('replies', reply.id, reply.deleted ? 'deleted_reply' : 'drive_reply_not_imported', f.id);
  }
 }

 progress('Reconciling trash and permissions');
 for (const id of trashJobs.reverse()) {
  if (!await perform('trash', id, () => post('trash', { root, id }))) imported.delete(id);
 }
 for (const id of inheritedTrash) {
  const gap = !imported.has(tree.get(id).parent);
  if (gap) { missed('trash', id, 'trashed_parent_not_carried'); imported.delete(id); }
  else record('trash', id, apply ? 'inherited' : 'ready');
 }
 for (const { fileId, permission: p, email, reason } of permissionJobs) {
  if (reason === 'ownership_or_manager_role_requires_review' && p.role === 'owner' && email === owner && !p.pendingOwner && !p.expirationTime) {
   receipt.changes.push({ kind: 'permissions', id: p.id, item: fileId, reason: 'source_owner_is_destination_manager' });
   record('permissions', p.id, apply ? 'already_present' : 'ready', { item: fileId });
  } else if (reason) missed('permissions', p.id, reason, fileId);
  else await perform('permissions', p.id, () => post('permission', { root, id: fileId, permission: p.id, email, role: roles.get(p.role) }), fileId,
   { principal: email, role: roles.get(p.role) });
 }
 for (const entry of archive.unused()) {
  // Unrecognized paths may contain customer data. Keep the ZIP entry position as its receipt identifier.
  missed('archiveEntries', String(entry.local), 'unrecognized_archive_entry');
 }
 receipt.elapsedMs = Math.round(performance.now() - start);
 return receipt;
}

async function main() {
 const { values } = parseArgs({ options: {
  export: { type: 'string' }, root: { type: 'string' }, space: { type: 'string' }, origin: { type: 'string' },
  'session-file': { type: 'string' }, apply: { type: 'string' }
 } });
 required(values.export && values.root && values.space && values.origin && values['session-file'], 'missing_required_arguments');
 const origin = new URL(values.origin);
 required(origin.href === origin.origin + '/' && !origin.username && !origin.password &&
  (origin.protocol === 'https:' || origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)), 'invalid_chest_origin');
 const session = values['session-file'];
 required(((await stat(session)).mode & 0o077) === 0, 'session_file_must_be_private');
 const cookie = (await readFile(session, 'utf8')).trim();
 required(cookie.length && !/[\r\n]/.test(cookie), 'invalid_session_file');
 const request = (path, init) => fetch(new URL(path, origin), {
  ...init, redirect: 'error', headers: { ...init.headers, cookie, origin: origin.origin },
  signal: AbortSignal.timeout(90_000)
 });
 const receipt = await moveDrive({
  file: await openAsBlob(values.export), root: values.root, space: values.space, request, apply: values.apply,
  progress: line => process.stderr.write(line + '\n')
 });
 process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
 if (values.apply && (Object.values(receipt.entities).some(e => e.reportedNotCarried) || receipt.issues.length)) process.exitCode = 2;
}

if (process.argv[1] === import.meta.filename) {
 try { await main(); }
 catch (error) {
  const message = /^[a-z0-9_]{1,100}$/.test(error.message) ? error.message : 'drive_move_in_failed';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
 }
}
