import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { contentReadable } from '../content-security/scan'
import { allowed, context, demand, whoFor, type Ctx, type Who } from '../files/access'
import { live, type Item } from '../files/model'
import { search } from '../files/search'
import { fileTypes } from '../files/search-filters'
import { namedSharePolicy, share } from '../files/shares'
import { SharingConfirmation } from '../files/sharing-policy'
import { ChestError, insist, type Row } from '../model'
import { problemWords } from '../ui-problems'

type Reader = { email: string; display_name: string }
const activeReaders = "SELECT email, display_name FROM oa_operators WHERE status='active'"
const readersPerPage = 5
const canOpen = (ctx: Ctx) => !ctx.state.trash && allowed(ctx, 'view')
const targetRow = (target: Ctx) => target.fences.find(r => r.id === target.chain.at(-1)!.id)! as Row<Item>

async function viewerGrant(env: Bindings, author: Who, target: Ctx, email: string) {
 try {
  await checkViewerGrant(env, target, email)
  await namedSharePolicy(env, author, target, [email], {})
  return {}
 } catch (error) {
  if (error instanceof SharingConfirmation) return { warning: problemWords(error.code) }
  if (!(error instanceof ChestError)) throw error
  return { refusal: { code: error.code, message: problemWords(error.code) } }
 }
}

async function checkViewerGrant(env: Bindings, target: Ctx, email: string) {
 demand(target, 'share')
 const file = targetRow(target)
 insist(!file.payload.grants.some(g => g.principal === email && live(g)), 'existing_link_reader_grant', 409)
 insist(await contentReadable(env, file.payload.versions, email), 'content_access_restricted', 403)
}

export async function chestLinks(env: Bindings, session: Session, author: Who, document: Ctx, input: any) {
 demand(document, 'contribute')
 const sourceId = document.chain.at(-1)!.id
 if (input.action === 'search') {
  insist(typeof input.q === 'string' && input.q.trim().length > 0 && input.q.length <= 200, 'invalid_search')
  const url = new URL(env.AUTH_ORIGIN)
  url.searchParams.set('q', input.q)
  url.searchParams.set('type', fileTypes.filter(t => t !== 'folders').join(','))
  const { results } = await search(env, author, url)
  return { files: results.map(({ id, name, space }) => ({ id, name, space: space.name })) }
 }
 insist(['inspect', 'insert', 'grant'].includes(input.action) && typeof input.file === 'string' && /^[a-f0-9-]{36}$/.test(input.file), 'invalid_chest_link')
 const target = await context(env, author, input.file)
 demand(target, 'view')
 const file = target.chain.at(-1)!
 insist(file.payload.type === 'file', 'invalid_chest_link')
 const link = { name: file.payload.name, url: new URL('/app/items/' + file.id, env.AUTH_ORIGIN).href }
 if (input.action === 'insert') return link

 if (input.action === 'grant') {
  insist(typeof input.email === 'string' && input.email !== author.email, 'invalid_link_reader')
  const person = await env.DB.prepare(activeReaders + ' AND email=?').bind(input.email).first<Reader>()
  insist(person, 'invalid_link_reader', 403)
  const reader = await whoFor(env, person.email)
  const source = await context(env, reader, sourceId)
  insist(canOpen(source), 'invalid_link_reader', 403)
  const access = await context(env, reader, file.id)
  if (canOpen(access)) return { granted: true }
  await checkViewerGrant(env, target, person.email)
  await share(env, session, author, file.id, { principal: person.email, role: 'viewer', confirmExternal: input.confirmExternal === true }, {
   target,
   fences: [...document.fences, ...source.fences, ...access.fences],
   preconditions: [{ sql: "INSERT INTO chest_assert(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM oa_operators WHERE email=? AND status='active') THEN 1 ELSE 0 END", params: [person.email] }],
  })
  return { granted: true }
 }

 // Keep permission checks within the Worker query budget even for a company-wide document.
 const offset = input.offset ?? 0
 insist(Number.isSafeInteger(offset) && offset >= 0, 'invalid_input')
 const people = await env.DB.prepare(activeReaders + ' AND email<>? ORDER BY email LIMIT ? OFFSET ?').bind(author.email, readersPerPage + 1, offset).all<Reader>()
 const readers = []
 for (const person of people.results.slice(0, readersPerPage)) {
  const reader = await whoFor(env, person.email)
  if (!canOpen(await context(env, reader, sourceId)) || canOpen(await context(env, reader, file.id))) continue
  readers.push({ email: person.email, name: person.display_name, ...await viewerGrant(env, author, target, person.email) })
 }
 return { ...link, readers, nextOffset: people.results.length > readersPerPage ? offset + readersPerPage : null }
}
