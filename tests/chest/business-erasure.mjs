import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createPortability} from '@runeditrun/rer/modules/portability';
import {exportArchive, importArchive} from '@runeditrun/rer/internal/modules/portability/files.mjs';
import {policy, transient} from '../../scripts/portability/policy.mjs';
import {seconds, signJws} from '../../src/modules/agent-door/conformance/crypto.mjs';
import {harness} from './harness.mjs';

const departed = {id: 'business-surveyor', name: 'Former surveyor', email: 'surveyor@example.test', role: 'member', invite: 2};
const colleague = {id: 'business-planner', name: 'Planner', email: 'planner@example.test', role: 'member', invite: 1};

// The signer and its trust binding exist only in these local installations.
const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
const trust = {v: 1, issuer: 'https://business.example.test', audience: 'self-host', subject: 'survey-office',
 keys: {survey: await crypto.subtle.exportKey('jwk', pair.publicKey)}};
const bindings = {RER_BUSINESS_TRUST: JSON.stringify(trust)};
async function publish(h, rev, team, expected = 200) {
 const iat = seconds();
 const settings = await signJws(pair.privateKey, 'survey', 'rer-business-settings+jwt', {
  v: 1, iss: trust.issuer, aud: trust.audience, sub: trust.subject, business: 'Survey office',
  email: h.vars.OWNER_EMAIL, jti: randomUUID(), iat, exp: iat + 300, rev, values: {}, logo: null, team,
 });
 const response = await h.raw('/api/rer/business-settings', null, {settings});
 assert.equal(response.status, expected);
 return response.json();
}
const roster = async h => (await h.sql('SELECT email FROM bs_team ORDER BY email')).results.map(row => row.email);
const storedTeam = async h => JSON.parse((await h.sql('SELECT document FROM bs_settings')).results[0].document).team;
const portable = async h => createPortability({...await h.storage(), policy});

export async function businessErasureJourney() {
 const source = await harness({bindings});
 try {
  await source.raw('/auth/bootstrap', null, {token: source.vars.SETUP_TOKEN, displayName: 'Owner'});
  const owner = await source.signIn(source.vars.OWNER_EMAIL);
  await publish(source, 1, [departed, colleague]);
  const [binding] = (await source.sql('SELECT operator_id FROM bs_team WHERE email=?', departed.email)).results;
  const staff = await source.signIn(departed.email, true);
  await source.api('/files', staff);
  const erase = () => source.api('/erasure', owner, {email: departed.email, confirm: departed.email});
  const hold = await source.api('/erasure/holds', owner, {scope: 'identity', subject: departed.email, reason: 'Retain survey correspondence'});
  assert.equal((await erase()).payload.state, 'held');
  assert.deepEqual(await storedTeam(source), [departed, colleague]);
  await source.api('/erasure/holds', owner, {...hold, active: false});
  // Historical Business edits are attributed to both native IDs and addresses.
  await source.sql("INSERT INTO bs_audit(actor, action, changed_at) VALUES(?, 'edited', ?)", binding.operator_id, new Date().toISOString());
  await source.sql("INSERT INTO bs_overrides(field,value,actor,changed_at) VALUES('display_name', ?, ?, ?)", '"Survey office"', departed.email, new Date().toISOString());
  const receipt = await erase();
  assert.equal(receipt.payload.state, 'complete');
  assert.equal((await source.raw('/api/chest/files', staff)).status, 401);
  assert.deepEqual(await roster(source), [colleague.email], 'completed erasure retires the Business roster');
  assert.deepEqual(await storedTeam(source), [colleague]);
  const tombstones = (await source.sql('SELECT digest, invite, erasure_id FROM bs_retired ORDER BY digest')).results;
  assert.equal(tombstones.length, 2);
  for (const row of tombstones) {
   assert.match(row.digest, /^[a-f0-9]{64}$/);
   assert.equal(row.invite, departed.invite);
   assert.equal(row.erasure_id, receipt.id);
  }
  const marker = 'person:erased:' + receipt.id;
  assert.equal((await source.sql("SELECT actor FROM bs_audit WHERE action='edited'")).results[0].actor, marker);
  assert.equal((await source.sql("SELECT actor FROM bs_overrides WHERE field='display_name'")).results[0].actor, marker);
  const sent = source.mails.length;
  const replay = await publish(source, 1, [departed, colleague], 409);
  assert.deepEqual(replay.team.map(row => row.email), [colleague.email]);
  assert.deepEqual((await publish(source, 2, [departed, colleague])).retired, [departed.email]);
  const moved = {...departed, email: 'moved@example.test'};
  assert.deepEqual((await publish(source, 3, [moved, colleague])).retired, [moved.email]);
  const {id, ...byAddress} = departed;
  assert.deepEqual((await publish(source, 4, [{...byAddress, invite: 1}, colleague])).retired, [byAddress.email]);
  assert.equal(source.mails.length, sent);
  assert.deepEqual(await storedTeam(source), [colleague]);

  const archive = join(source.directory, 'after-erasure.rer');
  await exportArchive(await portable(source), archive, transient);
  const restored = await harness({bindings});
  try {
   await importArchive(await portable(restored), archive, transient);
   assert.deepEqual(await roster(restored), []);
   assert.deepEqual((await restored.sql('SELECT * FROM bs_retired ORDER BY digest')).results, tombstones);
   assert.equal((await restored.raw('/auth/bootstrap', null, {token: restored.vars.SETUP_TOKEN, displayName: 'Restored owner'})).status, 303);
   const oldInvite = await publish(restored, 3, [departed]);
   assert.deepEqual(oldInvite.retired, [departed.email]);
   assert.deepEqual(oldInvite.team, []);
   assert.equal(restored.mails.length, 0);
   const invited = await publish(restored, 4, [{...departed, invite: 3}]);
   assert.deepEqual(invited.team, [{email: departed.email, state: 'invited'}]);
   assert.equal(restored.mails.length, 1);
   const newSession = await restored.signIn(departed.email, true);
   assert.equal((await restored.raw('/api/chest/files', newSession)).status, 200);
  } finally { await restored.close(); }

  // A pre-retirement Chest left the roster bound to the anonymized native ID.
  // Recreate that persisted shape, then reconcile via the next signed revision.
  await source.sql('DELETE FROM bs_retired WHERE erasure_id=?', receipt.id);
  await source.sql("INSERT INTO bs_team(email,operator_id,invite,state,business_id,business_role) VALUES(?,?,?,'active',?,?)",
   departed.email, binding.operator_id, departed.invite, departed.id, departed.role);
  await source.sql("UPDATE bs_settings SET document=json_set(document,'$.team',json(?))", JSON.stringify([departed, colleague]));
  assert.deepEqual((await publish(source, 5, [departed, colleague])).retired, [departed.email]);
  assert.deepEqual(await roster(source), [colleague.email]);
  assert.deepEqual(await storedTeam(source), [colleague]);
  assert.equal((await source.sql('SELECT status FROM oa_operators WHERE id=?', binding.operator_id)).results[0].status, 'inactive');
  assert.equal(source.mails.length, sent);
 } finally { await source.close(); }
 console.log('Business roster retirement, signed revision replay and fresh invitation after archive restore passed.');
}
