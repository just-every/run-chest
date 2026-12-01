import type { Bindings } from '../../auth.server'
import { canonicalJson, type D1ImportContext } from '../../modules/import-kit/src/d1/index'
import { readAtomic, guard } from '../../modules/import-kit/src/d1/database'
import { boundary, stored } from '../../modules/import-kit/src/d1/jobs'
import { inventoryGuards } from '../../modules/import-kit/src/d1/integrity'
import { chestTargets } from '../archive-target'
import { digest } from '../blobs'
import { insist, type Document } from '../model'

export async function reconcileArchive(env: Bindings, id: string, context: D1ImportContext) {
 await readAtomic(context, [])
 const { job, plan } = await stored(id, context)
 insist(job.state === 'completed', 'archive_not_completed', 409)
 const journal = await inventoryGuards(job, plan, context)
 const { results } = await context.storage.database.prepare(`
  SELECT p.target_id, json_extract(p.record_json, '$.appliedRevision') AS applied_revision, n.payload, n.revision
  FROM ik_d1_entries e
  JOIN ik_provenance p ON p.job_id=e.owner_job_id AND p.source_identity=e.source_identity AND p.reversed=0
  LEFT JOIN chest_records n ON n.id=p.target_id AND n.kind=p.target_kind
  WHERE e.job_id=? AND p.destination=? AND p.target_kind='document'
 `).bind(id, context.destination).all<{ target_id: string; applied_revision: string; payload: string | null; revision: string | null }>()
 const byId = new Map(results.map(row => [row.target_id, row]))
 const observations = []
 const items = []
 for (const entry of plan.entries) {
  for (const effect of entry.effects) {
   const actual = byId.get(effect.targetId)
   const version = (effect.value as unknown as Document).versions[0]
   const record = actual?.payload && actual.revision
    ? { destination: context.destination, targetKind: effect.targetKind, targetId: effect.targetId, value: JSON.parse(actual.payload), revision: actual.revision }
    : null
   // Match the bytes and exact native revision, including edits that revert to
   // the same values. The final read fences the observations and current owner.
   observations.push(guard(chestTargets.matches(record, context.destination, effect.targetKind, effect.targetId)))
   let state = !record ? 'missing' : record.revision !== actual!.applied_revision ||
    canonicalJson(record.value) !== canonicalJson(effect.value) ? 'changed' : 'matched'
   if (state === 'matched') {
    const blob = await env.BLOBS.get(`sha256/${version.checksum}`)
    if (!blob || blob.size !== version.size || await digest(new Uint8Array(await blob.arrayBuffer())) !== version.checksum) state = 'original mismatch'
   }
   items.push({ id: effect.targetId, path: version.migration?.path, checksum: version.checksum, state })
  }
 }
 await readAtomic(context, [...boundary(job, plan), ...journal, ...observations])
 return { job: job.id, fingerprint: job.fingerprint, ok: items.every(item => item.state === 'matched'), items }
}
