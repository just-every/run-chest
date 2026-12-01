import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {harness} from './harness.mjs';

const deployed=JSON.parse(await readFile('deploy.json','utf8'));
const built=JSON.parse(await readFile('dist/server/wrangler.json','utf8'));
assert.ok(built.triggers?.crons?.length,'the built Worker declares a schedule');
assert.deepEqual(built.triggers.crons,deployed.crons,'local and hosted Workers run the same schedule');

const h=await harness();
try {
 assert.equal((await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Owner'})).status,303);
 const owner=await h.signIn(h.vars.OWNER_EMAIL), email='staff@example.test', viewerEmail='viewer@example.test';
 assert.equal((await h.fetch('/setup',{
  method:'POST',headers:{cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},
  body:'confirm=yes',
 })).status,303);
 for(const address of [email,viewerEmail])await h.api('/people',owner,{action:'invite',email:address,name:address});
 const staff=await h.signIn(email,true), viewer=await h.signIn(viewerEmail,true);
 const group=await h.api('/groups',owner,{name:'Library editors',members:[email]});
 const collection=await h.api('/collections',owner,{name:'Certificates'});
 const schema=await h.api('/schemas',owner,{name:'Certificate',fields:[]});
 const publish=(title,reviewDate,expiryDate='')=>h.api('/documents',owner,{
  title,reviewDate,expiryDate,collection:collection.id,schema:schema.id,owner:h.vars.OWNER_EMAIL,reviewer:email,
  filename:'original.txt',base64:Buffer.from('retained original').toString('base64'),
 });
 const lifecycle=(doc,cookie,input,status=200)=>h.api(`/documents/${doc.id}/lifecycle`,cookie,input,status);
 const remind=(doc,days)=>lifecycle(doc,staff,{action:'reminder',days});
 const grants=(doc,entries)=>h.api(`/documents/${doc.id}/grants`,owner,{grants:entries});
 const editor={principal:email,role:'editor'};
 const tick=async at=>assert.equal((await h.scheduled(at)).outcome,'ok');
 const notices=async cookie=>(await h.api('/notices',cookie)).filter(n=>n.payload.document);

 const both=await publish('Renewal certificate','2029-05-10','2029-05-12');
 const completed=await publish('Independent checks','2029-05-10','2029-05-10');
 const revoked=await publish('Restricted certificate','2029-05-10');
 const disabled=await publish('Reminder turned off','2029-05-10');
 const expired=await publish('Missed lead window','2029-05-10');
 for(const doc of [both,completed,disabled,expired])await grants(doc,[editor,{principal:viewerEmail,role:'reader'}]);
 await grants(revoked,[{principal:group.id,role:'editor'}]);

 const pagePath=`/app/documents/${both.id}`, page=await h.raw(pagePath,staff);
 assert.equal(page.status,200);
 assert.match(await page.text(),/Review and expiry reminders/);
 assert.doesNotMatch(await (await h.raw(pagePath,viewer)).text(),/Save reminder/);
 await lifecycle(both,viewer,{action:'reminder',days:3},404);
 await lifecycle(both,staff,{action:'reminder',days:1.5},400);
 await lifecycle(both,staff,{action:'reminder',days:366},400);
 const form=new FormData();
 for(const [key,value] of Object.entries({path:`/documents/${both.id}/lifecycle`,returnTo:pagePath,action:'reminder',days:'3'}))form.set(key,value);
 const saved=await h.fetch('/app/action',{method:'POST',headers:{cookie:staff,origin:h.origin},body:form});
 assert.equal(saved.status,303);
 assert.equal(saved.headers.get('location'),pagePath);
 assert.deepEqual((await h.api(`/documents/${both.id}`,staff)).payload.reminder,{days:3,recipient:email});

 for(const doc of [completed,revoked,disabled,expired])await remind(doc,3);
 await lifecycle(completed,staff,{action:'complete',kind:'review',evidence:'Verified the current certificate'});
 await remind(disabled,null);
 await h.api(`/groups/${group.id}/members`,owner,{action:'remove',email});
 await h.api(`/documents/${revoked.id}`,staff,undefined,404);
 // This record's only available tick will be on the due date.
 await grants(expired,[]);

 const mails=h.mails.length;
 await tick('2029-05-06T23:45:00Z');
 assert.deepEqual(await notices(staff),[]);
 await Promise.all([tick('2029-05-07T00:00:00Z'),tick('2029-05-07T00:00:00Z')]);
 const first=await notices(staff);
 assert.deepEqual(first.map(n=>[n.payload.document,n.payload.type]).sort(),[
  [both.id,'document.review.reminder'],[completed.id,'document.expiry.reminder'],
 ].sort());
 assert.ok(first.every(n=>n.payload.at==='2029-05-07T00:00:00.000Z'));
 assert.deepEqual(await notices(owner),[]);
 assert.deepEqual(await notices(viewer),[]);
 const inbox=await h.raw('/app/notices',staff), html=await inbox.text();
 assert.equal(inbox.status,200);
 assert.match(html,/Review reminder/);
 assert.match(html,/Expiry reminder/);
 assert.equal((html.match(/<strong>New<\/strong>/g)??[]).length,2);
 assert.ok(html.includes(`href="${pagePath}">Open Library record</a>`));
 assert.doesNotMatch(html,/Restricted certificate|Reminder turned off/);

 await h.stop();await h.start();
 await tick('2029-05-07T00:15:00Z');
 assert.deepEqual(await notices(staff),first,'the persisted notices survive restart without duplicates');
 assert.deepEqual(await h.api('/notices/read',staff,{}),{read:2});
 assert.doesNotMatch(await (await h.raw('/app/notices',staff)).text(),/<strong>New<\/strong>/);
 await tick('2029-05-09T12:00:00Z');
 const after=await notices(staff);
 assert.equal(after.length,3);
 assert.equal(after[0].payload.document,both.id);
 assert.equal(after[0].payload.type,'document.expiry.reminder');
 assert.match(after[0].payload.message,/2029-05-12/);
 assert.equal(after[0].payload.read,false);
 assert.ok(after.slice(1).every(n=>n.payload.read));
 await tick('2029-05-09T12:15:00Z');
 assert.deepEqual(await notices(staff),after);

 await grants(expired,[editor]);
 await grants(both,[]);
 await tick('2029-05-10T00:00:00Z');
 await h.api(`/groups/${group.id}/members`,owner,{action:'add',email});
 await h.api(`/documents/${revoked.id}`,staff);
 assert.deepEqual((await notices(staff)).map(n=>n.payload.document),[completed.id]);
 assert.doesNotMatch(await (await h.raw('/app/notices',staff)).text(),/Renewal certificate/);
 assert.equal(h.mails.length,mails,'Library reminders are in-app only');
 console.log('FOLLOW-001 Library reminders passed');
} finally {
 await h.close();
}
