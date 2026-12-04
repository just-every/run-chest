import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createPortability} from '@runeditrun/rer/modules/portability';
import {exportArchive, importArchive, fileRecords} from '@runeditrun/rer/internal/modules/portability/files.mjs';
import {policy, transient} from '../../scripts/portability/policy.mjs';
import {seconds, signJws} from '../../src/modules/agent-door/conformance/crypto.mjs';
import {createPolicy} from '../../scripts/portability/export-policy.mjs';

export const departed = {id: 'business-surveyor', name: 'Former surveyor', email: 'surveyor@example.test', role: 'member', invite: 2};
export const colleague = {id: 'business-planner', name: 'Planner', email: 'planner@example.test', role: 'member', invite: 1};

// The signer and its trust binding exist only in these local installations.
const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
const trust = {v: 1, issuer: 'https://business.example.test', audience: 'self-host', subject: 'survey-office',
 keys: {survey: await crypto.subtle.exportKey('jwk', pair.publicKey)}};
export const bindings = {RER_BUSINESS_TRUST: JSON.stringify(trust)};
export async function publish(h, rev, team, expected = 200) {
 const iat = seconds();
 const settings = await signJws(pair.privateKey, 'survey', 'rer-business-settings+jwt', {
  v: 1, iss: trust.issuer, aud: trust.audience, sub: trust.subject, business: 'Survey office',
  email: h.vars.OWNER_EMAIL, jti: randomUUID(), iat, exp: iat + 300, rev, values: {}, logo: null, team,
 });
 const response = await h.raw('/api/rer/business-settings', null, {settings});
 assert.equal(response.status, expected);
 return response.json();
}
export const roster = async h => (await h.sql('SELECT email FROM bs_team ORDER BY email')).results.map(row => row.email);
export const storedTeam = async h => JSON.parse((await h.sql('SELECT document FROM bs_settings')).results[0].document).team;
export async function archiveTo(source, destination, name) {
 const storage = await source.storage();
 const archive = join(source.directory, name);
 await exportArchive(await createPortability({...storage, policy: await createPolicy(storage)}), archive, transient);
 const retained = new Set();
 for await (const record of fileRecords(archive)) {
  if (record.kind!=='part') continue;
  for (const item of record.items) if (item.kind==='row' && JSON.stringify(item.row).toLowerCase().includes(departed.email)) {
   retained.add(`${item.table} ${item.row.kind ?? ''} ${Object.keys(item.row).filter(k=>String(item.row[k]).toLowerCase().includes(departed.email))}`);
  }
 }
 assert.deepEqual([...retained], [], 'archived material must not retain the departed address');
 await importArchive(await createPortability({...await destination.storage(), policy}), archive, transient);
}
