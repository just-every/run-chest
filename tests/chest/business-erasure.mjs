import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {archiveTo, bindings, colleague, departed, publish, roster, storedTeam} from './business-fixture.mjs';
import {harness} from './harness.mjs';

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
  const held = await erase();
  assert.equal(held.payload.state, 'held');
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

  const restored = await harness({bindings});
  try {
   await archiveTo(source, restored, 'after-erasure.rer');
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
  const legacyRoster = async () => {
   await source.sql('DELETE FROM bs_retired WHERE erasure_id=?', receipt.id);
   await source.sql("INSERT INTO bs_team(email,operator_id,invite,state,business_id,business_role) VALUES(?,?,?,'active',?,?)",
    departed.email, binding.operator_id, departed.invite, departed.id, departed.role);
   await source.sql("UPDATE bs_settings SET document=json_set(document,'$.team',json(?))", JSON.stringify([departed, colleague]));
   const legacyAlias = 'erased-' + createHash('sha256').update(departed.email).digest('hex') + '@deleted.invalid';
   await source.sql('UPDATE oa_operators SET email=? WHERE id=?', legacyAlias, binding.operator_id);
  };
  await legacyRoster();
  const oldReason = "Hold for '" + departed.email.toUpperCase() + "'";
  await source.sql("UPDATE chest_records SET payload=json_set(payload,'$.subject',?,'$.reason',?) WHERE id=?", ' '+departed.email.toUpperCase()+' ',oldReason,hold.id);
  await source.sql("UPDATE chest_records SET payload=json_set(payload,'$.targets[0].detail',?) WHERE id=?",oldReason,held.id);
  const recovered = await harness({bindings});
  try {
   await archiveTo(source, recovered, 'before-roster-reconciliation.rer');
   assert.deepEqual(await roster(source), [colleague.email, departed.email]);
   assert.deepEqual(await roster(recovered), []);
   assert.equal((await recovered.sql("SELECT count(*) AS n FROM bs_retired WHERE invite=? AND erasure_id=?", departed.invite, receipt.id)).results[0].n, 3);
   const restoredReason = (await recovered.sql("SELECT json_extract(payload,'$.reason') AS reason FROM chest_records WHERE id=?",hold.id)).results[0].reason;
   assert.match(restoredReason,/^Hold for 'Erased person [a-f0-9]{12}'$/);
   assert.equal((await recovered.sql("SELECT json_extract(payload,'$.targets[0].detail') AS detail FROM chest_records WHERE id=?",held.id)).results[0].detail,restoredReason);
   await recovered.raw('/auth/bootstrap', null, {token: recovered.vars.SETUP_TOKEN, displayName: 'Recovered owner'});
   const stale = await publish(recovered, 1, [departed]);
   assert.deepEqual(stale.retired, [departed.email]);
   assert.deepEqual(await storedTeam(recovered), []);
   assert.equal(recovered.mails.length, 0);
   const higher = await publish(recovered, 2, [{...departed, invite: departed.invite + 1}]);
   assert.deepEqual(higher.team, [{email: departed.email, state: 'invited'}]);
   assert.equal(recovered.mails.length, 1);
   const returning = await recovered.signIn(departed.email, true);
   assert.equal((await recovered.raw('/api/chest/files', returning)).status, 200);
   assert.equal((await source.sql("SELECT actor FROM bs_audit WHERE action='edited'")).results[0].actor, marker);
  } finally { await recovered.close(); }
  assert.deepEqual((await publish(source, 5, [departed, colleague])).retired, [departed.email]);
  assert.deepEqual(await roster(source), [colleague.email]);
  assert.deepEqual(await storedTeam(source), [colleague]);
  assert.equal((await source.sql('SELECT status FROM oa_operators WHERE id=?', binding.operator_id)).results[0].status, 'inactive');
  assert.equal(source.mails.length, sent);
  // A higher first listing on the upgraded source uses the same invitation
  // floor, even when no export has created the retirement markers yet.
  await source.sql('DELETE FROM bs_retired');
  await legacyRoster();
  const higherFirst = await publish(source, 6, [{...departed,invite:3}, colleague]);
  assert.equal(higherFirst.team.find(m=>m.email===departed.email).state,'invited');
  assert.deepEqual(await storedTeam(source),[{...departed,invite:3},colleague]);
  assert.equal(source.mails.length,sent+1);
  const returning = await source.signIn(departed.email,true);
  assert.equal((await source.raw('/api/chest/files',returning)).status,200);
  assert.deepEqual((await publish(source,7,[departed,colleague])).retired,[departed.email]);
  assert.equal(source.mails.length,sent+1);
 } finally { await source.close(); }
 console.log('Business roster retirement, signed revision replay and fresh invitation after archive restore passed.');
}
