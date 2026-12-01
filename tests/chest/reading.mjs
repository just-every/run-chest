// Reading files through the built Worker's HTTP doors exercises bundled OCR, the configured AI provider
// at its network edge, and the current access checks on extracted text.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {rtf,rtfPhrase} from './rtf-fixtures.mjs';
import jpegJs from 'jpeg-js';
import {PDFDocument} from 'pdf-lib';
import {harness} from './harness.mjs';
import {pdf as textPdf} from './fixtures.mjs';
const calls=[];let activeKey='synthetic-chest-100',providerFailure=false,providerRequests=0,outputAllowance=null;
const scanPolicy={enabled:true,maxCalls:61,maxOutput:2048,retention:'until_original_erased',providerRetention:'Verified synthetic provider: requests discarded after processing.',residency:'Verified synthetic provider region: US.',verified:true,confirm:true};
// The provider's side of the Messages API: it answers the schema Chest asks for. A transcription echoes the page Chest
// names in its request, so each page's text shows it was read; a field reading reads every field it is asked for
// except the last, which it reports as unreadable.
async function anthropic(request){
 if(request.url!=='https://api.anthropic.com/v1/messages')return;
 providerRequests++;const body=await request.json(),content=body.messages[0].content,images=content.filter(p=>p.type==='image'),ask=content.filter(p=>p.type==='text').map(p=>p.text).join('\n');
 if(outputAllowance!==null)assert.equal(body.max_tokens,outputAllowance,'the owner output allowance reaches each scan call');
 assert.ok(request.headers.get('x-api-key')===activeKey,'provider receives only the current configured key');assert.ok(!JSON.stringify(body).includes(activeKey),'the credential is absent from every model prompt');if(providerFailure)return Response.json({error:{message:'Reflected private request credential '+activeKey}},{status:429});assert.equal(body.model,'claude-sonnet-5-5');assert.ok(images.length>0&&images.every(p=>p.source.type==='base64'&&['image/jpeg','image/png'].includes(p.source.media_type)),'every page goes as an image');
 calls.push({schema:Object.keys(body.output_config.format.schema.properties),ask,images:images.map(p=>p.source.media_type)});
 const reply=value=>Response.json({type:'message',role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(value)}],usage:{input_tokens:1200,output_tokens:80}});
 if('text' in body.output_config.format.schema.properties)return reply({readable:true,language:'en',confidence:0.94,text:`Bluebell kiln schedule — ${ask.match(/Transcribe (.*)\./)[1]}`});
 const wanted=[...ask.matchAll(/^- (.+) \((text|number|date|yes\/no)\)$/gm)].map(m=>({name:m[1],type:m[2]}));
 return reply({fields:wanted.map((f,i)=>i===wanted.length-1?{field:f.name,found:false,value:'',page:0,box:[0,0,0,0],confidence:0,note:'Blurred.'}:{field:f.name,found:true,value:f.type==='date'?'2026-03-04':f.type==='number'?'2':'Harbor Freight Logistics LLC',page:1,box:[100,120,500,160],confidence:0.91,note:''})});
}
const h=await harness({edge:anthropic}),b64=v=>Buffer.from(v).toString('base64');
const check=async(id,fn)=>{await fn();console.log(`${id} passed`)};
// A scanned PDF: each page is one JPEG picture and no text layer, as a scanner or phone scanning app writes it.
function scannedPdf(pages){
 const page=n=>{const width=850,height=1100,data=Buffer.alloc(width*height*4,236);for(let y=150+n*40;y<900;y+=60)for(let x=100;x<700;x++)for(let t=0;t<14;t++){const i=((y+t)*width+x)*4;data[i]=data[i+1]=data[i+2]=40}return {width,height,bytes:Buffer.from(jpegJs.encode({data,width,height},70).data)}};
 const images=Array.from({length:pages},(_,n)=>page(n)),objects=[],kids=images.map((_,n)=>`${3+n*3} 0 R`).join(' ');
 objects.push(Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`));
 images.forEach((image,n)=>{const draw='q 612 0 0 792 0 0 cm /Im1 Do Q';objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 ${4+n*3} 0 R >> >> /Contents ${5+n*3} 0 R >>`),Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.bytes.length} >>\nstream\n`),image.bytes,Buffer.from('\nendstream')]),Buffer.from(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`))});
 const parts=[Buffer.from('%PDF-1.4\n')],offsets=[];let at=parts[0].length;
 objects.forEach((o,i)=>{offsets.push(at);const chunk=Buffer.concat([Buffer.from(`${i+1} 0 obj\n`),o,Buffer.from('\nendobj\n')]);parts.push(chunk);at+=chunk.length});
 parts.push(Buffer.from(`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
 return Buffer.concat(parts);
}
// A phone can store sideways pixels and record the display rotation in EXIF.
function phoneReceipt(bytes){
 const {width,height,data}=jpegJs.decode(bytes,{useTArray:true}),pixels=Buffer.alloc(data.length);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const from=(y*width+x)*4,to=((width-1-x)*height+y)*4;
  pixels.set(data.subarray(from,from+4),to);
 }
 const rotated=Buffer.from(jpegJs.encode({width:height,height:width,data:pixels},90).data);
 // APP1 with one big-endian TIFF directory entry for orientation 6 (90° clockwise).
 const exif=Buffer.from('ffe100224578696600004d4d002a00000008000101120003000000010006000000000000','hex');
 return Buffer.concat([rotated.subarray(0,2),exif,rotated.subarray(2)]);
}
const people={},mgr={principal:'ana@example.test',role:'manager'};
async function staff(instance=h,sessions=people){
 assert.equal((await instance.raw('/auth/bootstrap',null,{token:instance.vars.SETUP_TOKEN,displayName:'Owner'})).status,303);sessions.owner=await instance.signIn(instance.vars.OWNER_EMAIL);
 assert.equal((await instance.fetch('/setup',{method:'POST',headers:{cookie:sessions.owner,origin:instance.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'})).status,303);
 for(const name of ['ana','ben','dee']){await instance.api('/people',sessions.owner,{action:'invite',email:`${name}@example.test`,name:name[0].toUpperCase()+name.slice(1)});sessions[name]=await instance.signIn(`${name}@example.test`,true)}
}
// Reading runs in the background; the status door also lets it read the next page. Waits until nothing is left.
async function settled(path,who,instance=h){
 for(let i=0;i<120;i++){const r=await instance.api(`${path}?work=1`,who);const all=r.reading?[r.reading]:r.versions.flatMap(v=>[v.reading,v.fields].filter(Boolean));if(all.every(x=>!['queued','reading','waiting'].includes(x.state)))return r;await new Promise(f=>setTimeout(f,100))}
 assert.fail(`${path} still reading`);
}
const search=async(who,q)=>(await h.api(`/search?q=${encodeURIComponent(q)}`,people[who])).results.map(r=>r.name).sort();
const library=async(who,q)=>(await h.api(`/library?q=${encodeURIComponent(q)}`,people[who])).documents.map(d=>d.payload.title).sort();
try{
 await staff();
 let space,folder;
 await check('SEARCH-001 access',async()=>{
  space=await h.api('/spaces',people.ana,{name:'Ops'});await h.api(`/spaces/${space.id}/members`,people.ana,{members:[mgr,{principal:'ben@example.test',role:'viewer'}]});
  folder=await h.api('/items',people.ana,{space:space.id,type:'folder',name:'Contracts'});
  // With no AI key, a PDF's text layer is read and searchable; a scan waits for a key and says so.
  const msa=await h.api('/items',people.ana,{parent:folder.id,type:'file',name:'MSA.pdf',base64:b64(textPdf())});
  const scan=await h.api('/items',people.ana,{parent:folder.id,type:'file',name:'NDA scan.pdf',base64:b64(scannedPdf(1))});
  const memo=await h.api('/items',people.ana,{parent:folder.id,type:'file',name:'Memo.docx',base64:b64(await readFile('tests/chest/memo.docx'))});
  const text=(await settled(`/items/${msa.id}/reading`,people.ana)).reading;assert.equal(text.state,'done');assert.equal(text.method,'PDF text layer');
  assert.equal((await settled(`/items/${memo.id}/reading`,people.ana)).reading.method,'text of the Word document');assert.deepEqual(await search('ben','dock schedule'),['Memo.docx']);
  assert.deepEqual(await search('ana','supplier evidence'),['MSA.pdf']);assert.deepEqual(await search('ben','SUPPLIER EVIDENCE'),['MSA.pdf']);
  const waiting=(await settled(`/items/${scan.id}/reading`,people.ana)).reading;assert.equal(waiting.state,'needs_key');assert.match(waiting.problem,/AI model key/);

  // Real RTF bytes are read natively, with exact original identity and no hidden payload text.
  const rtfBytes=rtf(),rich=await h.api('/items',people.ana,{parent:folder.id,name:'Rich original.bin',base64:b64(rtfBytes)});
  assert.equal(rich.payload.versions[0].mediaType,'application/rtf');assert.equal(rich.payload.versions[0].text,'');
  const richRead=await settled(`/items/${rich.id}/reading`,people.ana);assert.equal(richRead.version,rich.payload.current);assert.equal(richRead.reading.state,'done');assert.equal(richRead.reading.method,'text of the RTF document');assert.match(richRead.reading.parser,/^chest:rtf-text:\d+$/);assert.equal(richRead.reading.errorAt,null);
  for(const phrase of [rtfPhrase,'Escaped {braces} and \\slash','Unicode é value','Displayed field','Unicode alternative'])assert.deepEqual(await search('ben',phrase),['Rich original.bin']);
  for(const phrase of ['synthetic-chest-private-metadata','synthetic-chest-hidden-text','synthetic-chest-unknown-data','synthetic-chest-picture-payload','synthetic-chest-object-payload','synthetic-chest-field-instruction','synthetic-chest-ansi-alternative','ansicpg1252'])assert.deepEqual(await search('ben',phrase),[]);
  const downloaded=Buffer.from(await(await h.raw(`/api/chest/items/${rich.id}/bytes/${rich.payload.current}?download=true`,people.ana)).arrayBuffer());assert.deepEqual(downloaded,rtfBytes);assert.equal(createHash('sha256').update(downloaded).digest('hex'),rich.payload.versions[0].checksum);
  const cyrillic=await h.api('/items',people.ana,{parent:folder.id,name:'Code page.rtf',base64:b64(Buffer.from(String.raw`{\rtf1\ansi\ansicpg1251 \'cf\'f0\'e8\'e2\'e5\'f2}`, 'latin1'))});const cpRead=(await settled(`/items/${cyrillic.id}/reading`,people.ana)).reading;assert.equal(cpRead.state,'done',cpRead.problem);assert.deepEqual(await search('ben','Привет'),['Code page.rtf']);
  const japanese=await h.api('/items',people.ana,{parent:folder.id,name:'Font code page.rtf',base64:b64(Buffer.from(String.raw`{\rtf1\ansi{\fonttbl{\f1\fcharset128 Japanese;}}\f1 \'82\'a0\'82\'a2}`, 'latin1'))});await settled(`/items/${japanese.id}/reading`,people.ana);assert.deepEqual(await search('ben','あい'),['Font code page.rtf']);
  const splitSource=String.raw`{\rtf1\ansi\ansicpg932 `+String.raw`\'82\'a0`.repeat(2049)+String.raw`\'82\'a2}`,split=await h.api('/items',people.ana,{parent:folder.id,name:'Split code page.rtf',base64:b64(splitSource)});assert.equal((await settled(`/items/${split.id}/reading`,people.ana)).reading.state,'done');assert.deepEqual(await search('ben','ああい'),['Split code page.rtf']);
  const malformed=[String.raw`{\rtf1 synthetic-chest-broken`,String.raw`{\rtf1 \'xz}`,String.raw`{\rtf1 \bin99 short}`,String.raw`{\rtf1 \uc-1 bad}`,String.raw`{\rtf1 \ansicpg99999 \'e9}`,String.raw`{\rtf1\ansicpg932 \'82}`];
  for(const [i,source] of malformed.entries()){
   const bad=await h.api('/items',people.ana,{parent:folder.id,name:`Malformed ${i}.rtf`,base64:b64(source)}),reading=(await settled(`/items/${bad.id}/reading`,people.ana)).reading;assert.equal(reading.state,'failed');assert.match(reading.problem,/At byte \d+/);assert.equal(typeof reading.errorAt,'number');assert.equal(reading.chars,0);assert.deepEqual(await search('ben','synthetic-chest-broken'),[]);
   const html=await(await h.raw(`/app/items/${bad.id}`,people.ana)).text();assert.ok(html.includes('At byte'),'failure offset is visible on the authenticated file page');assert.deepEqual(Buffer.from(await(await h.raw(`/api/chest/items/${bad.id}/bytes/${bad.payload.current}?download=true`,people.ana)).arrayBuffer()),Buffer.from(source));
  }
  const largeSource=String.raw`{\rtf1 `+'x'.repeat(900_000)+' synthetic-chest-after-cut}',large=await h.api('/items',people.ana,{parent:folder.id,name:'Bounded RTF.rtf',base64:b64(largeSource)}),largeRead=(await settled(`/items/${large.id}/reading`,people.ana)).reading;assert.equal(largeRead.chars,900_000);assert.equal(largeRead.truncatedAt,900_000);assert.deepEqual(await search('ben','synthetic-chest-after-cut'),[]);assert.match(await(await h.raw(`/app/items/${large.id}`,people.ana)).text(),/Partially indexed.*900,000/);
  assert.equal(calls.length,0,'nothing goes to a provider without a key');
  // Someone outside the space finds nothing and gets no status, text or page image; a viewer removed loses it on the next request.
  assert.deepEqual(await search('dee','supplier evidence'),[]);assert.deepEqual(await search('dee','dock schedule'),[]);await h.api(`/items/${msa.id}/reading`,people.dee,undefined,403);
  await h.api(`/spaces/${space.id}/members`,people.ana,{members:[mgr]});assert.deepEqual(await search('ben','supplier evidence'),[]);await h.api(`/items/${msa.id}/reading`,people.ben,undefined,403);
  // A restricted folder keeps its text from the space's members too.
  await h.api(`/spaces/${space.id}/members`,people.ana,{members:[mgr,{principal:'ben@example.test',role:'viewer'}]});await h.api(`/items/${folder.id}/settings`,people.ana,{restricted:true});
  assert.deepEqual(await search('ben','supplier evidence'),[]);assert.deepEqual(await search('ana','supplier evidence'),['MSA.pdf']);
  await h.api(`/items/${folder.id}/settings`,people.ana,{restricted:false});
  // A governed record's text follows its record grants: private hides it from collection readers.
  const collection=await h.api('/collections',people.owner,{name:'Vendors'}),plain=await h.api('/schemas',people.owner,{name:'Contract',fields:[]});
  await h.api(`/collections/${collection.id}/grants`,people.owner,{grants:[{principal:'ben@example.test',role:'reader'}]});
  const record=await h.api('/documents',people.owner,{title:'Vendor MSA',collection:collection.id,schema:plain.id,fields:{},owner:h.vars.OWNER_EMAIL,reviewer:h.vars.OWNER_EMAIL,filename:'vendor-msa.pdf',base64:b64(textPdf())});
  await settled(`/documents/${record.id}/reading`,people.owner);
  assert.deepEqual(await library('ben','supplier evidence'),['Vendor MSA']);assert.deepEqual(await library('dee','supplier evidence'),[]);
  await h.api(`/documents/${record.id}/reading`,people.dee,undefined,404);
  await h.api(`/documents/${record.id}/grants`,people.owner,{grants:[],private:true});assert.deepEqual(await library('ben','supplier evidence'),[]);
 });
 await check('SEARCH scans and field decisions',async()=>{
  // Saving a key alone grants no automatic scan authority. Only the owner can approve current provider terms.
  await h.api('/reading/settings',people.ana,{provider:'anthropic',key:'synthetic-chest-100'},403);
  const saved=await h.api('/reading/settings',people.owner,{provider:'anthropic',model:'claude-sonnet-5-5',key:activeKey});assert.ok(!JSON.stringify(saved).includes(activeKey),'the key is never sent back');
  const scan=(await h.api(`/items/${folder.id}`,people.ana)).children.find(c=>c.name==='NDA scan.pdf');
  const beforeConsent=providerRequests,blocked=(await settled(`/items/${scan.id}/reading`,people.ana)).reading;
  assert.equal(blocked.state,'unavailable');assert.match(blocked.problem,/owner approves/);assert.equal(providerRequests,beforeConsent,'a saved key never bypasses owner consent');
  await h.api('/reading/policy',people.ana,scanPolicy,403);await h.api('/reading/policy',people.owner,{...scanPolicy,confirm:false},400);await h.api('/reading/policy',people.owner,{...scanPolicy,verified:false},400);await h.api('/reading/policy',people.owner,{...scanPolicy,retention:''},400);
  assert.equal((await h.raw('/api/chest/reading/policy',null,scanPolicy)).status,401);
  const crossPolicy=await h.fetch('/api/chest/reading/policy',{method:'POST',headers:{cookie:people.owner,origin:'https://synthetic-chest-origin.test','content-type':'application/json'},body:JSON.stringify(scanPolicy)});assert.equal(crossPolicy.status,403);
  outputAllowance=scanPolicy.maxOutput;await h.api('/reading/policy',people.owner,scanPolicy);

  const two=await h.api('/items',people.ana,{parent:folder.id,type:'file',name:'Two pages.pdf',base64:b64(scannedPdf(2))});
  const photo=await h.api('/items',people.ana,{parent:folder.id,type:'file',name:'IMG_0412.HEIC',base64:b64(await readFile('tests/chest/photo.heic'))});
  for(const item of [scan,two,photo]){const r=(await settled(`/items/${item.id}/reading`,people.ana)).reading;assert.equal(r.state,'done',item.name);assert.ok(r.pages.every(p=>p.state==='done'&&p.image&&p.language==='en'))}
  assert.equal(photo.payload.versions[0].mediaType,'image/heic');
  assert.deepEqual(await search('ana','page 2 of 2 of a scanned PDF'),['Two pages.pdf']);assert.deepEqual(await search('ben','kiln schedule'),['IMG_0412.HEIC','NDA scan.pdf','Two pages.pdf']);assert.deepEqual(await search('dee','kiln schedule'),[]);
  const image=await h.raw(`/api/chest/items/${photo.id}/pages/${photo.payload.current}/1`,people.ben);assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/jpeg');
  assert.equal((await h.raw(`/api/chest/items/${photo.id}/pages/${photo.payload.current}/1`,people.dee)).status,403);
  // A scanned record of a type with fields: values are proposed with their page and box, and only an editor's yes saves one.
  const collection=await h.api('/collections',people.owner,{name:'Agreements'}),nda=await h.api('/schemas',people.owner,{name:'NDA',fields:[{name:'Party',type:'text',required:false},{name:'Effective date',type:'date',required:false},{name:'Term (years)',type:'number',required:false},{name:'Governing state',type:'text',required:false}]});
  await h.api(`/collections/${collection.id}/grants`,people.owner,{grants:[{principal:'ana@example.test',role:'editor'},{principal:'ben@example.test',role:'reader'}]});
  const record=await h.api('/documents',people.owner,{title:'Bluebell NDA',collection:collection.id,schema:nda.id,fields:{'Term (years)':3},owner:h.vars.OWNER_EMAIL,reviewer:h.vars.OWNER_EMAIL,filename:'bluebell-nda.pdf',base64:b64(scannedPdf(1))});
  const version=record.payload.versions[0].id,read=(await settled(`/documents/${record.id}/reading`,people.ana)).versions[0].fields;
  assert.equal(read.state,'done');assert.deepEqual(read.proposals.map(p=>[p.field,p.found,p.value]),[['Party',true,'Harbor Freight Logistics LLC'],['Effective date',true,'2026-03-04'],['Term (years)',true,2],['Governing state',false,null]]);
  const box=read.proposals[0].box;assert.ok(box.every(n=>n>0&&n<1)&&box[2]>box[0]&&box[3]>box[1],'boxes are fractions of the page image');
  assert.equal((await h.api('/library?q=Harbor%20Freight%20Logistics',people.ana)).count,0,'a proposal is not a saved value');
  await h.api(`/documents/${record.id}/fields/${version}`,people.ben,{field:'Party',decision:'accept'},403);await h.api(`/documents/${record.id}/fields/${version}`,people.dee,{field:'Party',decision:'accept'},404);
  await h.api(`/documents/${record.id}/fields/${version}`,people.ana,{field:'Party',decision:'accept'});
  await h.api(`/documents/${record.id}/fields/${version}`,people.ana,{field:'Effective date',decision:'accept',value:'2026-03-05'});
  await h.api(`/documents/${record.id}/fields/${version}`,people.ana,{field:'Term (years)',decision:'accept'},409);await h.api(`/documents/${record.id}/fields/${version}`,people.ana,{field:'Governing state',decision:'reject'});
  const after=await h.api(`/documents/${record.id}`,people.ben);assert.deepEqual(after.payload.fields,{'Term (years)':3,Party:'Harbor Freight Logistics LLC','Effective date':'2026-03-05'},'a value a person saved is never replaced');
  assert.deepEqual(await library('ben','Harbor Freight Logistics'),['Bluebell NDA']);assert.deepEqual(await library('dee','Harbor Freight Logistics'),[]);
  const audit=(await h.api('/audit',people.owner)).filter(e=>e.object_id===record.id&&e.action.startsWith('field.')).map(e=>({action:e.action,...JSON.parse(e.detail)}));
  assert.deepEqual(audit.map(a=>a.action).sort(),['field.accept','field.correct','field.reject']);assert.ok(audit.every(a=>a.version===version&&a.reader==='claude-sonnet-5-5'));assert.deepEqual(audit.find(a=>a.action==='field.accept').box,box);
  await h.api(`/documents/${record.id}/fields/${version}`,people.ana,{field:'Party',decision:'reject'},409);
  assert.ok(calls.some(c=>c.schema.includes('fields')&&c.ask.includes('- Effective date (date)')));
  // The record page shows the scan with the boxes drawn on it.
  const html=await (await h.raw(`/app/documents/${record.id}`,people.ana)).text();assert.match(html,/Fields read from this scan/);assert.match(html,new RegExp(`<image href="/api/chest/documents/${record.id}/pages/${version}/1"`));assert.match(html,/<rect x="/);
  // OCR and schema reading share a durable allowance for identical retained bytes, including failures.
  await h.api('/reading/policy',people.owner,{...scanPolicy,maxCalls:1});
  const beforeFields=providerRequests,schemaBlocked=await h.api('/documents',people.owner,{title:'Allowance-blocked NDA',collection:collection.id,schema:nda.id,fields:{},owner:h.vars.OWNER_EMAIL,reviewer:h.vars.OWNER_EMAIL,filename:'same-original.pdf',base64:b64(scannedPdf(1))});
  const blockedFields=(await settled(`/documents/${schemaBlocked.id}/reading`,people.owner)).versions[0].fields;assert.equal(blockedFields.state,'unavailable');assert.equal(blockedFields.proposals.length,0);assert.equal(providerRequests,beforeFields,'schema reads cannot bypass the checksum allowance spent on OCR');

  const spentBefore=providerRequests,limitedBytes=scannedPdf(3),limited=await h.api('/items',people.ana,{parent:folder.id,name:'Limited scan.pdf',base64:b64(limitedBytes)});
  const exhausted=(await settled(`/items/${limited.id}/reading`,people.ana)).reading;assert.equal(exhausted.state,'unavailable');assert.match(exhausted.problem,/allowance.*exhausted/);assert.equal(providerRequests,spentBefore+1);
  await h.api(`/items/${limited.id}/reading`,people.ana,{});assert.equal((await settled(`/items/${limited.id}/reading`,people.ana)).reading.state,'unavailable');assert.equal(providerRequests,spentBefore+1,'a manual request cannot reset spent calls');
  const duplicate=await h.api('/items',people.ana,{parent:folder.id,name:'Same retained scan.pdf',base64:b64(limitedBytes)});assert.equal((await settled(`/items/${duplicate.id}/reading`,people.ana)).reading.state,'unavailable');assert.equal(providerRequests,spentBefore+1,'identical originals share one allowance');
  const retainedBytes=await h.raw(`/api/chest/items/${limited.id}/bytes/${limited.payload.current}`,people.ana);assert.equal(retainedBytes.status,200);assert.deepEqual(Buffer.from(await retainedBytes.arrayBuffer()),limitedBytes);
  const oldDecisions=(await h.api(`/documents/${record.id}/reading`,people.ana)).versions[0].fields.proposals.filter(p=>p.decision);assert.equal(oldDecisions.length,3);assert.deepEqual((await h.api(`/documents/${record.id}`,people.ana)).payload.fields,after.payload.fields);
  providerFailure=true;const failureBefore=providerRequests,failed=await h.api('/items',people.ana,{parent:folder.id,name:'Failed scan.pdf',base64:b64(scannedPdf(4))});
  const failure=(await settled(`/items/${failed.id}/reading`,people.ana)).reading;assert.equal(failure.state,'unavailable');assert.equal(providerRequests,failureBefore+1);
  await h.api(`/items/${failed.id}/reading`,people.ana,{});await settled(`/items/${failed.id}/reading`,people.ana);assert.equal(providerRequests,failureBefore+1,'failed calls remain charged without automatic retry');providerFailure=false;
  // Turning off stops new scans while keeping prior text and human decisions visible.
  await h.api('/reading/policy',people.owner,{enabled:false,confirm:true});const offBefore=providerRequests,off=await h.api('/items',people.ana,{parent:folder.id,name:'Policy off.pdf',base64:b64(scannedPdf(5))});assert.equal((await settled(`/items/${off.id}/reading`,people.ana)).reading.state,'unavailable');assert.equal(providerRequests,offBefore);
  assert.equal((await h.api(`/documents/${record.id}/reading`,people.ana)).versions[0].fields.proposals.filter(p=>p.decision).length,oldDecisions.length);
  outputAllowance=null;

 });

 await check('SECURITY-001 provider key custody',async()=>{
  providerFailure=true;
  const canaries=['synthetic-chest-101','synthetic-chest-102'];let previousCiphertext='';
  for(const canary of canaries){
   activeKey=canary;
   const configuration={provider:'anthropic',model:'claude-sonnet-5-5',key:canary};
   await h.api('/reading/settings',people.ana,configuration,403);
   const cross=await h.fetch('/api/chest/reading/settings',{method:'POST',headers:{cookie:people.owner,origin:'https://synthetic-chest-origin.test','content-type':'application/json'},body:JSON.stringify(configuration)});assert.equal(cross.status,403);
   assert.equal((await h.raw('/api/chest/reading/settings',null,configuration)).status,401);
   const saved=await h.api('/reading/settings',people.owner,configuration);
   assert.ok(!JSON.stringify(saved).includes(canary),'save response contains no credential');
   const stored=(await h.sql('SELECT key_sealed FROM chest_reader WHERE id=1')).results[0].key_sealed;
   assert.ok(stored!==previousCiphertext&&!stored.includes(canary),'replacement credential has distinct sealed custody');previousCiphertext=stored;
   const result=await h.api('/reading/settings/test',people.owner,{});
   assert.equal(result.ok,false);assert.match(result.message,/429/);
   for(const secret of canaries)assert.ok(!JSON.stringify(result).includes(secret),'a provider cannot reflect a credential into public diagnostics');
   const exposed=JSON.stringify([await h.api('/reading/settings',people.owner),await h.api('/audit',people.owner)])+await(await h.fetch('/app/admin',{headers:{cookie:people.owner}})).text();
   for(const secret of canaries)assert.ok(!exposed.includes(secret),'settings, served page and durable audit omit credentials');
  }
  if(process.env.CHEST_SECURITY_BROWSER_PROOF==='1'){
   const {chromium}=await import('@playwright/test'),{mkdir}=await import('node:fs/promises'),{tooltips}=await import('./tooltip-proof.mjs');
   const browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']});await mkdir('test-results',{recursive:true});
   try{for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:1000},ignoreHTTPSErrors:true});
    await context.addCookies(people.owner.split('; ').map(value=>{const i=value.indexOf('=');return{name:value.slice(0,i),value:value.slice(i+1),url:h.origin}}));
    const page=await context.newPage();await page.goto(h.origin+'/app/admin#reading');await tooltips(page,width,'provider-custody-settings');
    await page.locator('#reading').scrollIntoViewIfNeeded();await page.screenshot({path:`test-results/${width}-provider-custody-settings.png`,fullPage:true});
    await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Test the key',exact:true}).click()]);
    await page.getByRole('heading',{name:'The key did not work',exact:true}).waitFor();assert.ok((await page.locator('main').innerText()).includes('429'));
    for(const secret of canaries)assert.ok(!(await page.content()).includes(secret),'browser diagnostic contains no credential');
    await tooltips(page,width,'provider-custody-diagnostic');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:`test-results/${width}-provider-custody-diagnostic.png`,fullPage:true});await context.close();
   }}finally{await browser.close()}
  }
  await h.api('/reading/settings/remove',people.owner,{});
  const requestsBeforeRemoval=providerRequests,removed=await h.api('/reading/settings/test',people.owner,{});assert.equal(removed.ok,false);assert.match(removed.message,/need an AI model key/);assert.equal(providerRequests,requestsBeforeRemoval,'removed provider authority makes no outbound request');
  assert.equal((await h.sql('SELECT id FROM chest_reader')).results.length,0,'revocation removes saved provider authority');
  assert.equal((await h.api('/search?q=Bluebell',people.ana)).results.length>0,true,'provider rotation and revocation preserve authorized searchable originals');
 });
}finally{await h.close()}

await check('SEARCH-001 local English and Spanish scans with current access',async()=>{
 const scans=await harness({bindings:{CHEST_LOCAL_OCR:'true'}}),sessions={};
 try {
  await staff(scans,sessions);
  const {owner,ben,dee}=sessions;
  assert.equal((await scans.api('/reading/settings',owner)).saved,null);
  assert.equal((await scans.api('/reading/policy',owner)).enabled,false);

  const space=await scans.api('/spaces',owner,{name:'Accounts'});
  const folder=await scans.api('/items',owner,{space:space.id,type:'folder',name:'Scanned paperwork'});
  const group=await scans.api('/groups',owner,{name:'Accounts readers',members:['ben@example.test']});
  await scans.api(`/items/${folder.id}/shares`,owner,{principal:group.id,role:'viewer'});

  // The invoice PDF contains a single JPEG XObject and no searchable text layer.
  const invoice=await PDFDocument.create();
  const sheet=await invoice.embedJpg(await readFile('tests/chest/ocr-invoice.jpg'));
  invoice.addPage([sheet.width,sheet.height]).drawImage(sheet,{x:0,y:0,width:sheet.width,height:sheet.height});
  const originals=[
   {name:'Invoice.pdf',bytes:await invoice.save(),source:'scan',code:'en',language:'English',phrase:'Replacement spindle bearings'},
   {name:'Receipt.jpg',bytes:phoneReceipt(await readFile('tests/chest/ocr-receipt.jpg')),source:'photo',code:'es',language:'Spanish',phrase:'Lápices de madera'},
  ];
  const query=phrase=>`q=${encodeURIComponent(phrase.toUpperCase())}`;
  const searchAs=(who,phrase)=>scans.api(`/search?${query(phrase)}`,who);
  const searchPage=async(who,phrase)=>(await scans.raw(`/app/files/search?${query(phrase)}`,who)).text();
  for(const original of originals){
   const {name,bytes,source,code,language,phrase}=original;
   const item=await scans.api('/items',owner,{parent:folder.id,name,base64:b64(bytes)});
   original.id=item.id;
   assert.equal(item.payload.versions[0].text,'','admission found no searchable text');
   const {version,reading}=await settled(`/items/${item.id}/reading`,owner,scans);
   assert.equal(version,item.payload.current);
   original.version=version;
   assert.equal(reading.state,'done',reading.pages[0]?.problem??reading.problem);
   assert.match(reading.parser,/^tesseract\.js-core@/);
   assert.equal(reading.method,'read by local OCR');
   assert.deepEqual(reading.pages.map(p=>[p.n,p.source,p.language]),[[1,source,code]]);
   assert.ok(reading.pages[0].confidence>0&&reading.pages[0].confidence<=1);
   if(source==='photo'){
    const image=await scans.raw(`/api/chest/items/${item.id}/pages/${version}/1`,ben);
    assert.equal(image.status,200);
    const {width,height}=jpegJs.decode(Buffer.from(await image.arrayBuffer()));
    assert.deepEqual([width,height],[980,960],'the reading copy follows the phone orientation');
    const originalBytes=await scans.raw(`/api/chest/items/${item.id}/bytes/${version}?download=true`,ben);
    assert.deepEqual(Buffer.from(await originalBytes.arrayBuffer()),bytes);
   }
   const html=await (await scans.raw(`/app/items/${item.id}`,ben)).text();
   assert.match(html,/aria-label="Text inside"/);
   assert.match(html,new RegExp(`Page 1 · ${source} · \\d+ characters · ${language} · \\d+% sure`));
   assert.ok(html.includes(phrase));
   const hits=await searchAs(ben,phrase);
   assert.equal(hits.count,1);
   assert.deepEqual(hits.results.map(hit=>[hit.id,hit.matchedVersion]),[[item.id,version]]);
   assert.ok(hits.results[0].snippet.includes(phrase));
   assert.ok((await searchPage(ben,phrase)).includes(phrase));
   assert.equal((await searchAs(dee,phrase)).count,0);
  }
  await scans.api(`/groups/${group.id}/members`,owner,{action:'remove',email:'ben@example.test'});
  for(const {id,name,phrase,version} of originals){
   const revoked=await searchAs(ben,phrase);
   assert.equal(revoked.count,0);
   assert.deepEqual(revoked.results,[]);
   assert.deepEqual(revoked.types,{});
   assert.ok(!revoked.options.locations.some(location=>location.id===folder.id));
   const html=await searchPage(ben,phrase);
   assert.match(html,/No accessible file matches/);
   assert.ok(!html.includes(name)&&!html.includes('ft-snippet'));
   await scans.api(`/items/${id}/reading`,ben,undefined,403);
   assert.equal((await scans.raw(`/api/chest/items/${id}/pages/${version}/1`,ben)).status,403);
   assert.ok((await searchAs(owner,phrase)).results[0].snippet.includes(phrase));
  }
  await scans.stop();await scans.start();
  for(const {id,phrase,version} of originals){
   assert.equal((await searchAs(ben,phrase)).count,0);
   assert.equal((await searchAs(owner,phrase)).results[0].matchedVersion,version);
   assert.equal((await scans.api(`/items/${id}/reading`,owner)).reading.method,'read by local OCR');
  }
 } finally { await scans.close(); }
});
