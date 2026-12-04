import {createHash} from 'node:crypto';
import {anonymizeHold} from '../../src/chest/erasure/holds.ts';

export const erasedIdentities = `SELECT DISTINCT identity.value AS hash
 FROM chest_records r, json_each(r.payload,'$.identities') identity WHERE r.kind='erasure-journal'`;

// This projection operates only on the portable copy. A held request alone
// never authorizes redaction; its subject needs a committed erasure journal.
export function custodyProjection(identities) {
 const erased = new Set(identities.map(row => row.hash));
 const resolve = address => {
  const hash = createHash('sha256').update(address).digest('hex');
  if (erased.has(hash)) return 'Erased person ' + hash.slice(0,12);
 };
 return (kind, payload) => erased.size ? anonymizeHold({kind,payload}, resolve) : undefined;
}
