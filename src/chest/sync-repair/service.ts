import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { ChestError, id, insist, now, type Row } from '../model'
import { get, list } from '../store'
import { commit, fresh, maybe, next, type Op } from '../files/repo'
import { allowed, context, demand, who, type Ctx, type Who } from '../files/access'
import { effectiveGovernance } from '../files/folder-metadata'
import { versionPublication } from '../files/governance'
import type { FileVersion } from '../files/model'
import type { Device } from '../files/devices'
import { assertContent } from '../content-security/scan'
import { guardDownload, protect } from '../upload-protection/guard'
import { conflictKey, grantKey, reportKey, type ConflictBytes, type ConflictPicker, type Diagnosis, type Grant, type LocalFile, type Report, type ReportRow, type SyncConflict } from './model'
const HASH = /^[a-f0-9]{64}$/
const safePath = (path: unknown): path is string => typeof path === 'string' && path.length > 0 && path.length <= 4096 && !/[\x00-\x1f\\]/.test(path) && !path.startsWith('/') && !path.split('/').some(p => !p || p === '.' || p === '..' || p === '.chest-sync')
async function device(env: Bindings, s: Session, key: string) {
 const row = await get<Device>(env,'device',key)
 insist(row.payload.owner === s.operator.email && !row.payload.revokedAt,'device_unavailable',403)
 return row
}
async function folder(env: Bindings,s: Session,key: string,action: 'view'|'contribute' = 'view') {
 const ctx = await context(env,await who(env,s),key);demand(ctx,action)
 insist(ctx.chain.at(-1)!.payload.type === 'folder','not_a_folder');return ctx
}
export async function receiveReport(env: Bindings,s: Session,input: any) {
 const deviceId = (s as any).device as string;insist(deviceId,'device_required',403)
 const d = await device(env,s,deviceId)
 insist(typeof input.folder === 'string' && typeof input.clientVersion === 'string' && input.clientVersion.length <= 80,'invalid_sync_report')
 insist(input.paused === undefined || typeof input.paused === 'boolean','invalid_sync_report')
 insist(input.cache && Number.isSafeInteger(input.cache.freeBytes) && input.cache.freeBytes >= 0 && Array.isArray(input.files) && input.files.length <= 500,'invalid_sync_report')
 const files: LocalFile[] = [], seen = new Set<string>()
 for(const f of input.files) {
  insist(f && typeof f.item === 'string' && f.item.length <= 200 && !seen.has(f.item) && safePath(f.path),'invalid_sync_report');seen.add(f.item)
  insist(f.baseVersion === null || typeof f.baseVersion === 'string' && f.baseVersion.length <= 200,'invalid_sync_report')
  insist(f.localChecksum === null || typeof f.localChecksum === 'string' && HASH.test(f.localChecksum),'invalid_sync_report')
  insist(Number.isSafeInteger(f.localSize) && f.localSize >= 0 && ['queued','paused','conflicted','failed','up-to-date'].includes(f.state) && typeof f.reason === 'string' && f.reason.length <= 500,'invalid_sync_report')
  insist(f.conflictItem === undefined || typeof f.conflictItem === 'string' && f.conflictItem.length <= 200,'invalid_sync_report')
  files.push({item:f.item,path:f.path,baseVersion:f.baseVersion,localChecksum:f.localChecksum,localSize:f.localSize,state:f.state,reason:f.reason,...f.conflictItem ? {conflictItem:f.conflictItem} : {}})
 }
 const key=reportKey(deviceId,input.folder),previous=await maybe<Report>(env,'sync-report',key)
 // A revoked folder may report its existing queue, but cannot introduce a new scope or read any server data.
 let fences: Row[] = [d]
 try { const ctx=await folder(env,s,input.folder);fences.push(...ctx.fences) }
 catch(error){if(!(error instanceof ChestError) || ![403,404].includes(error.status) || !previous)throw error}
 const payload: Report={owner:s.operator.email,device:deviceId,folder:input.folder,clientVersion:input.clientVersion,cache:{freeBytes:input.cache.freeBytes},files,at:now(),paused:input.paused ?? files.some(f=>f.state==='paused')}
 await commit(env,s,[{row:previous?next(previous,payload):fresh('sync-report',payload,key),...previous?{previous}:{}}],{fences,audits:[{action:'sync.report',object:deviceId,detail:{folder:input.folder,files:files.length,paused:payload.paused}}]})
 return {accepted:true}
}
export async function repairInstructions(env: Bindings,s: Session,key: string) {
 const deviceId=(s as any).device as string;insist(deviceId && typeof key==='string','device_required',403)
 const d=await device(env,s,deviceId),ctx=await folder(env,s,key,'contribute');demand(ctx,'download')
 const report=await maybe<Report>(env,'sync-report',reportKey(deviceId,key)),grant=await maybe<Grant>(env,'sync-grant',grantKey(deviceId,key))
 const active=grant && !grant.payload.consumed && grant.payload.owner===s.operator.email && grant.payload.expiresAt>Date.now() && report?.revision===grant.payload.report
 if(active)await commit(env,s,[{row:next(grant,{...grant.payload,consumed:true}),previous:grant}],{fences:[d,...ctx.fences,report!],audits:[{action:'sync.repair.consume',object:deviceId,detail:{folder:key,setting:'resume'}}]})
 return {paused:report?.payload.paused ?? false,grant:active?{resume:true}:null}
}
async function diagnose(env: Bindings,s: Session,row: ReportRow): Promise<Diagnosis> {
 const p=row.payload,d=await device(env,s,p.device),result: Diagnosis={id:row.id,revision:row.revision,device:p.device,folder:p.folder,deviceName:d.payload.name,folderName:'Folder access unavailable',at:p.at,freeBytes:p.cache.freeBytes,paused:p.paused,canResume:false,files:[],state:'waiting'}
 let ctx: Awaited<ReturnType<typeof folder>>
 try{ctx=await folder(env,s,p.folder);result.folderName=ctx.chain.at(-1)!.payload.name;result.canResume=p.paused&&allowed(ctx,'contribute')&&allowed(ctx,'download')}
 catch(e){if(!(e instanceof ChestError)||![403,404].includes(e.status))throw e;result.files=p.files.map(f=>({item:'',path:'Local file retained',state:'denied',reason:'Folder access was removed. Local work is retained; no permission is expanded.'}));return result}
 const w=await who(env,s)
 for(const f of p.files) {
  try {
   const current=await context(env,w,f.item);demand(current,'download')
   insist(current.chain.some(node=>node.id===p.folder),'outside_repair_scope',403)
   const item=current.chain.at(-1)!,v=item.payload.versions.find(v=>v.id===item.payload.current);insist(v,'not_a_file')
   const exact=f.baseVersion===v.id && f.localChecksum===v.checksum && f.localSize===v.size
   const divergent=f.localChecksum!==v.checksum && f.baseVersion!==v.id
   const state=f.state==='conflicted'?'conflicted':divergent?'conflicted':exact&&f.state==='up-to-date'?'verified':f.state==='up-to-date'?'unverified':f.state
   const reason=state==='verified'?'The companion re-read the local file; its version, size and SHA-256 match the retained server original.':state==='conflicted'&&(!f.conflictItem||f.reason==='divergent_versions_kept')?'Local and remote work differ. Both are retained. A person must choose; resume will not overwrite either.':f.reason || 'The client has not verified matching bytes yet.'
   let conflictItem: string|undefined, picker: ConflictPicker|undefined
   if(f.conflictItem){
    try {
     const copy=await context(env,w,f.conflictItem);demand(copy,'view')
     if(copy.chain.some(node=>node.id===p.folder))conflictItem=f.conflictItem
     if(conflictItem && f.state==='conflicted' && allowed(ctx,'contribute') && allowed(ctx,'download') && allowed(current,'contribute')){
      const conflict=await preservedConflict(env,p.owner,p.device,f.item,conflictItem,p.folder,current,copy)
      if(conflict){
       const choice=conflict.row.payload.choice
       const applicable=choice?.appliedVersion || choice?.remoteVersion===v.id && matches(f.localChecksum,f.localSize,choice.local??conflict.offline)
       const waiting=choice?.folder===p.folder && applicable ? choice.side : undefined
       if(waiting || (!choice?.appliedVersion && f.localChecksum)){
        picker={remoteVersion:v.id,offlineChecksum:conflict.offline.checksum,localEdited:!matches(f.localChecksum,f.localSize,conflict.offline),canKeepOffline:mayPromoteOffline(current),waiting}
       }
      }
     }
    }catch(e){if(!(e instanceof ChestError)||![403,404,409].includes(e.status))throw e}
   }
   result.files.push({item:f.item,path:f.path,state,reason:picker && f.reason==='divergent_versions_kept'?'The offline edit differs from the server version.':reason,localChecksum:f.localChecksum,remoteChecksum:v.checksum,...conflictItem?{conflictItem}:{},...picker?{picker}:{}})
  }catch(e){if(!(e instanceof ChestError)||![403,404].includes(e.status))throw e;result.files.push({item:'',path:'Local file retained',state:'denied',reason:'Current access or folder scope refuses this file. Local work is retained.'})}
 }
 const fresh=Date.now()-Date.parse(p.at)<5*60_000
 result.state=!fresh?'stale':result.files.length && result.files.every(f=>f.state==='verified')?'verified':'waiting'
 const grant=await maybe<Grant>(env,'sync-grant',grantKey(p.device,p.folder))
 result.resumeAuthorized=!!grant && !grant.payload.consumed && grant.payload.report===row.revision && grant.payload.expiresAt>Date.now()
 if(result.resumeAuthorized)result.canResume=false
 return result
}
export async function repairs(env: Bindings,s: Session) {
 const reports=(await list<Report>(env,'sync-report')).filter(r=>r.payload.owner===s.operator.email)
 const output: Diagnosis[]=[]
 for(const r of reports){try{output.push(await diagnose(env,s,r))}catch(e){if(!(e instanceof ChestError)||e.code!=='device_unavailable')throw e}}
 return output
}
export async function authorizeResume(env: Bindings,s: Session,input: any) {
 insist(typeof input.device==='string'&&typeof input.folder==='string'&&typeof input.revision==='string','invalid_sync_repair')
 const d=await device(env,s,input.device),ctx=await folder(env,s,input.folder,'contribute');demand(ctx,'download')
 const report=await get<Report>(env,'sync-report',reportKey(input.device,input.folder));insist(report.revision===input.revision && report.payload.paused,'sync_report_changed',409)
 const key=grantKey(input.device,input.folder),previous=await maybe<Grant>(env,'sync-grant',key),payload: Grant={owner:s.operator.email,device:d.id,folder:input.folder,report:report.revision,expiresAt:Date.now()+24*3600_000,by:s.operator.email}
 await commit(env,s,[{row:previous?next(previous,payload):fresh('sync-grant',payload,key),...previous?{previous}:{}}],{fences:[d,report,...ctx.fences],audits:[{action:'sync.repair.authorize',object:d.id,detail:{folder:input.folder,setting:'resume',report:report.revision}}]})
 return {authorized:true,setting:'resume',status:'waiting_for_device'}
}

const matches = (checksum: unknown, size: unknown, version: ConflictBytes) => checksum===version.checksum && size===version.size
const byteIdentity = ({checksum,size}: ConflictBytes) => ({checksum,size})
function mayPromoteOffline(ctx: Ctx) {
 const item=ctx.chain.at(-1)!.payload
 return !(item.approved && effectiveGovernance(ctx,item))
}

// Only a copy minted by a conflicting sync upload can supply the offline version.
// The report and device inputs are observations and cannot establish provenance.
async function preservedConflict(env: Bindings,owner: string,deviceId: string,item: string,copyId: string,folderId: string,current: Ctx,copy: Ctx) {
 const row=await maybe<SyncConflict>(env,'sync-conflict',conflictKey(copyId))
 if(!row || row.payload.owner!==owner || row.payload.device!==deviceId || row.payload.item!==item)return null
 demand(copy,'download')
 insist(current.space.id===copy.space.id && current.chain.some(node=>node.id===folderId) && copy.chain.some(node=>node.id===folderId),'outside_repair_scope',403)
 const offline=copy.chain.at(-1)!.payload.versions.find(v=>v.id===row.payload.offlineVersion)
 insist(offline,'conflict_version_unavailable',409)
 return {row,offline}
}

async function conflictScope(env: Bindings,s: Session,w: Who,deviceId: string,folderId: string,itemId: string,copyId: string) {
 const d=await device(env,s,deviceId),root=await folder(env,s,folderId,'contribute');demand(root,'download')
 const current=await context(env,w,itemId);demand(current,'contribute');demand(current,'download')
 const copy=await context(env,w,copyId),conflict=await preservedConflict(env,s.operator.email,d.id,itemId,copyId,folderId,current,copy)
 insist(conflict,'sync_conflict_unavailable',409)
 const item=current.chain.at(-1)!,remote=item.payload.versions.find(v=>v.id===item.payload.current)
 insist(remote,'not_a_file')
 const fences=[...new Map([d,...root.fences,...current.fences,...copy.fences].map(row=>[row.id+':'+row.revision,row])).values()]
 return {...conflict,current,copy:copy.chain.at(-1)!,item,remote,fences}
}

export async function authorizeConflict(env: Bindings,s: Session,input: any) {
 insist(input && typeof input==='object','invalid_sync_repair')
 const {device:deviceId,folder:folderId,item,revision,remoteVersion,side}=input
 insist(!((s as any).device) && (side==='offline' || side==='server') && [deviceId,folderId,item,revision,remoteVersion].every(v=>typeof v==='string' && v.length>0 && v.length<=200),'invalid_sync_repair')
 await device(env,s,deviceId)
 const report=await get<Report>(env,'sync-report',reportKey(deviceId,folderId))
 insist(report.revision===revision,'sync_report_changed',409)
 const file=report.payload.files.find(f=>f.item===item)
 insist(file?.conflictItem && file.state==='conflicted' && file.localChecksum,'sync_conflict_unavailable',409)
 const {row,offline,current,remote,fences}=await conflictScope(env,s,await who(env,s),deviceId,folderId,item,file.conflictItem)
 insist(remote.id===remoteVersion,'sync_conflict_changed',409)
 insist(side==='server' || mayPromoteOffline(current),'conflict_requires_review',409)
 const previous=row.payload.choice
 insist(!previous?.appliedVersion && !(previous?.remoteVersion===remote.id && matches(file.localChecksum,file.localSize,previous.local??offline)),'sync_choice_already_saved',409)
 const choice={side,folder:folderId,remoteVersion:remote.id,local:{checksum:file.localChecksum,size:file.localSize}}
 await commit(env,s,[{row:next(row,{...row.payload,choice}),previous:row}],{
  fences:[report,...fences],audits:[{action:'sync.conflict.choose',object:item,detail:{device:deviceId,copy:file.conflictItem,side,remoteVersion:remote.id,offlineVersion:offline.id}}],
 })
 return {authorized:true,status:'waiting_for_device'}
}

export async function applyConflict(env: Bindings,s: Session,input: any) {
 const deviceId=(s as any).device as string
 insist(deviceId,'device_required',403)
 insist(input && typeof input==='object','invalid_sync_repair')
 const {folder:folderId,item:itemId,copy:copyId,localChecksum,localSize}=input
 insist([folderId,itemId,copyId].every(v=>typeof v==='string' && v.length>0 && v.length<=200),'invalid_sync_repair')
 insist((localChecksum===null || typeof localChecksum==='string' && HASH.test(localChecksum)) && Number.isSafeInteger(localSize) && localSize>=0,'invalid_sync_repair')
 const saved=await maybe<SyncConflict>(env,'sync-conflict',conflictKey(copyId))
 if(!saved || saved.payload.owner!==s.operator.email || saved.payload.device!==deviceId || saved.payload.item!==itemId || saved.payload.choice?.folder!==folderId)return {resolution:null}
 const {row,offline,current,copy,item,remote,fences}=await conflictScope(env,s,await who(env,s),deviceId,folderId,itemId,copyId)
 const report=await get<Report>(env,'sync-report',reportKey(deviceId,folderId))
 insist(!report.payload.paused,'queue_paused',409)
 insist(report.payload.files.some(f=>f.item===itemId && f.conflictItem===copyId && f.state==='conflicted'),'sync_conflict_unavailable',409)
 const choice=row.payload.choice
 insist(choice && choice.folder===folderId,'sync_conflict_changed',409)
 const local=byteIdentity(choice.local??offline)
 const applied=choice.appliedVersion && item.payload.versions.find(v=>v.id===choice.appliedVersion)
 if(choice.appliedVersion)insist(applied,'conflict_version_unavailable',409)
 else {
  insist(remote.id===choice.remoteVersion,'sync_conflict_changed',409)
  insist(matches(localChecksum,localSize,local),'local_conflict_changed',409)
 }
 let chosen=applied||remote
 await guardDownload(env,s,item)
 await guardDownload(env,s,copy)
 await assertContent(env,offline.checksum)
 await assertContent(env,chosen.checksum)
 const original=await env.BLOBS.head(`sha256/${offline.checksum}`)
 const server=await env.BLOBS.head(`sha256/${chosen.checksum}`)
 insist(original?.size===offline.size && server?.size===chosen.size,'blob_missing',503)

 if(!applied){
  const ops: Op[]=[]
  const beforePublication=current.fences.length
  if(choice.side==='offline'){
   insist(mayPromoteOffline(current),'conflict_requires_review',409)
   await protect(env,s,{item,space:item.payload.space,parent:item.payload.parent,name:item.payload.name},null,offline)
   chosen={...offline,id:id(),at:now(),actor:s.operator.email,filename:remote.filename,arrival:'sync client',name:'Offline conflict choice',device:deviceId}
   const payload=await versionPublication(env,current,item.payload,chosen)
   insist(payload.current===chosen.id,'conflict_requires_review',409)
   ops.push({row:next(item,payload),previous:item})
  }
  ops.push({row:next(row,{...row.payload,choice:{...choice,appliedVersion:chosen.id}}),previous:row})
  await commit(env,s,ops,{
   fences:[report,...fences,...current.fences.slice(beforePublication)],changes:choice.side==='offline'?[{item:item.id,space:item.payload.space,kind:'version'}]:[],
   audits:[{action:'sync.conflict.apply',object:item.id,detail:{device:deviceId,copy:copyId,side:choice.side,version:chosen.id,remoteVersion:remote.id,offlineVersion:offline.id}}],
  })
 }
 return {resolution:{id:chosen.id,...byteIdentity(chosen)},local}
}
