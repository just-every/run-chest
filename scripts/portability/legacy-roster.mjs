import {createHash} from 'node:crypto';
import {conflictContacts, contactHashes, erasedRosterQuery, retirementWrites} from '../../src/chest/erasure/legacy-retirements.ts';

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
 const writes = (await retirementWrites(rows)).map(({sql,params}) => [sql,params]);
 for (const {id} of warnings) {
  const email = id.slice(warningPrefix.length);
  const hash = createHash('sha256').update(email).digest('hex');
  writes.push([clearWarning, [id,'personal:'+email,email,hash]]);
 }
 return writes;
}

export async function preserveLegacyRoster(db) {
 const contacts = await db.prepare(conflictContacts).all();
 const rows = await db.prepare(erasedRosterQuery()).bind(contactHashes(contacts.results)).all();
 const warnings = await db.prepare(orphanWarnings).all();
 const writes = (await capture(rows.results,warnings.results)).map(([sql,params]) => db.prepare(sql).bind(...params));
 if (writes.length) await db.batch(writes);
}

// Independent backups make the same projection in their private SQLite copy.
export async function preserveBackupRoster(db) {
 const exists = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
 if (!exists('bs_team')) return;
 if (!db.prepare("SELECT 1 FROM oa_operators WHERE status='inactive' AND email GLOB 'erased-*@deleted.invalid'").get()) return;
 const rows = db.prepare(erasedRosterQuery()).all(contactHashes(db.prepare(conflictContacts).all()));
 if (rows.length && !exists('bs_retired')) throw Error('Apply the Chest Business retirement migration before backing up this erased roster.');
 for (const [sql,params] of await capture(rows,db.prepare(orphanWarnings).all())) db.prepare(sql).run(...params);
}
