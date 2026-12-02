// SECURITY-003: device credentials, the sync journal and delegated incident review through the built Worker.
import assert from 'node:assert/strict';
import {harness} from './harness.mjs';

const h = await harness();
try {
 const uploaderEmail = 'uploader@example.test', reviewerEmail = 'security@example.test', outsiderEmail = 'outsider@example.test';
 await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Owner'});
 const owner = await h.signIn(h.vars.OWNER_EMAIL);
 await h.fetch('/setup',{method:'POST',headers:{cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'});
 for (const [email,name] of [[uploaderEmail,'Uploader'],[reviewerEmail,'Security reviewer'],[outsiderEmail,'Outsider']]) {
  await h.api('/people',owner,{action:'invite',email,name});
 }
 const uploader = await h.signIn(uploaderEmail,true), reviewer = await h.signIn(reviewerEmail,true), outsider = await h.signIn(outsiderEmail,true);
 const team = await h.api('/spaces',owner,{name:'Incident exercise',kind:'team'});
 await h.api(`/spaces/${team.id}/members`,owner,{members:[{principal:h.vars.OWNER_EMAIL,role:'manager'},{principal:uploaderEmail,role:'contributor'},{principal:reviewerEmail,role:'viewer'}]});
 const scope = await h.api('/groups',owner,{name:'Device users',members:[uploaderEmail]});
 await h.api('/administration/roles',owner,{email:reviewerEmail,role:'sharing-security',scope:'groups',groups:[scope.id]});

 const source = await h.api('/devices',uploader,{name:'First laptop',platform:'linux'});
 const other = await h.api('/devices',uploader,{name:'Second laptop',platform:'linux'});
 async function sync(device,path,method='GET',status=200) {
  const response = await h.fetch('/api/chest/sync'+path,{method,headers:{authorization:`Bearer ${device.token}`}});
  const body = await response.json();
  assert.equal(response.status,status,`${method} ${path}: ${body.error ?? ''}`);
  return body;
 }
 const rename = (device,item,name,status=200) => sync(device,`/items/${item.id}/move?`+new URLSearchParams({name}),'POST',status);
 const files = [];
 for (let n=0;n<11;n++) {
  files.push(await h.api('/items',uploader,{space:team.id,type:'file',name:`Report ${n}.txt`,base64:Buffer.from(`Sample report ${n}`).toString('base64')}));
 }
 const triggering = files[9], unaffected = files[10];
 const {cursor} = await sync(other,'/tree');

 // Twelve same-extension renames and repeated extension changes to one file do not count as a mass rename.
 for (let n=0;n<12;n++) await rename(source,files[0],`Draft ${n}.TXT`);
 await rename(source,files[0],'Report 0.tmp');
 await rename(source,files[0],'Report 0.log');
 await Promise.all([rename(source,files[0],'Report 0.changed'),rename(source,files[1],'Report 1.changed')]);
 for (let n=2;n<9;n++) await rename(source,files[n],`Report ${n}.changed`);
 assert.deepEqual(await h.api('/upload-protection',reviewer),[]);
 assert.equal((await rename(source,triggering,'Report 9.changed',423)).error,'suspect_rename_held');
 assert.equal((await rename(source,unaffected,'Paused attempt.txt',423)).error,'rename_source_paused');
 const update = await sync(other,`/changes?cursor=${cursor}`);
 assert.equal(update.changes.length,9);
 assert.ok(!update.changes.some(c=>c.id===triggering.id),'held rename never enters the sync journal');
 const current = (await h.api(`/items/${triggering.id}`,uploader)).item;
 assert.equal(current.name,'Report 9.txt');
 assert.equal(current.current,triggering.payload.current);

 const [incident] = await h.api('/upload-protection',reviewer);
 assert.equal(incident.actor,uploaderEmail);
 assert.equal(incident.device,source.device.id);
 assert.equal(incident.deviceName,'First laptop');
 assert.equal(incident.paused,true);
 assert.ok(Number.isFinite(Date.parse(incident.detectedAt)));
 assert.deepEqual(incident.changes.map(c=>c.name).sort(),files.slice(0,10).map((_,n)=>`Report ${n}.changed`));
 assert.deepEqual(incident.changes.map(c=>c.state),[...Array(9).fill('observed'),'held']);
 assert.deepEqual(await h.api('/upload-protection',outsider),[]);
 await h.api(`/upload-protection/${incident.id}`,outsider,undefined,403);
 await h.api('/administration/roles',owner,{email:outsiderEmail,role:'sharing-security',scope:'groups',groups:[scope.id]});
 const restricted = await h.api(`/upload-protection/${incident.id}`,outsider);
 assert.ok(restricted.changes.every(c=>c.name==='Restricted item'&&c.item===null&&c.before===null));
 for (const email of [uploaderEmail,reviewerEmail]) {
  assert.ok(h.mails.some(m=>[m.to].flat().includes(email)&&m.text.includes('triggering rename was held')));
 }
 const page = await h.raw('/app/upload-protection',reviewer);
 assert.equal(page.status,200);
 const html = await page.text();
 for (const value of ['First laptop','Uploads paused','Report 9.txt','Report 9.changed','Renamed before the pause']) assert.ok(html.includes(value));
 await h.stop();
 await h.start();
 assert.equal((await rename(source,triggering,'Report 9.changed',423)).error,'rename_source_paused');
 assert.equal((await rename(other,unaffected,'Approved report.log')).name,'Approved report.log');

 await h.api(`/upload-protection/${incident.id}`,reviewer,{action:'release'},403);
 await h.api(`/upload-protection/${incident.id}`,uploader,{action:'release'});
 const released = (await h.api(`/items/${triggering.id}`,uploader)).item;
 assert.equal(released.name,'Report 9.changed');
 assert.equal(released.current,triggering.payload.current,'releasing a rename adds no version');
 assert.equal((await rename(source,unaffected,'Still paused.txt',423)).error,'rename_source_paused');
 await h.api(`/upload-protection/${incident.id}`,reviewer,{action:'resume'});
 assert.equal((await rename(source,unaffected,'Resumed report.txt')).name,'Resumed report.txt');
 console.log('SECURITY-003 sync rename protection passed');
} finally {
 await h.close();
}
