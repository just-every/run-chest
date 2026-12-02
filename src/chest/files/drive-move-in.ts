import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { owner } from '../access'
import { digest } from '../blobs'
import { insist, type Row } from '../model'
import { saveResource } from '../organisation/scim-resources'
import { ownerPredicate, sessionPredicate, snapshot } from '../store'
import { who } from './access'
import { createItem, place } from './items'
import { name, type DriveSource, type Item, type Space } from './model'
import { fresh, maybe, withCommitAttachment } from './repo'
import { share } from './shares'
import { trash } from './trash'
import { begin } from './uploads'

const sourceId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value)
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const date = (value: unknown): value is string => typeof value === 'string' &&
 /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))
const keyFor = async (...parts: string[]) => 'drive-' + await digest(new TextEncoder().encode(JSON.stringify(parts)))
const emailAddress = (value: unknown): value is string => typeof value === 'string' &&
 value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) && !value.endsWith('@dev.localhost')

function sourceOf(input: any): DriveSource {
 insist(input && sourceId(input.id) && sha(input.fingerprint) &&
  typeof input.name === 'string' && input.name.length <= 4096 &&
  (input.description === undefined || typeof input.description === 'string' && input.description.length <= 64000) &&
  typeof input.mimeType === 'string' && input.mimeType.length <= 255 &&
  Array.isArray(input.owners) && input.owners.length <= 20 && input.owners.every((o: unknown) => typeof o === 'string' && o.length <= 200) &&
  date(input.createdTime) && date(input.modifiedTime) && typeof input.trashed === 'boolean' &&
  typeof input.explicitlyTrashed === 'boolean' && (!input.explicitlyTrashed || input.trashed) &&
  (input.trashedTime === undefined || date(input.trashedTime)) && typeof input.noDownload === 'boolean', 'invalid_drive_metadata')
 const { id, fingerprint, name, description, mimeType, owners, createdTime, modifiedTime, trashed, explicitlyTrashed, trashedTime, noDownload } = input
 return { id, fingerprint, name, description, mimeType, owners, createdTime, modifiedTime, trashed, explicitlyTrashed, trashedTime, noDownload }
}

async function person(env: Bindings, s: Session, input: any) {
 const email = typeof input.primaryEmail === 'string' ? input.primaryEmail.toLowerCase() : ''
 const displayName = input.name?.fullName
 insist(sourceId(input.id) && emailAddress(email) && typeof displayName === 'string' && displayName.trim() &&
  displayName.length <= 200 && !/[\x00-\x1f\x7f]/.test(displayName) &&
  typeof input.suspended === 'boolean' && (input.archived === undefined || typeof input.archived === 'boolean'), 'invalid_workspace_user')
 insist(!input.deletionTime, 'deleted_workspace_user', 409)
 const active = !input.suspended && !input.archived
 // The owner is bootstrapped separately. An export cannot rename, deactivate or replace an existing account.
 const external = 'google-workspace:' + input.id
 const mapped = await env.DB.prepare('SELECT record_id FROM chest_scim_resources WHERE resource_type=? AND external_id=? AND deleted=0')
  .bind('User', external).first<{ record_id: string }>()
 insist(!mapped || mapped.record_id === email, 'workspace_identity_conflict', 409)
 const existing = await env.DB.prepare(
  "SELECT o.display_name,o.status,r.external_id FROM oa_operators o LEFT JOIN chest_scim_resources r ON o.id=r.operator_id AND r.external_id LIKE 'google-workspace:%' WHERE o.email=?"
 ).bind(email).first<{ display_name: string; status: string; external_id: string | null }>()
 if (existing) {
  if (email === s.operator.email && active && existing.status === 'active' && existing.display_name !== displayName.trim()) {
   return { id: input.id, status: 'already_present', change: 'existing_owner_display_name_preserved' }
  }
  insist((!existing.external_id || existing.external_id === external) && existing.display_name === displayName.trim() && existing.status === (active ? 'active' : 'inactive'),
   'workspace_identity_conflict', 409)
  return { id: input.id, status: 'already_present' }
 }
 await saveResource(env, { predicate: sessionPredicate(s), actor: s.operator.email }, 'User',
  { userName: email, displayName, active, externalId: external })
 return { id: input.id, status: 'added' }
}

const result = (item: Row<Item>, status: string) => ({ id: item.id, status, version: item.payload.current })
export async function driveMoveIn(env: Bindings, s: Session, method: string, parts: string[], input: any) {
 owner(s)
 const [, spaceId, action] = parts
 insist(spaceId && parts.length <= 3, 'not_found', 404)
 const space = await maybe<Space>(env, 'space', spaceId)
 insist(space?.payload.kind === 'team' && space.payload.members.length === 1 &&
  space.payload.members[0].principal === s.operator.email && space.payload.members[0].role === 'manager',
  'drive_destination_must_be_private', 409)
 if (method === 'GET' && !action) return { space: space.id, owner: s.operator.email }
 insist(method === 'POST', 'not_found', 404)
 // Bind writes to the same private destination and live owner checked above.
 const auth = ownerPredicate(s), destination = snapshot(space)
 const scopedSession = { ...s, predicate: { sql: `(${auth.sql}) AND (${destination.sql})`, params: [...auth.params, ...destination.params] } }
 if (action === 'person') return person(env, scopedSession, input)

 insist(sourceId(input.root) && sourceId(input.id) && input.id !== input.root, 'invalid_drive_id')
 const key = await keyFor(spaceId, input.root, input.id)
 const existing = await maybe<Item>(env, 'item', key)
 const w = await who(env, s)
 if (action === 'item') {
  const source = sourceOf(input.source)
  insist(source.id === input.id && sourceId(input.parent) && input.parent !== input.id, 'invalid_drive_parent')
  const parent = input.parent === input.root ? null : await keyFor(spaceId, input.root, input.parent)
  const filename = name(input.name)
  const folder = source.mimeType === 'application/vnd.google-apps.folder'
  insist(folder || typeof input.size === 'number' && sha(input.checksum), 'drive_bytes_required')
  if (existing) {
   insist(existing.payload.driveSource?.fingerprint === source.fingerprint, 'drive_source_changed', 409)
   const current = existing.payload.versions.find(v => v.id === existing.payload.current)
   insist(existing.payload.space === spaceId && existing.payload.parent === parent && existing.payload.name === filename &&
    (!existing.payload.trash || source.explicitlyTrashed) && existing.payload.restricted && existing.payload.noDownload === source.noDownload &&
    (folder ? existing.payload.type === 'folder' : current?.id === existing.payload.versions[0]?.id && current?.checksum === input.checksum),
    'drive_target_changed', 409)
   return { ...result(existing, 'already_present'), grants: existing.payload.grants.map(({ principal, role }) => ({ principal, role })) }
  }
  const marker = await keyFor(key, 'item')
  insist(!await maybe(env, 'drive-move-receipt', marker), 'drive_item_removed_in_chest', 409)
  const location = { space: spaceId, parent, name: filename }
  if (folder) return result(await createItem(env, scopedSession, w, { ...location, type: 'folder' }, 'upload', undefined,
   { drive: { key, marker, source } }), 'added')
  return { status: 'upload', upload: await begin(env, scopedSession, w, {
   ...location, size: input.size, checksum: input.checksum, lastModified: Date.parse(source.modifiedTime)
  }, { key, marker, source }) }
 }

 insist(existing?.payload.driveSource && existing.payload.space === spaceId, 'drive_item_missing', 404)
 // A move, edit or revocation between inspection and commit invalidates this operation.
 const itemState = snapshot(existing)
 const predicate = scopedSession.predicate
 const itemSession = { ...scopedSession, predicate: { sql: `(${predicate.sql}) AND (${itemState.sql})`, params: [...predicate.params, ...itemState.params] } }
 const source = existing.payload.driveSource
 if (action === 'trash') {
  insist(source.explicitlyTrashed, 'drive_item_not_trashed', 409)
  const marker = await keyFor(key, 'trash')
  const previous = await maybe(env, 'drive-move-receipt', marker)
  if (previous) {
   insist(existing.payload.trash, 'drive_target_changed', 409)
   return { status: 'already_present' }
  }
  insist(!existing.payload.trash, 'drive_target_changed', 409)
  const scoped = withCommitAttachment(itemSession, {
   ops: () => [{ row: fresh('drive-move-receipt', { item: key }, marker) }]
  })
  await trash(env, scoped, w, key, source.trashedTime ? new Date(source.trashedTime).toISOString() : undefined)
  return { status: 'added' }
 }
 if (action === 'permission') {
  insist(!source.trashed && !existing.payload.trash && sourceId(input.permission) &&
   emailAddress(input.email) && ['viewer', 'commenter'].includes(input.role), 'invalid_drive_permission')
  const target = await place(env, w, spaceId, existing.payload.parent)
  insist(target.space.revision === space.revision, 'drive_target_changed', 409)
  const email = input.email.toLowerCase()
  const marker = await keyFor(key, 'permission', input.permission)
  const grantFingerprint = await keyFor(email, input.role)
  const previous = await maybe<{ item: string; fingerprint: string }>(env, 'drive-move-receipt', marker)
  if (previous) {
   insist(previous.payload.fingerprint === grantFingerprint, 'drive_source_changed', 409)
   insist(existing.payload.grants.some(g => g.principal === email && g.role === input.role && !g.expires), 'drive_grant_conflict', 409)
   // Run current sharing policy even when this permission was already applied.
  }
  const scoped = withCommitAttachment(itemSession, {
   fences: [target.space],
   ops: () => [{ row: fresh('drive-move-receipt', { item: key, fingerprint: grantFingerprint }, marker) }]
  })
  const shared = await share(env, scoped, w, key, { principal: email, role: input.role }, { recorded: !!previous })
  return { status: shared.revision === existing.revision ? 'already_present' : 'added' }
 }
 insist(false, 'not_found', 404)
}
