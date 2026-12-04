import { operatorPolicyRefs } from '../../modules/agent-door/operator-people'
import { rosterRetirementStatements } from '../../modules/business-settings/retire'

// Resolve the native and signed Business identities before the native address
// is anonymized. A revision that changes that mapping must be reviewed again.
export async function retireBusinessRoster(db: D1Database, person: {id: string; email: string}, erasureId: string) {
 const revision = await db.prepare('SELECT rev FROM bs_settings WHERE singleton=1').first<number>('rev')
 const refs = await operatorPolicyRefs(db, person.id)
 const retirement = await rosterRetirementStatements(db, refs, { erasure_id: erasureId })
 const guard = db.prepare(`INSERT INTO chest_assert(ok) SELECT CASE WHEN
  (SELECT rev FROM bs_settings WHERE singleton=1) IS ? AND
  EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=? AND role<>'owner')
  THEN 1 ELSE 0 END`).bind(revision, person.id, person.email)
 // The shared compiler accepts structural databases. Here it prepared every
 // statement on this D1 binding for the same batch as the native deletion.
 return [guard, ...retirement as D1PreparedStatement[]]
}
