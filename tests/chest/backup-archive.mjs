// Public CLI recovery journey. Only Cloudflare's network and Wrangler's remote
// boundary are faked; schema, SQLite, sanitization, encryption and IO are real.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm, chmod, copyFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { openArchive, sealArchive } from '../../scripts/backup/archive.mjs';
import { archiveKey } from '../../scripts/backup/crypto.mjs';
import { inspectDatabase } from '../../scripts/backup/database.mjs';

export async function portabilityJourney(){
const root=resolve(import.meta.dirname,'../..'), temp=await mkdtemp(join(tmpdir(),'chest-backup-test-'));
const key=randomBytes(32).toString('hex'), bytes=Buffer.alloc(65*1024*1024,87), hash=createHash('sha256').update(bytes).digest('hex');
const device='c19a9c4c-09a6-4a63-8063-e9f7f9923e6e', sourceId='c013683c-2860-4475-af7e-621f957e83cd';
const source=join(temp,'source.sqlite'), target=join(temp,'target.sqlite'), bin=join(temp,'bin'), edge=join(temp,'edge');
await chmod(temp,0o700);
try {
  await Promise.all([mkdir(bin),mkdir(edge)]);
  const migrations=(await readdir(join(root,'migrations/core'))).filter(f=>f.endsWith('.sql')).sort();
  for(const file of [source,target]) {
    const db=new DatabaseSync(file); db.exec('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT);');
    for(let i=0;i<migrations.length;i++){db.exec(await readFile(join(root,'migrations/core',migrations[i]),'utf8'));db.prepare('INSERT INTO d1_migrations VALUES(?,?)').run(i,migrations[i]);}
    db.close();
  }
  const expiry=Math.floor(Date.now()/1000)+3600;
  for(const [file,token] of [[source,'source'],[target,'destination']]){
    const local=new DatabaseSync(file);
    local.prepare("INSERT INTO agent_door_access_revocations VALUES('issuer','origin','business','installation',?,?)").run(token,expiry);
    local.close();
  }
  const checkAccess=database=>{
    assert.equal(database.prepare('SELECT count(*) n FROM agent_door_installer_grants').get().n,0);
    assert.deepEqual(database.prepare('SELECT token_id,token_exp FROM agent_door_access_revocations ORDER BY token_id').all().map(row=>[row.token_id,row.token_exp]),[['destination',expiry],['source',expiry]]);
  };
  const db=new DatabaseSync(source), at='2026-10-19T00:00:00.000Z';
  db.exec(`
    CREATE TABLE rer_first_run (hash TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL);
    INSERT INTO rer_first_run VALUES('first-content-fingerprint','2026-10-19T00:00:00.000Z');
    CREATE TABLE rer_first_run_rows (hash TEXT, table_name TEXT, fingerprints TEXT);
    INSERT INTO rer_first_run_rows VALUES('first-content-fingerprint','chest_records','["first-row-fingerprint"]');
    INSERT INTO agent_door_installer_grants(id,token_hash,request_jti,kid,agent,agent_name,job,scopes,sponsor,issued_at,expires_at)
      VALUES('grant','local-grant-hash','request','key','filer','Filer','read','[]','owner',1,9999999999);
    INSERT INTO agent_door_retired_refs VALUES('policy-reference-digest','erasure-marker');
    INSERT INTO bs_retired VALUES('business-roster-digest',1,'erasure-marker');
  `);
  db.prepare('INSERT INTO rer_portability_state(id,source_identity,epoch,import_job,applying) VALUES(1,?,0,?,1)').run('independent-source','active-transfer-does-not-travel');
  db.prepare('INSERT INTO oa_operators(id,email,display_name,role,status,version,created_at) VALUES(?,?,?,?,?,?,?)').run('owner','owner@example.test','Owner','owner','active',1,1);
  db.prepare('INSERT INTO oa_bootstrap VALUES(1,?,1)').run('old-bootstrap-authority');
  db.prepare("INSERT INTO oa_tokens VALUES('old-token','OLD_MAGIC_HASH','magic','owner',1,NULL,NULL,'/',1,9999999999999,NULL,NULL)").run();
  db.prepare("INSERT INTO oa_sessions VALUES('old-session','OLD_SESSION_HASH','owner',1,'native','old-token',1,9999999999999,NULL)").run();
  db.prepare("INSERT INTO chest_integration_secrets(id,value,email) VALUES('old-oauth-token','OLD_OAUTH_AUTHORITY','staff@example.test')").run();
  db.prepare("INSERT INTO chest_device_credentials(token_hash,device,email,created_at) VALUES('OLD_DEVICE_HASH',?,'owner@example.test',?)").run(device,at);
  db.prepare("INSERT INTO chest_reader VALUES(1,'openai','https://example.test','model','workspace','OLD_READER_SECRET','hint','owner@example.test',?)").run(at);
  db.prepare("INSERT INTO chest_signing_key VALUES(1,'v1.OLD_SIGNING_SECRET','certificate','fingerprint',?)").run(at);
  db.prepare("INSERT INTO chest_sso_config VALUES(1,?, 'revision',NULL,0)").run(JSON.stringify({clientSecret:'OLD_SSO_SECRET'}));
  db.prepare("INSERT INTO rer_dependency_keys VALUES('provider','OLD_PRIVATE_KEY')").run();
  const deviceFolder=`backup-device:${device}`, backupFolder=`backup:${device}:${sourceId}`, personal='personal:owner@example.test';
  const former='case.worker@example.test', identity=createHash('sha256').update(former).digest('hex');
  const reason="Keep evidence from '"+former.toUpperCase()+"' and o'"+former+".";
  const cleanReason=reason.replace(former.toUpperCase(),'Erased person '+identity.slice(0,12));
  const records=[
    ['historic-journal','erasure-journal',{id:'historic',at,identities:[identity],items:[],documents:[],checksums:[]}],
    ['released-hold','erasure-hold',{scope:'identity',active:false,subject:' '+former.toUpperCase()+' ',reason}],
    ['held-case','erasure',{state:'held',targets:[{store:'preservation hold',detail:reason}]}],
    ['ongoing-hold','erasure-hold',{scope:'identity',active:true,subject:'other@example.test',reason:'Keep the other case'}],
    ['item','item',{space:'space',parent:null,type:'file',name:'Retained.txt',versions:[{id:'v1',checksum:hash,size:bytes.length,text:'{"token":"contract reference in the original"}'}],current:'v1',filing:{schema:'case-type',owner:'owner@example.test',fields:{token:'customer reference',secret:'case description'}},grants:[],trash:null}],
    ['offline-copy','item',{space:'space',parent:null,type:'file',name:'Retained (conflicted copy from Workstation).txt',versions:[{id:'offline-v1',checksum:hash,size:bytes.length,arrival:'conflict copy'}],current:'offline-v1',grants:[],trash:null}],
    ['sync-conflict:offline-copy','sync-conflict',{owner:'owner@example.test',device:'device',item:'item',offlineVersion:'offline-v1',choice:{side:'server',folder:'folder',remoteVersion:'v1',local:{checksum:hash,size:bytes.length},appliedVersion:'v1'}}],
    [personal,'space',{name:'My files',kind:'personal',owner:'owner@example.test',members:[],settings:{noDownload:false}}],
    [deviceFolder,'item',{space:personal,parent:null,type:'folder',name:'Work laptop',versions:[],current:null,grants:[],trash:null}],
    [backupFolder,'item',{space:personal,parent:deviceFolder,type:'folder',name:'Documents',backup:{device,lastSuccess:at},versions:[],current:null,grants:[],trash:null}],
    ['backed-up-file','item',{space:personal,parent:backupFolder,type:'file',name:'Retained.txt',backupFolder,versions:[{id:'v2',checksum:hash,size:bytes.length,device}],current:'v2',grants:[],trash:null}],
    ['space','space',{name:'Independent',kind:'team',owner:'owner@example.test',members:[],settings:{noDownload:false}}],
    ['comment','comment',{item:'item',version:'v1',message:'Keep the complete graph',at}],
    ['comment-preferences','comment-preferences',{person:'owner@example.test',inApp:'direct',email:'none'}],
    ['comment-subscription','comment-subscription',{item:'item',person:'owner@example.test',following:true,muted:true,threads:['comment']}],
    ['comment-notice','notice',{item:'item',type:'comment.mention',commentVersion:'v1',to:'owner@example.test',inApp:false,email:'accepted'}],
    ['mapping','migration-source-map',{sourceId:'remote:42',targetId:'item',revision:'v1'}],
    ['link','public-link',{item:'item',tokenHash:'OLD_LINK_HASH',password:{hash:'OLD_PASSWORD_HASH',salt:'old'},expires:null,at}],
    ['request','file-request',{folder:'folder',tokenHash:'OLD_REQUEST_HASH',title:'Retain definition',at}],
    ['guest-authority','guest-session',{tokenHash:'synthetic-chest-session',email:'guest@outside.test'}],
    ['member-authority','member-link-session',{sessionHash:'synthetic-chest-session',email:'staff@example.test'}],
    ['editor-authority','editor-session',{tokenHash:'synthetic-chest-editor'}],
    ['editor-lock','wopi-lock',{item:'item',lock:'synthetic-chest-lock'}],
    ['admin-editor-settings','admin-editor-settings',{edition:'CODE',bundled:true,enabled:true,documents:5,connections:10,annualUsd:0,quote:'Bundled CODE',codeAcknowledged:true,updatedAt:at,updatedBy:'owner@example.test'}],
    ['content-policy','content-policy',{enabled:true,consentAt:at,sensitiveGroups:[]}],
    ['content-verdict','content-scan',{checksum:hash,size:bytes.length,state:'infected',sensitive:true,reason:'Synthetic retained verdict',at}],
    [device,'device',{owner:'owner@example.test',name:'Must not transfer'}],
    ['ticket','transfer-session',{transfer:'package',tokenHash:'OLD_TICKET_HASH'}],
    ['package','transfer-package',{link:'link',item:'item',title:'Vendor delivery',createdBy:'owner@example.test',at,receipt:true,limit:null,started:1}],
    ['receipt','transfer-event',{transfer:'package',session:'ticket',actor:'guest@outside.test',kind:'confirmed',item:'item',version:'v1',verifiedGuestChecksum:hash,at}],
    ['notice','notice',{item:'item',message:'History retained',email:'queued'}],
    ['library-record','document',{title:'Inspection',reviewDate:'2029-05-10',expiryDate:'2029-05-12',reminder:{days:3,recipient:'owner@example.test'},versions:[{id:'v1',checksum:hash,size:bytes.length}],trash:false,completions:[]}],
    ['document-reminder:library-record:review:2029-05-10','notice',{to:'owner@example.test',type:'document.review.reminder',document:'library-record',item:null,from:'chest:system',message:'Review due May 10',at:'2029-05-07T00:00:00.000Z',read:true,email:'in_app_only'}],
    ['job','send-job',{item:'item',state:'queued',token:'OLD_JOB_TOKEN'}],
    ['bulk-move','bulk-job',{action:'move',by:'owner@example.test',at,state:'active',input:{space:'space',parent:null},entries:[{item:'earlier',root:0},{item:'item',root:1}]}],
    ['bulk-result:bulk-move:0','bulk-result',{job:'bulk-move',index:0,item:'earlier',at,outcome:'succeeded',result:'earlier'}],
    ['checklist','collection-checklist',{title:'Retain rules',sendReminders:true,enabled:true,guestRecipients:['guest@outside.test'],requirements:[{item:'item',version:'v1'}]}],
    ['future','new-product-record',{id:'future',comments:['comment'],versions:['v1'],rules:{keep:true}}],
    ['schedule','backup-settings',{enabled:true,everyHours:24,retentionDays:30,bucket:'owner-backups',requestedAt:at,lastClaim:at}],
    ['backup-execution','backup-run',{state:'running',at}],
    ['filing-authority','filing_scope',{source:'folder',enabled:true}],
    ['link-authority','link-scope',{item:'item',automatic:true}],
    ['expired-job','expiry',{item:'item',expires:at}],
    ['unfinished','upload',{state:'open',multipart:'OLD_MULTIPART_AUTHORITY',key:'old-staging'}],
  ];
  for(const [id,kind,payload] of records) db.prepare('INSERT INTO chest_records VALUES(?,?,?,?)').run(id,kind,JSON.stringify(payload),'revision-'+id);
  db.prepare('INSERT INTO chest_bulk_move_authority VALUES(?,?,?)').run('bulk-move','owner',1);
  db.close();
  const bucketPath=(account,bucket)=>join(edge,account,bucket);
  const liveBucket=bucketPath('live-account','chest-production-blobs'); await mkdir(join(liveBucket,'sha256'),{recursive:true}); await writeFile(join(liveBucket,'sha256',hash),bytes);
  await mkdir(bucketPath('owner-account','owner-backups'),{recursive:true});
  await mkdir(bucketPath('recovery-account','chest-recovery-blobs'),{recursive:true});
  const preload=join(temp,'cloudflare-edge.mjs');
  await copyFile(join(root,'tests/chest/backup-storage-edge.mjs'),preload);
  await writeFile(join(bin,'npx'),`#!/usr/bin/env node
import {DatabaseSync} from 'node:sqlite';
import {readFile,writeFile,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
const args=process.argv.slice(2),home=process.env.CHEST_BACKUP_TEST_HOME,file=join(home,process.env.CLOUDFLARE_ACCOUNT_ID==='recovery-account'?'target.sqlite':'source.sqlite');
if(args.includes('export')){const result=spawnSync('sqlite3',[file,'.dump'],{maxBuffer:32*1024*1024});if(result.status!==0)process.exit(1);await writeFile(args[args.indexOf('--output')+1],result.stdout);}
else if(args.includes('execute')){const db=new DatabaseSync(file);try{db.exec(await readFile(args[args.indexOf('--file')+1],'utf8'));}finally{db.close();}}
else process.exit(1);
`); await chmod(join(bin,'npx'),0o700);
  const env={...process.env,PATH:bin+':'+process.env.PATH,CHEST_BACKUP_TEST_HOME:temp,CHEST_ACCOUNTING_DIR:join(temp,'accounting'),CLOUDFLARE_ACCOUNT_ID:'live-account',CLOUDFLARE_API_TOKEN:'synthetic-chest-1',CHEST_BACKUP_ACCOUNT_ID:'owner-account',CHEST_BACKUP_API_TOKEN:'synthetic-chest-2',CHEST_BACKUP_BUCKET:'owner-backups',CHEST_BACKUP_KEY:key};
  async function cli(args,{account='live-account',refuse=false,entry='cli',extra={},onStart,expectedSignal}={}) {
    const child=spawn(process.execPath,['--import',preload,join(root,'scripts/backup/'+entry+'.mjs'),...args],{cwd:root,env:{...env,...extra,CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:account==='recovery-account'?'synthetic-chest-7':env.CLOUDFLARE_API_TOKEN},stdio:['ignore','pipe','pipe']});
    onStart?.(child);
    let out='',err='';child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>err+=c);
    const {code,signal}=await new Promise(r=>child.on('exit',(code,signal)=>r({code,signal})));
    if(expectedSignal){assert.equal(signal,expectedSignal);return null;}
    assert.equal(code,refuse?1:0,refuse?'Unsafe recovery was refused':'CLI operation succeeded: '+err);
    return refuse?null:JSON.parse(out);
  }
  for(const extra of [
    {CHEST_BACKUP_TEST_UNSAFE_EXPORT:'yes'},
    {CHEST_BACKUP_PROVIDER:'unknown'},
    {CHEST_BACKUP_API_TOKEN:env.CLOUDFLARE_API_TOKEN},
    {CHEST_BACKUP_ACCOUNT_ID:'live-account',CHEST_BACKUP_BUCKET:'chest-production-blobs'},
    ...['http://backup.example.test','https://backup.example.test/path','https://backup.example.test?credential=synthetic-chest-1'].map(endpoint=>({CHEST_BACKUP_PROVIDER:'s3',CHEST_BACKUP_S3_ENDPOINT:endpoint,CHEST_BACKUP_S3_REGION:'us-east-1',CHEST_BACKUP_S3_ACCESS_KEY_ID:'synthetic-chest-3',CHEST_BACKUP_S3_SECRET_ACCESS_KEY:'synthetic-chest-4'}))
  ]) await cli(['backup','--environment','production'],{extra,refuse:true});
  const creating=cli(['backup','--environment','production','--retention-days','30'],{extra:{CHEST_BACKUP_TEST_DELAY_EXPORT:'yes'}});
  while(!(await stat(join(temp,'export-started')).catch(()=>null)))await new Promise(resolve=>setTimeout(resolve,20));
  await cli(['list','--environment','production'],{refuse:true});
  const receipt=await creating;
  const accountingDb=new DatabaseSync(source);
  const accounting=accountingDb.prepare("SELECT detail FROM chest_audit WHERE action='provider.usage' AND actor='chest:backup'").all().map(r=>JSON.parse(r.detail));accountingDb.close();
  assert.ok(accounting.some(r=>r.provider==='Cloudflare D1'&&r.responseBytes>0),'database export control call and private SQL download are metered');
  assert.ok(accounting.length>=8,'backup lists, reads, multipart uploads and independent readback have durable receipts');assert.ok(accounting.every(r=>r.outcome==='succeeded'&&r.quote===null&&r.usd===null),'unquoted provider costs remain unknown');
  assert.ok(accounting.some(r=>r.requestBytes>=64*1024*1024),'multipart request body counted at the provider boundary');assert.ok(accounting.some(r=>r.responseBytes===bytes.length),'original response reconciles exactly');assert.ok(accounting.some(r=>r.responseBytes===receipt.bytes),'independent archive readback reconciles exactly');
  assert.doesNotMatch(JSON.stringify(accounting),/sha256\/|authorization|synthetic-chest-1|owner-backups/,'no object keys or credentials enter accounting');
  assert.equal(receipt.objects,1); const stored=join(bucketPath('owner-account','owner-backups'),receipt.key);
  const encrypted=await readFile(stored); assert.ok(!encrypted.includes(Buffer.from('Keep the complete graph')));
  const extracted=join(temp,'inspection');await mkdir(extracted,{mode:0o700});
  const manifest=await openArchive({input:stored,directory:extracted,key:archiveKey(key)});
  const database=inspectDatabase(join(extracted,'database.sqlite'));
  assert.ok(database.schema.every(table=>!table.name.startsWith('rer_first_run')),'the first-run ledgers do not change the portable schema');
  const sanitized=await readFile(join(extracted,'database.sqlite'));
  for (const fingerprint of ['first-content-fingerprint','first-row-fingerprint']) {
    assert.ok(!sanitized.includes(Buffer.from(fingerprint)),'first-run ledger fingerprints are omitted from backup bytes');
  }
  for(const secret of ['OLD_MAGIC_HASH','OLD_SESSION_HASH','OLD_DEVICE_HASH','OLD_OAUTH_AUTHORITY','OLD_READER_SECRET','OLD_SSO_SECRET','OLD_PRIVATE_KEY','OLD_LINK_HASH','OLD_PASSWORD_HASH','OLD_REQUEST_HASH','OLD_TICKET_HASH','OLD_JOB_TOKEN','OLD_MULTIPART_AUTHORITY'])assert.ok(!sanitized.includes(Buffer.from(secret)),'Authority bytes are absent, including free pages');
  assert.equal((await cli(['list','--environment','production'])).length,1);
  assert.equal((await cli(['verify','--environment','production','--key',receipt.key])).verified,true);
  const corrupt=join(temp,'corrupt.chestenc'),changed=Buffer.from(encrypted);changed[Math.floor(changed.length/2)]^=1;await writeFile(corrupt,changed);
  const before=await readFile(target),originalTarget=bucketPath('recovery-account','chest-recovery-blobs');
  for(const variant of [changed,encrypted.subarray(0,encrypted.length-20),Buffer.concat([encrypted,Buffer.from('appended')])]) {
    await writeFile(corrupt,variant);await cli(['restore','--environment','recovery','--input',corrupt,'--acknowledge-offline-erasures'],{account:'recovery-account',refuse:true});
    assert.deepEqual(await readFile(target),before);assert.deepEqual(await readdir(originalTarget),[]);
  }
  // Even an authenticated archive is refused if its semantic graph refers to
  // missing original bytes. Authentication alone does not establish completeness.
  const missing=join(temp,'missing.chestenc'),{entries,...metadata}=manifest;
  await sealArchive({directory:extracted,output:missing,key:archiveKey(key),metadata,paths:['database.sqlite']});
  await cli(['restore','--environment','recovery','--input',missing,'--acknowledge-offline-erasures'],{account:'recovery-account',refuse:true});
  assert.deepEqual(await readFile(target),before);assert.deepEqual(await readdir(originalTarget),[]);
  const laterJournal=join(temp,'later-source-journal.json');
  for(const source of ['independent-source','unrelated-source']) {
    await writeFile(laterJournal,JSON.stringify({format:'chest-erasure-journal-1',source,entries:[{id:'later-erasure',at,items:['item'],documents:[],identities:[],checksums:[hash]}]}),{mode:0o600});
    await cli(['restore','--environment','recovery','--input',stored,'--erasure-journal',laterJournal],{account:'recovery-account',refuse:true});
    assert.deepEqual(await readFile(target),before);assert.deepEqual(await readdir(originalTarget),[]);
  }
  const recovered=await cli(['restore','--environment','recovery','--input',stored,'--acknowledge-offline-erasures'],{account:'recovery-account'});assert.equal(recovered.restored,true);assert.equal(recovered.providersNeedAuthorization,true);
  const restored=new DatabaseSync(target);
  checkAccess(restored);
  assert.equal(restored.prepare('SELECT marker FROM agent_door_retired_refs WHERE digest=?').get('policy-reference-digest')?.marker,'erasure-marker');
  assert.equal(restored.prepare('SELECT invite FROM bs_retired WHERE digest=?').get('business-roster-digest')?.invite,1);
  const custody=id=>JSON.parse(restored.prepare('SELECT payload FROM chest_records WHERE id=?').get(id).payload);
  assert.deepEqual(custody('released-hold'),{scope:'identity',active:false,subject:'Erased person '+identity.slice(0,12),reason:cleanReason});
  assert.equal(custody('held-case').targets[0].detail,cleanReason);
  assert.deepEqual(custody('ongoing-hold'),records.find(r=>r[0]==='ongoing-hold')[2]);
  const restoreAccounting=restored.prepare("SELECT detail FROM chest_audit WHERE action='provider.usage'").all().map(r=>JSON.parse(r.detail));
  assert.ok(restoreAccounting.some(r=>r.operation==='database-import'&&r.outcome==='succeeded'));
  assert.ok(restoreAccounting.some(r=>r.operation==='database-upload'&&r.requestBytes>0));
  assert.ok(restoreAccounting.some(r=>r.operation==='multipart-part'&&r.requestBytes>=64*1024*1024));
  assert.ok(restoreAccounting.some(r=>r.operation==='read'&&r.responseBytes===bytes.length));
  assert.deepEqual({...restored.prepare('SELECT source_identity,import_job,applying FROM rer_portability_state WHERE id=1').get()},{source_identity:'independent-source',import_job:null,applying:0});
  for(const [id,kind,payload] of records.filter(r=>['item','offline-copy','sync-conflict:offline-copy','space','comment','bulk-move','bulk-result:bulk-move:0','comment-preferences','comment-subscription','comment-notice','mapping','future','content-verdict','library-record','document-reminder:library-record:review:2029-05-10','admin-editor-settings',personal,deviceFolder,backupFolder,'backed-up-file'].includes(r[0])))assert.deepEqual(JSON.parse(restored.prepare('SELECT payload FROM chest_records WHERE id=?').get(id).payload),payload);
  for(const table of ['oa_sessions','chest_bulk_move_authority','chest_integration_secrets','chest_reader','chest_signing_key','chest_sso_config','rer_dependency_keys'])assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0,'restored target requires new authorization for '+table);
  assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM chest_device_credentials').get().n,0);
  assert.equal(restored.prepare("SELECT COUNT(*) AS n FROM chest_records WHERE kind IN ('device','transfer-session','guest-session','member-link-session','editor-session','wopi-lock')").get().n,0);
  const record=id=>JSON.parse(restored.prepare('SELECT payload FROM chest_records WHERE id=?').get(id).payload);
  assert.equal(record('link').tokenHash,'');assert.ok(record('link').revokedAt);assert.equal(record('job').state,'cancelled');assert.equal(record('notice').email,'suppressed:restored_archive');assert.equal(record('checklist').sendReminders,false);
  assert.deepEqual(record('checklist').guestRecipients,['guest@outside.test']);
  assert.deepEqual(record('package'),records.find(([id])=>id==='package')[2]);
  assert.deepEqual(record('receipt'),{transfer:'package',actor:'guest@outside.test',kind:'confirmed',item:'item',version:'v1',verifiedGuestChecksum:hash,at},'the verified receipt survives restore without carrying the download session');
  assert.equal(record('content-policy').enabled,false,'restored policy never starts processing egress automatically');assert.equal(record('content-policy').consentAt,at,'quarantine policy history remains');
  assert.equal(record('schedule').enabled,false);assert.equal(record('schedule').requestedAt,null);assert.equal(record('backup-execution').state,'interrupted');assert.ok(record('backup-execution').notifiedAt);assert.equal(record('filing-authority').enabled,false);assert.equal(record('link-authority').automatic,false);assert.ok(record('expired-job').expiredAt);assert.equal(record('unfinished').state,'interrupted');
  assert.notEqual(restored.prepare('SELECT claim_id FROM oa_bootstrap').get().claim_id,'old-bootstrap-authority');restored.close();
  assert.deepEqual(await readFile(join(originalTarget,'sha256',hash)),bytes);
  const after=await readFile(target);await cli(['restore','--environment','recovery','--input',stored,'--acknowledge-offline-erasures'],{account:'recovery-account',refuse:true});assert.deepEqual(await readFile(target),after);
  const pendingIds=[];
  for(const file of (await readdir(join(temp,'accounting'))).filter(f=>f.endsWith('.sqlite'))){const localPath=join(temp,'accounting',file);assert.equal((await stat(localPath)).mode&0o777,0o600);const local=new DatabaseSync(localPath);pendingIds.push(...local.prepare('SELECT id FROM chest_audit').all().map(r=>r.id));local.close();}
  assert.ok(pendingIds.length>0,'nonempty-target refusal retains its real provider query receipts privately');
  await cli(['verify','--environment','recovery','--input',stored],{account:'recovery-account'});
  const replayed=new DatabaseSync(target);for(const id of pendingIds)assert.equal(replayed.prepare('SELECT COUNT(*) n FROM chest_audit WHERE id=?').get(id).n,1,'successful command replays each pending receipt once');const countBefore=replayed.prepare('SELECT COUNT(*) n FROM chest_audit').get().n;replayed.close();
  await cli(['verify','--environment','recovery','--input',stored],{account:'recovery-account'});
  const repeated=new DatabaseSync(target);assert.equal(repeated.prepare('SELECT COUNT(*) n FROM chest_audit').get().n,countBefore,'repeated reconciliation never duplicates a receipt');repeated.close();
  for(const file of (await readdir(join(temp,'accounting'))).filter(f=>f.endsWith('.sqlite'))){const local=new DatabaseSync(join(temp,'accounting',file));assert.equal(local.prepare('SELECT COUNT(*) n FROM chest_audit').get().n,0);local.close();}
  // Retention touches only the exact archive namespace and preserves newest.
  const oldKey=receipt.key.replace(/\/\d{4}-\d\d-\d\dT/,'/2000-01-01T');await copyFile(stored,join(bucketPath('owner-account','owner-backups'),oldKey));
  assert.equal((await cli(['prune','--environment','production','--retention-days','1'])).length,1);assert.equal((await stat(stored)).size,receipt.bytes);
  assert.equal(manifest.entries.length,2);
  const scheduled=new DatabaseSync(source),scheduleId='backup-settings:independent';
  scheduled.prepare('INSERT INTO chest_records VALUES(?,?,?,?)').run(scheduleId,'backup-settings',JSON.stringify({enabled:true,everyHours:24,retentionDays:30,bucket:'owner-backups',requestedAt:null}),'scheduled-revision');scheduled.close();
  assert.equal((await cli(['--environment','production'],{entry:'schedule'})).state,'running_requires_inspection');
  const cleared=new DatabaseSync(source);cleared.prepare("UPDATE chest_records SET payload=json_set(payload,'$.state','interrupted','$.at','2000-01-01T00:00:00Z') WHERE id='backup-execution'").run();cleared.close();
  const scheduledReceipt=await cli(['--environment','production'],{entry:'schedule'});assert.equal(scheduledReceipt.state,'complete');assert.ok(scheduledReceipt.checkedAt);
  assert.equal((await cli(['--environment','production'],{entry:'schedule'})).state,'not_due');
  const requested=new DatabaseSync(source);requested.prepare("UPDATE chest_records SET payload=json_set(payload,'$.requestedAt',?),revision='manual-request' WHERE id=?").run(new Date().toISOString(),scheduleId);requested.close();
  await cli(['--environment','production'],{entry:'schedule',extra:{CHEST_BACKUP_TEST_FAIL:'yes'},refuse:true});
  const failed=new DatabaseSync(source);assert.equal(JSON.parse(failed.prepare("SELECT payload FROM chest_records WHERE kind='backup-run' ORDER BY json_extract(payload,'$.at') DESC LIMIT 1").get().payload).state,'failed');assert.ok(failed.prepare("SELECT detail FROM chest_audit WHERE action='provider.usage'").all().map(r=>JSON.parse(r.detail)).some(r=>r.outcome==='uncertain'&&r.requestOutcome==='uncertain'&&r.requestBytes>0),'interrupted requests preserve the intent without inventing acknowledged delivery');failed.close();
  // A real command dies after reserving its export request. A fresh process
  // recovers the stale claim and reports uncertainty, without inventing delivery.
  await rm(join(temp,'export-started'),{force:true});let interruptedChild;
  const interrupted=cli(['backup','--environment','production'],{extra:{CHEST_BACKUP_TEST_DELAY_EXPORT:'yes'},onStart:child=>{interruptedChild=child},expectedSignal:'SIGKILL'});
  while(!(await stat(join(temp,'export-started')).catch(()=>null)))await new Promise(resolve=>setTimeout(resolve,20));
  interruptedChild.kill('SIGKILL');await interrupted;
  await cli(['list','--environment','production']);
  const crashed=new DatabaseSync(source);assert.ok(crashed.prepare("SELECT detail FROM chest_audit WHERE action='provider.usage'").all().map(r=>JSON.parse(r.detail)).some(r=>r.provider==='Cloudflare D1'&&r.operation==='database-export'&&r.outcome==='uncertain'&&r.requestOutcome==='uncertain'&&r.requestBytes>0&&r.responseBytes===0),'restart preserves the reserved request without fabricating provider acknowledgement');crashed.close();
  // Each independent destination uses the same encrypted archive, CLI, cadence and recovery path.
  const pricedDb=new DatabaseSync(source),quotedRates={provider:'Synthetic network',quote:'Synthetic source dated 2026-10-25',egressUsdPerGb:0.08,aiProvider:'Amazon S3',aiModel:'request',aiRequestUsd:0.01,updatedAt:'2026-10-25T00:00:00.000Z'};
  pricedDb.prepare('INSERT INTO chest_records VALUES(?,?,?,?)').run('admin-cost-rates','admin-cost-rates',JSON.stringify(quotedRates),'quote-1');pricedDb.close();
  for(const endpoint of ['https://s3.us-east-1.amazonaws.com','https://backup.example.test']) {
    const extra={CHEST_BACKUP_PROVIDER:'s3',CHEST_BACKUP_S3_ENDPOINT:endpoint,CHEST_BACKUP_S3_REGION:endpoint.includes('amazonaws')?'us-east-1':'eu-west-2',CHEST_BACKUP_S3_ACCESS_KEY_ID:'synthetic-chest-3',CHEST_BACKUP_S3_SECRET_ACCESS_KEY:'synthetic-chest-4',CHEST_BACKUP_S3_SESSION_TOKEN:'synthetic-chest-5'};
    await mkdir(bucketPath('s3-owner','owner-backups'),{recursive:true});
    const s3=await cli(['backup','--environment','production'],{extra});
    assert.equal((await cli(['verify','--environment','production','--key',s3.key],{extra})).verified,true);
    const priced=new DatabaseSync(source),quoted=priced.prepare("SELECT detail FROM chest_audit WHERE action='provider.usage'").all().map(r=>JSON.parse(r.detail)).filter(r=>r.provider==='Amazon S3');assert.ok(quoted.length>0);assert.ok(quoted.every(r=>r.quote===quotedRates.quote&&r.usd===0.01));priced.close();
    const s3Stored=join(bucketPath('s3-owner','owner-backups'),s3.key);
    const oldS3=s3.key.replace(/\/\d{4}-\d\d-\d\dT/,'/2000-01-01T');await copyFile(s3Stored,join(bucketPath('s3-owner','owner-backups'),oldS3));
    assert.ok((await cli(['list','--environment','production'],{extra})).some(b=>b.key===oldS3),'paginated destination lists all archives');
    assert.ok((await cli(['prune','--environment','production','--retention-days','1'],{extra})).includes(oldS3));
    // Recover the S3 copy into an empty real SQLite/original target after corrupting its live source.
    const reset=new DatabaseSync(target);for(const table of reset.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'chest_%' OR name LIKE 'ik_%' OR name IN ('agent_door_retired_refs','bs_retired'))").all())reset.exec('DELETE FROM "'+table.name+'"');reset.close();await rm(originalTarget,{recursive:true});await mkdir(originalTarget);
    await writeFile(join(liveBucket,'sha256',hash),'corrupt live original');
    assert.equal((await cli(['restore','--environment','recovery','--input',s3Stored,'--acknowledge-offline-erasures'],{account:'recovery-account',extra})).restored,true);
    assert.deepEqual(await readFile(join(originalTarget,'sha256',hash)),bytes);await writeFile(join(liveBucket,'sha256',hash),bytes);
    const request=new DatabaseSync(source);request.prepare("UPDATE chest_records SET payload=json_set(payload,'$.requestedAt',?),revision=? WHERE id=?").run(new Date(Date.now()+1000).toISOString(),endpoint,scheduleId);request.close();
    assert.equal((await cli(['--environment','production'],{entry:'schedule',extra})).state,'complete');
    await cli(['backup','--environment','production'],{extra:{...extra,CHEST_BACKUP_TEST_COMPLETE_FAIL:'yes'},refuse:true});
    assert.deepEqual(await readdir(join(temp,'parts','s3-owner')).catch(()=>[]),[],'failed multipart completion aborts private staging');
    console.log('S3 destination CLI passed: signed multipart backup, readback, verify, paginated retention, corruption recovery, schedule and failed completion: '+endpoint);
  }
  // Legacy public commands share the same durable transport and survive audit replacement.
  const legacyOutput=join(temp,'legacy-hosted');
  async function legacy(command,args,account='live-account'){
   const child=spawn(process.execPath,['--import',preload,join(root,'scripts',command+'.mjs'),...args],{cwd:root,env:{...env,CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_API_TOKEN:account==='recovery-account'?'synthetic-chest-7':env.CLOUDFLARE_API_TOKEN},stdio:['ignore','pipe','pipe']});
   let err='';child.stdout.resume();child.stderr.on('data',c=>err+=c);assert.equal(await new Promise(r=>child.on('exit',r)),0,err);
  }
  await legacy('hosted-backup',['--output',legacyOutput]);
  assert.ok(!(await readFile(join(legacyOutput,'database.sql'),'utf8')).includes('local-grant-hash'));
  await writeFile(target,before);await rm(originalTarget,{recursive:true});await mkdir(originalTarget);
  await legacy('hosted-restore',['--environment','recovery','--input',legacyOutput,'--acknowledge-offline-erasures'],'recovery-account');
  assert.deepEqual(await readFile(join(originalTarget,'sha256',hash)),bytes);
  const legacyDb=new DatabaseSync(target),legacyReceipts=legacyDb.prepare("SELECT detail FROM chest_audit WHERE action='provider.usage'").all().map(r=>JSON.parse(r.detail));
  checkAccess(legacyDb);
  assert.equal(legacyDb.prepare('SELECT marker FROM agent_door_retired_refs WHERE digest=?').get('policy-reference-digest')?.marker,'erasure-marker');
  assert.equal(legacyDb.prepare('SELECT invite FROM bs_retired WHERE digest=?').get('business-roster-digest')?.invite,1);
  assert.equal(legacyDb.prepare('SELECT COUNT(*) AS n FROM chest_bulk_move_authority').get().n,0,'legacy restore drops background authorization');
  assert.equal(legacyDb.prepare("SELECT COUNT(*) AS n FROM chest_records WHERE kind IN ('bulk-job','bulk-result')").get().n,2,'legacy restore retains the job and its receipt');
  legacyDb.close();
  assert.ok(legacyReceipts.some(r=>r.producer==='legacy hosted restore'&&r.operation==='database-upload'&&r.requestBytes>0));
  assert.ok(legacyReceipts.some(r=>r.producer==='legacy hosted restore'&&r.operation==='multipart-part'&&r.requestBytes>=64*1024*1024));
  const legacySource=new DatabaseSync(source);assert.ok(legacySource.prepare("SELECT detail FROM chest_audit WHERE action='provider.usage'").all().map(r=>JSON.parse(r.detail)).some(r=>r.producer==='legacy hosted backup'&&r.operation==='database-download'&&r.responseBytes>0));legacySource.close();
  console.log('Legacy portability accounting passed: database export, multipart originals, metered database import and retained receipts after replacement.');
  console.log('Scheduled CLI passed: durable claims, completed authenticated copy, cadence, no replay and recorded independent-provider failure.');
  console.log('Independent backup CLI passed: complete schema/graph/original roundtrip, credential exclusion, inert links/jobs, encrypted tamper/truncation/append refusal before target writes, empty-target refusal and scoped retention.');
} finally { await rm(temp,{recursive:true,force:true}); }

}
if(process.argv[1]===new URL(import.meta.url).pathname)await portabilityJourney();
