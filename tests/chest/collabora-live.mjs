// Real, account-free CODE journey. Run on the committed candidate outside push Verify.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,readFile,mkdir,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request as httpRequest} from 'node:http';
import {unzipSync,strFromU8} from 'fflate';
import {chromium} from '@playwright/test';
import {observedHost} from './observed-host.mjs';
import {docx} from './office-fixtures.mjs';
import {liveCollaboraReviewJourney,liveCollaboraWordComments} from './wopi-flow.mjs';
import {liveCollaboraChestLinksJourney} from './browser-collabora-links.mjs';
import {restrictionFlow} from './restriction-flow.mjs';
import {collaboraSetupFlow} from './collabora-setup-flow.mjs';
const linksOnly=process.argv.includes('--chest-links');
if ((process.env.CHEST_TEST_CHECKOUT === '1' && !linksOnly) || process.argv.includes('--setup-only')) {
 await collaboraSetupFlow(message => console.log('COLLABORA_SETUP ' + message));
 if (process.argv.includes('--setup-only')) process.exit(0);
}
const editorPort=Number(process.env.CHEST_COLLABORA_PORT??29984);assert.ok(Number.isInteger(editorPort)&&editorPort>1024&&editorPort<65536,'valid dedicated editor port');
const image='collabora/code@sha256:bb8f3c9c5c9016045f25fccb5f0649be94469ebc7c7cc379f3576e470cccf33d',container=`sx-chest-c-next4-collabora-${crypto.randomUUID()}`,editor=`http://127.0.0.1:${editorPort}`,directory=await mkdtemp(join(tmpdir(),'chest-collabora-'));
const dockerEnv={...process.env};for(const k of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete dockerEnv[k];
const docker=(args)=>execFileSync('docker',['--host=unix:///var/run/docker.sock',...args],{env:dockerEnv,encoding:'utf8',stdio:['ignore','pipe','pipe']});
const openssl=args=>execFileSync('openssl',args,{cwd:directory,stdio:'ignore'});
const http=(url,options={},body)=>new Promise((resolve,reject)=>{const request=httpRequest(url,options,r=>{const chunks=[];r.on('data',b=>chunks.push(b));r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,body:Buffer.concat(chunks)}))}).on('error',reject);request.end(body)});
let h,browser,started=false,conversion=0;const stages=[],diagnostics=[];const redact=s=>String(s).replace(/chest_editor_[A-Za-z0-9_-]{43}/g,'[redacted]').replace(/(access_token(?:=|%3D))[^&\s<>\"']+/gi,'$1[redacted]').replace(/(cookie|authorization)\s*[:=][^\r\n]*/gi,'$1: [redacted]');
const stage=m=>{stages.push(m);console.log('COLLABORA_LIVE '+m)};
async function editorRequest(request){
 if(new URL(request.url).origin!==editor)return;
 const body=request.method==='POST'?Buffer.from(await request.arrayBuffer()):undefined;
 const response=await http(request.url,{method:request.method,headers:Object.fromEntries(request.headers)},body);
 if(request.url.endsWith('/convert-to/docx')){
  const n=conversion++,form=await new Response(body,{headers:{'content-type':request.headers.get('content-type')}}).formData();
  await writeFile(`test-results/conversion-${n}-input.docx`,Buffer.from(await form.get('data').arrayBuffer()));
  await writeFile(`test-results/conversion-${n}-output.docx`,response.body);
 }
 return new Response(response.body,{status:response.status,headers:{'content-type':response.headers['content-type']??'application/octet-stream'}});
}
try{
 await mkdir('test-results',{recursive:true});openssl(['req','-x509','-newkey','rsa:2048','-nodes','-keyout','ca.key','-out','ca.pem','-days','1','-subj','/CN=Chest synthetic test CA','-addext','basicConstraints=critical,CA:TRUE']);
 openssl(['req','-new','-newkey','rsa:2048','-nodes','-keyout','server.key','-out','server.csr','-subj','/CN=localhost']);await writeFile(join(directory,'extensions'),'subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');openssl(['x509','-req','-in','server.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-out','server.pem','-days','1','-extfile','extensions']);
 await chmod(join(directory,'ca.pem'),0o644);
 h=await observedHost({tls:{key:await readFile(join(directory,'server.key'),'utf8'),cert:await readFile(join(directory,'server.pem'),'utf8')},bindings:{COLLABORA_URL:editor},edge:editorRequest});
 // Host networking connects only these two task-owned loopback components; no external destination or policy is bypassed.
 // CODE home mode suppresses the onboarding dialog in this local browser run.
 docker(['run','--detach','--name',container,'--network','host','--cap-add','MKNOD','--mount',`type=bind,src=${join(directory,'ca.pem')},dst=/tmp/chest-test-ca.pem,readonly`,image,`--port=${editorPort}`,'--o:home_mode.enable=true','--o:ssl.enable=false','--o:ssl.termination=false','--o:ssl.ssl_verification=true','--o:ssl.ca_file_path=/tmp/chest-test-ca.pem','--o:storage.ssl.enable=true','--o:storage.ssl.as_scheme=true','--o:storage.ssl.ca_file_path=/tmp/chest-test-ca.pem','--o:logging.level=information',`--o:server_name=127.0.0.1:${editorPort}`,'--o:storage.wopi.alias_groups[@mode]=groups',`--o:storage.wopi.alias_groups.group[0].host=${h.origin}`,'--o:storage.wopi.alias_groups.group[0].host[@allow]=true']);started=true;
 let ready=false;for(let n=0;n<60;n++){try{if((await http(editor+'/hosting/discovery')).status===200){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,1000))}assert.ok(ready,'CODE becomes ready with TLS validation enabled');stage('real editor ready');
 await h.raw('/auth/bootstrap',null,{token:h.vars.SETUP_TOKEN,displayName:'Alex Morgan'});const owner=await h.signIn(h.vars.OWNER_EMAIL),space=(await h.api('/files',owner)).personal;await h.fetch('/setup',{method:'POST',headers:{cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'});
 await h.api('/administration/editor',owner,{edition:'CODE',enabled:true,documents:20,connections:20,annualUsd:0,quote:'Synthetic test service declared capacity',confirm:true,codeAcknowledged:true});
 const post=(path,data,cookie)=>h.fetch(path,{method:'POST',headers:{origin:h.origin,'content-type':'application/x-www-form-urlencoded',...(cookie?{cookie}:{})},body:new URLSearchParams(data).toString()});
 const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
 browser=await chromium.launch({headless:true,executablePath,args:['--use-mock-keychain','--password-store=basic',...(executablePath?['--no-sandbox']:[])]});
 const commentsOnly=process.argv.includes('--word-comments');
 if(!linksOnly)await liveCollaboraWordComments(h,owner,browser,{stage});
 if(!commentsOnly)await liveCollaboraChestLinksJourney(h,owner,browser,{stage});
 if(!linksOnly&&!commentsOnly){
 for(const width of [1440,390]){
  const file=await h.api('/items',owner,{space,name:`Shared agreement ${width}.docx`,base64:Buffer.from(docx()).toString('base64')}),link=await h.api(`/items/${file.id}/links`,owner,{audience:'guests',guests:['guest@outside.test'],role:'editor',expires:new Date(Date.now()+3*86400000).toISOString().slice(0,10)}),base=new URL(link.url).pathname;
  const response=await post(base+'/verify',{email:'guest@outside.test'}),challenge=(await response.text()).match(/name="challenge" value="([^"]+)"/)[1],pin=h.mails.at(-1).text.match(/PIN is (\d{6})/)[1],verified=await post(base+'/pin',{email:'guest@outside.test',challenge,pin}),guestCookie=verified.headers.getSetCookie()[0].split(';')[0];assert.equal(verified.status,303);
  const options={viewport:{width,height:1000},ignoreHTTPSErrors:true,...(width===390?{isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36'}:{})},staff=await browser.newContext(options),guest=await browser.newContext(options);for(const[context,cookie,path]of [[staff,owner,'/'],[guest,guestCookie,base]])await context.addCookies(cookie.split('; ').map(c=>{const i=c.indexOf('=');return{name:c.slice(0,i),value:c.slice(i+1),domain:'127.0.0.1',path,secure:true,httpOnly:true,sameSite:'Lax'}}));
  const a=await staff.newPage(),b=await guest.newPage();for(const p of[a,b]){p.on('pageerror',e=>diagnostics.push(redact(e.message)));p.on('console',m=>{if(m.type()==='error')diagnostics.push(redact(m.text()))});p.on('requestfailed',r=>diagnostics.push(redact(r.failure()?.errorText+' '+new URL(r.url()).host)));}await a.goto(h.origin+'/app/items/'+file.id);await a.screenshot({path:`test-results/${width}-collabora-file-page.png`,fullPage:true});await Promise.all([a.waitForNavigation(),a.getByRole('button',{name:'Open in Collabora Online',exact:true}).click()]);await a.screenshot({path:`test-results/${width}-collabora-launch.png`,fullPage:true});await a.getByRole('button',{name:'Continue to Collabora',exact:true}).click();stage(width+' staff editor opened');
  const engineA=a.frameLocator('iframe[name=chest-collabora]');await engineA.locator('#document-container').waitFor({timeout:60000});await a.getByRole('status').filter({hasText:'Editor connected'}).waitFor({timeout:60000});await new Promise(r=>setTimeout(r,1500));await a.screenshot({path:`test-results/${width}-collabora-staff-loaded.png`,fullPage:true});
  await b.goto(h.origin+base+'/guest/'+file.id);await Promise.all([b.waitForNavigation(),b.getByRole('button',{name:'Open in Collabora Online',exact:true}).click()]);await b.getByRole('button',{name:'Continue to Collabora',exact:true}).click();const engineB=b.frameLocator('iframe[name=chest-collabora]');await engineB.locator('#document-container').waitFor({timeout:60000});await b.getByRole('status').filter({hasText:'Editor connected'}).waitFor({timeout:60000});await new Promise(r=>setTimeout(r,1500));stage(width+' verified guest editor opened');
  for(const page of[a,b]){const edit=page.frameLocator('iframe[name=chest-collabora]').locator('#mobile-edit-button');if(await edit.isVisible())await edit.click()}
  // CODE's document canvas receives genuine keyboard input, not a forged save callback.
  await engineA.locator('#document-container').click({position:{x:Math.min(250,width-40),y:220}});await a.keyboard.press('Control+Home');await a.keyboard.type(`Staff contribution ${width}. `);await a.keyboard.press('Control+s');
  await engineB.locator('#document-container').click({position:{x:Math.min(250,width-40),y:240}});await b.keyboard.press('Control+End');await b.keyboard.type(`Guest contribution ${width}. `);await b.keyboard.press('Control+s');
  await a.screenshot({path:`test-results/${width}-collabora-coedit-staff.png`,fullPage:true});await b.screenshot({path:`test-results/${width}-collabora-coedit-guest.png`,fullPage:true});
  let result;for(let n=0;n<60;n++){result=await h.api(`/items/${file.id}`,owner);if(result.versions.some(v=>v.actor==='guest@outside.test')&&result.versions.length>=3)break;await new Promise(r=>setTimeout(r,1000))}
  assert.ok(result.versions.some(v=>v.actor==='guest@outside.test'),'real CODE save is attributed to verified guest');assert.ok(result.versions.length>=3,'both real editor saves become retained versions');
  const original=await h.raw(`/api/chest/items/${file.id}/bytes/${result.item.current}?download=true`,owner),xml=strFromU8(unzipSync(new Uint8Array(await original.arrayBuffer()))['word/document.xml']);assert.ok(xml.includes(`Staff contribution ${width}`)&&xml.includes(`Guest contribution ${width}`),'both edits survive in one original');
  await h.api(`/public-links/${link.link.id}/revoke`,owner,{});const before=result.versions.length;await b.keyboard.type('Revoked edit must not save.');await b.keyboard.press('Control+s');await new Promise(r=>setTimeout(r,3000));assert.equal((await h.api(`/items/${file.id}`,owner)).versions.length,before,'revoked open guest editor publishes no save');
  await guest.close();await staff.close();stage(width+' shared edits, attribution and revoke passed');
 }
 await liveCollaboraReviewJourney(h,owner,browser,{stage,diagnostics,redact});
 await restrictionFlow({browserProof:true,collabora:{url:editor,fetch:editorRequest}});stage('real Collabora rendered restriction journey passed');
 }
 const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();console.log('COLLABORA_LIVE_RESULT '+JSON.stringify({head,image,widths:[1440,390],run:'sx-chest-c-next4-collabora-live',stages}));
}catch(error){if(browser){let i=0;for(const c of browser.contexts())for(const p of c.pages()){try{await p.screenshot({path:`test-results/collabora-failure-${i++}.png`,fullPage:true});diagnostics.push(redact((await p.locator('body').innerText()).slice(0,3000)))}catch{}}}if(started){try{await writeFile('test-results/collabora-diagnostics.txt',redact((()=>{const r=spawnSync('docker',['--host=unix:///var/run/docker.sock','logs','--tail','300',container],{env:dockerEnv,encoding:'utf8'});return r.stdout+r.stderr})())+'\nBrowser errors: '+redact(JSON.stringify(diagnostics)))}catch{}}console.error(String(error.stack??error).replace(/(access_token=)[^&\s"']+/gi,'$1[redacted]'));process.exitCode=1}
finally{await browser?.close();if(started){try{docker(['stop','--time','10',container])}finally{docker(['rm',container])}}await h?.close();await rm(directory,{recursive:true,force:true})}
