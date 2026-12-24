import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { owner } from '../access'
import { digest, SMALL } from '../blobs'
import { requireImports } from '../imports'
import { ChestError, insist, type Person, type Row } from '../model'
import { decode, list } from '../store'
import type { Ctx, Who } from './access'
import { createItem, folderOf, place, siblings } from './items'
import { name, personalId, role, shareRoles } from './model'
import { preparePublicLink } from './public-links'
import { commit, fresh, maybe, type Audit, type Op, type Statement } from './repo'
import { prepareImportedGrant } from './shares'
import { DROPBOX_FILE_BYTES, prepareDropboxFile, verifyDropboxOriginals } from './uploads'

const encoder = new TextEncoder(), format = 'chest-dropbox-1'
const fingerprintOf = (value: unknown) => digest(encoder.encode(JSON.stringify(value)))
function entries(value: unknown, max: number, field: string, minimum = 0): any[] {
 insist(Array.isArray(value) && value.length >= minimum && value.length <= max, `invalid_dropbox_${field}`)
 return value
}
function fields(value: unknown, kind: string, allowed: string[]) {
 insist(value && typeof value === 'object' && !Array.isArray(value), `invalid_dropbox_${kind}`)
 insist(Object.keys(value).every(key => allowed.includes(key)), `unsupported_dropbox_${kind}_field`)
}
function opaque(value: unknown) {
 insist(typeof value === 'string' && /^[\w:-]{1,160}$/.test(value), 'invalid_dropbox_id')
 return value
}
function path(value: unknown) {
 insist(typeof value === 'string' && value.length <= 1500, 'invalid_dropbox_path')
 const parts = value.split('/')
 insist(parts.length <= 20 && parts.every(part => name(part) === part), 'invalid_dropbox_path')
 return value
}
function instant(value: unknown) {
 insist(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value) && Number.isFinite(Date.parse(value)), 'invalid_dropbox_timestamp')
 const canonical = new Date(value).toISOString()
 insist(canonical === (value.length === 20 ? value.replace('Z', '.000Z') : value), 'invalid_dropbox_timestamp')
 return canonical
}
function email(value: unknown) {
 insist(typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'invalid_dropbox_email')
 return value.toLowerCase()
}
function distinct(values: string[], field: string) {
 insist(new Set(values).size === values.length, `duplicate_dropbox_${field}`)
}
function bundle(input: any) {
 insist(input?.format === format && encoder.encode(JSON.stringify(input)).length <= 256_000, 'invalid_dropbox_manifest')
 fields(input, 'manifest', ['format', 'files'])
 const files = entries(input.files, 100, 'files', 1).map(file => {
  fields(file, 'file', ['id', 'path', 'revisions', 'grants', 'links'])
  const id = opaque(file?.id), destination = path(file?.path)
  const revisions = entries(file?.revisions, 20, 'revisions', 1).map(revision => {
   fields(revision, 'revision', ['id', 'entry', 'modifiedAt', 'size', 'sha256'])
   insist(Number.isSafeInteger(revision?.size) && revision.size > 0 && revision.size <= SMALL, 'invalid_dropbox_revision_size')
   insist(typeof revision.sha256 === 'string' && /^[0-9a-f]{64}$/.test(revision.sha256), 'invalid_checksum')
   const entry = path(revision.entry)
   insist(entry !== 'chest-dropbox.json', 'invalid_dropbox_revision_entry')
   return { id: opaque(revision.id), entry, modifiedAt: instant(revision.modifiedAt), size: revision.size as number, sha256: revision.sha256 as string }
  })
  distinct(revisions.map(r => r.id), 'revision')
  insist(revisions.reduce((sum, r) => sum + r.size, 0) <= DROPBOX_FILE_BYTES, 'dropbox_file_history_too_large', 413)
  const grants = entries(file.grants ?? [], 20, 'grants').map(grant => {
   fields(grant, 'grant', ['recipient', 'role', 'expires'])
   return { recipient: email(grant.recipient), role: role(grant.role, shareRoles), expires: grant.expires == null ? null : instant(grant.expires) }
  })
  distinct(grants.map(g => g.recipient), 'grant')
  const links = entries(file.links ?? [], 10, 'links').map(link => {
   fields(link, 'link', ['id', 'recipient', 'expires', 'download'])
   insist(link?.download === undefined || typeof link.download === 'boolean', 'invalid_dropbox_link_download')
   return {
    id: opaque(link?.id), recipient: link.recipient == null ? null : email(link.recipient),
    expires: link.expires == null ? null : instant(link.expires), download: link.download !== false,
   }
  })
  distinct(links.map(l => l.id), 'link')
  return { id, path: destination, revisions, grants, links }
 })
 distinct(files.map(f => f.id), 'file')
 const paths = files.map(f => f.path.toLowerCase()), filePaths = new Set(paths)
 distinct(paths, 'path')
 const folderPaths = new Map<string, string>()
 for (const f of files) {
  const pieces = f.path.split('/')
  pieces.pop()
  while (pieces.length) {
   const folder = pieces.join('/'), canonical = folder.toLowerCase()
   insist(!filePaths.has(canonical), 'dropbox_file_folder_collision')
   insist(!folderPaths.has(canonical) || folderPaths.get(canonical) === folder, 'dropbox_folder_case_collision')
   folderPaths.set(canonical, folder)
   pieces.pop()
  }
 }
 const sources = [...new Set(files.flatMap(f => [...f.grants.map(g => g.recipient), ...f.links.flatMap(l => l.recipient ? [l.recipient] : [])]))].sort()
 insist(sources.length <= 100, 'too_many_dropbox_identities')
 return { files, sources }
}

async function review(env: Bindings, s: Session, w: Who, input: any) {
 owner(s)
 insist(!w.agent && !w.guest, 'owner_session_required', 403)
 const { files, sources } = bundle(input.manifest)
 const active = await env.DB.prepare("SELECT email FROM oa_operators WHERE status='active'").all<{ email: string }>()
 const addresses = new Set(active.results.map(p => p.email))
 const people = (await list<Person>(env, 'person')).filter(p => addresses.has(p.id) && p.id !== w.email && !p.payload.development && p.payload.status !== 'inactive')
 const byEmail = new Map(people.map(p => [p.id, p]))
 const choices = new Map<string, string | null>()
 for (const entry of entries(input.mappings ?? [], sources.length, 'mappings')) {
  fields(entry, 'mapping', ['source', 'target'])
  const source = email(entry?.source), target = entry.target === null ? null : email(entry.target)
  insist(sources.includes(source) && !choices.has(source), 'invalid_dropbox_mapping')
  insist(target === null || byEmail.has(target), 'dropbox_recipient_inactive', 409)
  choices.set(source, target)
 }
 const mappings = sources.map(source => ({ source, target: choices.has(source) ? choices.get(source)! : byEmail.has(source) ? source : null }))
 const mapped = new Map(mappings.map(m => [m.source, m.target]))
 for (const f of files) distinct(f.grants.flatMap(g => mapped.get(g.recipient) ?? []), 'mapped_grant')
 return { files, people, byEmail, mappings, mapped, fingerprint: await fingerprintOf([w.email, files, mappings]) }
}

export async function previewDropbox(env: Bindings, s: Session, w: Who, input: any) {
 const plan = await review(env, s, w, input)
 return {
  files: plan.files, fingerprint: plan.fingerprint, mappings: plan.mappings,
  people: plan.people.map(p => ({ email: p.id, name: p.payload.name })).sort((a, b) => a.email.localeCompare(b.email)),
 }
}

type Outcome = { kind: 'grant' | 'link'; index: number; status: 'applied' | 'closed'; reason?: string; expires?: string | null }
type Receipt = { fingerprint: string; item: string; access: Outcome[] }

function availableName(p: Ctx, value: string): Statement {
 return { sql: `INSERT INTO chest_assert(ok) SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM chest_records WHERE kind='item' AND json_extract(payload,'$.space')=? AND json_extract(payload,'$.parent') IS ?
  AND json_extract(payload,'$.trash') IS NULL AND lower(json_extract(payload,'$.name'))=lower(?)
 ) THEN 1 ELSE 0 END`, params: [p.space.id, folderOf(p), value] }
}

async function destination(env: Bindings, s: Session, w: Who, folders: string[]) {
 const space = personalId(w.email)
 let p = await place(env, w, space, null)
 insist(p.space.payload.kind === 'personal' && p.space.payload.owner === w.email, 'dropbox_wrong_destination', 403)
 for (const value of folders) {
  const parent = folderOf(p)
  const find = async () => (await siblings(env, space, parent)).find(row => row.payload.name.toLowerCase() === value.toLowerCase())
  let folder = await find()
  if (!folder) {
   try {
    folder = await createItem(env, s, w, { space, parent, name: value, type: 'folder' }, 'migration', undefined, { restricted: true, preconditions: [availableName(p, value)] })
   } catch (e) {
    folder = await find()
    if (!folder) throw e
   }
  }
  insist(folder.payload.type === 'folder' && folder.payload.name === value, 'name_taken', 409)
  p = await place(env, w, space, folder.id)
  insist(p.space.id === space && folderOf(p) === folder.id && p.chain.at(-1)?.payload.parent === parent
   && p.chain.at(-1)?.payload.name === value, 'dropbox_destination_or_policy_changed', 409)
 }
 insist(p.chain.map(row => row.payload.name).join('/') === folders.join('/'), 'dropbox_destination_or_policy_changed', 409)
 return p
}

// A policy row or a group membership can be added while the files are being checked.
// Fence both the rows read and the absence of rows for the applicable scopes.
async function sharingSnapshot(env: Bindings, w: Who, space: string) {
 const keys = JSON.stringify([
  'link-policy:organisation', `link-policy:space:${space}`, ...w.groups.map(g => `link-policy:group:${g.id}`),
  'policy:sharing', 'guest-policy:organization', 'content-security:policy',
 ])
 const scope = 'id IN (SELECT value FROM json_each(?))'
 const records = (await env.DB.prepare(`SELECT * FROM chest_records WHERE ${scope}`).bind(keys).all()).results.map(decode)
 const preconditions: Statement[] = [
  { sql: `INSERT INTO chest_assert(ok) SELECT CASE WHEN (SELECT COUNT(*) FROM chest_records WHERE ${scope})=? THEN 1 ELSE 0 END`, params: [keys, records.length] },
  { sql: `INSERT INTO chest_assert(ok) SELECT CASE WHEN (SELECT COUNT(*) FROM chest_records WHERE kind='group'
   AND EXISTS (SELECT 1 FROM json_each(payload,'$.members') WHERE value=?))=? THEN 1 ELSE 0 END`, params: [w.email, w.groups.length] },
 ]
 return { records, preconditions }
}

export async function applyDropbox(env: Bindings, s: Session, w: Who, input: any) {
 const plan = await review(env, s, w, input)
 insist(input.fingerprint === plan.fingerprint, 'dropbox_preview_changed', 409)
 const file = plan.files.find(f => f.id === input.file)
 insist(file, 'dropbox_file_not_in_preview')
 const key = 'dropbox-movein:' + await fingerprintOf([w.email, file.id])
 const target = (source: string | null) => source ? plan.mapped.get(source) ?? null : null
 const fingerprint = await fingerprintOf([file, file.grants.map(g => target(g.recipient)), file.links.map(l => target(l.recipient))])
 const replay = (receipt: Row<Receipt>) => {
  insist(fingerprint === receipt.payload.fingerprint, 'dropbox_source_already_imported', 409)
  return { ...receipt.payload, alreadyImported: true, urls: [] }
 }
 const prior = await maybe<Receipt>(env, 'dropbox-movein', key)
 if (prior) return replay(prior)
 await requireImports(env)

 try {
  const pieces = file.path.split('/'), filename = pieces.pop()!
  const originals = await verifyDropboxOriginals(w, filename, file.revisions, input.originals)
  const p = await destination(env, s, w, pieces)
  const policy = await sharingSnapshot(env, w, p.space.id)
  const { item, ctx } = await prepareDropboxFile(env, s, w, p, filename, file.id, originals)
  const access: Outcome[] = [], urls: { index: number; url: string }[] = [], ops: Op[] = []
  const audits: Audit[] = [], fences = new Map<string, Row>()
  const fence = (row: Row) => {
   const previous = fences.get(row.id)
   insist(!previous || previous.revision === row.revision, 'dropbox_destination_or_policy_changed', 409)
   fences.set(row.id, row)
  }
  for (const row of [...p.fences, ...policy.records]) fence(row)
  const recipients = new Set<string>()
  async function applyAccess(kind: Outcome['kind'], index: number, source: string | null, prepare: (recipient: string) => Promise<string | null>) {
   const recipient = target(source)
   if (!recipient) { access.push({ kind, index, status: 'closed', reason: 'unmapped_recipient' }); return }
   try {
    const expires = await prepare(recipient)
    const person = plan.byEmail.get(recipient)!
    fence(person)
    recipients.add(recipient)
    access.push({ kind, index, status: 'applied', expires })
   } catch (e) {
    if (!(e instanceof ChestError) || ![400, 403].includes(e.status)) throw e
    access.push({ kind, index, status: 'closed', reason: e.code })
   }
  }
  for (const [index, grant] of file.grants.entries()) await applyAccess('grant', index, grant.recipient, async recipient => {
   const prepared = await prepareImportedGrant(env, s, w, ctx, recipient, grant.role, grant.expires)
   item.payload.grants.push(prepared.grant)
   ops.push(...prepared.ops)
   audits.push(prepared.audit)
   for (const row of prepared.fences) fence(row)
   return grant.expires
  })
  for (const [index, link] of file.links.entries()) await applyAccess('link', index, link.recipient, async recipient => {
   const prepared = await preparePublicLink(env, s, w, ctx, {
    audience: 'guests', guests: [recipient], role: 'viewer', download: link.download, confirmExternal: true,
   }, link.expires)
   ops.push({ row: prepared.row })
   audits.push(prepared.audit)
   for (const row of prepared.fences) if (row.id !== item.id) fence(row)
   urls.push({ index, url: prepared.url })
   return prepared.row.payload.expires
  })
  const receipt = { fingerprint, item: item.id, access }
  await commit(env, s, [{ row: item }, { row: fresh('dropbox-movein', receipt, key) }, ...ops], {
   fences: [...fences.values()],
   preconditions: [availableName(p, filename), ...policy.preconditions, ...[...recipients].map(recipient => ({
    sql: "INSERT INTO chest_assert(ok) SELECT CASE WHEN EXISTS (SELECT 1 FROM oa_operators WHERE email=? AND status='active') THEN 1 ELSE 0 END",
    params: [recipient],
   }))],
   changes: [{ item: item.id, space: p.space.id, kind: 'create' }],
   audits: [{ action: 'file.migrate', object: item.id, detail: { provider: 'Dropbox', revisions: file.revisions.length } }, ...audits],
  })
  return { ...receipt, alreadyImported: false, urls }
 } catch (e) {
  const winner = await maybe<Receipt>(env, 'dropbox-movein', key)
  if (winner) return replay(winner)
  if (String(e).includes('CHECK constraint failed')) throw new ChestError('dropbox_destination_or_policy_changed', 409)
  throw e
 }
}
