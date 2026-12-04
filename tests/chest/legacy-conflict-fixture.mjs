// Real local identities, signed Business revisions and the harness mail recorder.
import assert from 'node:assert/strict';
import {colleague, departed, publish, storedTeam} from './business-fixture.mjs';
import {emailDigest, idDigest} from '../../src/modules/business-settings/retire.ts';

const local = {id:'business-local',email:'local@example.test',name:'Local colleague',role:'member',invite:4};
const others = [colleague,local];
const rows = async (h,sql,...args) => (await h.sql(sql,...args)).results;
const binding = (h,email) => rows(h,'SELECT operator_id,state,invite FROM bs_team WHERE email=?',email);
const markers = h => rows(h,'SELECT digest,invite,erasure_id FROM bs_retired ORDER BY digest');

export async function eraseLegacyConflict(h) {
 await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Owner'});
 const owner=await h.signIn(h.vars.OWNER_EMAIL);
 for(const person of [departed,local]) {
  await h.api('/people',owner,{action:'invite',email:person.email,name:person.name});
  await h.api('/files',await h.signIn(person.email,true));
 }
 await publish(h,1,[departed,...others]);
 const planner=await h.signIn(colleague.email,true);
 const [old]=await rows(h,'SELECT id FROM oa_operators WHERE email=?',departed.email);
 const hold=await h.api('/erasure/holds',owner,{scope:'identity',subject:colleague.email,reason:'Preserve the planner correspondence'});
 const receipt=await h.api('/erasure',owner,{email:departed.email,confirm:departed.email});
 assert.equal(receipt.payload.state,'complete');
 assert.deepEqual(await binding(h,departed.email),[{operator_id:null,state:'conflict',invite:2}]);
 return {old:old.id,receipt:receipt.id,planner,owner,hold:hold.id,
  originalAudit:await rows(h,'SELECT id,actor,action FROM bs_audit ORDER BY id')};
}

export async function checkUpgradedConflict(h,prior,omitFirst=false) {
 const delivered=h.mails.length;
 let rev=2;
 if(omitFirst)await publish(h,rev++,others);
 const stale=await publish(h,rev++,[departed,...others]);
 assert.deepEqual(stale.retired,[departed.email]);
 assert.deepEqual(await storedTeam(h),others);
 assert.deepEqual(await binding(h,departed.email),[]);
 assert.deepEqual(await binding(h,local.email),[{operator_id:null,state:'conflict',invite:4}]);
 assert.deepEqual(await rows(h,'SELECT id FROM oa_operators WHERE email=?',departed.email),[]);
 assert.equal(h.mails.length,delivered);
 const floor=await markers(h);
 for(const digest of [await emailDigest(departed.email),await idDigest(departed.id)])
  assert.ok(floor.some(row=>row.digest===digest&&row.invite===2&&row.erasure_id===prior.receipt));
 assert.ok(floor.every(row=>row.invite===2&&row.erasure_id===prior.receipt));
 const renamed={...departed,email:'moved@example.test'};
 assert.deepEqual((await publish(h,rev++,[renamed,...others])).retired,[renamed.email]);
 const foreign=await import('./business-fixture.mjs?untrusted-signer');
 await foreign.publish(h,rev,[{...departed,invite:3},...others],403);
 assert.deepEqual(await markers(h),floor);
 assert.equal(h.mails.length,delivered);
 const returned=await publish(h,rev,[{...departed,invite:3},...others]);
 assert.equal(returned.team.find(m=>m.email===departed.email)?.state,'invited');
 assert.equal(h.mails.length,delivered+1);
 const replacement=await h.signIn(departed.email,true);
 assert.equal((await h.raw('/api/chest/files',replacement)).status,200);
 assert.notEqual((await rows(h,'SELECT id FROM oa_operators WHERE email=?',departed.email))[0].id,prior.old);
 assert.deepEqual(await rows(h,'SELECT status FROM oa_operators WHERE id=?',prior.old),[{status:'inactive'}]);
 assert.equal((await h.raw('/api/chest/files',prior.planner)).status,200);
 const held=await h.api('/erasure',prior.owner,{email:colleague.email,confirm:colleague.email});
 assert.equal(held.payload.state,'held');
 assert.deepEqual(held.payload.targets.filter(t=>t.store==='preservation hold').map(t=>t.detail),['Preserve the planner correspondence']);
 for (const audit of prior.originalAudit)assert.deepEqual((await rows(h,'SELECT id,actor,action FROM bs_audit WHERE id=?',audit.id))[0],audit);
 console.log(`Legacy conflict (${omitFirst?'omitted first':'listed first'}): stale and renamed invitation 2 refused, untrusted 3 refused, 0 stale deliveries; signed 3 invited once, distinct native sign-in 200, old authority inactive, unrelated hold, conflict and Business audit preserved.`);
}
