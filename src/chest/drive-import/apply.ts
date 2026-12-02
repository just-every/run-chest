import { createHash } from 'node:crypto'
import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { ChestError, id, insist, now, type Row } from '../model'
import { ownerPredicate } from '../store'
import { digest, fromBase64 } from '../blobs'
import { chain, start, who, type Ctx, type Who } from '../files/access'
import { admit, unique } from '../files/items'
import type { Grant, Item, Space } from '../files/model'
import { commit, folderItems, fresh, maybe } from '../files/repo'
import { sharePolicy } from '../files/sharing-policy'
import { newSpaceDefaults } from '../files/space-policy'
import { protect } from '../upload-protection/guard'
import { pathHash } from './plan'
import type { AuthGrant, Entry, ItemStep, Outcome, PersonStep, Step } from './plan'

const receiptKind = 'drive-import-receipt'
const assertCurrent = (p: {sql:string;params:unknown[]}) => ({
 sql: `INSERT INTO chest_assert(ok) SELECT CASE WHEN (${p.sql}) THEN 1 ELSE 0 END`, params:p.params,
})
type Receipt = { fingerprint: string; target: string; outcomes: Outcome[] }
type Operator = { id: string; email: string; display_name: string; status: string; role: string }
const refused = (entry: Entry, reason: string): Outcome => ({ ...entry, status:'not-carried', reason })
const carried = (entry: Entry, target?: string): Outcome => ({ ...entry, status:'carried', ...(target ? {target} : {}) })
const repeat = (r: Receipt): Outcome[] => r.outcomes.map(o => o.status === 'carried' ? { ...o, status:'already-carried' } : o)
const findOperator = (env: Bindings, email: string) =>
 env.DB.prepare('SELECT id,email,display_name,status,role FROM oa_operators WHERE email=?').bind(email).first<Operator>()

function unerased(field: 'items'|'identities', value: string) {
 return {
  sql:`NOT EXISTS(SELECT 1 FROM chest_records r, json_each(r.payload, '$.${field}') j
   WHERE r.kind='erasure-journal' AND j.value=?)`, params:[value],
 }
}
async function holds(env: Bindings, predicate: {sql:string;params:unknown[]}) {
 return !!(await env.DB.prepare('SELECT 1 WHERE ' + predicate.sql).bind(...predicate.params).first())
}

async function createSpace(env: Bindings, s: Session, key: string) {
 const existing = await maybe<Space>(env, 'space', key)
 if (existing) {
  insist(start(existing.payload, await who(env, s)).manager, 'import_space_manager_required', 403)
  return
 }
 const policy = await newSpaceDefaults(env, await who(env, s)), at = now()
 const { storageLimitBytes, ...defaults } = policy.defaults
 const row = fresh<Space>('space', {
  name:'Google Drive move-in', kind:'team', owner:'',
  members:[{ principal:s.operator.email, role:'manager', by:s.operator.email, at }],
  settings:{ ...defaults, editorSharing:false, defaultLinkAudience:'restricted' }, storageLimitBytes, createdBy:s.operator.email, createdAt:at,
 }, key)
 await commit(env, s, [{row}], {
  fences:policy.fences, statements:policy.statements, preconditions:[assertCurrent(ownerPredicate(s))], silent:true,
  audits:[{ action:'drive.import.space', object:key }],
 })
}

async function publishPerson(env: Bindings, s: Session, step: PersonStep): Promise<Outcome[]> {
 const identityGuard = unerased('identities', await digest(new TextEncoder().encode(step.email)))
 if (!await holds(env, identityGuard)) return [refused(step.entry, 'destination_identity_erased')]
 const role = step.email === s.operator.email ? 'owner' : 'member'
 const old = await maybe<Receipt>(env, receiptKind, step.receipt)
 const operator = await findOperator(env, step.email)
 if (old) {
  if (old.payload.fingerprint !== step.fingerprint) return [refused(step.entry, 'source_identity_changed')]
  if (operator?.id !== old.payload.target || operator.status !== step.status || operator.display_name !== step.name || operator.role !== role)
   return [refused(step.entry, 'destination_identity_changed')]
  return repeat(old.payload)
 }
 if (operator && (operator.status !== step.status || operator.display_name !== step.name || operator.role !== role))
  return [refused(step.entry, 'existing_identity_differs')]
 const portable = await maybe(env, 'person', step.email)
 if (!operator && portable) return [refused(step.entry, 'portable_identity_already_exists')]
 const operatorId = operator?.id ?? id()
 const unclaimed = {
  sql:"NOT EXISTS(SELECT 1 FROM chest_records WHERE kind=? AND id LIKE 'drive-person-receipt:%' AND payload->>'$.target'=?)",
  params:[receiptKind, operatorId],
 }
 if (operator && !await holds(env, unclaimed)) return [refused(step.entry, 'destination_identity_already_mapped')]
 // Neither the ordinary invitation path nor its outbox is part of provisioning.
 const outcome = carried(step.entry)
 const row = fresh<Receipt>(receiptKind, { fingerprint:step.fingerprint, target:operatorId, outcomes:[outcome] }, step.receipt)
 const live = operator ? [{
  sql:'EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=? AND role=? AND status=? AND display_name=?)',
  params:[operatorId, step.email, role, step.status, step.name],
 }] : [{
  sql:'NOT EXISTS(SELECT 1 FROM oa_operators WHERE email=?)', params:[step.email],
 }]
 const statements = operator ? [] : [{
  sql:'INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,?,?,?)',
  params:[operatorId, step.email, step.name, role, step.status, Date.now()],
 }]
 const person = portable ? [] : [{row:fresh('person', {
  email:step.email, name:step.name, role, status:step.status, development:false,
 }, step.email)}]
 await commit(env, s, [{row}, ...person], {
  preconditions:[ownerPredicate(s), identityGuard, unclaimed, ...live].map(assertCurrent), statements, silent:true,
  audits:[{action:'drive.import.person', object:step.receipt, detail:{sourceId:step.entry.id, sourceState:step.sourceState}}],
 })
 return [outcome]
}

function itemRefusal(step: ItemStep, reason: string) {
 return [refused(step.entry, reason), ...step.grants.map(g => refused(grantEntry(g), 'item_not_carried')),
  ...(step.head ? [refused(step.head, 'item_not_carried')] : [])]
}
const grantEntry = ({entity,id,file}: AuthGrant): Entry => ({entity,id,file})

async function planGrants(env: Bindings, s: Session, step: ItemStep, ctx: Ctx, w: Who) {
 const grants: Grant[] = [], outcomes: Outcome[] = [], allowed: { id: string; email: string; name:string; role:string }[] = [], fences: Row[] = []
 const policyByPrincipal = new Map<string, { reason?: string; operator?: string }>()
 const identities = step.grants.map(g => ({ receipt:g.person, fingerprint:g.personFingerprint, principal:g.principal, name:g.personName, role:g.principal === s.operator.email ? 'owner' : 'member' }))
 const rows = (await env.DB.prepare(`SELECT o.id,o.email FROM json_each(?) g
  JOIN chest_records r ON r.id=g.value->>'$.receipt' AND r.kind=? AND r.payload->>'$.fingerprint'=g.value->>'$.fingerprint'
  JOIN oa_operators o ON o.id=r.payload->>'$.target' AND o.email=g.value->>'$.principal' AND o.status='active'
   AND o.display_name=g.value->>'$.name' AND o.role=g.value->>'$.role'`)
  .bind(JSON.stringify(identities), receiptKind).all<{id:string;email:string}>()).results
 const expiryPolicy = await maybe<{maxGrantDays:number|null}>(env, 'policy', 'policy:sharing')
 if (expiryPolicy) fences.push(expiryPolicy)
 const maxDays = expiryPolicy?.payload.maxGrantDays
 const active = new Map(rows.map(o => [o.email, o.id]))
 for (const grant of step.grants) {
  let checked = policyByPrincipal.get(grant.principal)
  if (!checked) {
   const operator = active.get(grant.principal)
   checked = { operator }
   if (!operator) checked.reason = 'destination_principal_not_active'
   else if (grant.principal !== s.operator.email) {
    try {
     const policy = await sharePolicy(env, w, ctx, [grant.principal], {})
     fences.push(...policy.fences)
    } catch (e) {
     if (!(e instanceof ChestError) || !e.code.startsWith('sharing_policy_')) throw e
     checked.reason = e.code
    }
   }
   if (operator && !checked.reason) allowed.push({id:operator,email:grant.principal,name:grant.personName,role:grant.principal === s.operator.email ? 'owner' : 'member'})
   policyByPrincipal.set(grant.principal, checked)
  }
  if (grant.expires && maxDays != null && Date.parse(grant.expires) > Date.now() + (maxDays + 1) * 86_400_000) {
   outcomes.push(refused(grantEntry(grant), 'expiry_beyond_maximum'))
   continue
  }
  if (checked.reason) { outcomes.push(refused(grantEntry(grant), checked.reason)); continue }
  if (grant.role !== 'owner') grants.push({
   principal:grant.principal, role:grant.role, by:s.operator.email, at:step.created, ...(grant.expires ? {expires:grant.expires} : {}),
  })
  outcomes.push(carried(grantEntry(grant), step.target))
 }
 const guard = {
  sql:`(SELECT COUNT(*) FROM json_each(?) p JOIN oa_operators o ON o.id=p.value->>'$.id' AND o.email=p.value->>'$.email' AND o.status='active' AND o.display_name=p.value->>'$.name' AND o.role=p.value->>'$.role')=?`,
  params:[JSON.stringify(allowed), allowed.length],
 }
 const policyGuards = expiryPolicy ? [] : [{sql:"NOT EXISTS(SELECT 1 FROM chest_records WHERE id='policy:sharing')",params:[]}]
 return { grants, outcomes, guard, fences, policyGuards }
}

async function publishItem(env: Bindings, s: Session, step: ItemStep, base64: unknown) {
 const space = await maybe<Space>(env, 'space', step.space), w = await who(env, s)
 insist(space && start(space.payload, w).manager, 'import_space_manager_required', 403)
 // Other managers can read even restricted items. Recheck on every resumed publication.
 if (space.payload.kind !== 'team' || space.payload.members.some(g => g.role === 'manager' && g.principal !== s.operator.email))
  return itemRefusal(step, 'destination_custody_changed')
 const itemGuard = unerased('items', step.target)
 if (!await holds(env, itemGuard)) return itemRefusal(step, 'destination_item_erased')
 const old = await maybe<Receipt>(env, receiptKind, step.receipt)
 if (old && old.payload.fingerprint !== step.fingerprint) return itemRefusal(step, 'source_item_changed')
 const parent = step.parent ? await maybe<Item>(env, 'item', step.parent) : null
 const parentReceipt = step.parentReceipt ? await maybe<Receipt>(env, receiptKind, step.parentReceipt) : null
 if (step.parent && (!parent || parent.payload.space !== space.id || parent.payload.type !== 'folder' ||
    parentReceipt?.payload.target !== parent.id || parentReceipt.payload.fingerprint !== step.parentFingerprint))
  return itemRefusal(step, 'destination_parent_unavailable')
 const parents = parent ? (await chain(env, parent.id)).chain : []
 if (parents.reduce((hash,row) => pathHash(hash,row.id), space.id) !== step.parentPath)
  return itemRefusal(step, 'destination_parent_moved')
 const ancestorTrashed = parents.some(p => p.payload.trash)
 if (!step.trashed && ancestorTrashed !== step.sourceTrashed)
  return itemRefusal(step, 'destination_parent_trash_changed')
 if (old) {
  const item = await maybe<Item>(env, 'item', old.payload.target)
  if (!item) return itemRefusal(step, 'destination_item_removed')
  if (item.payload.space !== space.id || item.payload.parent !== step.parent) return itemRefusal(step, 'destination_item_moved')
  const grants = new Map(step.grants.map(g => [g.id,g]))
  return repeat(old.payload).map(outcome => {
   if (outcome.entity !== 'permissions' || outcome.status !== 'already-carried') return outcome
   const grant = grants.get(outcome.id)
   if (grant && (grant.role === 'owner' || item.payload.grants.some(g =>
    g.principal === grant.principal && g.role === grant.role && g.expires === grant.expires))) return outcome
   return refused({entity:outcome.entity,id:outcome.id,file:outcome.file}, 'destination_permission_changed')
  })
 }
 const siblings = await folderItems(env, space.id, step.parent)
 try { if (!step.trashed) unique(siblings, step.name) }
 catch (e) { if (e instanceof ChestError && e.code === 'name_taken') return itemRefusal(step, 'destination_name_taken'); throw e }
 const ctx: Ctx = { space, chain:parents, state:start(space.payload,w), links:[], fences:[] }
 const acl = await planGrants(env, s, step, ctx, w)
 let version
 if (!step.folder) {
  const bytes = fromBase64(base64)
  insist(bytes.length === step.size && await digest(bytes) === step.checksum, 'drive_content_changed', 409)
  if ((step.md5 && createHash('md5').update(bytes).digest('hex') !== step.md5) ||
      (step.sha1 && createHash('sha1').update(bytes).digest('hex') !== step.sha1))
   return itemRefusal(step, 'drive_size_or_checksum_mismatch')
  try {
   await protect(env, s, { space:space.id, parent:step.parent, name:step.name }, bytes, undefined, { silent:true })
   version = await admit(env, bytes, step.name, s.operator.email, 'migration', {size:step.size,checksum:step.checksum}, {at:step.modified})
  } catch (e) {
   if (e instanceof ChestError && ['suspect_upload_held', 'incident_review_required', 'text_file_too_large', 'content_quarantined'].includes(e.code)) return itemRefusal(step, e.code)
   throw e
  }
 }
 const item = fresh<Item>('item', {
  type:step.folder ? 'folder' : 'file', space:space.id, parent:step.parent, name:step.name, createdBy:s.operator.email,
  createdAt:step.created, updatedAt:step.modified, restricted:true, noDownload:step.noDownload, grants:acl.grants,
  trash:step.trashed ? { by:s.operator.email, at:step.source.trashedAt ?? now(), role:'manager' } : null,
  versions:version ? [version] : [], current:version?.id ?? null, driveSource:step.source,
 }, step.target)
 const outcomes = [carried(step.entry, item.id), ...acl.outcomes, ...(step.head ? [carried(step.head, version!.id)] : [])]
 const receipt = fresh<Receipt>(receiptKind, { fingerprint:step.fingerprint, target:item.id, outcomes }, step.receipt)
 // Fence the set of siblings as well as the records already read, including Unicode collisions checked above.
 const membership = {
  sql:`(SELECT COUNT(*) FROM chest_records WHERE kind='item' AND payload->>'$.space'=? AND payload->>'$.parent' IS ? AND payload->>'$.trash' IS NULL)=?
   AND (SELECT COUNT(*) FROM json_each(?) j JOIN chest_records r ON r.id=j.value->>'$.id' AND r.revision=j.value->>'$.revision')=?`,
  params:[space.id, step.parent, siblings.length, JSON.stringify(siblings.map(({id, revision}) => ({id, revision}))), siblings.length],
 }
 try {
  await commit(env, s, [{row:item}, {row:receipt}], {
   fences:[...new Map([space, ...parents, ...(parentReceipt ? [parentReceipt] : []), ...acl.fences].map(r => [r.id,r])).values()],
   preconditions:[ownerPredicate(s), itemGuard, ...acl.policyGuards, acl.guard, membership].map(assertCurrent), silent:true,
   changes:[{ item:item.id, space:space.id, kind:'create' }],
   audits:[{ action:'drive.import.item', object:item.id, detail:{ sourceId:step.entry.id, version:version?.id ?? null } }],
  })
 } catch (e) {
  if (e instanceof ChestError && e.code === 'storage_limit_exceeded') return itemRefusal(step, e.code)
  throw e
 }
 return outcomes
}

export async function publishDriveStep(env: Bindings, s: Session, step: Step, base64?: unknown) {
 if (step.type === 'space') { await createSpace(env, s, step.target); return [] }
 if (step.type === 'person') return publishPerson(env, s, step)
 return publishItem(env, s, step, base64)
}
