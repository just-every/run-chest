import {tooltips} from './tooltip-proof.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import {chromium} from '@playwright/test';
import {harness} from './harness.mjs';
const b64=b=>Buffer.from(b).toString('base64');
export async function organizationLinkControlsFlow({browserProof=false}={}){
 const h=await harness();let browser;
 try{
  await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Alex Morgan'});const owner=await h.signIn(h.vars.OWNER_EMAIL);await h.fetch('/setup',{method:'POST',headers:{cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'});const space=(await h.api('/files',owner)).personal;
  await h.api('/people',owner,{action:'invite',email:'colleague@example.test',name:'Jordan Lee'});const colleague=await h.signIn('colleague@example.test',true);
  await h.api('/people',owner,{action:'invite',email:'discoverer@example.test',name:'Taylor Quinn'});const discoverer=await h.signIn('discoverer@example.test',true);let audienceCase=0;
  async function organizationAudience(page,visitor,width){
   const team=await h.api('/spaces',owner,{name:'Organization audience '+(++audienceCase)}),item=await h.api('/items',owner,{space:team.id,name:'Audience proof '+audienceCase+'.txt',base64:b64('synthetic-chest-audience-'+audienceCase)}),query='/search?q='+encodeURIComponent(item.payload.name);
   assert.equal((await h.api(query,colleague)).count,0);assert.equal((await h.api(query,discoverer)).count,0);let grant;
   if(page){await page.goto(h.origin+'/app/items/'+item.id);await page.screenshot({path:`test-results/${width}-organization-team-create.png`,fullPage:true});assert.equal((await h.api(`/items/${item.id}`,owner)).can.share,true);const form=page.locator('form').filter({has:page.getByRole('button',{name:'Create link',exact:true})});await form.locator('select[name=audience]').selectOption('organisation');await form.locator('select[name=role]').selectOption('commenter');await form.locator('select[name=discoverable]').selectOption('false');await Promise.all([page.waitForNavigation(),form.getByRole('button',{name:'Create link',exact:true}).click()]);const url=(await page.locator('.flash input').inputValue()).trim();grant={url,link:(await h.api(`/items/${item.id}`,owner)).links.find(l=>l.role==='commenter')};}
   else grant=await h.api(`/items/${item.id}/links`,owner,{audience:'organisation',role:'commenter',discoverable:false});
   const token=new URL(grant.url).pathname.split('/s/')[1];await h.api('/links/open',null,{token},401);
   const guest=await h.api(`/items/${item.id}/links`,owner,{audience:'guests',guests:['audience@outside.test']}),base=new URL(guest.url).pathname,post=(path,data)=>h.fetch(path,{method:'POST',headers:{origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(data).toString()}),challenge=await post(base+'/verify',{email:'audience@outside.test'}),id=(await challenge.text()).match(/name="challenge" value="([^"]+)"/)[1],pin=h.mails.at(-1).text.match(/PIN is (\d{6})/)[1],verified=await post(base+'/pin',{challenge:id,email:'audience@outside.test',pin}),guestCookie=verified.headers.getSetCookie()[0].split(';')[0];await h.api('/links/open',guestCookie,{token},401);
   if(visitor){await visitor.goto(grant.url);await visitor.getByLabel('Comment',{exact:true}).fill('synthetic-chest-team-comment');await Promise.all([visitor.waitForNavigation(),visitor.getByRole('button',{name:'Post comment',exact:true}).click()]);await visitor.getByText('synthetic-chest-team-comment',{exact:true}).waitFor();await visitor.screenshot({path:`test-results/${width}-organization-team-comment.png`,fullPage:true});}
   else{await h.api('/links/open',colleague,{token});await h.api(`/items/${item.id}/comments`,colleague,{message:'synthetic-chest-team-comment'});}
   assert.equal((await h.api(query,colleague)).count,1);assert.ok((await h.api('/files',colleague)).recent.some(r=>r.id===item.id));assert.equal((await h.api(`/items/${item.id}`,colleague)).role,'commenter');assert.equal((await h.api(query,discoverer)).count,0);
   await h.api(`/links/${grant.link.id}`,owner,{discoverable:true});assert.equal((await h.api(query,discoverer)).count,1);await h.api(`/items/${item.id}/settings`,owner,{noDownload:true});assert.equal((await h.raw(`/api/chest/items/${item.id}/bytes/${item.payload.current}?download=true`,colleague)).status,403);assert.equal((await h.raw(`/api/chest/items/${item.id}/bytes/${item.payload.current}`,colleague)).status,403);
   if(visitor){await visitor.reload();assert.equal(await visitor.getByRole('link',{name:'Download',exact:true}).count(),0);await visitor.screenshot({path:`test-results/${width}-organization-team-preview-only.png`,fullPage:true});await page.goto(h.origin+'/app/items/'+item.id);const row=page.locator('li').filter({hasText:'Organization link'}).filter({has:page.getByRole('button',{name:'Revoke',exact:true})});await Promise.all([page.waitForNavigation(),row.getByRole('button',{name:'Revoke',exact:true}).click()]);}
   else await h.api(`/links/${grant.link.id}`,owner,{remove:true});
   await h.api(`/items/${item.id}`,colleague,undefined,403);await h.api(`/items/${item.id}`,discoverer,undefined,403);const rules={scope:'organisation',allowPublic:true,allowOrganisation:true,allowDiscovery:true,defaultAudience:'restricted',defaultRole:'viewer'};await h.api('/link-policy',owner,rules);const restricted=await h.api(`/items/${item.id}/links`,owner,{});assert.equal(restricted.link.audience,'restricted');await h.api('/link-policy',owner,{...rules,defaultAudience:'organisation'});const defaulted=await h.api(`/items/${item.id}/links`,owner,{});assert.equal(defaulted.link.audience,'organisation');assert.equal((await h.api(`/items/${item.id}`,owner)).links.find(l=>l.id===restricted.link.id).audience,'restricted');
  }
  if(!browserProof)await organizationAudience();
  const folder=await h.api('/items',owner,{space,type:'folder',name:'Shared delivery'});
  const file=await h.api('/items',owner,{parent:folder.id,name:'Pinned terms.txt',base64:b64('synthetic-chest-original')}),first=file.payload.current;await h.api(`/items/${file.id}/versions`,owner,{base64:b64('synthetic-chest-replacement')});
  const expiryDate=new Date(Date.now()+7*86_400_000);
  const expires=expiryDate.toISOString().slice(0,10);
  const limit=10;
  const link=await h.api(`/items/${file.id}/links`,owner,{audience:'organisation',role:'commenter',password:'synthetic-chest-50',versionMode:'pinned',version:first,limit,expires}),token=new URL(link.url).pathname.split('/s/')[1];
  assert.equal(link.link.password,true);assert.ok(!JSON.stringify(link).includes('salt'));
  assert.equal((await h.api('/search?q=Pinned',colleague)).count,0);await h.api('/links/open',colleague,{token,password:'wrong'},401);await h.api('/links/open',colleague,{token,password:'synthetic-chest-50'});
  console.log('Organization link: password admission complete');
  const pending=(await h.api(`/items/${file.id}`,owner)).item.current;await h.api(`/items/${file.id}/comments`,owner,{message:'synthetic-chest-pending-comment',version:pending});
  const view=await h.api(`/items/${file.id}`,colleague);assert.equal(view.item.current,first);assert.equal(view.versions.length,1);assert.equal(view.versions[0].id,first);assert.ok(!JSON.stringify(view.comments).includes('synthetic-chest-pending-comment'));assert.ok(!JSON.stringify(view.activity).includes(pending),'activity obeys pinned scope');assert.ok(!JSON.stringify(await h.api('/audit?object='+file.id,colleague)).includes(pending),'audit API obeys pinned scope');
  assert.equal((await h.raw(`/api/chest/items/${file.id}/bytes/${(await h.api(`/items/${file.id}`,owner)).item.current}?download=true`,colleague)).status,404,'pinned organization role never exposes the replacement');
  for(let n=0;n<3;n++)assert.equal(await(await h.raw(`/api/chest/items/${file.id}/bytes/${first}?download=true`,colleague)).text(),'synthetic-chest-original');
  const saved=(await h.api(`/items/${file.id}`,owner)).links.find(l=>l.id===link.link.id);
  assert.equal(saved.expires.slice(0,10),expires);
  assert.equal(saved.downloads,3);
  assert.equal(saved.limit,limit);
  const expiryLabel=expiryDate.toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const downloadCount=new RegExp(`\\b${saved.downloads} of ${limit}\\b`);
  const waitForLinkFacts=scope=>scope.filter({hasText:expiryLabel}).filter({hasText:downloadCount}).first().waitFor();
  console.log('Organization link: selected-version and download-count assertions complete');
  if(browserProof){await h.api('/uploads',owner,{parent:folder.id,name:'Unfinished original.bin',size:1000000});browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});await mkdir('test-results',{recursive:true});
  for(const width of [1440,390]){
   console.log('Organization link: browser width '+width);
   const context=await browser.newContext({viewport:{width,height:1000},ignoreHTTPSErrors:true});await context.addCookies(owner.split('; ').map(c=>{const i=c.indexOf('=');return{name:c.slice(0,i),value:c.slice(i+1),url:h.origin}}));const p=await context.newPage();await p.goto(h.origin+'/app/items/'+folder.id+'?file='+file.id);await tooltips(p,width,'shared-folder');await p.screenshot({path:`test-results/${width}-shared-folder-controls.png`,fullPage:true});await p.goto(h.origin+'/app/items/'+file.id);
   await waitForLinkFacts(p.getByRole('listitem'));
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await p.screenshot({path:`test-results/${width}-organization-link-controls.png`,fullPage:true});await p.goto(h.origin+'/app/links');
   await waitForLinkFacts(p.getByRole('listitem').filter({has:p.getByRole('link',{name:'Pinned terms.txt',exact:true})}));
   await tooltips(p,width,'link-management');await p.screenshot({path:`test-results/${width}-organization-link-management.png`,fullPage:true});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   const other=await h.signIn('colleague@example.test'),visitor=await browser.newContext({viewport:{width,height:1000},ignoreHTTPSErrors:true});await visitor.addCookies(other.split('; ').map(c=>{const i=c.indexOf('=');return{name:c.slice(0,i),value:c.slice(i+1),url:h.origin}}));const q=await visitor.newPage();await q.goto(link.url);await q.getByRole('heading',{name:'Enter the link password',exact:true}).waitFor();await q.screenshot({path:`test-results/${width}-organization-link-password.png`,fullPage:true});await q.getByLabel('Link password',{exact:true}).fill('synthetic-chest-50');await Promise.all([q.waitForNavigation(),q.getByRole('button',{name:'Open organization link',exact:true}).click()]);await q.waitForURL('**/app/items/'+file.id);await organizationAudience(p,q,width);await visitor.close();await context.close();
  }
  }
  await h.api(`/links/${link.link.id}`,owner,{remove:true});assert.equal((await h.raw(`/api/chest/items/${file.id}/bytes/${first}?download=true`,colleague)).status,403);
  const preview=await h.api('/items',owner,{space,name:'No download.txt',base64:b64('synthetic-chest-preview')}),noDown=await h.api(`/items/${preview.id}/links`,owner,{audience:'organisation',role:'viewer',download:false});await h.api('/links/open',colleague,{token:new URL(noDown.url).pathname.split('/s/')[1]});assert.equal((await h.raw(`/api/chest/items/${preview.id}/bytes/${preview.payload.current}`,colleague)).status,403);assert.equal((await h.raw(`/api/chest/items/${preview.id}/bytes/${preview.payload.current}?download=true`,colleague)).status,403);
  const limited=await h.api('/items',owner,{space,name:'Atomic count.txt',base64:b64('synthetic-chest-count')}),one=await h.api(`/items/${limited.id}/links`,owner,{audience:'organisation',role:'viewer',limit:1});await h.api('/links/open',colleague,{token:new URL(one.url).pathname.split('/s/')[1]});const results=await Promise.all([h.raw(`/api/chest/items/${limited.id}/bytes/${limited.payload.current}?download=true`,colleague),h.raw(`/api/chest/items/${limited.id}/bytes/${limited.payload.current}?download=true`,colleague)]);assert.equal(results.filter(r=>r.status===200).length,1,'parallel organization requests never exceed a one-download limit');assert.equal((await h.api(`/items/${limited.id}`,owner)).links.find(l=>l.id===one.link.id).downloads,1);
  const rights=await h.api('/items',owner,{space,name:'Equal-rights counter.txt',base64:b64('synthetic-chest-51')}),viewer=await h.api(`/items/${rights.id}/links`,owner,{audience:'organisation',role:'viewer',limit:10}),editor=await h.api(`/items/${rights.id}/links`,owner,{audience:'organisation',role:'editor',limit:10}),newerEditor=await h.api(`/items/${rights.id}/links`,owner,{audience:'organisation',role:'editor',limit:10});
  for(const l of [viewer,editor,newerEditor])await h.api('/links/open',colleague,{token:new URL(l.url).pathname.split('/s/')[1]});
  assert.equal((await h.raw(`/api/chest/items/${rights.id}/bytes/${rights.payload.current}?download=true`,colleague)).status,200);
  const counters=(await h.api(`/items/${rights.id}`,owner)).links;assert.equal(counters.find(l=>l.id===viewer.link.id).downloads,0,'viewer rights never consume an editor download');assert.equal(counters.find(l=>l.id===editor.link.id).downloads,1,'oldest link with equal effective rights is charged');assert.equal(counters.find(l=>l.id===newerEditor.link.id).downloads,0);
  const protectedFile=await h.api('/items',owner,{space,name:'Session-bound password.txt',base64:b64('synthetic-chest-52')}),protectedLink=await h.api(`/items/${protectedFile.id}/links`,owner,{audience:'organisation',password:'synthetic-chest-53'}),protectedToken=new URL(protectedLink.url).pathname.split('/s/')[1];await h.api('/links/open',colleague,{token:protectedToken,password:'synthetic-chest-53'});
  const freshSession=await h.signIn('colleague@example.test');await h.api('/links/open',freshSession,{token:protectedToken},401);
  const sessions=await h.api('/people',owner,{action:'sessions',email:'colleague@example.test'});for(const session of sessions.filter(s=>s.active))await h.api('/people',owner,{action:'revoke',email:'colleague@example.test',session:session.id});assert.equal((await h.raw(`/api/chest/items/${protectedFile.id}`,colleague)).status,401);
  const renewed=await h.signIn('colleague@example.test');await h.api('/links/open',renewed,{token:protectedToken},401);await h.api('/links/open',renewed,{token:protectedToken,password:'synthetic-chest-53'});
  await h.sql("UPDATE chest_records SET payload=json_set(payload,'$.at',CAST(? AS INTEGER)) WHERE kind='member-link-session' AND json_extract(payload,'$.link')=?",Date.now()-13*3600000,protectedLink.link.id);await h.api('/links/open',renewed,{token:protectedToken},401);
  console.log('SHARE-001 organization passwords, exact pinned projection, hidden pending versions, 3-of-10 expiry display, one-click revoke, preview-only and atomic count passed'+(browserProof?' with 1440/390 creation/password/management screens':''));
 }finally{await browser?.close();await h.close()}
}
export async function largeFolderSnapshotFlow(){
 const h=await harness(),start=Date.now();
 try{
  await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Alex Morgan'});const owner=await h.signIn(h.vars.OWNER_EMAIL),space=(await h.api('/files',owner)).personal,folder=await h.api('/items',owner,{space,type:'folder',name:'501-file snapshot'}),files=[];
  for(let n=0;n<501;n++)files.push(await h.api('/items',owner,{parent:folder.id,name:`Original ${n}.txt`,base64:b64(`synthetic-chest-${n}`)}));
  const link=await h.api(`/items/${folder.id}/links`,owner,{audience:'public',versionMode:'pinned'}),base=new URL(link.url).pathname;
  const late=await h.api('/items',owner,{parent:folder.id,name:'Arrived later.txt',base64:b64('synthetic-chest-later')});await h.api(`/items/${files[500].id}/rename`,owner,{name:'Renamed later.txt'});await h.api(`/items/${files[500].id}/versions`,owner,{base64:b64('synthetic-chest-changed')});
  const page=await(await h.fetch(base)).text();assert.match(page,/shared this folder with you\. 501 files\./);assert.match(page,/Original 500.txt/);assert.doesNotMatch(page,/Arrived later|Renamed later/);assert.equal(await(await h.fetch(`${base}/f/${files[500].id}`)).text(),'synthetic-chest-500');assert.equal((await h.fetch(`${base}/f/${late.id}`)).status,404);
  await h.api(`/items/${files[0].id}/settings`,owner,{restricted:true});assert.equal((await h.fetch(`${base}/f/${files[0].id}`)).status,404);await h.api(`/public-links/${link.link.id}/revoke`,owner,{});assert.equal((await h.fetch(`${base}/f/${files[500].id}`)).status,410);
  console.log('SHARE-001 snapshot receipt '+JSON.stringify({head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),files:501,membership:true,names:true,exactOriginals:true,restriction:true,revoke:true,elapsedMs:Date.now()-start,run:process.env.CHEST_SNAPSHOT_RUN_ID??'local'}));
 }finally{await h.close()}
}
