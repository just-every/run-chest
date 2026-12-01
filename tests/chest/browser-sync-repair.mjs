// AGENT-003 and SYNC-002: real queue repair, explicit conflict choices and independent byte verification.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {chromium} from '@playwright/test';
import {harness} from './harness.mjs';
import {runCompanion} from '../../scripts/sync-companion/run.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),h=await harness(),roots=[];
let browser;
try {
 await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Alex Morgan'});
 const owner=await h.signIn(h.vars.OWNER_EMAIL),email='dana@example.test';
 await h.fetch('/setup',{method:'POST',headers:{cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'});
 await h.api('/people',owner,{action:'invite',email,name:'Dana Chen'});const member=await h.signIn(email,true);
 await mkdir('test-results',{recursive:true});
 browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});
 for(const width of [1440,390]) {
  const context=await browser.newContext({viewport:{width,height:950},ignoreHTTPSErrors:true});
  await context.addCookies(member.split('; ').map(c=>{const i=c.indexOf('=');return {name:c.slice(0,i),value:c.slice(i+1),url:h.origin}}));
  const page=await context.newPage(),shot=async(name,mask=[])=>{await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${width} ${name} fits`);await page.screenshot({path:`test-results/${width}-sync-repair-${name}.png`,fullPage:true,mask})};
  await page.goto(h.origin+'/app/devices');const folded=page.getByText('Command-line companion',{exact:true});if(await folded.count())await folded.click();await page.getByText('Connect the command-line companion',{exact:true}).click();
  const enrollment=page.locator('form').filter({has:page.getByRole('button',{name:'Create companion key',exact:true})});await enrollment.getByLabel('Device name',{exact:true}).fill(`Dana workstation ${width}`);await shot('connect');
  await Promise.all([page.waitForNavigation(),enrollment.getByRole('button',{name:'Create companion key',exact:true}).click()]);
  await page.getByRole('heading',{name:'Companion key created',exact:true}).waitFor();
  const token=await page.locator('.receipt').textContent();await shot('key',[page.locator('.receipt')]);
  const registered=(await h.api('/devices',member)).find(d=>d.name===`Dana workstation ${width}`),enrolled={device:registered,token};assert.ok(token.startsWith('chest_dev_'));
  const space=await h.api('/spaces',owner,{name:`Harbor project ${width}`});
  await h.api(`/spaces/${space.id}/members`,owner,{members:[{principal:h.vars.OWNER_EMAIL,role:'manager'},{principal:email,role:'contributor'}]});
  const folder=await h.api('/items',owner,{space:space.id,type:'folder',name:'Project records'}),files={};
  const contents={'Plan.txt':'Harbor work plan.\n'.repeat(8000),'Budget.txt':'Approved budget: 25000 USD','Schedule.txt':'Monday arrival','Private.txt':'Private project notes'};
  for(const [name,content] of Object.entries(contents))files[name]=await h.api('/items',owner,{parent:folder.id,name,base64:Buffer.from(content).toString('base64')});
  const root=await mkdtemp(join(tmpdir(),'chest-repair-'));roots.push(root);
  let interrupted=false,resumed=false;
  const transport=async(url,init={})=>{const u=new URL(url);if(init.headers?.range==='bytes=500-')resumed=true;return h.fetch(u.pathname+u.search,init)};
  const lossy=async(url,init)=>{
   const response=await transport(url,init);
   if(!interrupted&&new URL(url).pathname===`/api/chest/sync/items/${files['Plan.txt'].id}/content`){
    interrupted=true;const bytes=new Uint8Array(await response.arrayBuffer());let sent=false;
    return new Response(new ReadableStream({pull(c){if(!sent){sent=true;c.enqueue(bytes.slice(0,500))}else c.error(Error('test network interruption'))}}),{status:response.status,headers:response.headers});
   }
   return response;
  };
  const options={origin:h.origin,folder:folder.id,root,token:enrolled.token,fetch:transport};
  await runCompanion({...options,fetch:lossy});assert.ok(interrupted);
  await assert.rejects(readFile(join(root,'Plan.txt')),'interrupted hydration is not published as a complete file');
  await h.stop();await h.start();await runCompanion(options);assert.ok(resumed,'the interrupted file resumes its saved byte range');
  for(const [name,content] of Object.entries(contents))assert.equal(hash(await readFile(join(root,name))),hash(content));
  let report=(await h.api('/sync-repair',member)).find(r=>r.device===enrolled.device.id);assert.equal(report.state,'verified');
  assert.ok(report.files.every(f=>f.state==='verified'));
  await writeFile(join(root,'Plan.txt'),'Locally revised Harbor plan');
  const offlineBudget='Offline budget: 27000 USD',remoteBudget='Remote budget: 29000 USD';
  const offlineSchedule='Wednesday arrival',remoteSchedule='Friday arrival';
  await writeFile(join(root,'Budget.txt'),offlineBudget);
  await writeFile(join(root,'Schedule.txt'),offlineSchedule);
  await writeFile(join(root,'Private.txt'),'Private local edit retained');
  await h.api(`/items/${files['Budget.txt'].id}/versions`,owner,{base64:Buffer.from(remoteBudget).toString('base64')});
  await h.api(`/items/${files['Schedule.txt'].id}/versions`,owner,{base64:Buffer.from(remoteSchedule).toString('base64')});
  await h.api(`/items/${files['Private.txt'].id}/settings`,owner,{restricted:true});
  await runCompanion({...options,pause:true});
  report=(await h.api('/sync-repair',member)).find(r=>r.device===enrolled.device.id);assert.equal(report.state,'waiting');
  assert.ok(report.files.some(f=>f.state==='conflicted'));assert.ok(report.files.some(f=>f.state==='denied'));
  assert.ok(!JSON.stringify(report).includes('Private.txt'),'a revoked file has no name or hashes in diagnosis');
  await h.api('/sync-repair/resume',owner,{device:enrolled.device.id,folder:folder.id,revision:report.revision},403);
  await page.goto(h.origin+'/app/devices');await page.getByRole('heading',{name:'Sync repair',exact:true}).waitFor();await shot('paused');
  const resume=page.getByRole('button',{name:'Authorize this paused queue to resume',exact:true}).last();
  await Promise.all([page.waitForNavigation(),resume.click()]);await shot('authorized');
  await h.stop();await h.start();await runCompanion(options);
  await page.reload();await shot('repaired');
  report=(await h.api('/sync-repair',member)).find(r=>r.device===enrolled.device.id);
  const plan=report.files.find(f=>f.path==='Plan.txt');assert.equal(plan.state,'verified');assert.equal(plan.localChecksum,hash('Locally revised Harbor plan'));assert.equal(plan.localChecksum,plan.remoteChecksum);
  const budget=report.files.find(f=>f.path==='Budget.txt');assert.equal(budget.state,'conflicted');assert.ok(budget.conflictItem && budget.picker);
  const budgetId=files['Budget.txt'].id,scheduleId=files['Schedule.txt'].id;
  const item=(id,cookie=member)=>h.api(`/items/${id}`,cookie);
  const originalHash=async(id,version,cookie=member)=>{
   const response=await h.raw(`/api/chest/items/${id}/bytes/${version}?download=true`,cookie);
   assert.equal(response.status,200);return hash(Buffer.from(await response.arrayBuffer()));
  };
  const before=await item(budgetId),remoteVersion=before.item.current;
  const offlineVersion=(await item(budget.conflictItem)).versions[0].id;
  assert.equal(hash(await readFile(join(root,'Budget.txt'))),hash(offlineBudget));
  assert.equal(await originalHash(budgetId,remoteVersion),hash(remoteBudget));
  assert.equal(await originalHash(budget.conflictItem,offlineVersion),hash(offlineBudget));
  const pick=async(name,side)=>{
   await page.goto(h.origin+'/app/devices');
   const devicePanel=page.getByRole('heading',{name:`Dana workstation ${width} · Project records`,exact:true}).locator('..');
   const row=devicePanel.getByRole('listitem').filter({has:page.getByText(name,{exact:true})});
   const button=row.getByRole('button',{name:'Save conflict choice',exact:true});
   await row.getByRole('combobox',{name:/^Version to make current/}).selectOption(side);
   await Promise.all([page.waitForNavigation(),button.click()]);
   await row.getByText(side==='offline'?'Choice saved: offline copy.':'Choice saved: server version.',{exact:false}).waitFor();
  };
  const side=width===1440?'offline':'server',winner=side==='offline'?offlineBudget:remoteBudget;
  const choice={device:enrolled.device.id,folder:folder.id,revision:report.revision,item:budgetId,remoteVersion,side};
  await h.api('/sync-repair/conflict',owner,choice,403);
  await h.api('/sync-repair/conflict',member,{...choice,remoteVersion:'outdated'},409);
  await pick('Budget.txt',side);await shot('choice');
  assert.equal((await item(budgetId)).item.current,remoteVersion,'a saved choice waits for the companion');
  await runCompanion({...options,pause:true});
  const applyChoice=(id,copy,contents)=>h.fetch('/api/chest/sync/repair/conflict',{method:'POST',headers:{authorization:`Bearer ${enrolled.token}`,'content-type':'application/json'},
   body:JSON.stringify({folder:folder.id,item:id,copy,localChecksum:hash(contents),localSize:Buffer.byteLength(contents)})});
  const pausedChoice=await applyChoice(budgetId,budget.conflictItem,offlineBudget);
  assert.equal(pausedChoice.status,409);
  assert.equal((await pausedChoice.json()).error,'queue_paused');
  await page.reload();
  await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Authorize this paused queue to resume',exact:true}).click()]);
  if(side==='offline'){
   let lost=false;
   await runCompanion({...options,fetch:async(url,init)=>{
    const response=await transport(url,init);
    if(!lost && new URL(url).pathname==='/api/chest/sync/repair/conflict' && JSON.parse(init.body).item===budgetId){
     assert.equal(response.status,200);lost=true;
     throw Error('test lost resolution receipt');
    }
    return response;
   }});
   assert.ok(lost);
  }
  await h.stop();await h.start();await runCompanion(options);
  await h.stop();await h.start();await runCompanion(options);
  const after=await item(budgetId);
  assert.equal(await originalHash(budgetId,after.item.current),hash(winner));
  assert.equal(await originalHash(budgetId,remoteVersion),hash(remoteBudget));
  assert.equal(await originalHash(budget.conflictItem,offlineVersion),hash(offlineBudget));
  assert.equal(after.versions.length,before.versions.length+(side==='offline'?1:0),'a replay never creates an extra version');
  assert.equal(hash(await readFile(join(root,'Budget.txt'))),hash(winner));
  if(side==='server'){
   const retained=join(root,'.chest-sync','retained');
   const copies=await Promise.all((await readdir(retained)).map(name=>readFile(join(retained,name))));
   assert.ok(copies.some(bytes=>hash(bytes)===hash(offlineBudget)),'replacing the working file keeps its prior bytes privately');
  }
  report=(await h.api('/sync-repair',member)).find(r=>r.device===enrolled.device.id);
  assert.equal(report.files.find(f=>f.path==='Budget.txt').state,'verified');
  await page.goto(h.origin+`/app/items/${folder.id}`);
  assert.equal(await page.getByRole('heading',{name:'Sync conflict: Budget.txt was edited on two devices',exact:true}).count(),0);
  await page.getByRole('heading',{name:'Sync conflict: Schedule.txt was edited on two devices',exact:true}).waitFor();
  await pick('Schedule.txt','offline');
  const pending=report.files.find(f=>f.path==='Schedule.txt'),scheduleVersion=(await item(scheduleId)).item.current;
  await h.api(`/items/${scheduleId}/settings`,owner,{restricted:true});
  const apply=await applyChoice(scheduleId,pending.conflictItem,offlineSchedule);
  assert.equal(apply.status,403,'a still-enrolled device cannot apply a choice after its file grant is revoked');
  await h.stop();await h.start();await runCompanion(options);
  const schedule=await item(scheduleId,owner);
  assert.equal(schedule.item.current,scheduleVersion);
  assert.equal(await originalHash(scheduleId,scheduleVersion,owner),hash(remoteSchedule));
  assert.equal(hash(await readFile(join(root,'Schedule.txt'))),hash(offlineSchedule));
  assert.equal(await readFile(join(root,'Private.txt'),'utf8'),'Private local edit retained');
  assert.equal((await h.api('/sync-repair',owner)).length,0,'a different user gets no local queue telemetry');
  await h.api('/sync-repair/resume',member,{device:enrolled.device.id,folder:folder.id,revision:'outdated'},409);
  await h.api(`/spaces/${space.id}/members`,owner,{members:[{principal:h.vars.OWNER_EMAIL,role:'manager'}]});await page.reload();await shot('denied');
  report=(await h.api('/sync-repair',member)).find(r=>r.device===enrolled.device.id);assert.ok(report.files.every(f=>f.state==='denied'));assert.equal(report.canResume,false);
  await h.api('/sync-repair/resume',member,{device:enrolled.device.id,folder:folder.id,revision:report.revision},403);
  await context.close();
 }
 console.log('AGENT-003 and SYNC-002 passed at 1440/390: interrupted hydration, scoped resume, both picker choices, restart checksums and revoked pending choice');
}finally{await browser?.close();await h.close();for(const root of roots)await rm(root,{recursive:true,force:true})}
