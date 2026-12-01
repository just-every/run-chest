import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { ChestError, id, now, type Row } from '../model'
import type { Item } from '../files/model'
import { deliver } from '../files/notify'
import { commit, fresh, maybe, next, type Op } from '../files/repo'
import { incidentAlerts, protectionKey, unpaused } from './guard'
import type { Incident, RenameEvidence } from './model'

const limit = 10
const windowMs = 60_000
const windowKind = 'rename-window'
export const renameWindowKey = (source: string) => `${windowKind}:${source}`
type RenameWindow = { changes: RenameEvidence[] }

function extension(name: string) {
 const dot = name.lastIndexOf('.')
 return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export async function protectRename(env: Bindings, s: Session, item: Row<Item>, name: string, fences: Row[]) {
 const ops: Op[] = [], preconditions: { sql: string; params: unknown[] }[] = []
 if (item.payload.type !== 'file') return { ops, preconditions }

 const key = await protectionKey(s)
 const previous = await maybe<Incident>(env, 'upload-protection', key)
 if (previous?.payload.paused) throw new ChestError('rename_source_paused', 423)
 const pause = unpaused(key)
 preconditions.push({ sql: `INSERT INTO chest_assert(ok) SELECT CASE WHEN (${pause.sql}) THEN 1 ELSE 0 END`, params: pause.params })

 const { name: before, parent, space, current: sourceVersion } = item.payload
 const suffix = extension(name)
 if (!suffix || suffix === extension(before)) return { ops, preconditions }

 const source = key.slice('upload-protection:'.length), windowKey = renameWindowKey(source)
 const window = await maybe<RenameWindow>(env, windowKind, windowKey)
 const at = now(), cutoff = Date.parse(at) - windowMs
 const recent = (window?.payload.changes ?? []).filter(r => Date.parse(r.at) > cutoff && r.item !== item.id)
 const proposed: RenameEvidence = { item: item.id, space, parent, before, name, at, source: sourceVersion }
 if (recent.length + 1 < limit) {
  const payload = { changes: [...recent, proposed] }
  ops.push({ row: window ? next(window, payload) : fresh(windowKind, payload, windowKey), previous: window ?? undefined })
  return { ops, preconditions }
 }

 // Publish the pause, evidence and alerts together. The triggering rename never enters the item or sync journal.
 const reason = `${limit} distinct files renamed to new extensions within one minute`
 const payload: Incident = {
  actor: s.operator.email, source, device: (s as Session & { device?: string }).device ?? null, detectedAt: at, paused: true,
  changes: [
   ...recent.map(r => ({ ...r, kind: 'rename' as const, id: id(), state: 'observed' as const, reasons: [reason] })),
   { ...proposed, kind: 'rename', id: id(), state: 'held', reasons: [reason] },
  ],
 }
 const incident = previous ? next(previous, payload) : fresh('upload-protection', payload, key)
 if (previous) ops.push({ row: fresh('upload-incident', previous.payload) })
 if (window) ops.push({ row: window, previous: window, remove: true })
 const alerts = await incidentAlerts(env, payload, 'A burst of file extension changes was detected. The triggering rename was held before publication.')
 await commit(env, s, [...ops, { row: incident, previous: previous ?? undefined }, ...alerts.map(row => ({ row }))], {
  fences: [...fences, item], audits: [{ action: 'security.rename.held', object: key, detail: { item: item.id, source, count: payload.changes.length, reason } }],
 })
 await deliver(env, s, alerts)
 throw new ChestError('suspect_rename_held', 423)
}
