import { meterOriginal } from '../administration/egress'
import { assertContent } from '../content-security/scan'
import { decideItemField } from './item-fields'
import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { owner, roles } from '../access'
import { get, recordAccess } from '../store'
import { ChestError, insist, type Document } from '../model'
import { allowed, context, demand, who } from '../files/access'
import { maybe } from '../files/repo'
import { decide } from './decide'
import { advance, extraction, kick, pageImageOf, readingHeld, readingId, READABLE, requestReading, requeue, type Extraction, type Reading } from './jobs'
import { localOcr, readerView, removeReader, saveReader, testReader } from './settings'
import { saveScanPolicy, scanPolicy } from './scan-policy'
import { startAfterStop } from '../ai-stop'
// /api/chest routes for reading: progress and text of a version, the page images that boxes are drawn on, decisions
// on read field values, and the owner's AI key card. Access is the same as the original's on every request.
export type Summary = ReturnType<typeof summary>
// `held` says why pages wait while the agents are stopped (readingHeld, asked by the caller).
export function summary(x: Extraction | null, mediaType: string, withText = true, held: string | null = null) {
 if (!x) return READABLE.includes(mediaType) ? { state: 'queued', pages: [], chars: 0, method: '', problem: null, truncatedAt: null, model: null, excerpt: '', held: null } : null
 const scans = x.pages.filter(p => p.source !== 'text'), texts = x.pages.filter(p => p.source === 'text')
 const method = [
  texts.length ? (x.format ? `text of the ${x.format}` : 'PDF text layer') : '',
  scans.some(p => p.state === 'done' && p.parser) ? 'read by local OCR' : '',
  scans.some(p => p.state === 'done' && !p.parser) ? `read by ${x.model ?? 'the AI model'}` : '',
 ].filter(Boolean).join(' and ')
 return { state: x.state, parser: x.parser ?? null, errorAt: x.errorAt ?? null, pages: x.pages.map(p => ({ n: p.n, source: p.source, state: p.state, chars: p.chars, language: p.language ?? null, confidence: p.confidence ?? null, image: !!p.image, width: p.image?.width ?? null, height: p.image?.height ?? null, problem: p.problem ?? null })), chars: x.text.replaceAll('\f', '').length, method, problem: x.problem, truncatedAt: x.truncatedAt, model: x.model, excerpt: withText ? x.text.slice(0, 20_000).replaceAll('\f', '\n\n') : '', held: x.state === 'reading' && x.pages.some(p => p.state === 'waiting') ? held : null }
}
// Why pages of a scan wait for the owner's model; local OCR goes on.
export const pagesHeld = async (env: Bindings) => localOcr(env) ? null : (await readingHeld(env))?.words ?? null
const demandReading = async (env: Bindings) => { const held = await readingHeld(env); if (held) throw new ChestError(held.code, 409) }
async function pageCopy(env: Bindings, checksum: string, n: number) {
 await assertContent(env,checksum)
 const copy = await pageImageOf(env, checksum, n); if (!copy) throw new ChestError('not_found', 404)
 return new Response(copy.body, { headers: { 'content-type': copy.mediaType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'" } })
}
export async function readingExecute(env: Bindings, s: Session, method: string, parts: string[], input: any, url: URL): Promise<unknown> {
 const [head, key, sub, version, page] = parts, get_ = method === 'GET', post = method === 'POST'
 if (head === 'reading' && key === 'policy' && !sub) {
  owner(s)
  if (get_) return (await scanPolicy(env))?.payload ?? { enabled: false }
  if (post) { const policy = await saveScanPolicy(env, s, input); if (policy.enabled) { await requeue(env); kick(env) } return policy }
 }
 if (head === 'reading' && key === 'start' && post && !sub) { const started = await startAfterStop(env, s, input); kick(env); return started }
 if (head === 'reading' && key === 'settings') {
  if (get_ && !sub) return readerView(env)
  if (post && !sub) return saveReader(env, s, input)
  if (post && sub === 'test') return testReader(env, s)
  if (post && sub === 'remove') return removeReader(env, s)
 }
 if (head === 'items' && key && ['reading','pages','fields'].includes(sub)) {
  const w = await who(env, s), ctx = await context(env, w, key), item = ctx.chain.at(-1)!; demand(ctx, 'view')
  if (get_ && sub === 'reading') {
   if (url.searchParams.get('work') === '1') await advance(env)
   const v = item.payload.versions.find(v => v.id === (version || item.payload.current)); insist(v, 'version_not_found', 404)
   return { item: key, version: v.id, reading: summary((await extraction(env, v.checksum))?.payload ?? null, v.mediaType, false, await pagesHeld(env)), versions: allowed(ctx,'download') ? await itemReadings(env,key,item.payload,false) : [] }
  }
  if (post && sub === 'reading') {
   demand(ctx, 'contribute'); const v = item.payload.versions.find(v => v.id === (version || item.payload.versions.at(-1)?.id)); insist(v, 'version_not_found', 404); if (!localOcr(env)) await demandReading(env); await requestReading(env,key,v.id,v.checksum); await requeue(env, v.checksum); kick(env); return { item: key, state: 'queued' }
  }
  if (post && sub === 'fields' && version) return decideItemField(env,s,w,key,version,input)
  if (get_ && sub === 'pages') {
   const v = item.payload.versions.find(v => v.id === version); insist(v, 'version_not_found', 404)
   if (!allowed(ctx, 'download')) demand(ctx, 'download')
   const response = await pageCopy(env, v.checksum, Number(page))
   demand(await context(env, w, key), 'download'); await recordAccess(env, s, item, 'version.preview',v.id)
   return meterOriginal(env,response,key,s.operator.email,'extraction page')
  }
 }
 if (head === 'documents' && key && ['reading', 'pages', 'fields'].includes(sub)) {
  const doc = await get<Document>(env, 'document', key), r = await roles(env, s, doc.payload); if (!r.roles.length) throw new ChestError('not_found', 404)
  if (get_ && sub === 'reading' && !version) {
   if (url.searchParams.get('work') === '1') await advance(env)
   return { document: key, versions: await documentReadings(env, doc.id, doc.payload, false) }
  }
  if (post && sub === 'reading' && version) {
   insist(r.roles.includes('editor'), 'editor_required', 403); const v = doc.payload.versions.find(v => v.id === version); insist(v, 'version_not_found', 404)
   await demandReading(env); await requestReading(env, doc.id, v.id, v.checksum); kick(env); return { document: key, version, state: 'waiting' }
  }
  if (get_ && sub === 'pages') {
   const v = doc.payload.versions.find(v => v.id === version); insist(v, 'version_not_found', 404)
   const response = await pageCopy(env, v.checksum, Number(page)); await recordAccess(env, s, doc, 'version.preview',v.id); return meterOriginal(env,response,key,s.operator.email,'Library extraction page')
  }
  if (post && sub === 'fields' && version) return decide(env, s, doc, version, input)
 }
 return undefined
}
// Every version of a governed record: what was read from it, and the values proposed from its scan.
// The newest readable version's field reading counts as waiting from upload until the background work creates it.
export async function documentReadings(env: Bindings, id: string, doc: Document, withText = true) {
 const held = (await readingHeld(env))?.words ?? null, pages = localOcr(env) ? null : held
 return Promise.all(doc.versions.map(async (v, i) => {
  const reading = (await maybe<Reading>(env, 'reading', readingId(id, v.id)))?.payload ?? null, newest = i === doc.versions.length - 1 && !doc.trash && READABLE.includes(v.mediaType)
  return { version: v.id, reading: summary((await extraction(env, v.checksum))?.payload ?? null, v.mediaType, withText, pages), fields: reading ? { held: reading.state === 'waiting' ? held : null, state: reading.state, problem: reading.problem, model: reading.model, proposals: reading.proposals, unchanged:reading.unchanged ?? 0 } : newest ? { held, state: 'waiting', problem: null, model: null, proposals: [] } : null }
 }))
}

// Item readings retain the same version-bound shape as Library records.
export async function itemReadings(env: Bindings, id: string, item: import('../files/model').Item, withText = true) {
 if (!item.filing?.schema) return []
 return documentReadings(env,id,{...item,schema:item.filing.schema} as unknown as Document,withText)
}
