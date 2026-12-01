// TRANSFER-002, through the built Worker and the real browser picker and download.
// Use a temporary volume with at least 15 GiB free for R2 and the browser download.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {open,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from '@playwright/test';
import {harness} from './harness.mjs';

async function hash(path){
 const digest=createHash('sha256');
 for await(const chunk of createReadStream(path))digest.update(chunk);
 return digest.digest('hex');
}
const size=6_000_000_000;
const filename='Site survey original.bin';
const timeout=480_000;
const firstParts=(start,end)=>Array.from({length:end-start+1},(_,i)=>i+start);
assert.equal(process.env.CHEST_TEST_CHECKOUT,'1','Run in a fresh test checkout');
const h=await harness();
let browser;
try{
 const path=join(h.directory,filename),fixture=await open(path,'wx');
 try{
  // A sparse file keeps fixture disk usage small. Distinct markers reveal dropped or reordered parts.
  await fixture.truncate(size);
  for(let offset=0;offset<size;offset+=1024**2)await fixture.write(String(offset),offset,'utf8');
  await fixture.write('end',size-3,'utf8');
 }finally{await fixture.close()}
 const original=await hash(path);
 assert.equal((await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Owner'})).status,303);
 const owner=await h.signIn(h.vars.OWNER_EMAIL);
 assert.equal((await h.fetch('/setup',{method:'POST',headers:{cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'})).status,303);
 const email='survey@example.test';
 await h.api('/people',owner,{action:'invite',email,name:'Survey staff'});
 const staff=await h.signIn(email,true),{personal}=await h.api('/files',staff);
 const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
 // The harness uses a self-signed local certificate, including for Chromium's download connection.
 browser=await chromium.launch({headless:true,executablePath,downloadsPath:h.directory,args:['--ignore-certificate-errors','--use-mock-keychain','--password-store=basic',...(executablePath?['--no-sandbox']:[])]});
 const context=await browser.newContext({ignoreHTTPSErrors:true});
 await context.addCookies(staff.split('; ').map(cookie=>{
  const at=cookie.indexOf('=');
  return {name:cookie.slice(0,at),value:cookie.slice(at+1),url:h.origin};
 }));
 const page=await context.newPage(),folder=h.origin+`/app/spaces/${personal}`;
 await page.goto(folder);
 const input=page.locator('[data-upload] input[data-pick]').first();
 const opened=()=>page.waitForResponse(r=>r.url()===h.origin+'/api/chest/uploads'&&r.request().method()==='POST').then(async r=>{
  assert.equal(r.status(),200);
  return r.json();
 });
 const started=opened(),first=[],missing=[];
 let interrupted=true;
 page.on('request',request=>{
  const part=/^\/api\/chest\/uploads\/[^/]+\/parts\/(\d+)$/.exec(new URL(request.url()).pathname);
  if(request.method()==='PUT'&&part)(interrupted?first:missing).push(Number(part[1]));
 });
 const firstReply=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/parts/1'),{timeout:45_000});
 await input.setInputFiles(path);
 const {id,partSize}=await started,accepted=Math.floor(4*1024**3/partSize)+1;
 // Intercept just the request that should fail. Part bodies stay out of Playwright's
 // routing channel for the other 6 GB of browser requests.
 const network=await context.newCDPSession(page);
 let blocked=0;
 network.on('Fetch.requestPaused',async ({requestId})=>{
  blocked++;
  await network.send('Fetch.failRequest',{requestId,errorReason:'InternetDisconnected'});
 });
 await network.send('Fetch.enable',{patterns:[{urlPattern:`${h.origin}/api/chest/uploads/${id}/parts/${accepted+1}`}]});
 const firstResponse=await firstReply;
 assert.equal(firstResponse.status(),200,'Chest accepts the first large upload part');
 const received=accepted*partSize,pct=Math.floor(received*100/size);
 const row=page.locator('.upload-item').filter({hasText:filename});
 await row.getByText(`Connection lost at ${pct}%`,{exact:false}).waitFor({timeout});
 assert.ok(blocked>0);
 assert.deepEqual(first.filter(part=>part!==accepted+1),firstParts(1,accepted));
 const held=await h.api(`/uploads/${id}`,staff);
 assert.equal(held.received,received);
 assert.deepEqual(held.parts,firstParts(1,accepted));
 assert.ok(!(await h.api(`/spaces/${personal}`,staff)).children.some(item=>item.name===filename));
 console.log(`TRANSFER-002 interrupted after ${received} accepted bytes (${pct}%).`);

 await page.reload();
 const waiting=page.locator('[data-waiting]').filter({hasText:filename});
 assert.match(await waiting.innerText(),new RegExp(`${pct}% of .+ received`));
 await network.send('Fetch.disable');
 await network.detach();
 interrupted=false;
 const reopened=opened();
 await input.setInputFiles(path);
 const resume=await reopened;
 assert.equal(resume.id,id);
 assert.equal(resume.received,received);
 assert.deepEqual(resume.parts,held.parts);

 await row.getByText('Checking every byte',{exact:true}).waitFor({timeout});
 assert.deepEqual(missing,firstParts(accepted+1,Math.ceil(size/partSize)));
 await page.waitForURL('**/app/items/*',{timeout:600_000});
 const item=new URL(page.url()).pathname.split('/').at(-1);
 const view=await h.api(`/items/${item}`,staff);
 assert.equal(view.versions.length,1);
 assert.equal(view.versions[0].size,size);
 assert.equal(view.versions[0].checksum,original);
 const [download]=await Promise.all([
  page.waitForEvent('download',{timeout}),
  page.locator('.doc-actions').getByRole('link',{name:'Download',exact:true}).click({noWaitAfter:true}),
 ]);
 assert.equal(await download.failure(),null);
 const downloaded=await download.path();
 assert.equal((await stat(downloaded)).size,size);
 assert.equal(await hash(downloaded),original);
 console.log('TRANSFER-002 passed: the 6 GB browser upload resumed with exactly the missing parts, and the retained and downloaded SHA-256 matched the original.');
}finally{
 await browser?.close();
 await h.close();
}
