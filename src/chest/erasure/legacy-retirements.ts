import {createHash} from 'node:crypto';
import {emailDigest, idDigest} from '../../modules/business-settings/retire.ts';
import type {Database} from '../../modules/business-settings/types.ts';

export const conflictContacts = "SELECT email FROM bs_team WHERE state='conflict' AND operator_id IS NULL";
export const contactHashes = (rows: {email:string}[]) => JSON.stringify(rows.map(({email}) => ({
 email, hash:createHash('sha256').update(email.trim().toLowerCase()).digest('hex'),
})));

// Only an inactive operator's exact journal alias proves erasure. A conflict
// lacks an operator ID, so also require its address hash and no current login.
export const erasedRosterQuery = (onlyConflicts = false) => `WITH erased AS (
 SELECT o.id,o.email AS alias,json_extract(j.payload,'$.id') AS erasure_id,e.value AS hash
 FROM chest_records j JOIN json_each(j.payload,'$.identities') e JOIN oa_operators o
 ON o.email IN ('erased-' || e.value || '@deleted.invalid',
                'erased-' || json_extract(j.payload,'$.id') || '@deleted.invalid')
 WHERE j.kind='erasure-journal' AND o.status='inactive' AND o.role<>'owner'
), contacts AS (SELECT json_extract(value,'$.email') AS email,json_extract(value,'$.hash') AS hash FROM json_each(?))
 SELECT t.email,t.operator_id,t.business_id,t.invite,e.* FROM bs_team t
 LEFT JOIN contacts c ON t.email=c.email JOIN erased e
 ON t.operator_id=e.id OR (t.operator_id IS NULL AND t.state='conflict' AND c.hash=e.hash
 AND NOT EXISTS(SELECT 1 FROM oa_operators live WHERE live.email=t.email))
 ${onlyConflicts ? "WHERE t.operator_id IS NULL AND t.state='conflict'" : ""}
 ORDER BY t.email,e.erasure_id`;

interface LegacyRow {
 email:string; operator_id:string|null; business_id:string|null; invite:number
 id:string; alias:string; erasure_id:string; hash:string
}

export async function retirementWrites(rows: LegacyRow[]) {
 const result = [];
 for (const row of rows) {
  const oldAlias = 'erased-' + row.hash + '@deleted.invalid';
  const keys = [await emailDigest(row.email), await emailDigest(oldAlias)];
  if (row.business_id) keys.push(await idDigest(row.business_id));
  for (const digest of new Set(keys)) {
   const params = [digest,row.invite,row.erasure_id,row.email,row.invite,row.business_id,row.operator_id,row.id,row.alias];
   result.push({digest,invite:row.invite,sql:insert,params});
  }
 }
 return result;
}

// Capture the old invitation floor before export excludes Business authority.
// Match the same roster and native generation again when writing each marker.
const insert = `INSERT INTO bs_retired(digest,invite,erasure_id) SELECT ?,?,?
 WHERE EXISTS(SELECT 1 FROM bs_team t,oa_operators o WHERE t.email=? AND t.invite=? AND t.business_id IS ?
 AND t.operator_id IS ? AND o.id=? AND o.email=? AND o.status='inactive' AND o.role<>'owner'
 AND (t.operator_id=o.id OR (t.state='conflict' AND t.operator_id IS NULL
 AND NOT EXISTS(SELECT 1 FROM oa_operators live WHERE live.email=t.email))))
 ON CONFLICT(digest) DO UPDATE SET invite=excluded.invite,erasure_id=excluded.erasure_id
 WHERE excluded.invite>bs_retired.invite`;

// The caller screens with these floors before planning native invitations, then
// writes the same evidence in its revision batch before replacing the old rows.
export async function conflictRetirements(db: Database) {
 const contacts = (await db.prepare(conflictContacts).all<{email:string}>()).results;
 if (!contacts.length) return [];
 const rows = (await db.prepare(erasedRosterQuery(true)).bind(contactHashes(contacts)).all<LegacyRow>()).results;
 return (await retirementWrites(rows)).map(({digest,invite,sql,params}) => ({
  digest,invite,write:db.prepare(sql).bind(...params),
 }));
}
