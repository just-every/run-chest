import {createHash} from 'node:crypto';
import {emailDigest, idDigest} from '../../src/modules/business-settings/retire.ts';

const conflicts = "SELECT email FROM bs_team WHERE state='conflict' AND operator_id IS NULL";
const hashes = rows => JSON.stringify(rows.map(({email}) => ({
 email, hash:createHash('sha256').update(email.trim().toLowerCase()).digest('hex'),
})));

// Only an inactive operator's exact journal alias proves erasure. A conflict
// lacks an operator ID, so also require its address hash and no current login.
const legacyRows = `WITH erased AS (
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
 ORDER BY t.email,e.erasure_id`;

async function markers(rows) {
 const result = [];
 for (const row of rows) {
  const oldAlias = 'erased-' + row.hash + '@deleted.invalid';
  const keys = [await emailDigest(row.email), await emailDigest(oldAlias)];
  if (row.business_id) keys.push(await idDigest(row.business_id));
  for (const digest of new Set(keys)) result.push({...row, digest});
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
const args = r => [r.digest,r.invite,r.erasure_id,r.email,r.invite,r.business_id,r.operator_id,r.id,r.alias];

// A historical personal warning is keyed by the address. Remove an orphan
// only if the native generation and journal confirm its erasure and neither
// the login nor the owning space has returned.
const warningPrefix = 'quota-warning:personal:';
const orphanWarnings = `SELECT w.id FROM chest_records w WHERE w.kind='quota-warning'
 AND w.id GLOB 'quota-warning:personal:*' AND NOT EXISTS(SELECT 1 FROM chest_records s
 WHERE s.kind='space' AND 'quota-warning:'||s.id=w.id)`;
const clearWarning = `DELETE FROM chest_records WHERE kind='quota-warning' AND id=?
 AND NOT EXISTS(SELECT 1 FROM chest_records WHERE id=? AND kind='space')
 AND NOT EXISTS(SELECT 1 FROM oa_operators WHERE email=?)
 AND EXISTS(SELECT 1 FROM chest_records j,json_each(j.payload,'$.identities') e,oa_operators o
 WHERE j.kind='erasure-journal' AND e.value=? AND o.status='inactive' AND o.role<>'owner'
 AND o.email IN ('erased-'||e.value||'@deleted.invalid','erased-'||json_extract(j.payload,'$.id')||'@deleted.invalid'))`;

async function capture(rows, warnings) {
 const writes = (await markers(rows)).map(row => [insert, args(row)]);
 for (const {id} of warnings) {
  const email = id.slice(warningPrefix.length);
  const hash = createHash('sha256').update(email).digest('hex');
  writes.push([clearWarning, [id,'personal:'+email,email,hash]]);
 }
 return writes;
}

export async function preserveLegacyRoster(db) {
 const contacts = await db.prepare(conflicts).all();
 const rows = await db.prepare(legacyRows).bind(hashes(contacts.results)).all();
 const warnings = await db.prepare(orphanWarnings).all();
 const writes = (await capture(rows.results,warnings.results)).map(([sql,params]) => db.prepare(sql).bind(...params));
 if (writes.length) await db.batch(writes);
}

// Independent backups make the same projection in their private SQLite copy.
export async function preserveBackupRoster(db) {
 const exists = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
 if (!exists('bs_team')) return;
 if (!db.prepare("SELECT 1 FROM oa_operators WHERE status='inactive' AND email GLOB 'erased-*@deleted.invalid'").get()) return;
 const rows = db.prepare(legacyRows).all(hashes(db.prepare(conflicts).all()));
 if (rows.length && !exists('bs_retired')) throw Error('Apply the Chest Business retirement migration before backing up this erased roster.');
 for (const [sql,params] of await capture(rows,db.prepare(orphanWarnings).all())) db.prepare(sql).run(...params);
}
