import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Bindings } from '../auth.server'
import { admitted } from '../base/setup-state'
import { identity } from '../identity'
import { facts } from './audit/journal'
import { tokenHash } from './files/capability'
import { requestPrefix, requestTypes, resolveRequest } from './files/file-requests'
import type { FileRequest, Item, Space } from './files/model'
import { optional, requestSize } from './files/request-model'
import { fresh, maybe } from './files/repo'
import { publicPage } from './files/ui-public'
import { ChestError, id, insist, now } from './model'
import { esc } from './ui-shared'

const starterRequest = 'first-run-request'
const applied = 'first_run.applied'
const installer = 'chest:installer'
// A new setup must leave an existing workspace, policy or restored/erased data alone.
const unused = `NOT EXISTS (SELECT 1 FROM chest_records
 WHERE kind NOT IN ('person', 'quota-warning') AND (kind <> 'space' OR json_extract(payload, '$.kind') <> 'personal'))
 AND NOT EXISTS (SELECT 1 FROM chest_audit WHERE action = 'first_run.applied')
 AND NOT EXISTS (SELECT 1 FROM rer_portability_journal)
 AND NOT EXISTS (SELECT 1 FROM rer_portability_state WHERE import_job IS NOT NULL)`

// This address is published to everyone. Tie it to the randomly assigned
// intake folder so replacing an installation or rotating its sign-in secret
// cannot make two companies share an address or break the published form.
async function requestToken(folder: string) {
 const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`chest:first-run-file-request:v1:${folder}`)))
 return requestPrefix + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function ownerCompletion(env: Bindings, auditId?: string) {
 return env.DB.prepare(`INSERT INTO oa_first_run(singleton,completed_by,completed_at)
  SELECT 1,id,? FROM oa_operators WHERE email=? AND role='owner' AND status='active'
  AND EXISTS (SELECT 1 FROM chest_audit WHERE ${auditId ? 'id' : 'action'}=?)
  ON CONFLICT(singleton) DO NOTHING`).bind(Date.now(), env.OWNER_EMAIL.trim().toLowerCase(), auditId ?? applied)
}

export async function applyFirstRun(env: Bindings, content: FirstRunContent) {
 if (content.name === undefined && content.fileRequest === undefined) return
 const db = env.DB
 if (!await db.prepare(`SELECT 1 WHERE ${unused}`).first()) return
 const spaceName = optional(content.name, 'company_name', 120) || identity.deployment
 const owner = env.OWNER_EMAIL.trim().toLowerCase(), at = now()
 const space = fresh<Space>('space', {
  name: spaceName, kind: 'team', owner: '', createdBy: owner, createdAt: at,
  members: [{ principal: owner, role: 'manager', by: owner, at }],
  settings: { noDownload: false, editorSharing: true },
 })
 const folder = fresh<Item>('item', {
  space: space.id, parent: null, type: 'folder', name: 'Incoming files', createdBy: owner, createdAt: at, updatedAt: at,
  restricted: false, noDownload: false, grants: [], trash: null, versions: [], current: null,
 })
 let request: ReturnType<typeof fresh<FileRequest>> | undefined
 if (content.fileRequest !== undefined) {
  const input = content.fileRequest as { title?: unknown; message?: unknown; types?: unknown; maxMegabytes?: unknown }
  insist(input && typeof input === 'object' && !Array.isArray(input), 'invalid_company_file_request')
  const title = optional(input.title, 'file_request_title', 200)
  insist(title, 'missing_company_file_request_title')
  insist(input.types === undefined || (Array.isArray(input.types) && input.types.every(type => typeof type === 'string')), 'invalid_types')
  const types = requestTypes(input.types ?? ['pdf'])
  insist(types.length, 'invalid_types')
  insist(input.maxMegabytes === undefined || typeof input.maxMegabytes === 'number', 'invalid_max_size')
  request = fresh<FileRequest>('file-request', {
   folder: folder.id, title, message: optional(input.message, 'file_request_message', 2000),
   types, maxBytes: requestSize(input.maxMegabytes ?? 25),
   deadline: null, tokenHash: await tokenHash(await requestToken(folder.id)), createdBy: owner, at, uploads: 0,
   publicName: spaceName,
  }, starterRequest)
 }
 const change = id()
 // D1 evaluates the empty-installation check and the audit, records and sync
 // entry commit together. The unique audit ID gates every following statement.
 const authored = 'WHERE EXISTS (SELECT 1 FROM chest_audit WHERE id=?)'
 await db.batch([
  db.prepare(`INSERT INTO chest_audit(id,actor,action,object_id,detail,at) SELECT ?,?,?,?,?,? WHERE ${unused}`)
   .bind(change, installer, applied, space.id, JSON.stringify(facts({ folder: folder.id, request: request?.id ?? null }, installer)), at),
  ...[space, folder, ...(request ? [request] : [])].map(row => db.prepare(
   `INSERT INTO chest_records(id,kind,payload,revision) SELECT ?,?,?,? ${authored}`,
  ).bind(row.id, row.kind, JSON.stringify(row.payload), row.revision, change)),
  db.prepare(`INSERT INTO chest_changes(item,space,kind,at) SELECT ?,?,'create',? ${authored}`).bind(folder.id, space.id, at, change),
  ownerCompletion(env, change),
 ])
}

// The authenticated claim already confirms the owner when setup supplied first
// content. Keep Base's separate review form for ordinary, unseeded installs.
export async function completeFirstRunClaim(env: Bindings, request: Request, response: Response) {
 if (env.RER_DEMO === '1' || request.method !== 'POST' || response.status !== 303 ||
     !['/auth/bootstrap', '/auth/owner-claim'].includes(new URL(request.url).pathname)) return
 await ownerCompletion(env).run()
}

export async function firstRunHome(request: Request, env: Bindings) {
 if (new URL(request.url).pathname !== '/' || !['GET', 'HEAD'].includes(request.method) || !admitted(request, env.AUTH_ORIGIN)) return null
 const row = await maybe<FileRequest>(env, 'file-request', starterRequest)
 if (!row || row.payload.closedAt || !row.payload.tokenHash) return null
 const token = await requestToken(row.payload.folder)
 try {
  if (!(await resolveRequest(env, token))?.ctx) return null
 } catch (error) {
  if (error instanceof ChestError && error.code === 'not_found') return null
  throw error
 }
 const page = publicPage(identity.deployment,
  `<p>${esc(row.payload.title)}</p><p><a class="action" href="/r/${token}">Send files</a></p><p><a href="/signin">Staff sign in</a></p>`)
 return request.method === 'HEAD' ? new Response(null, { headers: page.headers }) : page
}
