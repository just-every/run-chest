import type { Bindings } from '../auth.server'
import type { Session } from '../modules/operator-auth/index.mjs'
import { owner } from './access'
import { commit, fresh, type Statement } from './files/repo'
import { ChestError, insist, now } from './model'
import { problemWords } from './ui-problems'

// Whether Chest's own AI must stand still: automatic filing, scan reading, filing previews and Ask. It follows the
// agents: a Pause on the Agents page, a pause signed by this installation's own Business, and a Stop there hold it too.
// A policy that expired or never came holds nothing. Every check reads this one SQL, alone or inside the write it guards.
export type StoppedBy = 'here' | 'business' | 'both' | 'ended'
const STARTED = 'ai-after-stop'

let installed = false
async function tables(env: Bindings) {
 if (installed) return { door: true, business: true }
 const names = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('agent_door_state','bs_settings')").all<{ name: string }>()).results.map(r => r.name)
 installed = names.length === 2
 return { door: names.includes('agent_door_state'), business: names.includes('bs_settings') }
}
/** NULL while Chest's own AI may work, or who stopped it. A Stop unlinks Chest for good, so no Resume can follow: the
 * Business's last pause then counts no more, and the owner ends the Stop here (`startAfterStop`), for that Stop alone. */
async function stoppedSql(env: Bindings): Promise<Statement> {
 const { door, business } = await tables(env)
 return {
  sql: `(SELECT CASE WHEN ended AND NOT started THEN 'ended' WHEN here AND there AND NOT ended THEN 'both' WHEN here THEN 'here' WHEN there AND NOT ended THEN 'business' END FROM (SELECT
   ${door ? 'EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused<>0)' : '0'} AS here,
   ${door ? "EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND json_extract(envelope,'$.paused') IS 1 AND json_extract(envelope,'$.iss') IS ? AND json_extract(envelope,'$.sub') IS ?)" : '0'} AS there,
   ${business ? 'EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)' : '0'} AS ended,
   ${business ? `EXISTS(SELECT 1 FROM chest_records r JOIN bs_settings b ON b.singleton=1 WHERE r.id='${STARTED}' AND r.kind='${STARTED}' AND json_extract(r.payload,'$.stop')=b.token)` : '0'} AS started))`,
  params: door ? [env.RER_OWNER_CLAIM_ISSUER ?? '', env.RER_OWNER_CLAIM_INSTALLATION_ID ?? env.RER_INSTALLATION_ID ?? ''] : [],
 }
}
/** True while the AI may work: a condition for the write that starts a call or lands its answer. */
export async function aiRuns(env: Bindings): Promise<Statement> {
 const { sql, params } = await stoppedSql(env)
 return { sql: `${sql} IS NULL`, params }
}
export async function aiGuard(env: Bindings): Promise<Statement> {
 const { sql, params } = await aiRuns(env)
 return { sql: `INSERT INTO chest_assert(ok) SELECT CASE WHEN ${sql} THEN 1 ELSE 0 END`, params }
}
export async function stoppedBy(env: Bindings): Promise<StoppedBy | null> {
 const { sql, params } = await stoppedSql(env)
 return (await env.DB.prepare(`SELECT ${sql} AS by`).bind(...params).first<{ by: StoppedBy | null }>())!.by
}

/** No call was made, or its answer was not used, because the AI is stopped. */
export class AiStopped extends ChestError { constructor(by: StoppedBy) { super(`ai_stopped_${by}`, 409) } }
export const stoppedWords = (by: StoppedBy) => problemWords(`ai_stopped_${by}`)
export async function demandAi(env: Bindings) { const by = await stoppedBy(env); if (by) throw new AiStopped(by) }
/** A write that the guard refused fails as a CHECK. Says it was the Stop where one stands. */
export async function orStopped(env: Bindings, error: unknown): Promise<unknown> {
 if (error instanceof AiStopped || !String(error).includes('CHECK constraint failed')) return error
 const by = await stoppedBy(env)
 return by ? new AiStopped(by) : error
}
/** What the pages and agents read about it, or null while the AI works or none is set up. */
export async function aiNotice(env: Bindings) {
 if (!await env.DB.prepare('SELECT 1 FROM chest_reader WHERE id=1').first()) return null
 const by = await stoppedBy(env)
 return by && { by, words: stoppedWords(by) }
}
/** The owner's own way on after a Stop that unlinked Chest. */
export async function startAfterStop(env: Bindings, s: Session, input: { confirm?: unknown }) {
 owner(s); insist(input.confirm === true || input.confirm === 'true', 'explicit_ai_start_required')
 insist(await stoppedBy(env) === 'ended', 'ai_not_stopped_for_good', 409)
 const stop = await env.DB.prepare('SELECT token FROM bs_settings WHERE singleton=1').first<string>('token')
 const previous = await env.DB.prepare('SELECT * FROM chest_records WHERE id=?').bind(STARTED).first<{ id: string; kind: string; payload: string; revision: string }>()
 const row = fresh(STARTED, { stop, at: now() }, STARTED)
 await commit(env, s, [{ row, ...(previous ? { previous: { ...previous, payload: JSON.parse(previous.payload) } } : {}) }], {
  preconditions: [{ sql: 'INSERT INTO chest_assert(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1 AND token=?) THEN 1 ELSE 0 END', params: [stop] }],
  audits: [{ action: 'ai.start', object: 'reader' }],
 })
 return { started: true }
}
