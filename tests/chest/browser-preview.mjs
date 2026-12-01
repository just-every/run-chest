import assert from 'node:assert/strict';
import {zip} from './fixtures.mjs';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {tooltips} from './tooltip-proof.mjs';

export async function mediaPreviewJourney({page,owner,reader,h,width}) {
 const space=(await h.api('/files',owner)).personal;
 const fixtures=[
  {tag:'video',extension:'mp4',type:'video/mp4',name:'Site survey.mp4'},
  {tag:'audio',extension:'mp3',type:'audio/mpeg',name:'Site briefing.bin'},
 ];
 const revoked=[];
 const freshRange=({source,range})=>page.evaluate(async ({source,range})=>{
  const response=await fetch(source,{cache:'no-store',headers:{range}});
  return {status:response.status,error:(await response.json()).error,range:response.headers.get('content-range')};
 },{source,range});
 const restricted={status:403,error:'download_restricted',range:null};
 for(const {tag,extension,type,name} of fixtures){
  const original=await readFile(new URL(`./media-fixtures/sample.${extension}`,import.meta.url));
  const file=await h.api('/items',owner,{space,name:`${width} ${name}`,base64:original.toString('base64')});
  await h.api(`/items/${file.id}/shares`,owner,{principal:reader,role:'viewer'});
  const path=`/app/items/${file.id}`, source=`/api/chest/items/${file.id}/bytes/${file.payload.current}`;
  const initialRange=page.waitForResponse(r=>r.url()===h.origin+source&&r.request().resourceType()==='media'&&r.request().headers().range,{timeout:15_000});
  const [initial]=await Promise.all([initialRange,page.goto(h.origin+path)]);
  assert.equal(initial.status(),206);
  assert.equal(initial.headers()['content-type'],type);
  assert.equal(initial.headers()['accept-ranges'],'bytes');
  assert.ok(Number(initial.headers()['content-length'])>0);
  const player=page.locator(`.media-preview ${tag}[controls]`);
  assert.equal(await player.getAttribute('src'),source,'the player uses the current version URL');
  assert.ok(await player.evaluate(e=>e.getBoundingClientRect().right<=innerWidth),'controls fit the viewport');
  await page.waitForFunction(tag=>{
   const media=document.querySelector(`.media-preview ${tag}`);
   if(media.error)throw Error(media.error.message);
   return media.readyState>=HTMLMediaElement.HAVE_METADATA;
  },tag,{timeout:15_000});
  const halfway=await player.evaluate(async media=>{
   media.muted=true;
   await media.play();
   media.pause();
   const time=media.duration/2;
   media.currentTime=time;
   return time;
  });
  assert.ok(halfway>3.9&&halfway<4.1);
  await page.waitForFunction(({tag,halfway})=>{
   const media=document.querySelector(`.media-preview ${tag}`);
   return !media.seeking&&Math.abs(media.currentTime-halfway)<0.1&&media.readyState>=HTMLMediaElement.HAVE_CURRENT_DATA;
  },{tag,halfway},{timeout:15_000});
  await player.evaluate(media=>media.play());
  await page.waitForFunction(({tag,halfway})=>document.querySelector(`.media-preview ${tag}`).currentTime>halfway+0.1,{tag,halfway},{timeout:15_000});
  await player.evaluate(media=>media.pause());

  const full=await page.request.get(h.origin+source);
  assert.equal(full.status(),200);
  assert.equal(full.headers()['content-length'],String(original.length));
  assert.deepEqual(await full.body(),original);
  const suffix=await page.request.get(h.origin+source,{headers:{range:'bytes=-32'}});
  assert.equal(suffix.status(),206);
  assert.equal(suffix.headers()['content-range'],`bytes ${original.length-32}-${original.length-1}/${original.length}`);
  assert.equal(suffix.headers()['content-length'],'32');
  assert.deepEqual(await suffix.body(),original.subarray(-32));
  const invalid=await page.request.get(h.origin+source,{headers:{range:'bytes=-0'}});
  assert.equal(invalid.status(),416);

  // The open player's URL still serves the same immutable bytes after the next upload.
  await h.api(`/items/${file.id}/versions`,owner,{filename:'Replacement.txt',base64:Buffer.from('Replacement version').toString('base64')});
  const offset=Math.floor(original.length/2), range=`bytes=${offset}-${offset+31}`;
  const retained=await page.request.get(h.origin+source,{headers:{range}});
  assert.equal(retained.status(),206);
  assert.equal(retained.headers()['content-range'],`bytes ${offset}-${offset+31}/${original.length}`);
  assert.equal(retained.headers()['content-length'],'32');
  assert.equal(retained.headers()['cache-control'],'no-store');
  assert.deepEqual(await retained.body(),original.subarray(offset,offset+32));
  await h.api(`/items/${file.id}/versions/${file.payload.current}/restore`,owner,{});
  await h.api(`/items/${file.id}/settings`,owner,{noDownload:true});
  assert.equal(await player.getAttribute('src'),source,'the player remains open on the old version');
  assert.deepEqual(await freshRange({source,range}),restricted);
  assert.equal((await page.reload()).status(),200,'the viewer still has file access');
  assert.equal(await page.locator('.media-preview').count(),0);
  revoked.push({source,range});
 }
 await h.stop();
 await h.start();
 for(const request of revoked)assert.deepEqual(await freshRange(request),restricted,'fresh ranges stay revoked after restart');

 const sample=await readFile(new URL('./media-fixtures/sample.mp4',import.meta.url));
 const truncated=sample.subarray(0,sample.readUInt32BE(0));
 const damaged=await h.api('/items',owner,{space,name:`${width} Damaged video.mp4`,base64:truncated.toString('base64')});
 await h.api(`/items/${damaged.id}/shares`,owner,{principal:reader,role:'viewer'});
 await page.goto(h.origin+`/app/items/${damaged.id}`);
 await page.getByText('The browser could not open the preview.',{exact:false}).waitFor({timeout:15_000});
 const download=page.getByRole('link',{name:'Download',exact:true});
 const original=await page.request.get(h.origin+await download.getAttribute('href'));
 assert.equal(original.status(),200);
 assert.match(original.headers()['content-disposition'],/^attachment;/);
 assert.deepEqual(await original.body(),truncated);

 const fake=await h.api('/items',owner,{space,name:`${width} Plain text.mp4`,base64:Buffer.from('This is plain text.').toString('base64')});
 await h.api(`/items/${fake.id}/shares`,owner,{principal:reader,role:'viewer'});
 await page.goto(h.origin+`/app/items/${fake.id}`);
 assert.equal(await page.locator('.media-preview').count(),0,'an extension alone does not select a media player');
 const tagOnly=Buffer.from([0x49,0x44,0x33,3,0,0,0,0,0,1]);
 const fakeAudio=await h.api('/items',owner,{space,name:`${width} Incomplete tag.mp3`,base64:tagOnly.toString('base64')});
 await h.api(`/items/${fakeAudio.id}/shares`,owner,{principal:reader,role:'viewer'});
 await page.goto(h.origin+`/app/items/${fakeAudio.id}`);
 assert.equal(await page.locator('.media-preview').count(),0,'an incomplete ID3 tag is not audio');
 console.log(`PREVIEW-001: playback, midpoint seek, range integrity, durable revocation and damaged-original download passed at ${width}`);
}

export async function archivePreviewJourney({page,owner,h,width,assertions=true}){
 const sha=b=>createHash('sha256').update(b).digest('hex'),original=zip([['docs/',''],['docs/nested/terms.txt','synthetic-chest-1'],['<img src=x onerror=alert(1)>.txt','synthetic-chest-2']]);
 const space=(await h.api('/files',owner)).personal,file=await h.api('/items',owner,{space,name:`Archive ${width}.zip`,base64:original.toString('base64')}),v1=file.payload.current;
 await page.goto(h.origin+`/app/items/${file.id}`);
 const frame=page.frameLocator('iframe[title="ZIP directory"]');await frame.getByRole('heading',{name:'ZIP directory'}).waitFor();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'file page fits');
 assert.ok(await frame.locator('html').evaluate(e=>e.scrollWidth<=innerWidth),'ZIP listing fits');
 await page.screenshot({path:`test-results/${width}-files-zip-directory.png`,fullPage:true});
 await tooltips(page,width,'zip-directory');
 if(assertions){
  assert.deepEqual(await frame.locator('li > span').allTextContents(),['docs/','docs/nested/terms.txt','<img src=x onerror=alert(1)>.txt']);
  assert.match(await frame.getByRole('status').innerText(),/2 files · 1 folders · 34 bytes/);
  assert.equal(await frame.locator('img,script').count(),0);
  const response=await page.request.get(h.origin+`/api/chest/items/${file.id}/bytes/${v1}?download=true`);assert.equal(sha(await response.body()),sha(original));
  const fresh=zip([['replacement.txt','synthetic-chest-3']]);await h.api(`/items/${file.id}/versions`,owner,{base64:fresh.toString('base64')});await page.reload();
  await frame.getByText('replacement.txt',{exact:true}).waitFor();assert.deepEqual(await frame.locator('li > span').allTextContents(),['replacement.txt']);
  const retained=page.locator('.ver').filter({has:page.getByRole('heading',{name:/Version 1/})}).getByRole('link',{name:'Open ZIP directory'});
  const [popup]=await Promise.all([page.waitForEvent('popup'),retained.click()]);await popup.getByText('Retained version',{exact:false}).waitFor();assert.deepEqual(await popup.locator('li > span').allTextContents(),['docs/','docs/nested/terms.txt','<img src=x onerror=alert(1)>.txt']);await popup.close();
  const encrypted=Buffer.from(original);encrypted.writeUInt16LE(0x801,6);encrypted.writeUInt16LE(0x801,encrypted.readUInt32LE(encrypted.length-6)+8);
  const missing=zip([['entry.txt','synthetic-chest-5']]),central=missing.readUInt32LE(missing.length-6);missing.writeUInt16LE(0x808,6);missing.writeUInt16LE(0x808,central+8);
  const contradictory=Buffer.from(missing);contradictory.writeUInt32LE(99,22);
  for(const [name,bytes,state] of [['Missing descriptor',missing,'malformed'],['Contradictory sizes',contradictory,'malformed'],['Broken',original.subarray(0,-5),'malformed'],['Encrypted',encrypted,'unsupported'],['Too deep',zip([['a/'.repeat(65)+'file.txt','synthetic-chest-4']]),'over-bound']]){
   const item=await h.api('/items',owner,{space,name:name+'.zip',base64:bytes.toString('base64')});await page.goto(h.origin+`/app/items/${item.id}`);
   await frame.getByRole('status').filter({hasText:state+':'}).waitFor();assert.equal(await frame.locator('li').count(),0);
   assert.match(await frame.getByRole('link',{name:'Download original'}).getAttribute('href'),/download=true$/);
  }
 }
 console.log(`ZIP directory browser proof passed at ${width}`);
}

// Chromium creates the embed before the native viewer has loaded its PDF.
// Ask that viewer for its load result; an attached embed alone can be blank.
export async function pdfReady(page){
 const plugin=page.locator('embed[type="application/pdf"]');
 await plugin.waitFor({state:'attached'});
 const result=await plugin.evaluate(element=>new Promise((resolve,reject)=>{
  const done=(error,value)=>{clearTimeout(timer);window.removeEventListener('message',onMessage);error?reject(error):resolve(value)};
  const onMessage=event=>{
   if(event.origin!=='chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai')return;
   if(event.data?.type==='documentLoaded'){
    if(event.data.load_state!=='success'){done(Error('Native PDF failed to load'));return}
    element.postMessage({type:'selectAll'},'*');element.postMessage({type:'getSelectedText'},'*');
   }
   if(event.data?.type==='getSelectedTextReply')done(null,event.data.selectedText);
  };
  const timer=setTimeout(()=>done(Error('Native PDF viewer did not finish loading')),15000);
  window.addEventListener('message',onMessage);
  element.postMessage({type:'initialize'},'*');
 }));
 assert.equal(typeof result,'string');return result;
}
