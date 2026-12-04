import {guestNavigation} from './guest-navigation.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,utimes,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,expect} from '@playwright/test';
import {harness} from './harness.mjs';

async function guestUploadFlow(width){
const h=await harness();
let browser;
try{
 const email='contributor@outside.test',other='colleague@outside.test';
 const expires=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
 await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Alex Morgan'});
 const owner=await h.signIn(h.vars.OWNER_EMAIL),{personal:space}=await h.api('/files',owner);
 await h.fetch('/setup',{method:'POST',headers:{cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'});
 const folder=await h.api('/items',owner,{space,type:'folder',name:'Supplier handover'});
 const invite=async(guests,role='contributor')=>h.api(`/items/${folder.id}/links`,owner,{audience:'guests',role,guests,expires});
 const grant=await invite([email,other]),base=new URL(grant.url).pathname,uploads=base+'/uploads';
 const press=(page,name)=>guestNavigation(page.getByRole('button',{name,exact:true}),name);
 browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});
 const newPage=async()=> (await browser.newContext({viewport:{width,height:900},ignoreHTTPSErrors:true})).newPage();
 const verify=async(page,path,address)=>{
  await page.goto(h.origin+path);
  await page.getByLabel('Email',{exact:true}).fill(address);
  await press(page,'Email a PIN');
  const message=h.mails.findLast(m=>[m.to].flat().includes(address));
  await page.getByLabel('One-time PIN').fill(message.text.match(/PIN is (\d{6})/)[1]);
  await press(page,'Verify PIN');
 };
 const guest=await newPage();
 const origin={origin:h.origin},metadata={name:'Handover originals.bin',size:17*1024*1024};
 assert.equal((await guest.request.post(h.origin+uploads,{headers:origin,data:metadata})).status(),403);
 await verify(guest,base,email);
 assert.equal((await guest.request.post(h.origin+uploads,{headers:{origin:'https://elsewhere.test'},data:metadata})).status(),403);
 await expect(guest.getByText(`Verified as ${email}.`,{exact:false})).toBeVisible();

 // A real file on disk keeps its last-modified time when reselected after reload.
 const original=Buffer.alloc(metadata.size);
 for(let i=0;i<original.length;i++)original[i]=i%251;
 const digest=createHash('sha256').update(original).digest('hex'),local=join(h.directory,metadata.name);
 const modified=new Date('2026-01-01T12:00:00Z');
 await writeFile(local,original);
 await utimes(local,modified,modified);
 const changedDirectory=join(h.directory,'changed');await mkdir(changedDirectory);
 const changed=join(changedDirectory,metadata.name),different=Buffer.from(original);
 different[0]^=1;
 await writeFile(changed,different);await utimes(changed,modified,modified);
 const pick=guest.getByLabel('Files',{exact:true}),submit=guest.getByRole('button',{name:'Upload files',exact:true});
 const progress=guest.getByRole('status'),partRequests=[],uploadPaths=new Set();
 let offline=true;
 const partPattern=url=>url.pathname.startsWith(uploads+'/')&&url.searchParams.has('part');
 await guest.route(partPattern,route=>{
  const url=new URL(route.request().url()),part=Number(url.searchParams.get('part'));
  uploadPaths.add(url.pathname);
  partRequests.push(part);
  return offline&&part>1?route.abort('internetdisconnected'):route.continue();
 });
 await pick.setInputFiles(local);
 await submit.click();
 await expect(progress).toContainText('Connection interrupted at 47%',{timeout:30_000});
 assert.deepEqual(partRequests,[1,2]);
 const [reservation]=uploadPaths;
 const children=async()=> (await h.api(`/items/${folder.id}`,owner)).children;
 assert.equal((await children()).length,0,'parts remain private until completion');

 const sibling=await newPage(),parallelGrant=await invite([email]),parallelBase=new URL(parallelGrant.url).pathname;
 await verify(sibling,parallelBase,email);
 assert.equal((await sibling.request.get(h.origin+parallelBase+'/uploads/'+reservation.split('/').at(-1))).status(),404);
 await expect(sibling.getByRole('heading',{name:'Unfinished uploads'})).toHaveCount(0);
 await verify(sibling,base,other);
 assert.equal((await sibling.request.get(h.origin+reservation)).status(),404);
 await expect(sibling.getByRole('heading',{name:'Unfinished uploads'})).toHaveCount(0);
 const readonly=await invite([other],'viewer'),readBase=new URL(readonly.url).pathname;
 await verify(sibling,readBase,other);
 await expect(sibling.getByRole('button',{name:'Upload files'})).toHaveCount(0);
 assert.equal((await sibling.request.post(h.origin+readBase+'/uploads',{headers:origin,data:metadata})).status(),403);
 await sibling.context().close();

 await guest.reload();
 await expect(guest.getByRole('heading',{name:'Unfinished uploads'})).toBeVisible();
 await expect(guest.getByRole('listitem').filter({hasText:metadata.name})).toContainText('47%');
 offline=false;partRequests.length=0;
 await pick.setInputFiles(changed);
 await submit.click();
 await expect(progress).toContainText('The selected file differs from the unfinished upload.');
 assert.deepEqual(partRequests,[],'matching file metadata cannot reuse parts from different bytes');
 const wrongPart=await guest.request.post(h.origin+reservation+'?part=1',{headers:origin,data:different.subarray(0,8*1024*1024)});
 assert.equal(wrongPart.status(),400);
 assert.equal((await wrongPart.json()).error,'checksum_mismatch');
 assert.equal((await children()).length,0);

 // Lose the response after Chest commits. A second reload must recover the completed item.
 const ending=url=>url.pathname.startsWith(uploads+'/')&&!url.search;
 await guest.route(ending,async route=>{
  const committed=await route.fetch({maxRedirects:0});
  assert.equal(committed.status(),200);
  await route.abort('internetdisconnected');
 });
 await pick.setInputFiles(local);
 await submit.click();
 await expect(progress).toContainText('Connection interrupted at 100%',{timeout:45_000});
 assert.deepEqual(partRequests,[2,3],'the browser sends only missing parts after reload');
 assert.equal(uploadPaths.size,1,'the browser resumes the same reservation');
 await guest.unroute(ending);
 await guest.reload();
 await expect(guest.getByRole('link',{name:`Open file and versions: ${metadata.name}`})).toBeVisible();
 await expect(guest.getByRole('heading',{name:'Unfinished uploads'})).toHaveCount(0);
 const [file]=await children();
 assert.ok(file);
 const replay=await guest.request.post(h.origin+reservation,{headers:origin});
 assert.equal(replay.status(),200);
 assert.equal((await replay.json()).result.item,file.id,'completion can be replayed without publishing again');
 assert.equal((await children()).length,1);
 const {versions}=await h.api(`/items/${file.id}`,owner);
 assert.equal(versions.length,1);
 assert.equal(versions[0].actor,email);
 assert.equal(versions[0].checksum,digest);
 assert.equal(versions[0].size,metadata.size);
 const audit=await h.api(`/audit?paginate=true&action=file.upload&object=${file.id}`,owner);
 assert.deepEqual(audit.rows.map(row=>row.actor),[email]);
 const download=await guest.request.get(h.origin+base+'/f/'+file.id);
 assert.equal(download.status(),200);
 assert.equal(createHash('sha256').update(await download.body()).digest('hex'),digest);

 const note='Handover note.txt',notePath=join(h.directory,note);
 await writeFile(notePath,'Check the supplied originals.');
 partRequests.length=0;
 await pick.setInputFiles([local,notePath]);
 await submit.click();
 await expect(guest.getByRole('link',{name:`Open file and versions: ${note}`})).toBeVisible();
 assert.deepEqual(partRequests,[1],'retrying a completed file sends only the new small file');
 const files=await children();
 assert.equal(files.length,2);
 const second=files.find(row=>row.name===note);
 assert.ok(second);
 const noteHistory=await h.api(`/items/${second.id}`,owner);
 assert.equal(noteHistory.versions[0].actor,email);

 // Revoke after every part reaches Chest, immediately before the browser sends completion.
 await guest.unroute(partPattern);
 await guest.route(ending,async route=>{
  if(route.request().method()==='POST')await h.api(`/public-links/${grant.link.id}/revoke`,owner,{});
  await route.continue();
 });
 const refused=guest.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.startsWith(uploads+'/')&&!new URL(response.url()).search);
 await pick.setInputFiles({name:'Revoked original.bin',mimeType:'application/octet-stream',buffer:original.subarray(0,9*1024*1024)});
 await submit.click();
 assert.equal((await refused).status(),410);
 await expect(progress).toContainText('This link was turned off.');
 assert.equal((await children()).length,2,'a revoked grant publishes nothing');
 console.log(`SHARE-010 guest browser upload passed at ${width}: verified scope, exact-byte resume after reload, lost completion response, guest attribution and revocation.`);
}finally{
 await browser?.close();
 await h.close();
}
}

for(const width of [1440,390])await guestUploadFlow(width);
