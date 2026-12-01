import type { Bindings } from '../../auth.server'
import { ChestError, insist } from '../model'
import { chestAgentDoor } from '../agent-door/index.ts'
import { localAgentId } from '../agent-door/identity.ts'
import { fromBase64 } from '../blobs'
import { action, resource, type Authorized } from './auth'
import { listItems, brief, versions, paginate, pageArgs } from './reads'
import { filters } from '../files/search-filters'
import { get } from '../store'
import { requestsOn, describeRequest } from '../files/file-requests'
import type { FileRequest } from '../files/model'
import { activityReport, activityReportCsv } from './reports'
// OAuth APIs retain their native credential purpose and read formats. Mutations
// enter the same policy, approval, audit and native service path as MCP.
export async function resourceCall(env:Bindings,auth:Authorized,method:string,path:string,input:any,url:URL,key:string){
 const [head,id,sub,version,verb]=path.split('/').filter(Boolean)
 if(method==='GET'&&head==='administration'&&id==='audit'&&(!sub||sub==='export'))return sub==='export'?activityReportCsv(env,auth,url.searchParams):activityReport(env,auth,url.searchParams)
 const invoke=async(tool:string,args:Record<string,unknown>)=>{
  const answer=await chestAgentDoor(env).invoke(`chest.${tool}`,args,{person:{id:auth.session.operator.id},agent:{id:localAgentId(auth),name:auth.client.payload.name,specialist:'records clerk'},scopes:auth.grant.payload.actions,clientId:auth.tokenId})
  if(answer.outcome==='refused')throw new ChestError(answer.code??'agent_refused',typeof answer.fields?.native_status==='number'?answer.fields.native_status:answer.code==='resource_unavailable'?403:answer.code?.includes('conflict')?409:answer.code?.includes('budget')?429:403)
  if(answer.outcome==='pending')throw new ChestError('approval_required',403)
  return answer
 }
 // SDK read formats remain stable, after the same classified, audited native
 // read tool has received the current company policy decision.
 if(method==='GET'){
  if(head==='items'&&!id)await invoke('items.list',{limit:Math.min(Number(url.searchParams.get('limit')||100),100)})
  if(head==='search'){
   const f=filters(url.searchParams),{limit}=pageArgs(url),cursor=url.searchParams.get('cursor')
   const args={
    q:url.searchParams.get('q')??'',type:f.type.join(','),owner:f.owner.join(','),creator:f.creator.join(','),sharedBy:f.sharedBy.join(','),
    modified:f.modified,modifiedFrom:f.customFrom,modifiedTo:f.customTo,location:f.location,versions:f.versions,timeZone:f.timeZone,limit,
    ...(cursor!==null?{cursor}:{}),
   }
   return (await invoke('search',args)).result
  }
  // Metadata and version reads conceal inaccessible items (404) before the native door answers.
  if(head==='items'&&id&&!sub){await resource(env,auth,id,'read');await invoke('items.get',{id})}
  if(head==='items'&&sub==='shares')await invoke('access.list',{id})
  if(head==='items'&&sub==='requests')await invoke('requests.list',{id})
  if(head==='items'&&sub==='versions'){await resource(env,auth,id,'read');await invoke('versions.list',{id})}
  if(head==='requests'&&id){const row=await get<FileRequest>(env,'file-request',id);await resource(env,auth,row.payload.folder,'request');await invoke('requests.list',{id:row.payload.folder})}
 }

 if(method==='GET'&&head==='items'&&!id)return listItems(env,auth,url)
 if(method==='GET'&&head==='requests'&&id){const row=await get<FileRequest>(env,'file-request',id);await resource(env,auth,row.payload.folder,'request');return describeRequest(row)}
 if(method==='GET'&&head==='items'&&id&&!sub){const c=await resource(env,auth,id,'read');return {...brief(c.chain.at(-1)!),canDownload:(await import('../files/access')).allowed(c,'download')}}
 if(method==='GET'&&head==='items'&&sub==='shares'){const c=await resource(env,auth,id,'share');(await import('../files/access')).demand(c,'share');return paginate(c.chain.at(-1)!.payload.grants,url,g=>g.principal)}
 if(method==='GET'&&head==='items'&&sub==='requests'){const c=await resource(env,auth,id,'request');(await import('../files/access')).demand(c,'share');return paginate((await requestsOn(env,id)).map(({submissions,...r})=>r),url,r=>r.id)}
 if(method==='GET'&&head==='items'&&sub==='versions'){const c=await resource(env,auth,id,'read');return versions(c.chain.at(-1)!,url)}
 let tool:string|undefined,args:Record<string,unknown>={...input,...(id?{id}:{}),...(method==='POST'?{idempotency_key:key}:{})}
 if(head==='items'&&!id&&method==='POST')tool=input.type==='folder'?'folders.create':'files.upload'
 if(head==='new-files'&&method==='POST')tool='files.create'
 if(head==='items'&&id){
  if(method==='GET'&&sub==='bytes'&&version){tool='files.read';args={id,version,...(auth.request.headers.get('range')?{range:auth.request.headers.get('range')}: {})}}
  if(method==='POST'&&sub==='versions'){tool=verb==='restore'?'versions.restore':verb==='name'?'versions.name':'versions.upload';args={...args,...(version?{version}: {})}}
  if(method==='POST'&&sub==='rename')tool='items.update'
  if(method==='POST'&&sub==='shares')tool='share'
  if(method==='POST'&&sub==='unshare')tool='access.narrow'
  if(method==='POST'&&sub==='make-private'){tool='access.narrow';args={id,makePrivate:true,idempotency_key:key}}
  if(method==='POST'&&sub==='links')tool='links.create'
  if(method==='POST'&&sub==='requests')tool='requests.create'
  if(method==='POST'&&sub==='pick'){tool='pick';args={id}}
 }
 insist(tool,'not_found',404)
 const answer=await chestAgentDoor(env).invoke(`chest.${tool}`,args,{person:{id:auth.session.operator.id},agent:{id:localAgentId(auth),name:auth.client.payload.name,specialist:'records clerk'},scopes:auth.grant.payload.actions,clientId:auth.tokenId})
 if(answer.outcome==='refused')throw new ChestError(answer.code??'agent_refused',typeof answer.fields?.native_status==='number'?answer.fields.native_status:answer.code==='resource_unavailable'?403:answer.code?.includes('conflict')?409:answer.code?.includes('budget')?429:403)
 if(answer.outcome==='pending')return {state:'pending',approval:answer.approval,decision:answer.decision}
 const result=answer.result as any
 if(sub==='make-private')return {revoked:result.revoked,removed:result.removed,grantsKept:result.grantsKept}
 if(tool==='files.read')return new Response(fromBase64(result.base64),{status:result.status,headers:{'content-type':result.mediaType??'application/octet-stream',...(result.contentRange?{'content-range':result.contentRange}:{})}})
 // Keep the established OAuth item response fields while the shared door
 // retains the exact native version and attribution in its saved result.
 if (result && Array.isArray(result.versions) && 'current' in result) {
  const current = result.versions.find((v:any) => v.id === result.current)
  return {...result,size:current?.size??null,sha256:current?.checksum??null}
 }
 return result
}
