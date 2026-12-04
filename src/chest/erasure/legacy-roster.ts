import { digest } from '../blobs'
import type { TeamAdapter } from '../../modules/business-settings/types'

// Before roster retirement, Chest kept the operator ID and replaced the login
// address with its erasure alias. Let Business reconcile those rows on its next
// signed revision. An inactive operator alone is never evidence of erasure.
export function chestBusinessTeam(db: D1Database, native: TeamAdapter): TeamAdapter {
 return {
  ...native,
  async retiredForms(email) {
   const hash = await digest(new TextEncoder().encode(email.trim().toLowerCase()))
   return [...(await native.retiredForms?.(email) ?? []), `erased-${hash}@deleted.invalid`]
  },
  async prepare(input) {
   const ids = input.managed.flatMap(row => row.operatorId ? [row.operatorId] : [])
   if (!ids.length) return native.prepare(input)
   const { results } = await db.prepare(`SELECT o.id FROM oa_operators o
    WHERE o.id IN (SELECT value FROM json_each(?)) AND o.email GLOB 'erased-*@deleted.invalid' AND EXISTS (
     SELECT 1 FROM chest_records r, json_each(r.payload,'$.identities') erased
     WHERE r.kind='erasure-journal' AND (o.email='erased-' || erased.value || '@deleted.invalid'
      OR o.email='erased-' || json_extract(r.payload,'$.id') || '@deleted.invalid')
    )`).bind(JSON.stringify(ids)).all<{id: string}>()
   if (!results.length) return native.prepare(input)
   const gone = new Set(results.map(row => row.id))
   const retired = input.managed.filter(row => row.operatorId && gone.has(row.operatorId))
   const emails = new Set(retired.map(row => row.email))
   const plan = await native.prepare({
    ...input,
    managed: input.managed.filter(row => !row.operatorId || !gone.has(row.operatorId)),
    members: input.members.filter(member => !emails.has(member.email)),
   })
   return { ...plan, gone: [...gone, ...plan.gone ?? []] }
  },
 }
}
