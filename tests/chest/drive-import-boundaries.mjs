import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { moveDrive, openDriveArchive } from '../../scripts/drive-import.mjs'
import { zip } from './fixtures.mjs'
import { harness } from './harness.mjs'

let h, owner
before(async () => {
 h = await harness()
 assert.equal((await h.raw('/auth/bootstrap', null, {token:h.vars.SETUP_TOKEN, displayName:'Owner'})).status, 303)
 owner = await h.signIn(h.vars.OWNER_EMAIL)
 assert.equal((await h.fetch('/setup', {method:'POST', headers:{
  cookie:owner, origin:h.origin, 'content-type':'application/x-www-form-urlencoded',
 }, body:'confirm=yes'})).status, 303)
})
after(async () => h?.close())

const folder = id => ({id, name:id, mimeType:'application/vnd.google-apps.folder', trashed:false,
 owners:[{emailAddress:'owner@example.test'}], createdTime:'2025-04-03T00:00:00Z', modifiedTime:'2025-04-04T00:00:00Z'})
const user = id => ({id, primaryEmail:id+'@example.test', name:{fullName:id}, suspended:false})
const reader = u => ({id:u.id, type:'user', role:'reader', emailAddress:u.primaryEmail})
function sample(id, people = []) {
 const root = folder(id)
 return {inventory:{roots:[root], files:{files:[]}, users:{users:people},
  media:{}, revisions:{}, comments:{}, permissions:{[id]:{permissions:[]}}}, originals:new Map()}
}
const request = (path, body) => h.api('/drive-import' + path, owner, body)
async function apply(archive) {
 const {fingerprint} = await moveDrive({archive,request})
 return moveDrive({archive,request,fingerprint})
}
function addFile(archive, id, bytes=Buffer.from('original')) {
 const {inventory} = archive, digest = createHash('sha256').update(bytes).digest('hex')
 const file = {...folder(id), mimeType:'application/octet-stream', parents:[inventory.roots[0].id],
  size:String(bytes.length), sha256Checksum:digest}
 inventory.files.files.push(file)
 inventory.permissions[id] = {permissions:[]}
 inventory.media[id] = {size:bytes.length, sha256:digest}
 archive.originals.set(id, bytes)
 return file
}
const outcome = (report,entity,id) => report.outcomes.find(o=>o.entity===entity && o.id===id)

test('view-only Drive permissions never become content grants', async () => {
 const u = user('limited'), a = sample('limited-folder', [u])
 a.inventory.roots[0].inheritedPermissionsDisabled = true
 a.inventory.permissions['limited-folder'].permissions.push({...reader(u), view:'metadata', inheritedPermissionsDisabled:true})
 const r = await apply(a), root = outcome(r,'folders','limited-folder').target
 assert.equal(outcome(r,'permissions',u.id).status,'not-carried')
 await h.api('/items/'+root, await h.signIn(u.primaryEmail), undefined, 403)
})
test('Drive content locks are accounted for before publication', async () => {
 const a = sample('locks'), f = addFile(a,'read-only-record')
 f.contentRestrictions = [{type:'globalContentRestriction', readOnly:true}]
 const r = await apply(a)
 assert.equal(outcome(r,'files',f.id).status,'not-carried')
 assert.equal((await h.api('/items/'+outcome(r,'folders','locks').target,owner)).children.length,0)
})
test('a deleted Directory user is never provisioned as active', async () => {
 const u = {...user('departed'), deletionTime:'2025-03-01T00:00:00Z'}
 const r = await apply(sample('departed-root',[u]))
 assert.equal(outcome(r,'people',u.id).status,'not-carried')
 assert.equal((await h.sql('SELECT count(*) AS n FROM oa_operators WHERE email=?',u.primaryEmail)).results[0].n,0)
})
test('a later export cannot grant through a refused person mapping', async () => {
 const u = user('changed'), a = sample('identity',[u])
 await apply(a)
 u.name.fullName = 'New directory name'
 const f = addFile(a,'new-file')
 a.inventory.permissions[f.id].permissions.push(reader(u))
 const r = await apply(a)
 assert.equal(outcome(r,'people',u.id).status,'not-carried')
 assert.equal(outcome(r,'permissions',u.id).status,'not-carried')
})
test('a reused address cannot map two Directory identities to one Chest person', async () => {
 const u = user('reassigned'), a = sample('first-identity',[u])
 await apply(a)
 const second = {...u,id:'new-directory-id'}
 const b = sample('second-identity',[second])
 b.inventory.permissions['second-identity'].permissions.push(reader(second))
 const r = await apply(b)
 assert.deepEqual(r.outcomes.filter(o=>['people','permissions'].includes(o.entity)).map(o=>o.status),['not-carried','not-carried'])
})
test('imported permission expiry obeys the destination maximum', async () => {
 const u = user('timebound'), a = sample('expiry',[u])
 a.inventory.permissions.expiry.permissions.push({...reader(u), expirationTime:new Date(Date.now()+30*86400000).toISOString()})
 await h.api('/policy',owner,{maxGrantDays:2})
 try {
  const r = await apply(a)
  assert.equal(outcome(r,'permissions',u.id).status,'not-carried')
 } finally { await h.api('/policy',owner,{maxGrantDays:null}) }
})
test('a resumed import withholds new records after another space manager is added', async () => {
 const u = user('custodian'), a = sample('private-destination',[u])
 const initial = await apply(a)
 await h.api('/spaces/'+initial.space+'/members',owner,{members:[
  {principal:h.vars.OWNER_EMAIL,role:'manager'}, {principal:u.primaryEmail,role:'manager'},
 ]})
 const f = addFile(a,'late-original')
 const r = await apply(a)
 assert.equal(outcome(r,'files',f.id).status,'not-carried')
 assert.equal((await h.api('/items/'+outcome(initial,'folders','private-destination').target,owner)).children.length,0)
})
test('replay leaves permanently erased originals erased', async () => {
 const a = sample('erase-root'), f = addFile(a,'erase-me'), first = await apply(a)
 const target = outcome(first,'files',f.id).target
 await h.api('/items/'+target+'/trash',owner,{})
 await h.api('/erasure',owner,{item:target})
 const r = await apply(a)
 assert.equal(outcome(r,'files',f.id).status,'not-carried')
 assert.equal((await h.sql("SELECT count(*) AS n FROM chest_records WHERE kind='item' AND id=?",target)).results[0].n,0)
})
test('accepted 8 MB media survives publication byte for byte', async () => {
 const a = sample('large-root'), bytes = Buffer.alloc(8_000_000,0x10)
 const f = addFile(a,'large-file',bytes), r = await apply(a), key = outcome(r,'files',f.id).target
 const {item} = await h.api('/items/'+key,owner)
 const response = await h.raw('/api/chest/items/'+key+'/bytes/'+item.current+'?download=true',owner)
 assert.equal(response.status,200)
 assert.ok(bytes.equals(Buffer.from(await response.arrayBuffer())))
})
test('oversize folder trees reconcile independently of source ID order', async () => {
 const a = sample('deep-root')
 let parent = 'deep-root'
 for(let i=0;i<205;i++){
  const id = 'folder-'+String(i).padStart(3,'0')
  a.inventory.files.files.push({...folder(id),parents:[parent]})
  a.inventory.permissions[id]={permissions:[]}
  parent = id
 }
 const r = await moveDrive({archive:a, request})
 assert.equal(r.counts.folders,206)
 assert.ok(r.gaps.some(g=>g.id===parent && g.entity==='folders'))
 assert.ok(!r.gaps.some(g=>g.id==='folder-150'))
})
test('damaged ZIP members are rejected before checksums are derived', async () => {
 const path = join(h.directory,'damaged.zip')
 const packed = zip([['files.json','{"files":[]}'],['users.json','{"users":[]}'],['media/doc','contents']])
 const central = packed.lastIndexOf(Buffer.from([0x50,0x4b,0x01,0x02]))
 packed[central+16] ^= 1
 await writeFile(path,packed)
 await assert.rejects(openDriveArchive(path), /crc|integrity/i)
})
test('replay reports an item moved outside the approved space without returning its new target', async () => {
 const a = sample('move-root'), f = addFile(a,'move-away'), r = await apply(a)
 const other = await h.api('/spaces',owner,{name:'Second team'})
 await h.api('/items/'+outcome(r,'files',f.id).target+'/move',owner,{space:other.id,parent:null})
 const result = outcome(await apply(a),'files',f.id)
 assert.equal(result.status,'not-carried')
 assert.equal(result.target,undefined)
})
test('new children wait for their current source parent mapping', async () => {
 const a = sample('changed-parent')
 await apply(a)
 a.inventory.roots[0].name = 'Changed in source'
 const f = addFile(a,'new-child')
 const r = await apply(a)
 assert.equal(outcome(r,'folders','changed-parent').status,'not-carried')
 assert.equal(outcome(r,'files',f.id).status,'not-carried')
})
test('same-size original with a mismatched Drive MD5 is withheld', async () => {
 const a = sample('digest-root'), bytes = Buffer.from('original'), f = addFile(a,'digest-file',bytes)
 delete f.sha256Checksum
 f.md5Checksum = createHash('md5').update('modified').digest('hex')
 a.inventory.media[f.id].md5 = createHash('md5').update(bytes).digest('hex')
 const r = await apply(a)
 assert.equal(outcome(r,'files',f.id).status,'not-carried')
})
test('an unidentifiable My Drive owner is reported before taking custody', async () => {
 const a = sample('custody-root'), f = addFile(a,'unknown-custody')
 f.owners = [{displayName:'Another company'}]
 delete f.driveId
 const r = await apply(a)
 assert.equal(outcome(r,'files',f.id).status,'not-carried')
})
test('an implicitly trashed file stays withheld after its destination parent was restored', async () => {
 const a = sample('restore-root')
 a.inventory.roots[0].trashed = true
 a.inventory.roots[0].explicitlyTrashed = true
 const r = await apply(a)
 await h.api('/items/'+outcome(r,'folders','restore-root').target+'/restore',owner,{})
 const f = addFile(a,'inherited-trash')
 f.trashed = true
 f.explicitlyTrashed = false
 assert.equal(outcome(await apply(a),'files',f.id).status,'not-carried')
})
test('a removed destination grant is reported on replay and stays removed', async () => {
 const u = user('revoked'), a = sample('removed-grant',[u])
 a.inventory.permissions['removed-grant'].permissions.push(reader(u))
 const r = await apply(a), target = outcome(r,'folders','removed-grant').target
 await h.api('/items/'+target+'/unshare',owner,{principal:u.primaryEmail})
 const replay = await apply(a)
 assert.equal(outcome(replay,'permissions',u.id).status,'not-carried')
 await h.api('/items/'+target,await h.signIn(u.primaryEmail),undefined,403)
})
test('a new file is withheld when its destination ancestor moved within the team space', async () => {
 const a = sample('ancestry')
 for (const [id,parent] of [['first','ancestry'],['second','first'],['elsewhere','ancestry']]) {
  a.inventory.files.files.push({...folder(id),parents:[parent]})
  a.inventory.permissions[id]={permissions:[]}
 }
 const r = await apply(a)
 await h.api('/items/'+outcome(r,'folders','first').target+'/move',owner,{parent:outcome(r,'folders','elsewhere').target})
 const f = addFile(a,'new-descendant')
 f.parents=['second']
 assert.equal(outcome(await apply(a),'files',f.id).status,'not-carried')
})
