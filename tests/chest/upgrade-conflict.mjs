// Reconcile a real v0.2.6 unbound conflict on the first signed roster after an in-place update.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {DatabaseSync,backup} from 'node:sqlite';
import {localVariables} from '@runeditrun/rer/local/environment';
import {bindings} from './business-fixture.mjs';
import {checkUpgradedConflict,eraseLegacyConflict} from './legacy-conflict-fixture.mjs';
import {harness} from './harness.mjs';
import {chestDatabaseIn,command,serve} from './upgrade-local.mjs';

const candidate=process.cwd(),scratch=await mkdtemp(join(tmpdir(),'chest-upgrade-conflict-')),root=join(scratch,'seed');
const env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'};
const tag='v0.2.6',priorSha='2d0b8b676c837348a713a7330ee5d692025912bf';
const cli=(...args)=>command(root,[join(root,'node_modules/.bin/rer'),...args],env);
const git=(...args)=>command(root,['git',...args],env);
const fingerprint=async dir=>createHash('sha256').update(await readFile(join(dir,'dist/server/index.js'))).digest('hex');
const ledger=path=>{
 const db=new DatabaseSync(path,{readOnly:true});
 try{return db.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(r=>r.name)}
 finally{db.close()}
};
// Move the whole native D1 store, including its actual migration ledger and WAL.
async function copyDatabase(from,to) {
 const db=new DatabaseSync(from,{readOnly:true});
 try{await backup(db,to)}finally{db.close()}
}
async function attach(h,path) {
 await h.stop();const local=await chestDatabaseIn(h.directory);
 await copyDatabase(path,local);await h.start();return local;
}
let h,server;
try{
 const net=createServer();await new Promise(done=>net.listen(0,'127.0.0.1',done));
 const port=net.address().port;await new Promise(done=>net.close(done));
 await command(scratch,['git','clone','--quiet','--depth','1','--branch',tag,'https://github.com/just-every/run-chest.git',root],env);
 assert.equal((await git('rev-parse','HEAD')).trim(),priorSha);
 await command(root,['pnpm','install','--frozen-lockfile'],env);
 await mkdir(join(root,'.rer/local'),{recursive:true});
 await cli('setup','--owner-email','owner@example.test','--port',String(port));
 await cli('build');
 await command(root,['pnpm','exec','wrangler','d1','migrations','apply','foundation','--local','--persist-to','.wrangler/state','--config','wrangler.jsonc'],env);
 const db=await chestDatabaseIn(join(root,'.wrangler/state/v3/d1'));
 const history=ledger(db);assert.equal(history.length,37);
 const vars=localVariables(await readFile(join(root,'.dev.vars'),'utf8'));
 process.chdir(root);
 h=await harness({bindings:{...bindings,SESSION_SECRET:vars.SESSION_SECRET}});
 const native=await attach(h,db);
 const prior=await eraseLegacyConflict(h);
 const signing={SESSION_SECRET:h.vars.SESSION_SECRET,SIGNING_KEY_SECRET:h.vars.SIGNING_KEY_SECRET};
 await h.stop();await copyDatabase(native,db);await h.close();h=null;
 const oldEntry=await fingerprint(root);
 await git('fetch','--no-tags','--update-shallow',candidate,'HEAD');await git('checkout','--detach','FETCH_HEAD');
 const sha=(await git('rev-parse','HEAD')).trim();
 await command(root,['pnpm','install','--frozen-lockfile'],env);
 server=await serve(root,port,env);
 assert.equal((await fetch('http://127.0.0.1:'+port+'/health')).status,200);
 await server.stop();server=null;
 const migrated=ledger(db);assert.deepEqual(migrated.slice(0,37),history);assert.equal(migrated.length,39);
 const check=new DatabaseSync(db,{readOnly:true});
 try{assert.equal(check.prepare('SELECT count(*) AS n FROM bs_retired').get().n,0,'first live revision must run before any archive captures the floor')}
 finally{check.close()}
 process.chdir(candidate);
 for(const omitted of [false,true]){
  h=await harness({bindings:{...bindings,...signing}});
  await attach(h,db);await checkUpgradedConflict(h,prior,omitted);await h.close();h=null;
 }
 console.log(JSON.stringify({priorTag:tag,priorSha,priorWorkerSHA256:oldEntry,sha,workerSHA256:await fingerprint(candidate),ordinaryUpgrade:'rer dev',migrations:[history.length,migrated.length],externalProviders:0}));
}finally{
 process.chdir(candidate);try{await server?.stop();await h?.close()}finally{await rm(scratch,{recursive:true,force:true})}
}
