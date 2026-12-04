import {policy} from './policy.mjs';
import {preserveLegacyRoster} from './legacy-roster.mjs';
import {custodyProjection, erasedIdentities} from './custody.mjs';

export default policy;
export async function createPolicy({db}) {
 await preserveLegacyRoster(db);
 const custody = custodyProjection((await db.prepare(erasedIdentities).all()).results);
 return {...policy, exportRow(table, row) {
  if (table === 'chest_records' && (row.kind === 'erasure' || row.kind === 'erasure-hold')) {
   const payload = custody(row.kind, JSON.parse(row.payload));
   if (payload) return {...row, payload:JSON.stringify(payload)};
  }
  return policy.exportRow(table,row);
 }};
}
