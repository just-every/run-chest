// Everyday files in a real browser at 1440 and 390 against the built Worker, with every person signed in through the
// ordinary email link received at the mail provider edge: self-service trash (CHEST-13), version history and restore
// (VERSION-001), item sharing, access requests and expiry (SHARE-004), Takeout and Dropbox move-in, and sync device keys.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile} from 'node:fs/promises';
import {chromium} from '@playwright/test';
import {harness} from './harness.mjs';
import {libraryWorkJourney} from './browser-flow.mjs';
import {zip} from './fixtures.mjs';
import {uploadResumeJourney} from './upload-resume-flow.mjs';
import {archivePreviewJourney,mediaPreviewJourney} from './browser-preview.mjs';
import {accessibilityJourney} from './browser-accessibility.mjs';
import {requestBrowserFlow} from './request-browser-flow.mjs';
const h=await harness(),sha=v=>createHash('sha256').update(v).digest('hex'),day=86_400_000,cookies={},b64=v=>Buffer.from(v).toString('base64');
let browser;
const people=['ana','ben','cy','mo','dee','eve'];
async function staff(){
 assert.equal((await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Owner'})).status,303);cookies.owner=await h.signIn(h.vars.OWNER_EMAIL);
 assert.equal((await h.fetch('/setup',{method:'POST',headers:{cookie:cookies.owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'})).status,303);
 for(const name of people){await h.api('/people',cookies.owner,{action:'invite',email:`${name}@example.test`,name:name[0].toUpperCase()+name.slice(1)});cookies[name]=await h.signIn(`${name}@example.test`,true)}
}
async function as(who,width){
 const context=await browser.newContext({viewport:{width,height:1000},ignoreHTTPSErrors:true});
 await context.addCookies(cookies[who].split('; ').map(c=>{const i=c.indexOf('=');return {name:c.slice(0,i),value:c.slice(i+1),url:h.origin}}));
 return context.newPage();
}
const go=(page,path)=>page.goto(h.origin+path);
const call=(page,path,body)=>page.request.fetch(h.origin+'/api/chest'+path,{method:body===undefined?'GET':'POST',...(body===undefined?{}:{headers:{origin:h.origin,'content-type':'application/json'},data:body})});
const json=async(page,path,body)=>{const r=await call(page,path,body);assert.ok(r.ok(),`${path}: ${r.status()}`);return r.json()};
const press=async(scope,name)=>{const page=scope.page?scope.page():scope;await Promise.all([page.waitForNavigation(),scope.getByRole('button',{name,exact:true}).click()])};
const open=async(page,summary)=>page.getByText(summary,{exact:true}).click();
const id=page=>new URL(page.url()).pathname.split('/').at(-1);
const fit=async(page,name,width)=>{const wide=await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth?'':[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1).slice(-3).map(e=>`${e.tagName}.${e.className}: ${e.textContent.slice(0,60)}`).join(' | '));assert.equal(wide,'',`no horizontal overflow at ${width}: ${name}`);await page.screenshot({path:`test-results/${width}-files-${name}.png`,fullPage:true})};
const download=async(page,link)=>{const [file]=await Promise.all([page.waitForEvent('download'),link.click()]);return readFile(await file.path())};
const audit=async(action,object)=>(await h.api('/audit',cookies.owner)).filter(e=>e.action===action&&e.object_id===object);
const row=(page,text)=>page.locator('li').filter({hasText:text});
// Uploads go through the drop area's picker: a new file opens its page, a new version reloads the file's page.
const pick=async(page,file)=>{const from=page.url(),input=page.locator('[data-upload] input[data-pick]').first();if(page.url().includes('/items/')&&await page.locator('[data-upload][data-item]').count())await Promise.all([page.waitForNavigation(),input.setInputFiles(file)]);else{await input.setInputFiles(file);await page.waitForURL(u=>u.href!==from&&u.pathname.startsWith('/app/items/'))}};
async function dropboxJourney(p,width){
 const owner=await as('owner',width), folder=`Dropbox files ${width}`, filename='Supply terms.txt';
 const originals=[width===390?Buffer.alloc(4_000_000,255):'Payment within thirty days.','Payment within forty-five days.'];
 const modified=['2026-07-01T08:00:00.000Z','2026-07-04T09:30:00.000Z'];
 const expires=new Date(Date.now()+2*day).toISOString();
 const file={id:`id:terms-${width}`,path:`${folder}/${filename}`,
  revisions:originals.map((bytes,index)=>({id:`rev-${index}`,entry:`originals/${index}.txt`,modifiedAt:modified[index],size:Buffer.byteLength(bytes),sha256:sha(bytes)})),
  grants:[{recipient:'ana@dropbox.test',role:'commenter',expires},{recipient:'cy@example.test',role:'viewer'}],
  links:[{id:'vendor-link',recipient:'ben@example.test',expires},{id:'unknown-audience'},{id:'expired-link',recipient:'ben@example.test',expires:modified[0]}],
 };
 const manifest={format:'chest-dropbox-1',files:[file]};
 const bundle=(bytes=originals[1],extra=[])=>({name:'dropbox-history.zip',mimeType:'application/zip',buffer:zip([
  ['chest-dropbox.json',JSON.stringify(manifest)],['originals/0.txt',originals[0]],['originals/1.txt',bytes],
  ...extra,
 ])});
 const state=owner.locator('[data-dropbox-state]'), results=owner.locator('[data-dropbox-results]');
 const review=owner.getByRole('button',{name:'Review Dropbox bundle'});
 const apply=owner.getByRole('button',{name:'Import files and apply reviewed access',includeHidden:true});
 const choose=async archive=>{
  await owner.getByLabel('Dropbox history bundle (.zip)').setInputFiles(archive);
  await review.click();await state.filter({hasText:/^Dropbox bundle ready to review$/}).waitFor();
  assert.equal(await owner.getByLabel('ana@dropbox.test',{exact:true}).inputValue(),'');
  await owner.getByLabel('ana@dropbox.test',{exact:true}).selectOption('ana@example.test');
  await owner.getByLabel('cy@example.test',{exact:true}).selectOption('');
  assert.equal(await apply.isDisabled(),true);
  await review.click();await state.filter({hasText:/^Dropbox bundle ready to review$/}).waitFor();
  await owner.getByText('ana@dropbox.test · commenter grant · ana@example.test',{exact:false}).waitFor();
  await owner.getByText('cy@example.test · viewer grant · stays closed',{exact:true}).waitFor();
  for(const revision of file.revisions) await owner.getByText(`SHA-256 ${revision.sha256}`,{exact:false}).waitFor();
 };
 const space=(await json(owner,'/files')).personal;
 const folders=async()=>(await json(owner,`/spaces/${space}`)).children.filter(c=>c.name===folder);
 await go(owner,'/app/move-in');
 assert.equal((await call(p.cy,'/move-in/dropbox/preview',{manifest})).status(),403);
 assert.equal((await call(p.cy,'/move-in/dropbox/apply',{manifest})).status(),403);
 if(width===1440){
  const corrupt=originals[1].replace('Payment','PAYMENT');
  await owner.getByLabel('Dropbox history bundle (.zip)').setInputFiles(bundle(corrupt));
  await review.click();
  await state.filter({hasText:'Dropbox revision rev-1 · The original does not match the manifest size or SHA-256.'}).waitFor();
  assert.equal(await apply.isDisabled(),true);
  await owner.getByLabel('Dropbox history bundle (.zip)').setInputFiles(bundle(originals[1],[['unlisted.txt','Unlisted original']]));
  await review.click();
  await state.filter({hasText:'ZIP entry is absent from the manifest: unlisted.txt'}).waitFor();
  assert.equal(await apply.isDisabled(),true);
  const unsupported=structuredClone(manifest);
  unsupported.files[0].links[0].limit=1;
  const refused=await call(owner,'/move-in/dropbox/preview',{manifest:unsupported});
  assert.equal(refused.status(),400);assert.equal((await refused.json()).error,'unsupported_dropbox_link_field');
  const plan=await json(owner,'/move-in/dropbox/preview',{manifest});
  const body={manifest,mappings:plan.mappings,fingerprint:plan.fingerprint,file:file.id,originals:originals.map(b64)};
  const changed=structuredClone(body);changed.manifest.files[0].links[0].download=false;
  const stale=await call(owner,'/move-in/dropbox/apply',changed);
  assert.equal(stale.status(),409);assert.equal((await stale.json()).error,'dropbox_preview_changed');
  const badBytes=await call(owner,'/move-in/dropbox/apply',{...body,originals:[b64(originals[0]),b64(corrupt)]});
  assert.equal(badBytes.status(),400);assert.equal((await badBytes.json()).error,'checksum_mismatch');
  assert.equal((await folders()).length,0,'a bad second revision publishes no file, folders or grants');
 }
 const mailBefore=h.mails.length;
 await choose(bundle());await fit(owner,'dropbox-review',width);
 assert.equal((await folders()).length,0,'review creates no folders');
 await apply.click();await state.filter({hasText:/^Dropbox move-in finished/}).waitFor();
 assert.equal(await state.textContent(),'Dropbox move-in finished',await results.innerText());
 assert.equal(h.mails.length,mailBefore,'move-in sends no invitations');
 await results.getByText('cy@example.test · grant closed · No recipient mapping',{exact:true}).waitFor();
 await results.getByText('Unknown audience · link closed · No recipient mapping',{exact:true}).waitFor();
 await results.getByText('ben@example.test · link closed · The source access has expired.',{exact:true}).waitFor();
 const link=results.getByRole('link',{name:'Replacement link for ben@example.test',exact:true});
 const replacement=await link.getAttribute('href');
 const [target]=await folders(), [imported]=(await json(owner,`/items/${target.id}`)).children;
 const details=async()=>json(owner,`/items/${imported.id}`);
 const received=await details();
 assert.equal(received.item.name,filename);assert.equal(received.item.restricted,true);assert.equal(received.versions.length,2);
 assert.deepEqual(received.grants.map(g=>[g.principal,g.role,g.expires]),[['ana@example.test','commenter',expires]]);
 assert.deepEqual(received.publicLinks.map(l=>[l.audience,l.guests,l.expires]),[['guests',['ben@example.test'],expires]]);
 assert.equal(received.item.current,received.versions[0].id);
 assert.deepEqual(received.versions.map(v=>v.source.revision),['rev-1','rev-0']);
 for(const [index,revision] of file.revisions.entries()){
  const v=received.versions.find(v=>v.source?.revision===revision.id);
  assert.equal(v.source.file,file.id);assert.equal(v.source.modifiedAt,modified[index]);assert.equal(v.checksum,revision.sha256);
  const bytes=await call(owner,`/items/${imported.id}/bytes/${v.id}?download=true`);
  assert.equal(bytes.status(),200);assert.equal(sha(await bytes.body()),revision.sha256);
 }
 assert.equal((await json(p.ana,`/items/${imported.id}`)).role,'commenter');
 for(const person of [p.ben,p.cy]){
  assert.equal((await call(person,`/items/${imported.id}`)).status(),403);
  assert.equal((await call(person,`/items/${imported.id}/bytes/${received.item.current}?download=true`)).status(),403);
 }
 await apply.click();await results.getByText('Already imported',{exact:false}).waitFor();
 assert.equal(await link.getAttribute('href')===replacement,true,'the retry keeps the first replacement URL');
 assert.equal((await folders()).length,1);assert.equal((await json(owner,`/items/${target.id}`)).children.length,1);
 const after=await details();
 assert.deepEqual(after.versions.map(v=>v.id),received.versions.map(v=>v.id));
 assert.deepEqual(after.grants,received.grants);assert.deepEqual(after.publicLinks,received.publicLinks);
 if(width===1440){
  await h.stop();await h.start();await go(owner,'/app/move-in');await choose(bundle());
  await apply.click();await results.getByText('Already imported',{exact:false}).waitFor();
  await results.getByText('ben@example.test · replacement link already issued',{exact:false}).waitFor();
  assert.equal((await folders()).length,1);
  assert.deepEqual((await details()).publicLinks,received.publicLinks);
  const shared=await json(owner,'/items',{space,type:'folder',name:'Shared before move-in'});
  await json(owner,`/items/${shared.id}/shares`,{principal:'cy@example.test',role:'viewer'});
  const concurrent={format:'chest-dropbox-1',files:[{id:'id:concurrent',path:'Shared before move-in/Dropbox concurrent/Terms.txt',revisions:[file.revisions[0]]}]};
  const plan=await json(owner,'/move-in/dropbox/preview',{manifest:concurrent});
  const change={manifest:concurrent,fingerprint:plan.fingerprint,file:'id:concurrent',originals:[b64(originals[0])]};
  const [left,right]=await Promise.all([json(owner,'/move-in/dropbox/apply',change),json(owner,'/move-in/dropbox/apply',change)]);
  assert.equal(left.item,right.item);assert.notEqual(left.alreadyImported,right.alreadyImported);
  assert.notEqual(left.item,imported.id,'identical revision bytes keep distinct source files');
  const roots=(await json(owner,`/items/${shared.id}`)).children.filter(c=>c.name==='Dropbox concurrent');
  assert.equal(roots.length,1);assert.equal((await json(owner,`/items/${roots[0].id}`)).children.length,1);
  assert.deepEqual((await json(p.cy,`/items/${shared.id}`)).children,[],'a shared parent does not reveal new Dropbox folders');
 }
 const guest=await browser.newContext({viewport:{width,height:1000},ignoreHTTPSErrors:true});
 const page=await guest.newPage();
 try{
  await page.goto(replacement);
  await page.getByLabel('Email',{exact:true}).fill('cy@example.test');
  const before=h.mails.length;
  await press(page,'Email a PIN');assert.equal(h.mails.length,before,'an unmapped visitor cannot verify');
  await page.getByLabel('Email',{exact:true}).fill('ben@example.test');await press(page,'Email a PIN');
  const verification=h.mails.at(-1);assert.deepEqual(verification.to,['ben@example.test']);
  await page.getByLabel('One-time PIN',{exact:true}).fill(verification.text.match(/PIN is (\d{6})/)[1]);
  await press(page,'Verify PIN');
  await page.getByText(filename,{exact:true}).first().waitFor();
  await Promise.all([page.waitForNavigation(),page.getByRole('link',{name:'Preview',exact:true}).click()]);
  assert.equal((await page.locator('pre').innerText()).trim(),originals[1]);
  if(width===1440){
   const restricted={format:'chest-dropbox-1',files:[{...file,id:'id:restricted-policy',path:'Dropbox policy test.txt'}]};
   const plan=await json(owner,'/move-in/dropbox/preview',{manifest:restricted});
   const policy={scope:'organisation',allowPublic:true,allowOrganisation:true,allowDiscovery:true,defaultAudience:'organisation',defaultRole:'viewer'};
   await json(owner,'/link-policy',{...policy,allowExternal:false,organizationDomains:['internal.test']});
   try{
    const blocked=await json(owner,'/move-in/dropbox/apply',{manifest:restricted,mappings:plan.mappings,fingerprint:plan.fingerprint,file:restricted.files[0].id,originals:originals.map(b64)});
    assert.equal(blocked.urls.length,0);
    assert.ok(blocked.access.some(x=>x.kind==='grant'&&x.reason==='sharing_policy_external_disabled'));
    assert.ok(blocked.access.some(x=>x.kind==='link'&&x.reason==='sharing_policy_external_disabled'));
    assert.deepEqual((await json(owner,`/items/${blocked.item}`)).grants,[]);
    assert.equal((await call(p.ana,`/items/${imported.id}`)).status(),403);
    assert.equal((await page.goto(replacement)).status(),410);
   }finally{await json(owner,'/link-policy',{...policy,allowExternal:true,organizationDomains:['example.test']})}
  }
 }finally{await guest.close();await owner.context().close()}
 console.log(`PROBE MIGRATE-003 Dropbox move-in at ${width}: checked revisions, reviewed grants, named link and duplicate-free retry`);
}
// Reconcile the rendered access panel with current authority, including a concealed ancestor.
async function accessJourney(p,width,space){
 const assertions=width===1440;
 const emails=Object.fromEntries(await Promise.all(['ben','cy'].map(async name=>[name,(await json(p[name],'/files')).me.email])));
 const group=await h.api('/groups',cookies.owner,{name:`Restricted reviewers ${width}`,members:[emails.cy]});
 const folder=await json(p.mo,'/items',{space,type:'folder',name:`Private team ${width}`}),restricted=await json(p.mo,'/items',{parent:folder.id,type:'folder',name:`Restricted records ${width}`});
 const original=`Restricted original ${width}`,file=await json(p.mo,'/items',{parent:restricted.id,type:'file',name:`Private record ${width}.txt`,base64:b64(original)});
 const access=page=>page.locator('section.card').filter({has:page.getByRole('heading',{name:'Your access',exact:true})});
 const allowed=async(name,role,source)=>{
  const response=await go(p[name],`/app/items/${file.id}`);await access(p[name]).waitFor();
  if(assertions){
   assert.equal(response.status(),200);const panel=await access(p[name]).innerText();assert.ok(panel.includes(role));assert.ok(panel.includes(source));
   assert.equal((await json(p[name],`/items/${file.id}`)).role,role.replace(' ','_'));
   const bytes=await call(p[name],`/items/${file.id}/bytes/${file.payload.current}?download=true`);assert.equal(bytes.status(),200);assert.equal(sha(await bytes.body()),sha(original));
  }
 };
 await allowed('ana','content manager',`Projects ${width}`);
 // Restriction and direct sharing are saved through the actual management forms.
 await go(p.mo,`/app/items/${restricted.id}?manage`);await p.mo.getByLabel('Restricted (stop inherited access)').selectOption('true');await press(p.mo,'Save access settings');
 await p.mo.getByLabel('Person or group').selectOption(group.id);await p.mo.getByLabel(/^Role/).selectOption('viewer');await press(p.mo,'Share');
 await go(p.mo,`/app/items/${file.id}`);await p.mo.getByLabel('Person or group').selectOption(emails.ben);await p.mo.getByLabel(/^Role/).selectOption('commenter');await press(p.mo,'Share');
 const denied=async name=>{
  const response=await go(p[name],`/app/items/${file.id}`);await p[name].getByRole('heading',{name:'Request access',exact:true}).waitFor();
  if(!assertions)return;
  assert.equal(response.status(),200);assert.equal(await access(p[name]).count(),0);
  const api=await call(p[name],`/items/${file.id}`),bytes=await call(p[name],`/items/${file.id}/bytes/${file.payload.current}?download=true`);
  assert.equal(api.status(),403);assert.equal(bytes.status(),403);
  for(const body of [await response.text(),await api.text(),await bytes.text()])for(const hidden of [file.payload.name,restricted.payload.name,group.payload.name,original])assert.ok(!body.includes(hidden),`${name}: no stale authority or concealed names`);
 };
 await denied('ana');
 await allowed('ben','commenter','your named access');
 if(assertions){assert.ok((await access(p.ben).innerText()).includes('Inherited access stops on an ancestor'));assert.ok(!(await access(p.ben).innerText()).includes(restricted.payload.name))}
 await fit(p.ben,'access-direct',width);
 await allowed('cy','viewer',group.payload.name);if(assertions){assert.ok((await access(p.cy).innerText()).includes(restricted.payload.name));assert.ok(!(await access(p.cy).innerText()).includes('contributor'))}
 await fit(p.cy,'access-group',width);
 await allowed('mo','manager',`Projects ${width}`);if(assertions)assert.ok((await access(p.mo).innerText()).includes('space managers keep their access'));
 await h.api(`/groups/${group.id}/members`,cookies.owner,{action:'remove',email:emails.cy});await denied('cy');await allowed('ben','commenter','your named access');
 await go(p.mo,`/app/items/${file.id}`);await press(row(p.mo,emails.ben),'Remove access');await denied('ben');
 await h.stop();await h.start();
 for(const name of ['ana','ben','cy'])await denied(name);
 await fit(p.cy,'access-revoked',width);await allowed('mo','manager',`Projects ${width}`);
 console.log(`PROBE SPACE-001 point4 browser ${width}: rendered inherited, direct and group access matches original reads; revocation and Worker restart conceal names and refuse fresh reads`);
}
async function journey(width){
 const p=Object.fromEntries(await Promise.all(people.map(async n=>[n,await as(n,width)]))),xlsx=n=>Buffer.concat([Buffer.from([0x50,0x4b,3,4]),Buffer.from(`budget ${width} revision ${n}`)]);
 await dropboxJourney(p,width);
 // Mo creates a team space and its members in the browser; Ana builds a nested tree with an ordinary file.
 await go(p.mo,'/app/files');await p.mo.getByLabel('New team space name').fill(`Projects ${width}`);await press(p.mo,'Create team space');
 await p.mo.getByRole('main').getByRole('link',{name:`Projects ${width}`}).click();const space=id(p.mo);await go(p.mo,`/app/spaces/${space}?manage`);
 for(const [email,role] of [['ana@example.test','content_manager'],['ben@example.test','viewer'],['cy@example.test','contributor'],['eve@example.test','commenter']]){await open(p.mo,'Add a person');const add=p.mo.locator('form').filter({has:p.mo.getByRole('button',{name:'Add to space'})});await add.getByLabel('Email').fill(email);await add.getByLabel('Role').selectOption(role);await press(add,'Add to space')}
 // A manager changes a role and removes a member on their row; the change is the space's real membership.
 const benRow=()=>p.mo.locator('li.member').filter({hasText:'ben@example.test'});await benRow().getByLabel(/^Role for/).selectOption('commenter');await press(benRow(),'Change role');await press(benRow(),'Remove');
 await open(p.mo,'Add a person');{const add=p.mo.locator('form').filter({has:p.mo.getByRole('button',{name:'Add to space'})});await add.getByLabel('Email').fill('ben@example.test');await add.getByLabel('Role').selectOption('viewer');await press(add,'Add to space')}
 assert.deepEqual((await json(p.mo,`/spaces/${space}`)).members.map(m=>[m.principal,m.role]),[['mo@example.test','manager'],['ana@example.test','content_manager'],['cy@example.test','contributor'],['eve@example.test','commenter'],['ben@example.test','viewer']]);
 await fit(p.mo,'space',width);
 await accessJourney(p,width,space);
 await uploadResumeJourney(h,p.mo,width,space);
 // Move in (MIGRATE-002 partial): a Takeout zip arrives with its folder tree under "Google Drive"; running it again adds nothing.
 const takeout={name:`takeout-${width}.zip`,mimeType:'application/zip',buffer:zip([['Takeout/archive_browser.html','<p>index</p>'],[`Takeout/Drive/Clients ${width}/Harbor/MSA.txt`,'Master services '+width],[`Takeout/Drive/Budget ${width}.txt`,'Budget '.repeat(3000)]])};
 const moveIn=async()=>{await go(p.mo,'/app/move-in');await p.mo.locator('[data-destination]').selectOption({label:'My files'});await p.mo.locator('[data-zips]').setInputFiles(takeout);await p.mo.getByRole('button',{name:'Start move-in'}).click();await p.mo.getByText('Move-in finished').waitFor({timeout:60_000});return `${await p.mo.locator('[data-counts]').innerText()}${await p.mo.locator('[data-failed]').innerText()}`};
 // The second width's move-in reuses the Google Drive folder the first one made.
 assert.match(await moveIn(),/^2 file\(s\) and [23] folder\(s\) added · 0 already there · 0 not added$/);await fit(p.mo,'move-in',width);
 const myFiles=(await json(p.mo,'/files')).personal,drive=(await json(p.mo,`/spaces/${myFiles}`)).children.find(c=>c.name==='Google Drive'),inDrive=(await json(p.mo,`/items/${drive.id}`)).children;
 assert.ok(inDrive.some(c=>c.name===`Budget ${width}.txt`&&c.type==='file')&&inDrive.some(c=>c.name===`Clients ${width}`&&c.type==='folder'));const harbor=(await json(p.mo,`/items/${(await json(p.mo,`/items/${inDrive.find(c=>c.name===`Clients ${width}`).id}`)).children[0].id}`)).children;
 assert.equal(sha(await (await call(p.mo,`/items/${harbor[0].id}/bytes/${(await json(p.mo,`/items/${harbor[0].id}`)).item.current}?download=true`)).body()),sha('Master services '+width));
 assert.match(await moveIn(),/^0 file\(s\) and 0 folder\(s\) added · 2 already there · 0 not added$/);
 await go(p.ana,`/app/spaces/${space}`);await open(p.ana,'New folder');await p.ana.getByLabel('Folder name').fill('Client');await press(p.ana,'Create folder');const client=id(p.ana);
 await open(p.ana,'New folder');await p.ana.getByLabel('Folder name').fill('Contracts');await press(p.ana,'Create folder');const contracts=id(p.ana);
 await uploadResumeJourney(h,p.ana,width,space,contracts);await go(p.ana,`/app/items/${contracts}`);
 await pick(p.ana,{name:'terms.txt',mimeType:'text/plain',buffer:Buffer.from(`Payment terms ${width}`)});const terms=id(p.ana);
 await go(p.ana,`/app/items/${client}`);await fit(p.ana,'folder',width);
 // ROLE-001: the viewer's space, folder and file, including their management views, offer only permitted actions.
 const viewerState=async()=>({children:(await json(p.mo,`/spaces/${space}`)).children.map(c=>[c.id,c.name]),items:await Promise.all([client,contracts,terms].map(async key=>{const d=await json(p.mo,`/items/${key}`);return {item:d.item,versions:d.versions,children:d.children.map(c=>[c.id,c.name])}}))});
 const viewerBefore=width===1440?await viewerState():null;
 for(const [kind,path,title] of [['space',`/app/spaces/${space}`,`Projects ${width}`],['folder',`/app/items/${contracts}`,'Contracts'],['file',`/app/items/${terms}`,'terms.txt']]){
  for(const manage of [false,true]){
   const response=await go(p.ben,path+(manage?'?manage':''));
   if(width===1440){
    assert.equal(response.status(),200);await p.ben.getByRole('heading',{name:title,exact:true,level:1}).waitFor();
    const actions=(await p.ben.locator('a,button,summary').allTextContents()).map(t=>t.trim());
    assert.deepEqual(actions.filter(t=>/^(New|Upload|New folder|Upload file|Upload a new version|Upload new version|Share|Rename|Save name|Move to trash)$/.test(t)),[],`${kind} has no viewer mutation controls, including management views`);
    assert.equal(await p.ben.locator('[data-upload],input[type=file]').count(),0,'no hidden upload picker');
    for(const control of await p.ben.locator('button,a,summary').filter({has:p.ben.locator('svg')}).all()){
     if((await control.innerText()).trim()||!await control.isVisible())continue;
     assert.ok(await control.getAttribute('data-tooltip'));await control.focus();await p.ben.getByRole('tooltip').waitFor({state:'visible'});
     // Leaving the control hides its tooltip; hovering shows it again after its delay, however long a busy machine takes.
     await p.ben.locator('h1').click();await p.ben.getByRole('tooltip').waitFor({state:'hidden'});await control.hover();await p.ben.getByRole('tooltip').waitFor({state:'visible'});
    }
   }
   await fit(p.ben,`viewer-${kind}${manage?'-manage':''}`,width);
  }
 }
 if(width===1440){
  for(const [key,name] of [[contracts,'Renamed contracts'],[terms,'renamed-terms.txt']]){
   const response=await p.ben.request.post(h.origin+'/app/action',{headers:{origin:h.origin},form:{path:`/items/${key}/rename`,returnTo:`/app/items/${key}`,name}});
   assert.equal(response.status(),403,'a valid rename through the browser form door is refused');
   assert.deepEqual(await viewerState(),viewerBefore,'refused renames keep names, hierarchy and retained versions');
  }
 }
 const admin=await go(p.ben,'/app/admin');
 if(width===1440){
  assert.equal(admin.status(),403,'People & settings refuses the viewer');
  assert.deepEqual(await viewerState(),viewerBefore);
  await go(p.ben,`/app/items/${terms}`);
  assert.deepEqual(await download(p.ben,p.ben.locator('.doc-actions').getByRole('link',{name:'Download',exact:true})),Buffer.from(`Payment terms ${width}`));
 }
 await go(p.ben,'/app/admin');await fit(p.ben,'viewer-admin-refused',width);
 const privateSpace=(await json(p.mo,'/files')).personal,privateFile=await json(p.mo,'/items',{space:privateSpace,name:`private-counterpart-${width}.txt`,base64:b64('Private counterpart original')});
 const concealed=await go(p.ben,`/app/items/${privateFile.id}`);
 if(width===1440){assert.equal(concealed.status(),200);await p.ben.getByRole('heading',{name:'Request access',exact:true}).waitFor();assert.ok(!(await concealed.text()).includes(privateFile.payload.name),'another space conceals its private file name')}
 await fit(p.ben,'viewer-request-access',width);
 // CHEST-13: a contributor has no trash action and is refused; the content manager trashes and restores her own folder.
 const tree=async()=>{const a=await json(p.ana,`/items/${client}`),b=await json(p.ana,`/items/${contracts}`),c=await json(p.ana,`/items/${terms}`);return [a.children.map(x=>x.id),b.children.map(x=>x.id),c.versions.map(v=>[v.id,v.checksum])]},before=await tree();
 await go(p.cy,`/app/items/${client}`);assert.equal(await p.cy.getByRole('button',{name:'Move to trash'}).count(),0);assert.equal((await call(p.cy,`/items/${client}/trash`,{})).status(),403);
 await go(p.ana,`/app/items/${client}`);await press(p.ana,'Move to trash');assert.equal(new URL(p.ana.url()).pathname,`/app/spaces/${space}`);assert.equal(await p.ana.getByRole('link',{name:'Client',exact:true}).count(),0);
 assert.equal((await go(p.ben,`/app/items/${terms}`)).status(),404);await go(p.ben,`/app/files/search?q=${encodeURIComponent(`Payment terms ${width}`)}`);await p.ben.getByText('No accessible file matches.').waitFor();
 assert.equal((await call(p.ben,`/items/${terms}/bytes/${before[2][0][0]}?download=true`)).status(),404);assert.equal((await call(p.ben,`/items/${client}/restore`,{})).status(),403);
 await go(p.ana,'/app/files/trash');await fit(p.ana,'trash',width);await press(row(p.ana,'Client'),'Restore');assert.deepEqual(await tree(),before);
 assert.equal((await audit('item.trash',client)).length,1);const restored=await audit('item.restore',client);assert.equal(restored.length,1);assert.equal(restored[0].actor,'ana@example.test');
 const notes=await json(p.cy,'/items',{space,type:'file',name:'notes.txt',base64:b64('notes')});await json(p.ana,`/items/${notes.id}/trash`,{});
 await go(p.mo,'/app/files/trash');await press(row(p.mo,'notes.txt'),'Restore');assert.equal((await json(p.ben,`/items/${notes.id}`)).item.name,'notes.txt');
 const scrap=await json(p.ana,'/items',{space,type:'file',name:'scrap.txt',base64:b64(`scrap ${width}`)});await json(p.ana,`/items/${scrap.id}/trash`,{});
 await go(p.ana,'/app/files/trash');assert.equal(await row(p.ana,'scrap.txt').getByRole('button',{name:'Erase permanently'}).count(),0);assert.equal((await call(p.ana,`/items/${scrap.id}/erase`,{})).status(),403);
 await go(p.mo,'/app/files/trash');await press(row(p.mo,'scrap.txt'),'Erase permanently');assert.equal((await call(p.mo,`/items/${scrap.id}`)).status(),404);
 // VERSION-001: three versions by two people; a contributor reads the history, downloads, names and restores version 2.
 await go(p.ana,`/app/spaces/${space}`);await pick(p.ana,{name:'budget.xlsx',mimeType:'application/octet-stream',buffer:xlsx(1)});const budget=id(p.ana);
 await pick(p.ana,{name:'budget-v2.xlsx',mimeType:'application/octet-stream',buffer:xlsx(2)});
 await go(p.mo,`/app/items/${budget}`);await pick(p.mo,{name:'budget-v3.xlsx',mimeType:'application/octet-stream',buffer:xlsx(3)});
 await go(p.ana,`/app/items/${budget}`);await p.ana.getByLabel('Link role').selectOption('viewer');await press(p.ana,'Create link');const link=new URL((await p.ana.locator('.flash input').inputValue()).trim());
 await go(p.cy,`/app/items/${budget}`);const versions=p.cy.locator('article.ver');assert.equal(await versions.count(),3);
 for(const [file,who] of [['budget-v3.xlsx','mo'],['budget-v2.xlsx','ana'],['budget.xlsx','ana']])await versions.filter({has:p.cy.getByRole('heading',{name:file})}).getByText(`By ${who}`).waitFor();
 const v2=versions.filter({has:p.cy.getByRole('heading',{name:'budget-v2.xlsx'})});assert.equal(sha(await download(p.cy,v2.getByRole('link',{name:'Download this version'}))),sha(xlsx(2)));
 await v2.getByLabel('Version name').fill('Before Q3 edits');await press(v2,'Save version name');
 await press(versions.filter({has:p.cy.getByRole('heading',{name:'Before Q3 edits'})}),'Restore as current version');
 const after=await json(p.cy,`/items/${budget}`);assert.equal(after.versions.length,4);assert.equal(after.versions[0].actor,'cy@example.test');assert.equal(after.versions[0].checksum,sha(xlsx(2)));assert.equal(after.item.current,after.versions[0].id);
 await fit(p.cy,'file',width);
 await p.dee.goto(link.href.replace(link.origin,h.origin));assert.equal(new URL(p.dee.url()).pathname,`/app/items/${budget}`);assert.equal(sha(await download(p.dee,p.dee.locator('.doc-actions').getByRole('link',{name:'Download'}))),sha(xlsx(2)));
 for(const who of ['ben','eve']){await go(p[who],`/app/items/${budget}`);assert.equal(await p[who].locator('article.ver').count(),4);assert.equal(await p[who].getByRole('button',{name:'Restore as current version'}).count(),0);assert.equal((await call(p[who],`/items/${budget}/versions/${after.versions[3].id}/restore`,{})).status(),403)}
 // SHARE-004: Ana shares a personal file with Ben as commenter; Dee asks for access and Ana approves from the email.
 const mine=(await json(p.ana,'/files')).personal;await go(p.ana,`/app/spaces/${mine}`);await pick(p.ana,{name:`plan-${width}.txt`,mimeType:'text/plain',buffer:Buffer.from('launch plan')});const plan=id(p.ana);
 await p.ana.getByLabel('Person or group').selectOption('ben@example.test');await p.ana.getByLabel(/^Role/).selectOption('commenter');await p.ana.getByLabel('Message (optional)').fill('Please check section 2');await press(p.ana,'Share');
 if(width===1440){
  const grants=await audit('share.grant',plan);assert.equal(grants.length,1,'the Share button records one grant');
  const shareGrant=grants[0],shareDetail=JSON.parse(shareGrant.detail);
  assert.equal(shareGrant.actor,'ana@example.test');assert.equal(shareGrant.object_id,plan);
  assert.equal(shareDetail.principal,'ben@example.test');assert.equal(shareDetail.role,'commenter');assert.equal(shareDetail.outcome,'succeeded');
  const shareMail=h.mails.filter(m=>[m.to].flat().includes('ben@example.test')&&m.text.includes(`/app/items/${plan}`));
  assert.equal(shareMail.length,1,'the colleague receives the shared file by email');
 }
 await go(p.ben,'/app/notices');await p.ben.getByText(`shared "plan-${width}.txt" with you as commenter`,{exact:false}).waitFor();await fit(p.ben,'notices',width);
 await go(p.ben,'/app/shared');await fit(p.ben,'shared',width);await p.ben.getByRole('link',{name:`plan-${width}.txt`}).click();
 assert.equal(await p.ben.locator('[data-upload]').count(),0);await p.ben.getByLabel('Comment',{exact:true}).fill('Section 2 is right');await press(p.ben,'Post comment');await p.ben.getByText('Section 2 is right').waitFor();
 assert.equal((await call(p.ben,`/items/${plan}/versions`,{base64:b64('edit')})).status(),403);
 const refused=await go(p.dee,`/app/items/${plan}`);await p.dee.getByRole('heading',{name:'Request access'}).waitFor();assert.ok(!(await refused.text()).includes(`plan-${width}`));
 await p.dee.getByLabel('Access you need').selectOption('editor');await p.dee.getByLabel('Message (optional)').fill('I run the launch');await press(p.dee,'Request access');await p.dee.getByText('editor access to the item you asked for',{exact:false}).waitFor();assert.equal(await p.dee.getByText(`plan-${width}.txt`).count(),0);
 const email=h.mails.findLast(m=>[m.to].flat().includes('ana@example.test')&&/\/app\/requests\//.test(m.text)),requestPath=new URL(email.text.match(/https:\/\/\S+\/app\/requests\/\S+/)[0]).pathname;
 await go(p.ana,requestPath);await fit(p.ana,'request',width);await p.ana.getByLabel('Grant role').selectOption('viewer');await press(p.ana,'Approve');
 await go(p.dee,'/app/notices');await p.dee.getByText(`"plan-${width}.txt" was approved as viewer`,{exact:false}).waitFor();await go(p.dee,`/app/items/${plan}`);await p.dee.locator('.doc-side').getByText('viewer',{exact:false}).first().waitFor();
 await go(p.cy,`/app/items/${plan}`);await p.cy.getByLabel('Access you need').selectOption('viewer');await press(p.cy,'Request access');
 const declined=async()=>(await json(p.cy,'/notices')).filter(n=>n.payload.message.includes('declined')).length,earlier=await declined();
 await go(p.ana,`/app/items/${plan}`);await press(row(p.ana,'cy@example.test asks for viewer'),'Decline');assert.equal(await declined(),earlier+1);await go(p.cy,'/app/notices');await p.cy.getByText('declined',{exact:false}).first().waitFor();
 // Grant expiry: Eve gets commenter for two days; the one-day notice arrives, Ana extends once, then access ends.
 const until=new Date(Date.now()+2*day).toISOString().slice(0,10);await go(p.ana,`/app/items/${plan}`);await p.ana.getByLabel('Person or group').selectOption('eve@example.test');await p.ana.getByLabel(/^Role/).selectOption('commenter');await p.ana.getByLabel('Access expires (optional)').fill(until);await press(p.ana,'Share');
 const age=async ms=>{const at=new Date(Date.now()+ms).toISOString();await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.expires',?) WHERE id=?",at,`expiry:${plan}:eve@example.test`);await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.grants',(SELECT json_group_array(CASE WHEN json_extract(value,'$.principal')='eve@example.test' THEN json_set(value,'$.expires',?) ELSE json(value) END) FROM json_each(payload,'$.grants'))) WHERE id=?",at,plan)};
 await age(12*3600_000);await go(p.eve,'/app/notices');await p.eve.getByText(`Access to "plan-${width}.txt" for eve@example.test`,{exact:false}).waitFor();
 await go(p.ana,`/app/items/${plan}`);const was=(await json(p.ana,`/items/${plan}`)).grants.find(g=>g.principal==='eve@example.test').expires;await press(row(p.ana,'eve@example.test · commenter'),'Extend by 7 days');
 assert.equal(Date.parse((await json(p.ana,`/items/${plan}`)).grants.find(g=>g.principal==='eve@example.test').expires)-Date.parse(was),7*day);
 await age(-1000);await go(p.eve,`/app/items/${plan}`);await p.eve.getByRole('heading',{name:'Request access'}).waitFor();assert.equal((await audit('share.expired',plan)).length,1);
 // Android keys are created through the same signed-in device page and remain individually revocable.
 await go(p.ana,'/app/devices');await p.ana.getByLabel('Android device name').fill(`Ana phone ${width}`);await press(p.ana,'Create Android device key');
 await p.ana.getByRole('heading',{name:'Android device key created',exact:true}).waitFor();
 await go(p.ana,'/app/devices');await p.ana.getByText(`Ana phone ${width}`,{exact:true}).waitFor();
 const token=(await json(p.ana,'/devices',{name:`Ana laptop ${width}`,platform:'macos'})).token,tree2=()=>h.fetch('/api/chest/sync/tree',{headers:{authorization:`Bearer ${token}`}});assert.equal((await tree2()).status,200);
 await go(p.ana,'/app/devices');await fit(p.ana,'devices',width);await press(row(p.ana,`Ana laptop ${width}`),'Revoke device');assert.equal((await tree2()).status,401);
 // RECOVER-001 from the browser: the space manager previews a restore to a date; nothing changes until it is applied,
 // and the applied restore is undone from its receipt.
 const minute=new Date(Date.now()-60_000).toISOString().slice(0,16),items=(await json(p.mo,`/spaces/${space}`)).children.length;
 await go(p.mo,`/app/spaces/${space}`);await open(p.mo,'Restore to a date');await p.mo.getByLabel('Date and time',{exact:true}).fill(minute);await p.mo.getByLabel('Time zone').selectOption('UTC');await press(p.mo,'Preview restore');
 await p.mo.getByRole('heading',{name:'Restore preview'}).waitFor();await p.mo.getByText('added since',{exact:false}).first().waitFor();await fit(p.mo,'rewind',width);assert.equal((await json(p.mo,`/spaces/${space}`)).children.length,items);
 await press(p.mo,'Restore selected items');await p.mo.getByRole('heading',{name:/^Restored to /}).waitFor();assert.ok((await json(p.mo,`/spaces/${space}`)).children.length<items);
 await press(p.mo,'Undo this restore');await p.mo.getByRole('heading',{name:'Restore undone'}).waitFor();assert.equal((await json(p.mo,`/spaces/${space}`)).children.length,items);
 // SHARE-008: after the team-space owner leaves without a successor, its sole active manager handles access.
 const managed=await json(p.eve,'/spaces',{name:`Manager fallback ${width}`});
 await json(p.eve,`/spaces/${managed.id}/members`,{members:[{principal:'eve@example.test',role:'manager'},{principal:'mo@example.test',role:'manager'}]});
 await go(p.eve,`/app/spaces/${managed.id}`);await pick(p.eve,{name:`synthetic-chest-${width}.txt`,mimeType:'text/plain',buffer:Buffer.from('synthetic-chest-1')});const inherited=id(p.eve);
 await h.api('/people',cookies.owner,{action:'deactivate',email:'eve@example.test'});
 const hidden=await go(p.dee,`/app/items/${inherited}`);await p.dee.getByRole('heading',{name:'Request access'}).waitFor();
 if(width===1440){assert.equal((await call(p.dee,`/items/${inherited}`)).status(),403);assert.ok(!(await hidden.text()).includes(`synthetic-chest-${width}.txt`));assert.equal((await call(p.eve,'/files')).status(),401)}
 await fit(p.dee,'manager-access-request',width);await p.dee.getByLabel('Access you need').selectOption('editor');await press(p.dee,'Request access');const fallback=(await json(p.dee,'/requests')).mine.find(r=>r.item===inherited&&r.status==='pending').id;
 const request=await json(p.mo,`/requests/${fallback}`),beforeGrant=(await json(p.mo,`/items/${inherited}`)).grants;
 if(width===1440){
  assert.deepEqual(request.approvers,['mo@example.test']);assert.equal((await json(p.dee,`/requests/${fallback}`)).itemName,null);
  assert.equal((await call(p.cy,`/requests/${fallback}`,{decision:'approve'})).status(),403);
  assert.deepEqual((await json(p.mo,`/items/${inherited}`)).grants,beforeGrant);assert.equal((await call(p.dee,`/items/${inherited}`)).status(),403);
 }
 await go(p.mo,'/app/notices');await p.mo.getByText(`asked for editor access to "synthetic-chest-${width}.txt"`,{exact:false}).waitFor();await fit(p.mo,'manager-notice',width);
 const managerMail=h.mails.filter(m=>[m.to].flat().includes('mo@example.test')&&m.text.includes(`/app/requests/${fallback}`));
 if(width===1440)assert.equal(managerMail.length,1);
 await go(p.mo,new URL(managerMail[0].text.match(/https:\/\/\S+\/app\/requests\/\S+/)[0]).pathname);await p.mo.getByLabel('Grant role').selectOption('viewer');await press(p.mo,'Approve');
 await go(p.dee,'/app/notices');await p.dee.getByText(`"synthetic-chest-${width}.txt" was approved as viewer`,{exact:false}).waitFor();
 await go(p.dee,`/app/items/${inherited}`);await p.dee.locator('.doc-side').getByText('viewer',{exact:false}).first().waitFor();await fit(p.dee,'manager-granted',width);
 if(width===1440){
  assert.equal(h.mails.filter(m=>[m.to].flat().includes('dee@example.test')&&m.text.includes(`/app/items/${inherited}`)&&m.text.includes('approved as viewer')).length,1);
  assert.equal(sha(await download(p.dee,p.dee.locator('.doc-actions').getByRole('link',{name:'Download'}))),sha('synthetic-chest-1'));
  for(const [action,actor,expectedRole] of [['access.request','dee@example.test','editor'],['access.approve','mo@example.test','viewer']]){
   const events=await audit(action,inherited);assert.equal(events.length,1);assert.equal(events[0].actor,actor);
   const detail=JSON.parse(events[0].detail);assert.equal(detail.role,expectedRole);assert.equal(detail.outcome,'succeeded');
  }
 }
 await h.api('/people',cookies.owner,{action:'reactivate',email:'eve@example.test'});cookies.eve=await h.signIn('eve@example.test');
 await go(p.ana,'/app/files');await fit(p.ana,'home',width);
 for(const page of Object.values(p))await page.context().close();
 console.log(`Files browser journey passed at ${width}: trash/restore/erase, version history and restore, sharing, access requests, expiry, members, move-in and device keys`);
}
try{
 await mkdir('test-results',{recursive:true});await staff();
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{}),args:['--use-mock-keychain','--password-store=basic',...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?['--no-sandbox']:[])]});
 for(const width of [1440,390]){const page=await as('ben',width);await mediaPreviewJourney({page,owner:cookies.owner,reader:'ben@example.test',h,width});await page.context().close()}
 for(const width of [1440,390]){const page=await as('ana',width);await accessibilityJourney({h,page,cookie:cookies.ana,reader:{cookie:cookies.ben,principal:['ben','example.test'].join('@')},width});await page.context().close()}
 for(const width of [1440,390]){const page=await as('owner',width);await archivePreviewJourney({page,owner:cookies.owner,h,width,assertions:width===1440});await page.context().close()}
 // The same Library journey runs on push, with assertions at desktop width and phone proof.
 const collection=await h.api('/collections',cookies.owner,{name:'synthetic-chest-work'}),schema=await h.api('/schemas',cookies.owner,{name:'synthetic-chest-work',fields:[]});
 for(const width of [1440,390]){
  const document=await h.api('/documents',cookies.owner,{title:`synthetic-chest-work-${width}`,collection:collection.id,schema:schema.id,fields:{},owner:h.vars.OWNER_EMAIL,reviewer:h.vars.OWNER_EMAIL,reviewDate:'2026-12-01',expiryDate:'2027-01-01',filename:'synthetic-chest-work.txt',base64:b64('synthetic-chest-work original')});
  const page=await as('owner',width);await libraryWorkJourney({page,origin:h.origin,docId:document.id,width});await page.context().close();
 }
 for(const width of [1440,390])await journey(width);
 for(const width of [1440,390])await requestBrowserFlow({browser,origin:h.origin,cookie:cookies.owner,api:(path,body)=>h.api(path,cookies.owner,body),width});
 console.log('CHEST-13, VERSION-001 and SHARE-004 browser journeys passed');
}finally{await browser?.close();await h.close()}
