import { conflictRetirements } from './legacy-retirements'
import { digest } from '../blobs'
import type { TeamAdapter } from '../../modules/business-settings/types'

// Older Chest versions kept an erased operator's binding and invitation floor.
// Let a signed revision retire that generation in its native transaction.
export function chestBusinessTeam(db: D1Database, native: TeamAdapter): TeamAdapter {
 return {
  ...native,
  pendingRetirements: () => conflictRetirements(db),
  async retiredForms(email) {
   const hash = await digest(new TextEncoder().encode(email.trim().toLowerCase()))
   return [...(await native.retiredForms?.(email) ?? []), `erased-${hash}@deleted.invalid`]
  },
  async prepare(input) {
   const ids = input.managed.flatMap(row => row.operatorId ? [row.operatorId] : [])
   if (!ids.length) return native.prepare(input)
   const { results } = await db.prepare(`SELECT o.id,t.email FROM oa_operators o JOIN bs_team t ON t.operator_id=o.id
    WHERE o.id IN (SELECT value FROM json_each(?)) AND o.status='inactive' AND o.role<>'owner' AND EXISTS (
     SELECT 1 FROM chest_records r, json_each(r.payload,'$.identities') erased
     WHERE r.kind='erasure-journal' AND (o.email='erased-' || erased.value || '@deleted.invalid'
      OR o.email='erased-' || json_extract(r.payload,'$.id') || '@deleted.invalid')
    )`).bind(JSON.stringify(ids)).all<{id: string; email: string}>()
   if (!results.length) return native.prepare(input)
   const gone = new Set(results.map(row => row.id))
   const originalEmails = new Set(results.map(row => row.email))
   const floors = new Map(input.managed.filter(row => row.operatorId && gone.has(row.operatorId))
    .map(row => [row.email,row.invite]))
   const plan = await native.prepare({...input,
    managed: input.managed.filter(row => !row.operatorId || !gone.has(row.operatorId)),
    members: input.members.filter(member => {
     const floor = floors.get(member.email)
     return floor === undefined ? !originalEmails.has(member.email) : member.invite > floor
    }),
   })
   return {...plan, gone: [...gone, ...plan.gone ?? []]}
  },
 }
}
