// Everyday files through the public HTTP doors of the built Worker: team spaces, self-service trash, version history,
// item sharing with access requests and expiry, and the sync protocol a desktop client speaks with its device key.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {harness} from './harness.mjs';
import {syncTreeFlow} from './sync-tree-flow.mjs';
await syncTreeFlow();
const h=await harness(),b64=v=>Buffer.from(v).toString('base64'),sha=v=>createHash('sha256').update(v).digest('hex'),day=86_400_000;
const check=async(id,fn)=>{await fn();console.log(`${id} passed`)};
const people={};let space,personalOf={};
// The staff of one business: Ana (content manager), Ben (viewer), Cy (contributor), Mo (space manager), Dee and Eve
// (colleagues outside the space) and Fay (who leaves).
async function staff(){
 assert.equal((await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Owner'})).status,303);people.owner=await h.signIn(h.vars.OWNER_EMAIL);
 assert.equal((await h.fetch('/setup',{method:'POST',headers:{cookie:people.owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'})).status,303);
 for(const name of ['ana','ben','cy','mo','dee','eve','fay']){await h.api('/people',people.owner,{action:'invite',email:`${name}@example.test`,name:name[0].toUpperCase()+name.slice(1)});people[name]=await h.signIn(`${name}@example.test`,true);personalOf[name]=(await h.api('/files',people[name])).personal}
}
const mail=(to,pattern)=>h.mails.filter(m=>[m.to].flat().includes(to)&&pattern.test(m.text));
const upload=(who,input)=>h.api('/items',who,{type:'file',...input});
const bytesOf=async(who,item,version,status=200,query='?download=true')=>{const r=await h.raw(`/api/chest/items/${item}/bytes/${version}${query}`,people[who]);assert.equal(r.status,status,`${who} bytes ${r.status}`);return status===200?Buffer.from(await r.arrayBuffer()):r.json()};
const audit=async action=>(await h.api('/audit',people.owner)).filter(e=>e.action===action);
try{
 await staff();
 await check('Inherited item actions stay unknown',async()=>{
  const folder=await h.api('/items',people.ana,{space:personalOf.ana,type:'folder',name:'Dispatch sanity'});
  const post=action=>h.raw(`/api/chest/items/${folder.id}/${action}`,people.ana,{name:'Renamed dispatch sanity'});
  const unknown=await post('unknown-action'),unknownBody=await unknown.text();
  assert.equal(unknown.status,404,'an unregistered action is not found');
  assert.ok(unknownBody===JSON.stringify({error:'not_found'}),'unknown actions return only the public error');
  for(const action of ['constructor','__proto__','hasOwnProperty']){
   const response=await post(action),body=await response.text();
   assert.equal(response.status,unknown.status,`${action} has the unknown-action status`);
   assert.ok(body===unknownBody,`${action} has only the unknown-action response`);
   assert.ok(!Object.entries(h.vars).some(([key,value])=>body.includes(key)||(typeof value==='string'&&value.length>5&&body.includes(value))),`${action} exposes no binding names or values`);
  }
  const renamed=await post('rename');
  assert.equal(renamed.status,200,'a registered action still works');
  assert.ok((await renamed.json()).payload.name==='Renamed dispatch sanity','the registered rename takes effect');
 });
 await check('SPACE-001',async()=>{
  space=await h.api('/spaces',people.mo,{name:'Projects'});
  await h.api(`/spaces/${space.id}/members`,people.ana,{members:[]},403);
  await h.api(`/spaces/${space.id}/members`,people.mo,{members:[{principal:'mo@example.test',role:'manager'},{principal:'ana@example.test',role:'content_manager'},{principal:'ben@example.test',role:'viewer'},{principal:'cy@example.test',role:'contributor'}]});
  const client=await h.api('/items',people.ana,{space:space.id,type:'folder',name:'Client A'}),contracts=await h.api('/items',people.ana,{parent:client.id,type:'folder',name:'Contracts'});
  // Ordinary files need no document type, reviewer or approval.
  const terms=await upload(people.ana,{parent:contracts.id,name:'terms.txt',base64:b64('Payment terms net 30'),checksum:sha('Payment terms net 30')});
  assert.equal((await h.raw('/api/chest/items',people.ana,{parent:contracts.id,type:'file',name:'TERMS.txt',base64:b64('x')})).status,409,'case-insensitive names are unique in a folder');
  await h.api('/items',people.ben,{parent:contracts.id,type:'folder',name:'Mine'},403);
  const listing=await h.api(`/items/${client.id}`,people.ben);assert.deepEqual(listing.children.map(c=>c.name),['Contracts']);assert.equal(listing.can.download,true);assert.equal(listing.can.contribute,false);
  // A real space viewer can read the populated tree but cannot rename its folder or file, or administer people.
  const viewerState=async()=>({children:(await h.api(`/spaces/${space.id}`,people.mo)).children.map(c=>[c.id,c.name]),items:await Promise.all([client.id,contracts.id,terms.id].map(async key=>{const d=await h.api(`/items/${key}`,people.mo);return {item:d.item,versions:d.versions,children:d.children.map(c=>[c.id,c.name])}}))});
  const unchanged=await viewerState();
  assert.equal((await h.api(`/spaces/${space.id}`,people.ben)).role,'viewer');
  for(const item of [client,terms]){
   assert.equal((await h.api(`/items/${item.id}`,people.ben)).role,'viewer');
   await h.api(`/items/${item.id}/rename`,people.ben,{name:`Renamed ${item.payload.name}`},403);
   assert.deepEqual(await viewerState(),unchanged,'a refused rename keeps names, hierarchy and all retained versions');
  }
  assert.equal((await h.raw('/app/admin',people.ben)).status,403,'People & settings refuses a space viewer');
  assert.equal((await h.raw('/app/admin',people.owner)).status,200,'People & settings remains available to the owner');
  assert.deepEqual(await viewerState(),unchanged);
  assert.deepEqual(await bytesOf('ben',terms.id,terms.payload.current),Buffer.from('Payment terms net 30'));
  const privateFile=await upload(people.dee,{space:personalOf.dee,name:'Private counterpart.txt',base64:b64('Private counterpart original')});
  const concealed=await h.raw(`/app/items/${privateFile.id}`,people.ben),concealedPage=await concealed.text();
  assert.equal(concealed.status,200);assert.ok(concealedPage.includes('Request access'));assert.ok(!concealedPage.includes(privateFile.payload.name),'another space never reveals its private file name');
  // A restricted subfolder keeps out inherited members except managers.
  const hr=await h.api('/items',people.mo,{parent:client.id,type:'folder',name:'HR'}),salaries=await upload(people.mo,{parent:hr.id,name:'salaries.txt',base64:b64('confidential salaries')});
  const emails=Object.fromEntries(await Promise.all(['ana','ben','cy'].map(async name=>[name,(await h.api('/files',people[name])).me.email])));
  const inherited=await h.api(`/items/${salaries.id}`,people.ana);
  assert.equal(inherited.role,'content_manager');assert.ok(inherited.accessExplanation.some(reason=>reason.includes('content manager')&&reason.includes('Projects')));
  assert.equal(sha(await bytesOf('ana',salaries.id,salaries.payload.current)),sha('confidential salaries'));
  await h.api(`/items/${hr.id}/settings`,people.ana,{restricted:true},403);await h.api(`/items/${hr.id}/settings`,people.mo,{restricted:true});
  await h.api(`/items/${hr.id}`,people.ana,undefined,403);assert.equal((await h.api('/search?q=salaries',people.ana)).count,0);assert.equal((await h.api('/search?q=salaries',people.mo)).count,1);
  // The explanation follows the enforced path: a file grant cannot reveal its restricted parent.
  const group=await h.api('/groups',people.owner,{name:'Restricted reviewers',members:[emails.cy]});
  await h.api(`/items/${salaries.id}/shares`,people.mo,{principal:emails.ben,role:'commenter'});
  await h.api(`/items/${hr.id}/shares`,people.mo,{principal:group.id,role:'viewer'});
  const direct=await h.api(`/items/${salaries.id}`,people.ben),grouped=await h.api(`/items/${salaries.id}`,people.cy),manager=await h.api(`/items/${salaries.id}`,people.mo);
  assert.equal(direct.role,'commenter');assert.ok(direct.accessExplanation.some(reason=>reason.includes('commenter')&&reason.includes('your named access')&&reason.includes('salaries.txt')));
  assert.ok(direct.accessExplanation.some(reason=>reason.includes('Inherited access stops')&&reason.includes('on an ancestor')));
  assert.ok(!JSON.stringify(direct.accessExplanation).includes('HR'));assert.ok(!direct.path.some(node=>node.id===hr.id));
  assert.equal(grouped.role,'viewer');assert.ok(grouped.accessExplanation.some(reason=>reason.includes('viewer')&&reason.includes('Restricted reviewers')&&reason.includes('HR')));
  assert.ok(grouped.accessExplanation.some(reason=>reason.includes('Inherited access stops')));
  assert.ok(!grouped.accessExplanation.some(reason=>reason.includes('contributor')),'stopped space membership is not presented as current access');
  assert.equal(manager.role,'manager');assert.ok(manager.accessExplanation.some(reason=>reason.includes('manager')&&reason.includes('Projects')));assert.ok(manager.accessExplanation.some(reason=>reason.includes('space managers keep their access')));
  for(const name of ['ben','cy','mo'])assert.equal(sha(await bytesOf(name,salaries.id,salaries.payload.current)),sha('confidential salaries'));
  const restrictedConcealed=async name=>{
   for(const path of [`/api/chest/items/${hr.id}`,`/api/chest/items/${salaries.id}`,`/app/items/${salaries.id}`,`/api/chest/items/${salaries.id}/bytes/${salaries.payload.current}?download=true`]){
    const response=await h.raw(path,people[name]);assert.equal(response.status,path.startsWith('/app/')?200:403,`${name}: ${path}`);
    const body=await response.text();for(const hidden of ['HR','salaries.txt','confidential salaries','Restricted reviewers'])assert.ok(!body.includes(hidden),`${name}: no concealed name or original in ${path}`);
   }
  };
  await restrictedConcealed('ana');
  await h.api(`/groups/${group.id}/members`,people.owner,{action:'remove',email:emails.cy});await restrictedConcealed('cy');
  assert.equal((await h.api(`/items/${salaries.id}`,people.ben)).role,'commenter','group removal keeps an independent direct grant');
  await h.api(`/items/${salaries.id}/unshare`,people.mo,{principal:emails.ben});await restrictedConcealed('ben');
  await h.stop();await h.start();
  for(const name of ['ana','ben','cy'])await restrictedConcealed(name);
  assert.equal(sha(await bytesOf('mo',salaries.id,salaries.payload.current)),sha('confidential salaries'),'manager access and original survive revocation and restart');
  console.log('PROBE SPACE-001 point4: restricted nested file; inherited, direct, group and manager reads match explanations; direct and group revocation deny pages and bytes without concealed names before and after Worker restart');
  assert.equal((await h.api('/search?q=net%2030',people.ben)).results[0].id,terms.id);assert.equal((await h.api('/search?q=net%2030',people.dee)).count,0);
  // Moves need manage rights at the source; the stable ID and versions survive and access follows the destination.
  await h.api(`/items/${terms.id}/move`,people.cy,{parent:client.id},403);
  const moved=await h.api(`/items/${terms.id}/move`,people.ana,{parent:client.id});assert.equal(moved.id,terms.id);assert.deepEqual(moved.payload.versions,terms.payload.versions);
  await h.api(`/items/${terms.id}/move`,people.ana,{parent:hr.id},403);await h.api(`/items/${terms.id}/move`,people.ana,{parent:contracts.id});
  const copied=await h.api(`/items/${terms.id}/copy`,people.ana,{parent:client.id});assert.notEqual(copied.id,terms.id);assert.equal(copied.payload.versions[0].checksum,terms.payload.versions[0].checksum);assert.equal(copied.payload.versions[0].arrival,'copy');
  space.client=client.id;space.contracts=contracts.id;space.terms=terms.id;space.hr=hr.id;
 });
 await check('CHEST-13',async()=>{
  const tree=async who=>{const c=await h.api(`/items/${space.client}`,people[who]),inner=await h.api(`/items/${space.contracts}`,people[who]),file=await h.api(`/items/${space.terms}`,people[who]);return {children:c.children.map(x=>x.id),inner:inner.children.map(x=>x.id),versions:file.versions.map(v=>[v.id,v.checksum])}};
  const before=await tree('ana'),link=await h.api(`/items/${space.terms}/links`,people.ana,{role:'viewer'});
  // A contributor may not trash; a content manager trashes her nested folder with no owner session involved.
  await h.api(`/items/${space.client}/trash`,people.cy,{},403);
  await h.api(`/items/${space.client}/trash`,people.ana,{});
  assert.ok((await h.api('/trash',people.ana)).some(t=>t.id===space.client&&t.mine&&t.name==='Client A'));
  await h.api(`/items/${space.terms}`,people.ben,undefined,404);assert.equal((await h.api('/search?q=net%2030',people.ben)).count,0);await bytesOf('ben',space.terms,before.versions[0][0],404);
  assert.ok(!(await h.api('/trash',people.ben)).some(t=>t.id===space.client),'a viewer sees nobody else\'s trash');
  await h.api(`/items/${space.client}/restore`,people.ben,{},403);
  // While trashed, the link is removed; restoring never brings it back.
  await h.api(`/links/${link.link.id}`,people.ana,{remove:true});
  await h.api(`/items/${space.client}/restore`,people.ana,{});
  assert.deepEqual(await tree('ana'),before,'tree, version IDs, hashes and stable IDs are identical after restore');
  await h.api('/links/open',people.dee,{token:link.url.split('/s/')[1]},404);
  assert.equal((await audit('item.trash')).filter(e=>e.object_id===space.client).length,1);const restored=(await audit('item.restore')).filter(e=>e.object_id===space.client);assert.equal(restored.length,1);assert.equal(restored[0].actor,'ana@example.test');assert.equal(JSON.parse(restored[0].detail).outcome,'restored');
  // A space manager sees and restores what another member trashed.
  const notes=await upload(people.cy,{space:space.id,name:'notes.txt',base64:b64('meeting notes')});await h.api(`/items/${notes.id}/trash`,people.ana,{});
  assert.ok((await h.api('/trash',people.mo)).some(t=>t.id===notes.id&&!t.mine&&t.managed));await h.api(`/items/${notes.id}/restore`,people.cy,{},403);await h.api(`/items/${notes.id}/restore`,people.mo,{});
  // An admin restores across spaces without being a member; the item's name is not shown to them.
  await h.api(`/items/${notes.id}/trash`,people.ana,{});assert.equal((await h.api('/trash',people.owner)).find(t=>t.id===notes.id).name,null);await h.api(`/items/${notes.id}/restore`,people.owner,{});await h.api(`/items/${notes.id}`,people.owner,undefined,403);
  // Permanent removal is the manager's (ERASE-001): an editor is refused; the manager's erasure removes records and unshared bytes.
  const scrap=await upload(people.ana,{space:space.id,name:'scrap.txt',base64:b64('unique scrap bytes 9f2')});await h.api(`/items/${scrap.id}/trash`,people.ana,{});
  await h.api(`/items/${scrap.id}/erase`,people.ana,{},403);const receipt=await h.api(`/items/${scrap.id}/erase`,people.mo,{});
  assert.equal(receipt.payload.state,'complete');assert.deepEqual(receipt.payload.originals.removed,[sha('unique scrap bytes 9f2')]);await h.api(`/items/${scrap.id}`,people.mo,undefined,404);
  assert.equal(JSON.parse((await audit('item.trash')).find(e=>e.object_id===scrap.id).detail).erased,true,'erased item audit keeps the action and drops its details');
  // In a personal area the owning user erases their own trashed item; a governed record's editor restores what they trashed.
  const own=await upload(people.ben,{space:personalOf.ben,name:'draft.txt',base64:b64('ben draft')});await h.api(`/items/${own.id}/trash`,people.ben,{});await h.api(`/items/${own.id}/erase`,people.ben,{});
  const collection=await h.api('/collections',people.owner,{name:'Governed'}),schema=await h.api('/schemas',people.owner,{name:'Plain',fields:[]});
  await h.api(`/collections/${collection.id}/grants`,people.owner,{grants:[{principal:'ana@example.test',role:'editor'},{principal:'ben@example.test',role:'reader'}]});
  const record=await h.api('/documents',people.owner,{title:'Governed policy',collection:collection.id,schema:schema.id,fields:{},owner:h.vars.OWNER_EMAIL,reviewer:h.vars.OWNER_EMAIL,filename:'policy.txt',base64:b64('governed policy')});
  await h.api(`/documents/${record.id}/lifecycle`,people.ben,{action:'trash'},403);await h.api(`/documents/${record.id}/lifecycle`,people.ana,{action:'trash'});
  assert.ok((await h.api('/library?trash=true',people.ana)).documents.some(r=>r.id===record.id));await h.api(`/documents/${record.id}`,people.ben,undefined,404);
  await h.api(`/documents/${record.id}/lifecycle`,people.ben,{action:'restore'},403);await h.api(`/documents/${record.id}/lifecycle`,people.ana,{action:'restore'});await h.api(`/documents/${record.id}`,people.ben);
 });
 await check('VERSION-001',async()=>{
  const xlsx=n=>Buffer.concat([Buffer.from([0x50,0x4b,3,4]),Buffer.from(`budget workbook revision ${n}`)]);
  let file=await upload(people.ana,{space:space.id,name:'budget.xlsx',base64:b64(xlsx(1))});const v1=file.payload.current;
  file=await h.api(`/items/${file.id}/versions`,people.ana,{base64:b64(xlsx(2))});const v2=file.payload.current;
  file=await h.api(`/items/${file.id}/versions`,people.mo,{base64:b64(xlsx(3))});const v3=file.payload.current;
  const link=await h.api(`/items/${file.id}/links`,people.ana,{role:'viewer'});
  const device=await h.api('/devices',people.ana,{name:'Ana laptop',platform:'macos'}),sync=(path,init={})=>h.fetch('/api/chest'+path,{...init,headers:{authorization:`Bearer ${device.token}`,...init.headers}});
  const {cursor}=await(await sync('/sync/tree')).json();
  const history=await h.api(`/items/${file.id}`,people.cy);assert.deepEqual(history.versions.map(v=>[v.id,v.actor,v.size,v.arrival]),[[v3,'mo@example.test',xlsx(3).length,'upload'],[v2,'ana@example.test',xlsx(2).length,'upload'],[v1,'ana@example.test',xlsx(1).length,'upload']]);assert.ok(history.versions.every(v=>v.at&&v.checksum));
  assert.equal(sha(await bytesOf('cy',file.id,v2)),sha(xlsx(2)));
  await h.api(`/items/${file.id}/versions/${v2}/name`,people.cy,{name:'Before Q3 edits'});
  file=await h.api(`/items/${file.id}/versions/${v2}/restore`,people.cy,{});const v4=file.payload.versions.at(-1);
  assert.equal(file.payload.current,v4.id);assert.equal(v4.actor,'cy@example.test');assert.equal(v4.arrival,'restore');assert.equal(v4.restoredFrom,v2);assert.equal(v4.checksum,sha(xlsx(2)));assert.equal(file.payload.versions.find(v=>v.id===v2).name,'Before Q3 edits');
  for(const [v,n] of [[v1,1],[v2,2],[v3,3]])assert.equal(sha(await bytesOf('cy',file.id,v)),sha(xlsx(n)));
  // The existing link and stable ID serve the restored content.
  assert.equal((await h.api('/links/open',people.dee,{token:link.url.split('/s/')[1]})).item,file.id);const viaLink=await h.api(`/items/${file.id}`,people.dee);assert.equal(viaLink.item.current,v4.id);assert.equal(sha(await bytesOf('dee',file.id,v4.id)),sha(xlsx(2)));
  const feed=await(await sync(`/sync/changes?cursor=${cursor}`)).json();assert.ok(feed.changes,JSON.stringify(feed));assert.equal(feed.changes.find(c=>c.id===file.id).item.version.id,v4.id,'a synced client receives the restore as a remote change');
  // Viewers and commenters see history and download, but cannot restore or rename versions.
  await h.api(`/items/${file.id}/shares`,people.ana,{principal:'eve@example.test',role:'commenter'});
  for(const who of ['ben','eve']){assert.equal((await h.api(`/items/${file.id}`,people[who])).versions.length,4);assert.equal(sha(await bytesOf(who,file.id,v1)),sha(xlsx(1)));await h.api(`/items/${file.id}/versions/${v1}/restore`,people[who],{},403);await h.api(`/items/${file.id}/versions/${v1}/name`,people[who],{name:'x'},403)}
  assert.equal((await h.api(`/items/${file.id}`,people.ana)).versions.length,4);
  await h.api(`/spaces/${space.id}/settings`,people.mo,{noDownload:true});assert.equal((await bytesOf('ben',file.id,v1,403)).error,'download_restricted');await bytesOf('ben',file.id,v1,403,'');await bytesOf('cy',file.id,v1);await h.api(`/spaces/${space.id}/settings`,people.mo,{noDownload:false});
  // On a governed record the restored version is a new submission; the approved pointer moves only by approval.
  const collection=await h.api('/collections',people.owner,{name:'Approved budgets'}),schema=await h.api('/schemas',people.owner,{name:'Budget',fields:[]});
  await h.api(`/collections/${collection.id}/grants`,people.owner,{grants:[{principal:'cy@example.test',role:'editor'},{principal:'mo@example.test',role:'reviewer'}]});
  let doc=await h.api('/documents',people.owner,{title:'FY budget',collection:collection.id,schema:schema.id,fields:{},owner:h.vars.OWNER_EMAIL,reviewer:'mo@example.test',filename:'fy1.txt',base64:b64('fy one')});doc=await h.api(`/documents/${doc.id}/versions`,people.owner,{filename:'fy2.txt',base64:b64('fy two')});
  doc=await h.api(`/documents/${doc.id}/review/${doc.payload.versions[1].id}`,people.mo,{action:'approve'});
  doc=await h.api(`/documents/${doc.id}/history/${doc.payload.versions[0].id}/restore`,people.cy,{});const restoredDoc=doc.payload.versions.at(-1);
  assert.equal(restoredDoc.state,'submitted');assert.equal(restoredDoc.checksum,sha('fy one'));assert.equal(doc.payload.approved,doc.payload.versions[1].id);
  const shown=(await h.api(`/items/${file.id}`,people.ben)).activity;assert.ok(shown.some(a=>a.action==='version.restore'&&a.actor==='cy@example.test'&&a.detail.source===v2));assert.ok(shown.some(a=>a.action==='version.name'));assert.ok(!shown.some(a=>a.action==='item.read'),'a viewer sees edits, not who viewed');
  assert.ok((await h.api(`/items/${file.id}`,people.cy)).activity.some(a=>a.action==='item.read'&&a.actor==='ben@example.test'),'a contributor sees who viewed');
  const restores=(await audit('version.restore')).filter(e=>e.object_id===file.id);assert.equal(restores.length,1);assert.equal(restores[0].actor,'cy@example.test');assert.equal(JSON.parse(restores[0].detail).source,v2);
 });
 await check('SHARE-004',async()=>{
  // Ana shares a personal file with Ben as commenter: in-app notice, email, Shared with me; he comments but cannot edit.
  const plan=await upload(people.ana,{space:personalOf.ana,name:'plan.txt',base64:b64('launch plan')});
  await h.api(`/items/${plan.id}/shares`,people.ana,{principal:'ben@example.test',role:'commenter',message:'Please review section 2'});
  const grants=(await audit('share.grant')).filter(e=>e.object_id===plan.id);
  assert.equal(grants.length,1,'the personal file share has one audit event');
  const shareGrant=grants[0],shareDetail=JSON.parse(shareGrant.detail);
  assert.equal(shareGrant.actor,'ana@example.test');assert.equal(shareGrant.object_id,plan.id);
  assert.equal(shareDetail.principal,'ben@example.test');assert.equal(shareDetail.role,'commenter');assert.equal(shareDetail.outcome,'succeeded');
  assert.ok((await h.api('/notices',people.ben)).some(n=>n.payload.type==='share'&&n.payload.item===plan.id&&n.payload.message.includes('Please review section 2')));
  assert.equal(mail('ben@example.test',new RegExp(`/app/items/${plan.id}`)).length,1);
  const shared=await h.api('/shared',people.ben);assert.equal(shared.find(s=>s.id===plan.id).sharer,'ana@example.test');assert.equal((await h.api('/shared?sharer=mo%40example.test',people.ben)).filter(s=>s.id===plan.id).length,0);assert.equal((await h.api(`/shared?from=2000-01-01&to=2000-01-02`,people.ben)).length,0);
  await h.api(`/items/${plan.id}/comments`,people.ben,{message:'Section 2 looks right'});await h.api(`/items/${plan.id}/versions`,people.ben,{base64:b64('edit')},403);
  // A shortcut in Ben's area grants nothing further.
  await h.api(`/items/${plan.id}/prefs`,people.ben,{shortcut:true});assert.ok((await h.api('/files',people.ben)).shortcuts.some(s=>s.id===plan.id&&s.role==='commenter'));
  // Dee opens the stable link without access: Request access, never the name; Ana approves at a lower role.
  const refused=await h.raw(`/api/chest/items/${plan.id}`,people.dee);assert.equal(refused.status,403);const refusal=await refused.text();assert.ok(!refusal.includes('plan.txt')&&refusal.includes('access_required'));
  const request=await h.api(`/items/${plan.id}/access-requests`,people.dee,{role:'editor',message:'I run the launch'});
  assert.ok(!JSON.stringify(await h.api(`/requests/${request.request}`,people.dee)).includes('plan.txt'));assert.ok(!JSON.stringify(await h.api('/requests',people.dee)).includes('plan.txt'));assert.equal((await h.api('/requests',people.ana)).decide.find(r=>r.id===request.request).itemName,'plan.txt');assert.equal(mail('ana@example.test',new RegExp(`/app/requests/${request.request}`)).length,1);
  await h.api(`/requests/${request.request}`,people.cy,{decision:'approve'},403);await h.api(`/requests/${request.request}`,people.ana,{decision:'approve',role:'viewer'});
  assert.ok((await h.api('/notices',people.dee)).some(n=>n.payload.type==='request.decision'&&n.payload.message.includes('was approved as viewer')));assert.equal(mail('dee@example.test',/approved as viewer/).length,1);
  const opened=await h.api(`/items/${plan.id}`,people.dee);assert.equal(opened.role,'viewer');await h.api(`/requests/${request.request}`,people.ana,{decision:'approve'},409);
  // A second request is declined from the share dialog's list; the requester is told.
  const second=await h.api(`/items/${plan.id}/access-requests`,people.cy,{role:'viewer'});assert.ok((await h.api(`/items/${plan.id}`,people.ana)).requests.some(r=>r.id===second.request));
  await h.api(`/requests/${second.request}`,people.ana,{decision:'decline'});assert.ok((await h.api('/notices',people.cy)).some(n=>n.payload.message.includes('declined')));await h.api(`/items/${plan.id}`,people.cy,undefined,403);
  // Fay leaves: her successor receives requests for her files. With no one holding share rights, admins decide.
  const fays=await upload(people.fay,{space:personalOf.fay,name:'vendors.txt',base64:b64('vendor list')});
  await h.api('/people',people.owner,{action:'offboard',email:'fay@example.test',to:'mo@example.test'});await h.api('/files',people.fay,undefined,401);
  const routed=await h.api(`/items/${fays.id}/access-requests`,people.dee,{role:'viewer'});assert.deepEqual((await h.api(`/requests/${routed.request}`,people.mo)).approvers,['mo@example.test']);
  const orphan=await upload(people.eve,{space:personalOf.eve,name:'orphan.txt',base64:b64('orphan')});await h.api('/people',people.owner,{action:'deactivate',email:'eve@example.test'});
  const toAdmins=await h.api(`/items/${orphan.id}/access-requests`,people.dee,{role:'viewer'});assert.deepEqual((await h.api(`/requests/${toAdmins.request}`,people.owner)).approvers,[h.vars.OWNER_EMAIL]);
  await h.api('/people',people.owner,{action:'reactivate',email:'eve@example.test'});people.eve=await h.signIn('eve@example.test');
  const spaceRequest=await h.api(`/items/${space.terms}/access-requests`,people.dee,{role:'viewer'});assert.deepEqual((await h.api(`/requests/${spaceRequest.request}`,people.mo)).approvers,['ana@example.test','mo@example.test']);
  // A departed team-space owner has no successor: the remaining manager receives and decides the request.
  const managed=await h.api('/spaces',people.eve,{name:'Manager fallback'});
  await h.api(`/spaces/${managed.id}/members`,people.eve,{members:[{principal:'eve@example.test',role:'manager'},{principal:'mo@example.test',role:'manager'}]});
  const inherited=await upload(people.eve,{space:managed.id,name:'synthetic-chest-1.txt',base64:b64('synthetic-chest-1')});
  await h.api('/people',people.owner,{action:'deactivate',email:'eve@example.test'});await h.api('/files',people.eve,undefined,401);
  const hidden=await h.raw(`/api/chest/items/${inherited.id}`,people.dee);assert.equal(hidden.status,403);assert.ok(!(await hidden.text()).includes(inherited.payload.name));
  const fallback=await h.api(`/items/${inherited.id}/access-requests`,people.dee,{role:'editor',message:'Please review my access'});
  const routedView=await h.api(`/requests/${fallback.request}`,people.mo);assert.deepEqual(routedView.approvers,['mo@example.test']);
  assert.equal((await h.api(`/requests/${fallback.request}`,people.dee)).itemName,null);
  assert.ok((await h.api('/notices',people.mo)).some(n=>n.payload.type==='request'&&n.payload.item===inherited.id&&n.payload.request===fallback.request));
  assert.equal(mail('mo@example.test',new RegExp(`/app/requests/${fallback.request}`)).length,1);
  const beforeGrant=(await h.api(`/items/${inherited.id}`,people.mo)).grants;
  await h.api(`/requests/${fallback.request}`,people.cy,{decision:'approve'},403);
  assert.deepEqual((await h.api(`/items/${inherited.id}`,people.mo)).grants,beforeGrant);await h.api(`/items/${inherited.id}`,people.dee,undefined,403);
  await h.api(`/requests/${fallback.request}`,people.mo,{decision:'approve',role:'viewer'});
  assert.ok((await h.api('/notices',people.dee)).some(n=>n.payload.request===fallback.request&&n.payload.message.includes('approved as viewer')));
  assert.equal(mail('dee@example.test',new RegExp(`/app/items/${inherited.id}`)).length,1);
  assert.equal((await h.api(`/items/${inherited.id}`,people.dee)).role,'viewer');assert.equal(sha(await bytesOf('dee',inherited.id,inherited.payload.current)),sha('synthetic-chest-1'));
  for(const [action,actor,expectedRole] of [['access.request','dee@example.test','editor'],['access.approve','mo@example.test','viewer']]){
   const events=(await audit(action)).filter(e=>e.object_id===inherited.id);assert.equal(events.length,1);assert.equal(events[0].actor,actor);
   const detail=JSON.parse(events[0].detail);assert.equal(detail.role,expectedRole);assert.equal(detail.outcome,'succeeded');
  }
  await h.api('/people',people.owner,{action:'reactivate',email:'eve@example.test'});people.eve=await h.signIn('eve@example.test');
  // Requests close after 30 days and the requester is told.
  await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.expiresAt',?) WHERE id=?",new Date(Date.now()-1000).toISOString(),spaceRequest.request);
  assert.equal((await h.api(`/requests/${spaceRequest.request}`,people.dee)).status,'expired');assert.ok((await h.api('/notices',people.dee)).some(n=>n.payload.type==='request.expired'));
  // Grant expiry: commenter on a space file for two days; the one-day notice reaches both, one extend moves it once.
  const device=await h.api('/devices',people.dee,{name:'Dee desktop',platform:'windows'}),hydrate=()=>h.fetch(`/api/chest/sync/items/${space.terms}/content`,{headers:{authorization:`Bearer ${device.token}`}});
  await h.api('/policy',people.ana,{maxGrantDays:10},403);await h.api('/policy',people.owner,{maxGrantDays:10});
  await h.api(`/items/${space.terms}/shares`,people.ana,{principal:'dee@example.test',role:'commenter',expires:new Date(Date.now()+30*day).toISOString().slice(0,10)},400);
  const until=new Date(Date.now()+2*day).toISOString().slice(0,10);await h.api(`/items/${space.terms}/shares`,people.ana,{principal:'dee@example.test',role:'commenter',expires:until});
  assert.equal((await hydrate()).status,200);await h.api(`/items/${space.terms}/comments`,people.dee,{message:'Noted'});
  const age=async ms=>{const at=new Date(Date.now()+ms).toISOString();await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.expires',?) WHERE id=?",at,`expiry:${space.terms}:dee@example.test`);await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.grants',(SELECT json_group_array(CASE WHEN json_extract(value,'$.principal')='dee@example.test' THEN json_set(value,'$.expires',?) ELSE json(value) END) FROM json_each(payload,'$.grants'))) WHERE id=?",at,space.terms)};
  await age(12*3600_000);await h.api('/files',people.mo);
  for(const who of ['ana','dee'])assert.equal((await h.api('/notices',people[who])).filter(n=>n.payload.type==='share.expiring'&&n.payload.item===space.terms).length,1,`${who} gets one expiry notice`);
  const grant=(await h.api(`/items/${space.terms}`,people.ana)).grants.find(g=>g.principal==='dee@example.test');
  const extended=await h.api(`/items/${space.terms}/extend`,people.ana,{principal:'dee@example.test',from:grant.expires});const moved=extended.payload.grants.find(g=>g.principal==='dee@example.test').expires;assert.equal(Date.parse(moved)-Date.parse(grant.expires),7*day);
  await h.api(`/items/${space.terms}/extend`,people.ana,{principal:'dee@example.test',from:grant.expires},409);
  await age(-1000);await h.api('/files',people.mo);
  await h.api(`/items/${space.terms}`,people.dee,undefined,403);await bytesOf('dee',space.terms,(await h.api(`/items/${space.terms}`,people.ana)).item.current,403);assert.equal((await hydrate()).status,403);await h.api(`/items/${space.terms}/comments`,people.dee,{message:'late'},403);
  assert.equal((await h.api('/search?q=net%2030',people.dee)).count,0);assert.ok(!(await h.api('/shared',people.dee)).some(s=>s.id===space.terms));
  assert.equal((await audit('share.expired')).filter(e=>e.object_id===space.terms).length,1);
  assert.equal((await h.api(`/items/${plan.id}`,people.dee)).role,'viewer','other grants are kept');
 });
 await check('RECOVER-001',async()=>{
  // A folder with history; then, after the recorded point, a rename, an overwrite, a deletion, a new file and removed sharing.
  const q3=await h.api('/items',people.mo,{space:space.id,type:'folder',name:'Q3'});let a=await upload(people.mo,{parent:q3.id,name:'a.txt',base64:b64('a one')});a=await h.api(`/items/${a.id}/versions`,people.ana,{base64:b64('a two')});
  const b=await upload(people.ana,{parent:q3.id,name:'b.txt',base64:b64('b original')}),link=await h.api(`/items/${b.id}/links`,people.ana,{role:'viewer'});await h.api(`/items/${q3.id}/shares`,people.mo,{principal:'dee@example.test',role:'viewer'});
  await new Promise(r=>setTimeout(r,25));const at=new Date().toISOString();await new Promise(r=>setTimeout(r,25));
  await h.api(`/items/${q3.id}/rename`,people.ana,{name:'Q3 old'});await h.api(`/items/${b.id}/versions`,people.ana,{base64:b64('b overwritten')});await h.api(`/items/${a.id}/trash`,people.ana,{});
  const c=await upload(people.cy,{parent:q3.id,name:'c.txt',base64:b64('c added later')});await h.api(`/links/${link.link.id}`,people.ana,{remove:true});await h.api(`/items/${q3.id}/unshare`,people.mo,{principal:'dee@example.test'});await h.api(`/items/${q3.id}/trash`,people.ana,{});
  await h.api('/rewind/preview',people.ben,{folder:q3.id,at},403);await h.api('/rewind/preview',people.dee,{space:space.id,at},404);
  const preview=await h.api('/rewind/preview',people.mo,{space:space.id,at}),kinds=key=>preview.changes.find(x=>x.id===key)?.kinds??[];
  assert.deepEqual(kinds(q3.id),['name','not trashed then']);assert.deepEqual(kinds(a.id),['not trashed then']);assert.deepEqual(kinds(b.id),['earlier version']);assert.deepEqual(kinds(c.id),['added since']);
  assert.equal(preview.sharing.restored,false);assert.ok(preview.sharing.removedSince.some(e=>e.action==='link.remove')&&preview.sharing.removedSince.some(e=>e.action==='share.remove'));
  await h.api('/rewind/apply',people.mo,{space:space.id,at,fingerprint:'stale'},409);
  // The space manager, not the installation owner, restores the selected content and keeps the new file.
  const result=await h.api('/rewind/apply',people.mo,{space:space.id,at,fingerprint:preview.fingerprint,items:[q3.id,a.id,b.id]});assert.deepEqual(result.applied.sort(),[q3.id,a.id,b.id].sort());
  assert.equal((await h.api(`/items/${q3.id}`,people.mo)).item.name,'Q3');const aNow=await h.api(`/items/${a.id}`,people.mo);assert.equal(sha(await bytesOf('mo',a.id,aNow.item.current)),sha('a two'));
  const bNow=await h.api(`/items/${b.id}`,people.mo);assert.equal(sha(await bytesOf('mo',b.id,bNow.item.current)),sha('b original'));assert.equal(bNow.versions.length,3,'later history is retained');assert.equal(sha(await bytesOf('mo',b.id,bNow.versions[1].id)),sha('b overwritten'));
  assert.equal((await h.api(`/items/${c.id}`,people.mo)).item.name,'c.txt');
  await h.api('/links/open',people.dee,{token:link.url.split('/s/')[1]},404);await h.api(`/items/${q3.id}`,people.dee,undefined,403);await h.api('/files',people.fay,undefined,401);
  assert.equal((await audit('rewind.apply')).at(-1).actor,'mo@example.test');
  // Below manager, a rewind covers only the person's own files; the same contributor restores a colleague's version under VERSION-001.
  assert.deepEqual((await h.api('/rewind/preview',people.cy,{folder:q3.id,at})).changes.map(x=>x.id),[c.id]);
  const colleague=await h.api(`/items/${b.id}/versions/${bNow.versions[1].id}/restore`,people.cy,{});assert.equal(colleague.payload.versions.at(-1).actor,'cy@example.test');
  // An admin previews a departed person's area (Fay's, now held by her successor) without being its owner.
  assert.equal((await h.api('/rewind/preview',people.owner,{space:personalOf.fay,at})).scope,`space:${personalOf.fay}`);await h.api('/rewind/preview',people.ana,{space:personalOf.fay,at},404);
  // A person rewinds their own personal area.
  const own=await upload(people.dee,{space:personalOf.dee,name:'own.txt',base64:b64('own v1')});const ownAt=new Date().toISOString();await new Promise(r=>setTimeout(r,25));await h.api(`/items/${own.id}/versions`,people.dee,{base64:b64('own v2')});
  const ownPlan=await h.api('/rewind/preview',people.dee,{space:personalOf.dee,at:ownAt});await h.api('/rewind/apply',people.dee,{space:personalOf.dee,at:ownAt,fingerprint:ownPlan.fingerprint});
  assert.equal(sha(await bytesOf('dee',own.id,(await h.api(`/items/${own.id}`,people.dee)).item.current)),sha('own v1'));
 });
 await check('TRANSFER-001 resumable upload',async()=>{
  // A 17 MB original in three parts: two arrive, the Worker restarts, and choosing the same file resumes with only the missing part.
  const big=Buffer.alloc(17*1024*1024+123);for(let i=0;i+4<=big.length;i+=4)big.writeUInt32LE(Math.imul(i,2654435761)>>>0,i);
  const begin={parent:space.contracts,name:'site-survey.bin',size:big.length,lastModified:1760000000000};
  await h.api('/uploads',people.ben,begin,403);await h.api('/uploads',people.ana,{...begin,size:4*1024**3+1},413);
  const u=await h.api('/uploads',people.ana,begin),slice=n=>big.subarray((n-1)*u.partSize,Math.min(n*u.partSize,big.length));
  const put=(n,who='ana',body=slice(n))=>h.fetch(`/api/chest/uploads/${u.id}/parts/${n}`,{method:'PUT',headers:{cookie:people[who],origin:h.origin,'content-type':'application/octet-stream'},body});
  assert.deepEqual(u.parts,[]);assert.equal((await put(1)).status,200);
  assert.equal((await put(2,'ana',big.subarray(0,10))).status,400,'a part of the wrong size is refused');assert.equal((await put(2,'cy',big.subarray(0,10))).status,404,"another person's upload");
  assert.equal((await put(2)).status,200);await h.api(`/uploads/${u.id}/complete`,people.ana,{},409);
  assert.ok(!(await h.api(`/items/${space.contracts}`,people.ana)).children.some(c=>c.name==='site-survey.bin'),'nothing is half-visible');
  await h.stop();await h.start();
  const again=await h.api('/uploads',people.ana,begin);assert.equal(again.id,u.id);assert.deepEqual(again.parts,[1,2]);assert.equal(again.received,2*u.partSize);
  assert.deepEqual((await h.api(`/uploads?parent=${space.contracts}`,people.ana)).map(x=>x.id),[u.id]);
  assert.equal((await put(3)).status,200);
  const done=await h.api(`/uploads/${u.id}/complete`,people.ana,{});assert.equal(done.state,'complete');assert.deepEqual((await h.api(`/uploads/${u.id}/complete`,people.ana,{})).result,done.result,'completing twice makes one file');
  const file=await h.api(`/items/${done.result.item}`,people.mo);assert.equal(file.versions.length,1);assert.equal(file.versions[0].checksum,sha(big));assert.equal(file.versions[0].size,big.length);
  assert.equal(sha(await bytesOf('mo',done.result.item,done.result.version)),sha(big),'the original streams back verified');
  assert.equal((await h.api(`/items/${space.contracts}`,people.ana)).children.filter(c=>c.name==='site-survey.bin').length,1);
  // A new version through the same door carries a stated checksum; a wrong one is refused before the file changes.
  const v2=Buffer.from('survey revised'),bad=await h.api('/uploads',people.cy,{item:done.result.item,name:'site-survey.bin',size:v2.length,checksum:sha('other')});
  assert.equal((await h.fetch(`/api/chest/uploads/${bad.id}/parts/1`,{method:'PUT',headers:{cookie:people.cy,origin:h.origin},body:v2})).status,200);await h.api(`/uploads/${bad.id}/complete`,people.cy,{},400);
  await h.api(`/uploads/${bad.id}/cancel`,people.cy,{});await h.api(`/uploads/${bad.id}`,people.cy,undefined,404);
  const good=await h.api('/uploads',people.cy,{item:done.result.item,name:'site-survey.bin',size:v2.length,checksum:sha(v2)});
  await h.fetch(`/api/chest/uploads/${good.id}/parts/1`,{method:'PUT',headers:{cookie:people.cy,origin:h.origin},body:v2});await h.api(`/uploads/${good.id}/complete`,people.cy,{});
  const after=await h.api(`/items/${done.result.item}`,people.mo);assert.equal(after.versions.length,2);assert.equal(after.versions[0].checksum,sha(v2));assert.equal(after.versions[1].checksum,sha(big));
 });
 await check('TRANSFER-002 folder resume matches the bytes and the actor',async()=>{
  const name='folder-original.txt',initial=Buffer.from('old bytes'),updated=Buffer.from('new bytes');
  const args={parent:space.contracts,name,size:initial.length,lastModified:1760000000000};
  const begin=bytes=>({...args,partsChecksum:sha(sha(bytes))});
  const put=(upload,body)=>h.fetch(`/api/chest/uploads/${upload.id}/parts/1`,{method:'PUT',headers:{cookie:people.ana,origin:h.origin,'content-type':'application/octet-stream'},body});
  const old=await h.api('/uploads',people.ana,begin(initial));
  assert.equal((await put(old,initial)).status,200);
  const changed=await h.api('/uploads',people.ana,begin(updated));
  assert.notEqual(changed.id,old.id);
  assert.deepEqual(changed.parts,[]);
  assert.equal((await put(changed,initial)).status,200);
  assert.equal((await h.api(`/uploads/${changed.id}/complete`,people.ana,{},400)).error,'checksum_mismatch');
  assert.ok(!(await h.api(`/items/${space.contracts}`,people.ana)).children.some(c=>c.name===name));
  assert.equal((await put(changed,updated)).status,200);
  const done=await h.api(`/uploads/${changed.id}/complete`,people.ana,{});
  assert.equal(sha(await bytesOf('ana',done.result.item,done.result.version)),sha(updated));
  assert.deepEqual((await h.api('/uploads',people.ana,{...begin(updated),lastModified:args.lastModified+1000})).result,done.result);
  assert.equal((await h.api('/uploads',people.ana,begin(initial),409)).error,'name_taken');
  assert.equal((await h.api('/uploads',people.cy,begin(updated),409)).error,'name_taken');
  await h.api(`/uploads/${old.id}/cancel`,people.ana,{});
 });
 await check('RECOVER-001 folder to a date',async()=>{
  // Harbor Freight on the 12th, then an overwrite, a deletion, a move out, a rename and a new file.
  const pause=()=>new Promise(r=>setTimeout(r,25)),f=await h.api('/items',people.ana,{space:space.id,type:'folder',name:'Harbor Freight'}),sub=await h.api('/items',people.ana,{parent:f.id,type:'folder',name:'Invoices'}),elsewhere=await h.api('/items',people.ana,{space:space.id,type:'folder',name:'Archive'});
  const quote=await upload(people.ana,{parent:f.id,name:'quote.txt',base64:b64('quote v1')}),invoice=await upload(people.ana,{parent:sub.id,name:'inv-1.txt',base64:b64('invoice one')}),notes=await upload(people.ana,{parent:f.id,name:'notes.txt',base64:b64('notes')});
  await pause();const at=new Date().toISOString();await pause();
  await h.api(`/items/${quote.id}/versions`,people.ana,{base64:b64('quote v2')});await h.api(`/items/${invoice.id}/trash`,people.ana,{});await h.api(`/items/${notes.id}/move`,people.ana,{parent:elsewhere.id});await h.api(`/items/${sub.id}/rename`,people.ana,{name:'Bills'});
  const late=await upload(people.ana,{parent:f.id,name:'late.txt',base64:b64('late')});
  const state=async()=>({quote:sha(await bytesOf('mo',quote.id,(await h.api(`/items/${quote.id}`,people.mo)).item.current)),invoice:(await h.raw(`/api/chest/items/${invoice.id}`,people.mo)).status,notes:(await h.api(`/items/${notes.id}`,people.mo)).item.parent,sub:(await h.api(`/items/${sub.id}`,people.mo)).item.name,late:(await h.raw(`/api/chest/items/${late.id}`,people.mo)).status});
  const changed={quote:sha('quote v2'),invoice:404,notes:elsewhere.id,sub:'Bills',late:200};assert.deepEqual(await state(),changed);
  await h.api('/rewind/preview',people.ben,{folder:f.id,at},403);
  const preview=await h.api('/rewind/preview',people.mo,{folder:f.id,at}),kinds=key=>preview.changes.find(x=>x.id===key)?.kinds??[];
  assert.deepEqual(kinds(quote.id),['earlier version']);assert.deepEqual(kinds(invoice.id),['not trashed then']);assert.deepEqual(kinds(notes.id),['place']);assert.deepEqual(kinds(sub.id),['name']);assert.deepEqual(kinds(late.id),['added since']);
  assert.deepEqual(await state(),changed,'a preview changes nothing');
  const applied=await h.api('/rewind/apply',people.mo,{folder:f.id,at,fingerprint:preview.fingerprint});
  assert.deepEqual(await state(),{quote:sha('quote v1'),invoice:200,notes:f.id,sub:'Invoices',late:404});
  assert.equal(sha(await bytesOf('mo',invoice.id,(await h.api(`/items/${invoice.id}`,people.mo)).item.current)),sha('invoice one'));
  // Undo returns each item to its state just before the restore, as new states; every version stays.
  await h.api(`/rewind/${applied.id}/undo`,people.ben,{},403);
  const undone=await h.api(`/rewind/${applied.id}/undo`,people.mo,{});assert.deepEqual(undone.restored.sort(),applied.applied.sort());assert.deepEqual(undone.skipped,[]);
  assert.deepEqual(await state(),changed);assert.equal((await h.api(`/items/${quote.id}`,people.mo)).versions.length,4);
  await h.api(`/rewind/${applied.id}/undo`,people.mo,{},409);
 });
 await check('SHARE-001 links for anyone',async()=>{
  // A signed-out recipient with no account: password, expiry, a download limit under parallel downloads, the audit,
  // a folder link that never reaches a restricted subfolder, Shared too widely with Make private, and one-click revoke.
  const out=(path,init={})=>h.fetch(path,init),page=async(path,cookie,status=200)=>{const r=await out(path,{headers:cookie?{cookie}:{}});assert.equal(r.status,status,`${path} ${r.status}`);return r.text()};
  const folder=await h.api('/items',people.mo,{space:space.id,type:'folder',name:'Deliveries'}),pdf=Buffer.from('%PDF-1.4 signed quote');
  const quote=await upload(people.ana,{parent:folder.id,name:'quote.pdf',base64:b64(pdf)}),internal=await h.api('/items',people.mo,{parent:folder.id,type:'folder',name:'Internal'});
  const secret=await upload(people.mo,{parent:internal.id,name:'margin.txt',base64:b64('our margin')});await h.api(`/items/${internal.id}/settings`,people.mo,{restricted:true});
  const expires=new Date(Date.now()+30*day).toISOString().slice(0,10),monthDay=new Date(`${expires}T12:00:00Z`).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  await h.api(`/items/${quote.id}/public-links`,people.ben,{limit:3},403);
  await h.api(`/items/${quote.id}/public-links`,people.ana,{password:'short'},400);
  const made=await h.api(`/items/${quote.id}/public-links`,people.ana,{password:'correct horse',expires,limit:3}),path=new URL(made.url).pathname;assert.match(path,/^\/l\/chest_pub_/);
  const gate=await page(path);assert.match(gate,/Enter the password/);assert.ok(!gate.includes('quote.pdf'),'the name stays behind the password');
  assert.equal((await out(`${path}/f/${quote.id}`)).status,401);
  const post=(body,headers={origin:h.origin})=>out(path,{method:'POST',headers:{...headers,'content-type':'application/x-www-form-urlencoded'},body});
  assert.equal((await post('password=wrong')).status,401);assert.equal((await post('password=correct+horse',{})).status,403,'a post from another origin is refused');
  const unlocked=await post('password=correct+horse');assert.equal(unlocked.status,303);const cookie=unlocked.headers.getSetCookie()[0].split(';')[0];
  const opened=await page(path,cookie);assert.match(opened,/quote\.pdf/);assert.match(opened,/3 of 3 downloads left/);
  // Five parallel downloads at a limit of three: exactly three get the bytes.
  const tries=await Promise.all(Array.from({length:5},()=>out(`${path}/f/${quote.id}`,{headers:{cookie}})));
  const got=tries.filter(r=>r.status===200);assert.equal(got.length,3,tries.map(r=>r.status).join());for(const r of got)assert.equal(sha(Buffer.from(await r.arrayBuffer())),sha(pdf));
  assert.ok(tries.filter(r=>r.status!==200).every(r=>r.status===410));assert.match(await page(path,cookie,410),/Download limit reached/);
  const listed=(await h.api(`/items/${quote.id}`,people.ana)).publicLinks.find(l=>l.id===made.link.id);assert.equal(listed.summary,`Expires ${monthDay} · 3 of 3 downloads · password`);
  const trail=(await h.api('/audit',people.owner)).filter(e=>e.actor==='anyone with the link');
  assert.equal(trail.filter(e=>e.action==='link.download'&&e.object_id===quote.id).length,3);assert.ok(trail.some(e=>e.action==='link.view'&&e.object_id===quote.id));assert.equal(trail.filter(e=>e.action==='link.password.refused').length,1);
  // A folder link with no password: the restricted subfolder never shows or downloads; an aged expiry ends it.
  const whole=await h.api(`/items/${folder.id}/public-links`,people.ana,{}),wpath=new URL(whole.url).pathname,listing=await page(wpath);
  assert.match(listing,/quote\.pdf/);assert.ok(!listing.includes('margin.txt')&&!listing.includes('Internal'));
  assert.equal((await out(`${wpath}/f/${secret.id}`)).status,404);assert.equal((await out(`${wpath}/f/${quote.id}`)).status,200);
  const short=await h.api(`/items/${quote.id}/public-links`,people.ana,{expires});await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.expires',?) WHERE id=?",new Date(Date.now()-1000).toISOString(),short.link.id);
  assert.match(await page(new URL(short.url).pathname,null,410),/Link expired/);assert.equal((await out(`${new URL(short.url).pathname}/f/${quote.id}`)).status,410);
  // Shared too widely lists the public folder link; Make private turns off its links and keeps the named people.
  await h.api(`/items/${folder.id}/shares`,people.ana,{principal:'dee@example.test',role:'viewer'});
  const wide=(await h.api('/links',people.ana)).wide.find(w=>w.item===folder.id);assert.ok(wide.links[0].reasons.includes('Never expires'));
  assert.ok(!(await h.api('/links',people.eve)).wide.some(w=>w.item===folder.id),'only people who can share it see it');
  await h.api(`/items/${folder.id}/make-private`,people.ben,{},403);await h.api(`/items/${folder.id}/make-private`,people.ana,{});
  assert.match(await page(wpath,null,410),/Link turned off/);assert.equal((await out(`${wpath}/f/${quote.id}`)).status,410);
  assert.equal((await h.api(`/items/${folder.id}`,people.dee)).role,'viewer');assert.equal((await h.api(`/items/${folder.id}`,people.ben)).role,'viewer');
  assert.ok(!(await h.api('/links',people.ana)).wide.some(w=>w.item===folder.id));
  // One Revoke ends a working link on the next request; trashing the file ends every link to it.
  const fresh=await h.api(`/items/${quote.id}/public-links`,people.ana,{}),fpath=new URL(fresh.url).pathname;assert.equal((await out(`${fpath}/f/${quote.id}`)).status,200);
  await h.api(`/public-links/${fresh.link.id}/revoke`,people.eve,{},403);await h.api(`/public-links/${fresh.link.id}/revoke`,people.ana,{});
  assert.equal((await out(`${fpath}/f/${quote.id}`)).status,410);assert.match(await page(fpath,null,410),/Link turned off/);
  const again=await h.api(`/items/${quote.id}/public-links`,people.ana,{}),apath=new URL(again.url).pathname;await h.api(`/items/${quote.id}/trash`,people.ana,{});
  assert.equal((await out(`${apath}/f/${quote.id}`)).status,404);await h.api(`/items/${quote.id}/restore`,people.ana,{});assert.equal((await out(`${apath}/f/${quote.id}`)).status,200);
  assert.equal((await audit('link.revoke')).filter(e=>e.object_id===quote.id).length,1);assert.equal((await audit('item.make-private')).filter(e=>e.object_id===folder.id).length,1);
 });
 await check('SHARE-002 file requests',async()=>{
  // Anyone with the request link uploads into the chosen folder with no account and sees nothing else there.
  const folder=await h.api('/items',people.mo,{space:space.id,type:'folder',name:'Vendor uploads'});await upload(people.mo,{parent:folder.id,name:'existing-contract.txt',base64:b64('already here')});
  const deadline=new Date(Date.now()+10*day).toISOString().slice(0,10);
  await h.api(`/items/${folder.id}/file-requests`,people.ben,{title:'W-9'},403);await h.api(`/items/${space.terms}/file-requests`,people.ana,{title:'W-9'},400);
  const made=await h.api(`/items/${folder.id}/file-requests`,people.ana,{title:'W-9 for Acme Supply',message:'Please send your signed W-9.',types:'pdf, png',maxMegabytes:'1',deadline}),path=new URL(made.url).pathname;
  const form=await h.fetch(path);assert.equal(form.status,200);const html=await form.text();
  assert.match(html,/W-9 for Acme Supply/);assert.ok(!html.includes('existing-contract')&&!html.includes('Vendor uploads'),'the uploader sees nothing in the folder');
  const send=(files,headers={origin:h.origin})=>{const f=new FormData();f.set('name','Vic Vendor');f.set('email','vic@vendor.test');for(const [name,bytes] of files)f.append('files',new Blob([bytes]),name);return h.fetch(path,{method:'POST',headers,body:f})};
  const w9=Buffer.from('%PDF-1.7 W-9 Acme Supply'),sent=await send([['W-9 Acme Supply.pdf',w9]]);assert.equal(sent.status,200);const receipt=await sent.text();
  assert.match(receipt,/Files received/);assert.ok(receipt.includes(sha(w9).slice(0,12)),'the receipt names the checksum');
  assert.equal((await send([['W-9 Acme Supply.pdf',w9]])).status,200);
  const names=(await h.api(`/items/${folder.id}`,people.ana)).children.map(c=>c.name).sort();assert.deepEqual(names,['W-9 Acme Supply (2).pdf','W-9 Acme Supply.pdf','existing-contract.txt']);
  const arrived=(await h.api(`/items/${folder.id}`,people.ana)).children.find(c=>c.name==='W-9 Acme Supply.pdf'),file=await h.api(`/items/${arrived.id}`,people.ana);
  assert.equal(file.versions[0].actor,'vic@vendor.test via file request');assert.equal(sha(await bytesOf('ana',arrived.id,file.item.current)),sha(w9));
  assert.ok((await h.api('/notices',people.ana)).some(n=>n.payload.type==='file-request.upload'&&n.payload.item===arrived.id&&n.payload.email.startsWith('accepted')));
  assert.equal(mail('ana@example.test',/uploaded "W-9 Acme Supply\.pdf"/).length,1);
  // Type, size, path and origin limits; nothing they refuse is stored.
  const refused=async(files,status,pattern,headers)=>{const r=await send(files,headers);assert.equal(r.status,status);if(pattern)assert.match(await r.text(),pattern)};
  await refused([['notes.txt',Buffer.from('plain text')]],415,/Accepted: pdf, png/);
  await refused([['big.pdf',Buffer.concat([Buffer.from('%PDF-'),Buffer.alloc(1_100_000,65)])]],413,/1 MB each/);
  await refused([['../../evil.pdf',w9]],422,/file name is not accepted/);
  await refused([['other.pdf',w9]],403,null,{});
  assert.equal((await h.api(`/items/${folder.id}`,people.ana)).children.length,3);
  assert.equal((await audit('file-request.upload')).filter(e=>e.actor==='vic@vendor.test via file request').length,2);
  // Closing, or a passed deadline, stops new uploads at once.
  const listed=(await h.api('/links',people.ana)).requests.find(r=>r.id===made.request.id);assert.equal(listed.uploads,2);assert.equal(listed.open,true);
  await h.api(`/file-requests/${made.request.id}/close`,people.ben,{},403);await h.api(`/file-requests/${made.request.id}/close`,people.ana,{});
  assert.equal((await h.fetch(path)).status,410);assert.equal((await send([['late.pdf',w9]])).status,410);
  const later=await h.api(`/items/${folder.id}/file-requests`,people.ana,{deadline});await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.deadline',?) WHERE id=?",new Date(Date.now()-1000).toISOString(),later.request.id);
  assert.equal((await h.fetch(new URL(later.url).pathname)).status,410);assert.equal((await h.api(`/items/${folder.id}`,people.ana)).children.length,3);
  assert.equal((await h.fetch('/r/chest_req_'+'x'.repeat(43))).status,404);
 });
 await check('SYNC-001 server protocol',async()=>{
  const device=await h.api('/devices',people.ana,{name:'Ana desktop',platform:'windows'}),auth={authorization:`Bearer ${device.token}`},sync=(path,init={})=>h.fetch('/api/chest'+path,{...init,headers:{...auth,...init.headers}});
  assert.equal((await h.fetch('/api/chest/sync/tree')).status,401);assert.equal((await h.fetch('/api/chest/sync/tree',{headers:{authorization:'Bearer chest_dev_'+'x'.repeat(43)}})).status,401);
  const start=await(await sync('/sync/tree')).json();assert.ok(start.items.some(i=>i.id===space.terms));assert.ok(!start.items.some(i=>i.id===space.hr),'restricted folders stay out of the tree');
  const enumerated=new Map();let after='';
  do{const response=await sync(`/sync/tree?limit=1&cursor=${start.cursor}&after=${encodeURIComponent(after)}`);assert.equal(response.status,200);const page=await response.json();assert.equal(page.cursor,start.cursor,'pages retain the initial change boundary');assert.ok(page.items.length<=1);for(const item of page.items){assert.ok(!enumerated.has(item.id),'each item is enumerated once');enumerated.set(item.id,item)}if(page.next)assert.ok(page.next>after,'pages advance even past inaccessible records');after=page.next}while(after);
  assert.deepEqual([...enumerated.keys()].sort(),start.items.map(i=>i.id).sort(),'bounded enumeration serves every accessible item and omits restricted descendants');
  const scoped=await(await sync(`/sync/tree?space=${space.id}`)).json();assert.deepEqual(scoped.items.map(i=>i.id).sort(),start.items.filter(i=>i.space===space.id).map(i=>i.id).sort(),'space-scoped enumeration preserves the same current access');
  assert.deepEqual((await(await sync('/sync/tree?space=synthetic-chest-absent')).json()).items,[]);
  assert.equal((await sync('/sync/tree?limit=0')).status,400);assert.equal((await sync('/sync/tree?cursor=-1')).status,400);
  const body='synced from the desktop client',created=await(await sync(`/sync/items?parent=${space.contracts}&name=desk.txt`,{method:'POST',body})).json();
  const part=await sync(`/sync/items/${created.item}/content`,{headers:{range:'bytes=7-10'}});assert.equal(part.status,206);assert.equal(await part.text(),body.slice(7,11));
  const saved=await(await sync(`/sync/items/${created.item}/content`,{method:'PUT',headers:{'if-match':created.version},body:'second save'})).json();assert.equal(saved.conflict,false);
  const conflict=await(await sync(`/sync/items/${created.item}/content`,{method:'PUT',headers:{'if-match':created.version},body:'offline edit'})).json();assert.equal(conflict.conflict,true);
  const kept=await h.api(`/items/${conflict.kept}`,people.ana);assert.equal(kept.item.name,'desk (conflicted copy from Ana desktop).txt');assert.equal(kept.versions[0].arrival,'conflict copy');
  assert.equal(sha(await bytesOf('ana',created.item,(await h.api(`/items/${created.item}`,people.ana)).item.current)),sha('second save'),'the remote version stays current');
  assert.equal((await sync(`/sync/items/${created.item}`,{method:'DELETE'})).status,200);
  const feed=await(await sync(`/sync/changes?cursor=${start.cursor}`)).json();assert.equal(feed.changes.find(c=>c.id===created.item).state,'removed');assert.equal(feed.changes.find(c=>c.id===conflict.kept).state,'present');
  await h.api(`/items/${conflict.kept}/rename`,people.ana,{name:'After catch-up boundary.txt'});
  const completed=await(await sync(`/sync/changes?cursor=${feed.cursor}&until=${feed.until}`)).json();assert.deepEqual(completed.changes,[]);assert.equal(completed.cursor,feed.until,'a fixed catch-up finishes while later changes arrive');
  const later=await(await sync(`/sync/changes?cursor=${completed.cursor}`)).json();assert.equal(later.changes.find(c=>c.id===conflict.kept).item.name,'After catch-up boundary.txt');
  assert.equal((await h.api('/trash',people.ana)).find(t=>t.id===created.item).trashedBy,'ana@example.test');
  const benDevice=await h.api('/devices',people.ben,{name:'Ben phone',platform:'ios'});assert.equal((await h.fetch(`/api/chest/sync/items?parent=${space.contracts}&name=no.txt`,{method:'POST',headers:{authorization:`Bearer ${benDevice.token}`},body:'x'})).status,403);
  assert.ok((await h.api('/devices',people.owner)).some(d=>d.id===device.device.id&&d.lastSeen));await h.api(`/devices/${device.device.id}/revoke`,people.ben,{},404);
  const replacement=await h.api('/devices',people.ana,{name:'Ana replacement desktop',platform:'windows'});assert.ok(replacement.token!==device.token);
  await h.api(`/devices/${device.device.id}/revoke`,people.ana,{});assert.equal((await sync('/sync/tree')).status,401);
  const renewed=await h.fetch('/api/chest/sync/tree',{headers:{authorization:`Bearer ${replacement.token}`}});assert.equal(renewed.status,200);assert.ok((await renewed.json()).items.some(i=>i.id===space.terms),'replacement device retains current permitted originals');
  const credentials=JSON.stringify((await h.sql('SELECT * FROM chest_device_credentials')).results);assert.ok(!credentials.includes(device.token)&&!credentials.includes(replacement.token),'device custody stores no reusable bearer');
  await h.api('/people',people.owner,{action:'deactivate',email:'ben@example.test'});assert.equal((await h.fetch('/api/chest/sync/tree',{headers:{authorization:`Bearer ${benDevice.token}`}})).status,401);
 });
}finally{await h.close()}
