import assert from 'node:assert/strict';
import {archiveTo, bindings, colleague, departed, publish, roster, storedTeam} from './business-fixture.mjs';
import {emailDigest,idDigest} from '../../src/modules/business-settings/retire.ts';
import {harness} from './harness.mjs';

export async function identityCustodyJourney() {
 const h = await harness({bindings});
 try {
  await h.raw('/auth/bootstrap', null, {token:h.vars.SETUP_TOKEN,displayName:'Owner'});
  const owner = await h.signIn(h.vars.OWNER_EMAIL);
  await h.api('/people', owner, {action:'invite', email:departed.email, name:'Local teammate'});
  const original = await h.signIn(departed.email, true);
  await h.api('/files', original);
  await publish(h, 1, [departed, colleague]);
  const planner = await h.signIn(colleague.email, true);
  const rows = async (sql, ...args) => (await h.sql(sql,...args)).results;
  assert.deepEqual(await rows('SELECT operator_id,state FROM bs_team WHERE email=?',departed.email), [{operator_id:null,state:'conflict'}]);
  const erase = () => h.api('/erasure', owner, {email:departed.email, confirm:departed.email});
  const mixed = departed.email.toUpperCase();
  const hold = await h.api('/erasure/holds', owner, {scope:'identity',subject:' '+mixed+' ', reason:"Preserve survey correspondence for '"+mixed+"'."});
  assert.equal(hold.subject,departed.email);
  const otherHold = await h.api('/erasure/holds', owner, {scope:'identity',subject:colleague.email,reason:'Keep the planner record'});
  // A stored hold created before normalized comparison must also block erasure.
  await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.subject',?) WHERE id=?", ' '+mixed+' ',hold.id);
  assert.equal((await erase()).payload.state,'held');
  assert.deepEqual(await storedTeam(h), [departed,colleague]);
  await h.api('/erasure/holds',owner,{...hold,active:false});
  const first = await erase();
  assert.equal(first.payload.state,'complete');
  assert.deepEqual(await roster(h),[colleague.email]);
  assert.deepEqual(await storedTeam(h),[colleague]);
  assert.equal((await h.raw('/api/chest/files',original)).status,401);
  const checkHolds = async env => {
   const records = (await env.sql("SELECT id,payload FROM chest_records WHERE kind IN ('erasure-hold','erasure')")).results;
   assert.ok(!JSON.stringify(records).toLowerCase().includes(departed.email));
   const released = JSON.parse(records.find(r=>r.id===hold.id).payload);
   assert.equal(released.active,false);
   assert.match(released.reason,/^Preserve survey correspondence for 'Erased person [a-f0-9]{12}'\.$/);
   const held = records.map(r=>JSON.parse(r.payload)).find(p=>p.state==='held');
   assert.equal(held.targets.find(t=>t.store==='preservation hold').detail,released.reason);
   assert.deepEqual(JSON.parse(records.find(r=>r.id===otherHold.id).payload), {scope:'identity',subject:colleague.email,reason:otherHold.reason,active:true});
  };
  const keys = [await emailDigest(departed.email),await idDigest(departed.id)].sort();
  const expected = (id,invite) => keys.map(digest=>({digest,invite,erasure_id:id}));
  const markers = () => rows('SELECT digest,invite,erasure_id FROM bs_retired ORDER BY digest');
  assert.deepEqual(await markers(),expected(first.id,departed.invite));
  await checkHolds(h);
  const restored = await harness({bindings});
  try {
   await archiveTo(h,restored,'local-conflict.rer');
   await checkHolds(restored);
   await restored.raw('/auth/bootstrap',null,{token:restored.vars.SETUP_TOKEN,displayName:'Restored owner'});
   assert.deepEqual((await publish(restored,1,[departed])).retired,[departed.email]);
   assert.deepEqual(await storedTeam(restored),[]);
   assert.equal(restored.mails.length,0);
  } finally {await restored.close();}
  const sent = h.mails.length;
  assert.deepEqual((await publish(h,2,[departed,colleague])).retired,[departed.email]);
  assert.equal(h.mails.length,sent);
  await publish(h,3,[{...departed,invite:3},colleague]);
  assert.equal(h.mails.length,sent+1);
  const replacement = await h.signIn(departed.email,true);
  await h.api('/files',replacement);
  const second = await erase();
  assert.equal(second.payload.state,'complete');
  assert.notEqual(second.id,first.id);
  for (const receipt of [first,second]) {
   assert.equal((await rows("SELECT COUNT(*) AS n FROM oa_operators WHERE status='inactive' AND email=?", 'erased-'+receipt.id+'@deleted.invalid'))[0].n,1);
  }
  assert.equal((await h.raw('/api/chest/files',replacement)).status,401);
  assert.equal((await h.raw('/api/chest/files',original)).status,401);
  assert.equal((await h.raw('/api/chest/files',planner)).status,200);
  assert.deepEqual(await roster(h),[colleague.email]);
  assert.deepEqual(await storedTeam(h),[colleague]);
  assert.deepEqual(await markers(),expected(second.id,3));
  const latest = h.mails.length;
  assert.deepEqual((await publish(h,4,[{...departed,invite:3},colleague])).retired,[departed.email]);
  assert.equal(h.mails.length,latest);
  assert.deepEqual(await rows('SELECT DISTINCT actor FROM bs_audit'),[{actor:h.vars.OWNER_EMAIL}]);
  console.log('Conflicting local teammate, mixed-case hold and fresh restore, two erasures, retired invitations and unrelated planner passed.');
 } finally {await h.close();}
}
