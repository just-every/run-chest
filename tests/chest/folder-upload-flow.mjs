// TRANSFER-002: a real directory picker and directory drop against the built Worker.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,rm,utimes,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

export async function folderUploadJourney(h,page,width,space,parent){
 const destination=parent?`/items/${parent}`:`/spaces/${space}`;
 const root=`Folder transfer ${width}`,path=join(h.directory,root),drop=join(h.directory,`Dropped ${width}`);
 const partSize=8*1024*1024,original=randomBytes(partSize+1024);
 const readyPath=join(path,'A ready.txt'),readyBytes='uploaded before the interruption',mtime=new Date('2026-10-01T12:00:00Z');
 const api=async(path,body)=>{
  const url=h.origin+'/api/chest'+path;
  const response=body?await page.request.post(url,{headers:{origin:h.origin},data:body}):await page.request.get(url);
  assert.ok(response.ok(),`${path}: ${response.status()}`);
  return response.json();
 };
 const make=(where,name,type='folder',bytes)=>api('/items',{...where,name,type,...(bytes?{base64:Buffer.from(bytes).toString('base64')}:{})});
 const children=async path=>(await api(path)).children;
 const only=(list,name)=>{
  const matches=list.filter(child=>child.name===name);
  assert.equal(matches.length,1,`one ${name} in the destination`);
  return matches[0].id;
 };
 const checked=async(id,expected)=>{
  const detail=await api(`/items/${id}`);
  assert.equal(detail.versions.length,1);
  const [version]=detail.versions;
  assert.equal(version.checksum,sha(expected));
  const bytes=await page.request.get(`${h.origin}/api/chest/items/${id}/bytes/${version.id}?download=true`);
  assert.equal(bytes.status(),200);
  assert.equal(sha(await bytes.body()),sha(expected));
 };
 const status=(path,label)=>page.locator('.upload-item').filter({has:page.getByText(path,{exact:true})}).getByText(label,{exact:true});
 const parts='**/api/chest/uploads/*/parts/*',sent=new Map();
 let interrupted=true;
 const interrupt=async route=>{
  const [upload,,number]=new URL(route.request().url()).pathname.split('/').slice(-3),part=Number(number);
  if(interrupted&&part>1)return route.abort('internetdisconnected');
  sent.set(upload,[...sent.get(upload)??[],part]);
  return route.continue();
 };
 try{
  await mkdir(join(path,'Nested'),{recursive:true});await mkdir(join(path,'Other'));
  await writeFile(readyPath,readyBytes);
  await utimes(readyPath,mtime,mtime);
  await writeFile(join(path,'Nested','A resume.bin'),original);
  await writeFile(join(path,'Nested','B collision.txt'),'incoming bytes');
  await writeFile(join(path,'Other','A ready.txt'),'same basename in a different branch');
  const rootId=(await make(parent?{parent}:{space},root)).id;
  const nested=(await make({parent:rootId},'Nested')).id;
  const collision=(await make({parent:nested},'B collision.txt','file','existing bytes')).id;
  await page.goto(h.origin+'/app'+destination);
  await page.route(parts,interrupt);
  const picker=page.getByLabel('Choose folder',{exact:true});
  await picker.waitFor();
  await picker.setInputFiles(path);
  await status(`${root}/A ready.txt`,'Uploaded').waitFor({timeout:60_000});
  await page.getByText(/Connection lost at \d+%/).waitFor({timeout:60_000});
  const [pending]=await api(`/uploads?parent=${nested}`);
  assert.equal(pending.name,'A resume.bin');
  assert.equal(pending.received,partSize);
  assert.deepEqual(sent.get(pending.id),[1]);
  const ready=only(await children(`/items/${rootId}`),'A ready.txt');

  // Reopening Files and choosing the same directory must retain the finished file and send only the missing part.
  await page.reload();
  sent.clear();interrupted=false;
  await picker.setInputFiles(path);
  await status(`${root}/A ready.txt`,'Already uploaded').waitFor({timeout:60_000});
  await status(`${root}/Nested/A resume.bin`,'Uploaded').waitFor({timeout:60_000});
  await status(`${root}/Nested/B collision.txt`,'Not uploaded').waitFor({timeout:60_000});
  await status(`${root}/Other/A ready.txt`,'Uploaded').waitFor({timeout:60_000});
  await page.getByRole('alert').filter({hasText:'Rename one of them and try again.'}).waitFor();
  assert.deepEqual(sent.get(pending.id),[2]);
  assert.equal(sent.size,2,'the resumed file and the new file are the only uploads sending parts');
  assert.equal(only(await children(destination),root),rootId);
  const tree=await children(`/items/${rootId}`),nestedChildren=await children(`/items/${nested}`);
  assert.equal(tree.length,3);
  assert.equal(nestedChildren.length,2);
  assert.equal(only(tree,'A ready.txt'),ready);
  assert.equal(only(tree,'Nested'),nested);
  assert.equal(only(nestedChildren,'B collision.txt'),collision);
  await checked(ready,readyBytes);
  await checked(only(nestedChildren,'A resume.bin'),original);
  await checked(collision,'existing bytes');
  await checked(only(await children(`/items/${only(tree,'Other')}`),'A ready.txt'),'same basename in a different branch');
  await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Show the new files'}).click()]);
  await page.getByRole('link',{name:root,exact:true}).waitFor();

  // A newly edited copy with the same name, size and mtime is a collision, not a successful resume.
  await writeFile(readyPath,readyBytes.toUpperCase());
  await utimes(readyPath,mtime,mtime);
  sent.clear();
  await picker.setInputFiles(path);
  await status(`${root}/A ready.txt`,'Not uploaded').waitFor({timeout:60_000});
  await status(`${root}/Other/A ready.txt`,'Already uploaded').waitFor({timeout:60_000});
  assert.equal(sent.size,0);
  await checked(ready,readyBytes);

  // Chromium's native drag data carries an on-disk directory, including its empty child.
  await mkdir(join(drop,'Nested'),{recursive:true});await mkdir(join(drop,'Empty'));
  await writeFile(join(drop,'Nested','drop.txt'),'dropped original');
  const dropZone=page.locator('.upload-drop');
  await dropZone.scrollIntoViewIfNeeded();
  const box=await dropZone.boundingBox(),cdp=await page.context().newCDPSession(page);
  try{
   const drag={x:box.x+box.width/2,y:box.y+box.height/2,data:{items:[],files:[drop],dragOperationsMask:1}};
   for(const type of ['dragEnter','dragOver','drop'])await cdp.send('Input.dispatchDragEvent',{type,...drag});
  }finally{await cdp.detach()}
  await status(`Dropped ${width}/Nested/drop.txt`,'Uploaded').waitFor({timeout:60_000});
  await status(`Dropped ${width}/Empty`,'Folder ready').waitFor({timeout:60_000});
  const dropped=only(await children(destination),`Dropped ${width}`),dropChildren=await children(`/items/${dropped}`);
  assert.equal(dropChildren.length,2);
  assert.deepEqual(await children(`/items/${only(dropChildren,'Empty')}`),[]);
  await checked(only(await children(`/items/${only(dropChildren,'Nested')}`),'drop.txt'),'dropped original');
  console.log(`TRANSFER-002 browser ${width}: directory picker and drop, nested resume, same-mtime collision, unique files and verified hashes`);
 }finally{
  await page.unroute(parts,interrupt);
  await rm(path,{recursive:true,force:true});await rm(drop,{recursive:true,force:true});
 }
}
