import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import { insist } from '../model'
import type { Role } from '../files/model'

const folderMime = 'application/vnd.google-apps.folder'
const shortcutMime = 'application/vnd.google-apps.shortcut'
const conversions: Record<string, string> = {
 'application/vnd.google-apps.document': '.docx',
 'application/vnd.google-apps.spreadsheet': '.xlsx',
 'application/vnd.google-apps.presentation': '.pptx',
}
const encoder = new TextEncoder()
const hash = (value: unknown) => sha256(canonicalJson(value as Parameters<typeof canonicalJson>[0]))
const key = (kind: string, source: unknown) => `drive-${kind}:${hash(source)}`
export const pathHash = (parent:string, target:string) => hash([parent,target])
const sourceId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,180}$/.test(value)
const email = (value: unknown) => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254 ? value.toLowerCase() : ''
const instant = (value: unknown) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
const folder = (f: any) => f.mimeType === folderMime
const active = (user: any) => user.suspended === false && user.archived !== true
const byId = (a: {id:string}, b: {id:string}) => a.id.localeCompare(b.id, 'en')
const receiptKey = (kind: string, id: string) => key(kind + '-receipt', id)
export type Entity = 'people' | 'folders' | 'files' | 'permissions' | 'revisions' | 'comments' | 'replies' | 'links'
export type Entry = { entity: Entity; id: string; file?: string }
export type Gap = Entry & { reason: string }
export type Outcome = Entry & { status: 'carried'|'already-carried'|'not-carried'; target?: string; reason?: string }
export type AuthGrant = Entry & { person: string; personFingerprint: string; personName:string; principal: string; role: Role; expires?: string }
export type PersonStep = {
 type: 'person'; entry: Entry; receipt: string; fingerprint: string;
 email: string; name: string; status: 'active'|'inactive'; sourceState: string;
}
export type DriveSource = {
 id: string; name: string; mimeType: string; description?: string; driveId?: string;
 ownerNames: string[]; explicitlyTrashed?: boolean; trashedAt?: string; headRevisionId?: string;
}
export type ItemStep = {
 type: 'item'; entry: Entry; receipt: string; fingerprint: string; target: string; space: string;
 parent: string|null; parentPath:string; parentReceipt: string|null; parentFingerprint?: string; name: string; folder: boolean; size?: number; checksum?: string; md5?: string; sha1?: string;
 created: string; modified: string; trashed: boolean; sourceTrashed: boolean; noDownload: boolean; source: DriveSource;
 grants: AuthGrant[]; head?: Entry;
}
export type Step = { type: 'space'; target: string } | PersonStep | ItemStep
const entities: Entity[] = ['people', 'folders', 'files', 'permissions', 'revisions', 'comments', 'replies', 'links']
function object(value: any) {
 insist(value && typeof value === 'object' && !Array.isArray(value), 'invalid_drive_export')
 return value
}
function records(value: any, field: string) {
 const response = object(value)
 insist(response.nextPageToken === undefined && response.incompleteSearch !== true, 'drive_export_incomplete')
 const rows = response[field]
 insist(Array.isArray(rows) && rows.every(r => r && sourceId(r.id)), 'invalid_drive_export')
 insist(new Set(rows.map(r => r.id)).size === rows.length, 'duplicate_drive_id')
 return [...rows].sort(byId)
}
function safeName(value: string, extension: string, suffix = '') {
 const stem = value.replace(/[\u0000-\u001f/\\]/g, '_').trim()
 const split = extension || (!suffix ? '' : /\.[\w-]{1,12}$/.exec(stem)?.[0] ?? '')
 const base = split && !extension ? stem.slice(0, -split.length) : stem
 const cropped = base.slice(0, 240 - split.length - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
 return (cropped && cropped !== '.' && cropped !== '..' ? cropped : 'Untitled') + suffix + split
}
function exactCase(value: unknown, expected: string) {
 return typeof value === 'string' && value.toLowerCase() === expected
}

export function planDrive(input: any, owner: { id: string; email: string }) {
 const bundle = object(input)
 const files = records(bundle.files, 'files'), users = records(bundle.users, 'users')
 const roots = records({files: bundle.roots}, 'files')
 insist(roots.length > 0 && roots.every(folder) && files.length + roots.length <= 2500 && users.length <= 500, 'drive_inventory_limit')
 const all = new Map([...roots, ...files].map(f => [f.id, f]))
 insist(all.size === roots.length + files.length, 'duplicate_drive_id')
 const rootIds = new Set(roots.map(f => f.id))
 const space = key('space', [...rootIds].sort())
 const permissions = object(bundle.permissions), revisions = object(bundle.revisions), comments = object(bundle.comments), media = object(bundle.media)
 for (const group of [permissions, revisions, comments, media]) {
  insist(Object.keys(group).every(id => all.has(id)), 'drive_unlisted_file')
 }
 const counts = Object.fromEntries(entities.map(e => [e, 0])) as Record<Entity, number>
 const gaps: Gap[] = [], notes: Gap[] = [], steps: Step[] = [{ type:'space', target:space }]
 const count = (entity: Entity, id: string, file?: string): Entry => {
  counts[entity]++
  return { entity, id, ...(file ? { file } : {}) }
 }
 const gap = (entry: Entry, reason: string) => gaps.push({ ...entry, reason })
 const note = (entry: Entry, reason: string) => notes.push({ ...entry, reason })
 const people = new Map<string, PersonStep>()
 const emails = new Set<string>()
 for (const user of users) {
  const entry = count('people', user.id), address = email(user.primaryEmail), name = user.name?.fullName
  insist(!address || !emails.has(address), 'duplicate_drive_email')
  if (address) emails.add(address)
  if (user.deletionTime) { gap(entry, 'directory_account_deleted'); continue }
  if (!address || typeof name !== 'string' || !name.trim() || name.length > 200 || typeof user.suspended !== 'boolean' ||
   (user.archived !== undefined && typeof user.archived !== 'boolean')) { gap(entry, 'directory_identity_incomplete'); continue }
  if (address === owner.email && !active(user)) { gap(entry, 'installation_owner_must_remain_active'); continue }
  if (user.isAdmin || user.isDelegatedAdmin) note(entry, 'workspace_admin_role_does_not_grant_chest_administration')
  if (user.archived) note(entry, 'archived_account_is_inactive_in_chest')
  const person: PersonStep = {
   type:'person', entry, receipt:receiptKey('person', user.id), fingerprint:hash([address, name, user.suspended, user.archived ?? false]),
   email:address, name, status:active(user) ? 'active' : 'inactive', sourceState:user.archived ? 'archived' : user.suspended ? 'suspended' : 'active',
  }
  people.set(address, person)
  steps.push(person)
 }

 type Planned = {step?: ItemStep; names:Set<string>; depth:number}
 const outcomes = new Map<string, Planned>()
 const top = new Set<string>()
 const itemKey = (id: string) => key('item', id)
 function parentOf(f: any) {
  if (rootIds.has(f.id) || !Array.isArray(f.parents) || f.parents.length !== 1) return
  const parent = all.get(f.parents[0])
  return parent && folder(parent) ? parent : undefined
 }
 function visit(f: any) {
  const isFolder = folder(f), entry = count(isFolder ? 'folders' : 'files', f.id)
  const parent = parentOf(f), above = parent ? outcomes.get(parent.id) : undefined
  const result: Planned = { names:new Set(), depth:above ? above.depth + 1 : 1 }
  const seen = rootIds.has(f.id) ? top : above?.names
  const permissionRows = Object.hasOwn(permissions, f.id) ? records(permissions[f.id], 'permissions') : null
  const revisionRows = Object.hasOwn(revisions, f.id) ? records(revisions[f.id], 'revisions') : []
  const commentRows = Object.hasOwn(comments, f.id) ? records(comments[f.id], 'comments') : []
  if (!permissionRows) note(entry, 'permission_inventory_missing_item_withheld')
  const blob = Object.hasOwn(media, f.id) ? media[f.id] : null, sourceMime = f.mimeType
  const native = typeof sourceMime === 'string' && sourceMime.startsWith('application/vnd.google-apps.')
  const extension = !isFolder && native ? conversions[sourceMime] : ''
  const created = instant(f.createdTime), modified = instant(f.modifiedTime)
  let reason = result.depth > 180 ? 'folder_depth_limit' : !rootIds.has(f.id) && !above?.step ? 'parent_unavailable' : !permissionRows ? 'permissions_unavailable' :
   typeof f.name !== 'string' || typeof sourceMime !== 'string' || !created || !modified || typeof f.trashed !== 'boolean' ? 'file_metadata_incomplete' : ''
  if (!reason && Array.isArray(f.contentRestrictions) && f.contentRestrictions.some((r: any) => r?.readOnly)) reason = 'source_content_lock_unsupported'
  const owners: { displayName?: unknown; emailAddress?: unknown }[] = Array.isArray(f.owners) ? f.owners : []
  if (!reason && !sourceId(f.driveId) && (!owners.length || owners.some(p => !email(p?.emailAddress))))
   reason = 'source_owner_unverified'
  if (!reason && owners.some(p => {
   const address = email(p?.emailAddress)
   return address && address !== owner.email && !people.has(address)
  })) reason = 'external_ownership_requires_consent'
  if (!reason && !isFolder) {
   if (sourceMime === shortcutMime) reason = 'drive_shortcut_target_not_remapped'
   else if (native && !extension) reason = 'native_export_format_unsupported'
   else if (!blob) reason = 'file_bytes_unavailable'
   else if (!Number.isSafeInteger(blob.size) || blob.size < 0) reason = 'invalid_content_inventory'
   else if (!blob.size) reason = 'empty_file_unsupported'
   else if (blob.size > 8_000_000) reason = 'file_exceeds_import_byte_limit'
   else if (!/^[a-f0-9]{64}$/.test(blob.sha256)) reason = 'invalid_content_inventory'
   else if (!native && ((f.sha256Checksum && !exactCase(f.sha256Checksum, blob.sha256)) || (f.md5Checksum && !exactCase(f.md5Checksum, blob.md5)) || (f.sha1Checksum && !exactCase(f.sha1Checksum, blob.sha1)) || (f.size !== undefined && String(blob.size) !== f.size))) reason = 'drive_size_or_checksum_mismatch'
  }
  if (!reason && above?.step && f.trashed === false && parent.trashed) reason = 'parent_is_trashed'
  if (reason) gap(entry, reason)
  const grants: AuthGrant[] = []
  const grantRoles: Record<string, Role> = { reader:'viewer', commenter:'commenter', writer:'contributor' }
  for (const p of permissionRows ?? []) {
   const permission = count('permissions', p.id, f.id), principal = email(p.emailAddress), person = people.get(principal)
   const role = Object.hasOwn(grantRoles, p.role) ? grantRoles[p.role] : undefined
   const expires = instant(p.expirationTime)
   if (reason) gap(permission, 'item_not_carried')
   else if (p.view || (p.inheritedPermissionsDisabled === true || f.inheritedPermissionsDisabled === true) &&
    isFolder && !p.permissionDetails?.some((detail: any) => detail.inherited === false) && p.role !== 'owner' && p.role !== 'organizer')
    gap(permission, 'limited_permission_view_unsupported')
   else if (p.deleted === true) gap(permission, 'permission_principal_deleted')
   else if (p.type === 'anyone' || p.type === 'domain') gap(permission, 'link_audience_requires_new_chest_link')
   else if (p.type !== 'user') gap(permission, 'group_membership_not_in_export')
   else if (p.role === 'owner' && principal === owner.email && person?.status === 'active' && !p.expirationTime)
    grants.push({ ...permission, principal, person:person.receipt, personFingerprint:person.fingerprint, personName:person.name, role:'owner' })
   else if (!role) gap(permission, 'drive_role_has_no_safe_equivalent')
   else if (!person || person.status !== 'active') gap(permission, 'directory_principal_missing_or_inactive')
   else if (p.pendingOwner || p.expirationTime && !expires) gap(permission, 'permission_state_unsupported')
   else if (p.role === 'writer' && f.downloadRestrictions?.effectiveDownloadRestrictionWithContext?.restrictedForWriters) gap(permission, 'writer_download_restriction_unsupported')
   else {
    if (p.role === 'writer') note(permission, 'writer_can_edit_but_cannot_reshare_or_manage')
    grants.push({ ...permission, principal, person:person.receipt, personFingerprint:person.fingerprint, personName:person.name, role, ...(expires ? {expires} : {}) })
   }
   if (p.type === 'anyone' || p.type === 'domain') gap(count('links', p.id, f.id), 'provider_link_requires_replacement')
  }
  if (typeof f.webViewLink === 'string' && f.webViewLink) gap(count('links', 'url:' + f.id, f.id), 'old_google_url_not_redirectable')
  let head: Entry | undefined
  for (const revision of revisionRows) {
   const v = count('revisions', revision.id, f.id)
   if (!reason && !isFolder && revision.id === f.headRevisionId) head = v
   else gap(v, reason ? 'item_not_carried' : 'earlier_revision_not_imported_by_this_door')
  }
  for (const comment of commentRows) {
   gap(count('comments', comment.id, f.id), reason ? 'item_not_carried' : 'use_chest_review_thread_import')
   for (const reply of records({ replies: comment.replies ?? [] }, 'replies')) {
    gap(count('replies', reply.id, f.id), reason ? 'item_not_carried' : 'use_chest_review_thread_import')
   }
  }

  if (!reason) {
   const original = f.name as string
   let name = safeName(original, extension || '')
   for (let i = 1; seen!.has(name.toLowerCase()); i++) name = safeName(original, extension || '', ` (${i + 1})`)
   if (extension) note(entry, 'google_native_file_arrives_as_office_export')
   if (name !== original + (extension || '')) note(entry, 'destination_name_changed')
   const source: DriveSource = {
    id:f.id, name:original, mimeType:sourceMime,
    ownerNames:owners.map(p => p?.displayName).filter((n: unknown) => typeof n === 'string'),
    ...(typeof f.description === 'string' ? { description:f.description } : {}),
    ...(sourceId(f.driveId) ? { driveId:f.driveId } : {}),
    ...(typeof f.explicitlyTrashed === 'boolean' ? { explicitlyTrashed:f.explicitlyTrashed } : {}),
    ...(instant(f.trashedTime) ? { trashedAt:instant(f.trashedTime)! } : {}),
    ...(sourceId(f.headRevisionId) ? { headRevisionId:f.headRevisionId } : {}),
   }
   const trashed = f.trashed && (f.explicitlyTrashed === true || !parent?.trashed)
   if (trashed && !source.trashedAt) note(entry, 'source_trash_time_unavailable_chest_uses_import_time')
   if (owners.some(p => email(p?.emailAddress) !== owner.email)) note(entry, 'source_ownership_retained_as_provenance')
   const step = {
    type:'item' as const, entry, receipt:receiptKey(isFolder ? 'folder' : 'file', f.id), target:itemKey(f.id),
    space, parentPath:above?.step ? pathHash(above.step.parentPath, above.step.target) : space, parent:above?.step?.target ?? null, parentReceipt:above?.step?.receipt ?? null, ...(above?.step ? {parentFingerprint:above.step.fingerprint} : {}), name, folder:isFolder,
    ...(!isFolder ? { size:blob.size as number, checksum:blob.sha256 as string,
     ...(!native && f.md5Checksum ? {md5:blob.md5 as string} : {}), ...(!native && f.sha1Checksum ? {sha1:blob.sha1 as string} : {}) } : {}), created:created!, modified:modified!,
    trashed, sourceTrashed:f.trashed, noDownload:f.copyRequiresWriterPermission === true || f.viewersCanCopyContent === false ||
     f.downloadRestrictions?.effectiveDownloadRestrictionWithContext?.restrictedForReaders === true,
    source, grants, ...(head ? {head} : {}),
   }
   if (encoder.encode(JSON.stringify(step)).length > 70_000) {
    gap(entry, 'drive_item_metadata_limit')
    for (const {entity, id, file} of grants) gap({entity, id, file}, 'item_not_carried')
    if (head) gap(head, 'item_not_carried')
   } else {
    seen!.add(name.toLowerCase())
    result.step = { ...step, fingerprint:hash(step) }
    steps.push(result.step)
   }
  }
  outcomes.set(f.id, result)
 }
 // Process ancestors first even when a listing is ordered from leaves to roots.
 for (const f of all.values()) {
  const pending = new Set<string>(), path = []
  for (let node = f; node && !outcomes.has(node.id) && !pending.has(node.id); node = parentOf(node)) {
   pending.add(node.id)
   path.push(node)
  }
  for (const node of path.reverse()) visit(node)
 }
 const fingerprint = hash(['chest-drive-import-v1', owner.id, bundle, steps])
 return { fingerprint, counts, gaps, notes, space, steps }
}
