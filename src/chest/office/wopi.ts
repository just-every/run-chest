import { providerFetch } from '../administration/provider-usage'
import { admitEditor, requireEditorEnabled } from '../administration/editor-capacity'
import { DOMParser } from '@xmldom/xmldom'
import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { assertDomainSession } from '../organisation/domains'
import { requireMfa } from '../security/session'
import { ChestError, insist } from '../model'
import { get, sessionPredicate, snapshot } from '../store'
import { commit, fresh, maybe, next, where } from '../files/repo'
import { allowed, context, demand, who } from '../files/access'
import { admit, bytes } from '../files/items'
import { wordCommentPublication } from '../files/comments'
import { versionPublication } from '../files/governance'
import { protect } from '../upload-protection/guard'
import { assertContent } from '../content-security/scan'
import { preserveWopiParts, validateWopiReview } from './wopi-review'
import { trackedSource } from './wopi-source'
import { chestLinks } from './chest-links'
import { guestIdentityForSession, type GuestSession } from '../files/guest-links'
import { guestAuthorityForIdentity } from '../files/guest-mutations'
import { resolveLinkRecord } from '../files/public-links'
import { randomToken, tokenHash, tokenShape } from '../files/capability'
import type { PublicLink } from '../files/model'
import { digest, SMALL } from '../blobs'
import { esc } from '../ui-shared'
import { publicPage } from '../files/ui-public'
import { policy } from '../ui-shell'
import { hasProblemWords, problemWords } from '../ui-problems'
import { authenticated, failure } from '../api'
import { bundledCollabora, collaboraAvailable, collaboraOrigin } from './collabora-service'
import { guestUsesWorkingVersions } from '../files/link-snapshots'
import { extensionOf } from './create-model'
type Editor={item:string;email:string;tokenHash:string;expires:number;staff?:{session:string;kind:Session['kind']};guest?:{link:string;session:string;admission?:string}}
type Lock={item:string;lock:string;version:string;expires:number}
const lockKey=(item:string)=>`wopi-lock:${item}`
function demandEditorAccess(ctx: Awaited<ReturnType<typeof context>>) {
 demand(ctx,'view')
 demand(ctx,'download')
 insist(!ctx.memberLinks?.length,'editor_requires_direct_access',403)
}
async function engine(env:Bindings,extension:string){
 const origin=collaboraOrigin(env)
 let response: Response
 try { response=await providerFetch(env,'Collabora Online','editor','chest:editor',new Request(new URL('/hosting/discovery',origin),{redirect:'manual',signal:AbortSignal.timeout(5000)})) }
 catch { throw new ChestError('collabora_unavailable',503) }
 insist(response.ok,'collabora_unavailable',503);const xml=await response.text();insist(xml.length<=1000000,'invalid_collabora_discovery',503)
 const doc=new DOMParser().parseFromString(xml,'application/xml'),actions=Array.from(doc.getElementsByTagName('action')),action=actions.find(a=>a.getAttribute('ext')===extension&&a.getAttribute('name')==='edit')
 insist(action,'collabora_format_unavailable',415);const target=new URL(action.getAttribute('urlsrc')!.replace(/<[^>]*>/g,''));insist(target.origin===origin.origin,'collabora_origin_mismatch',503);return target
}
function chestLinkPicker(item:string){
 return `<div data-chest-links data-endpoint="/wopi/files/${esc(item)}/chest-link" hidden>
  <div class="office-heading"><button type="button" class="btn btn-outline" data-chest-link-open aria-keyshortcuts="Alt+Shift+K" disabled>Insert Chest link</button></div>
  <dialog class="chest-link-dialog" aria-labelledby="chest-link-title">
   <h2 id="chest-link-title">Insert Chest link</h2>
   <form data-chest-link-search>
    <label for="chest-link-query">Search Chest files</label>
    <input id="chest-link-query" type="search" maxlength="200" required autofocus>
    <button class="btn btn-outline">Search</button>
   </form>
   <p role="status" data-chest-link-status></p>
   <ul class="chest-link-list" data-chest-link-results></ul>
   <section data-chest-link-selection hidden></section>
   <button type="button" class="btn btn-outline" data-chest-link-close>Cancel</button>
  </dialog>
 </div>`
}
export async function openCollabora(env:Bindings,s:Session,item:string,autoStart=false){
 const w=await who(env,s),ctx=await context(env,w,item);demandEditorAccess(ctx);const row=ctx.chain.at(-1)!,current=row.payload.versions.at(-1)
 const extension=current&&extensionOf(current.filename)
 insist(current&&extension,'collabora_format_unavailable',415)
 await requireEditorEnabled(env)
 const target=await engine(env,extension),token=randomToken('chest_editor_'),guest=(s as any).guestWho as typeof w|undefined
 const payload:Editor={item,email:s.operator.email,tokenHash:await tokenHash(token),expires:Math.min(s.expiresAt,Date.now()+30*60000),...(guest?{guest:{admission:(s as any).guestAdmission,link:guest.guest!.fences.find(r=>r.kind==='public-link')!.id,session:guest.guest!.fences.find(r=>r.kind==='guest-session')!.id}}:{staff:{session:s.id,kind:s.kind}})}
 const session=fresh('editor-session',payload)
 await admitEditor(env,s,item,session,ctx.fences,current.id)
 target.searchParams.set('WOPISrc',`${env.AUTH_ORIGIN}/wopi/files/${item}`)
 const back=autoStart&&!guest?`<p><a href="/app/items/${esc(item)}">Back to file</a></p>`:''
 return publicPage('Open in Collabora Online',`<section data-collabora${autoStart?' data-auto-start':''} data-origin="${esc(target.origin)}" data-restore="${esc(row.payload.versions.findLast(v=>v.arrival==='restore')?.id??'')}" data-state="/wopi/files/${esc(item)}/state"><p>${esc(row.payload.name)} · ${esc(s.operator.email)}</p>${back}<p role="status" aria-live="polite" data-collabora-status>Open the editor to begin. Restores are checked while this page is open.</p><form method="post" target="chest-collabora" action="${esc(target.href)}"><input type="hidden" name="access_token" value="${esc(token)}"><input type="hidden" name="access_token_ttl" value="${payload.expires}"><button class="action">Continue to Collabora</button></form>${!guest&&allowed(ctx,'contribute')&&extension==='docx'?chestLinkPicker(item):''}<iframe class="office-frame" name="chest-collabora" title="Collabora Online editor" hidden></iframe>${allowed(ctx,'contribute')&&extension==='docx'?'<details><summary>Review suggestions</summary><button type="button" class="action" data-review-decision="accept" disabled>Accept suggestion</button> <button type="button" class="action" data-review-decision="reject" disabled>Reject suggestion</button></details>':''}</section><script src="/chest-collabora.js" defer></script>`,200,{'content-security-policy':policy.replace("form-action 'self'",`form-action 'self' ${target.origin}`).replace("frame-src 'self'",`frame-src 'self' ${target.origin}`),'referrer-policy':'no-referrer'})
}
async function editorAuthority(env:Bindings,request:Request,item:string){
 const url=new URL(request.url),token=url.searchParams.get('access_token')??request.headers.get('authorization')?.replace(/^Bearer /,'')??''
 insist(tokenShape('chest_editor_').test(token),'editor_token_required',401)
 const [row]=await where<Editor>(env,'editor-session','$.tokenHash',await tokenHash(token));insist(row&&row.payload.item===item&&row.payload.expires>Date.now(),'editor_session_expired',401)
 let s:Session
 if(row.payload.guest){
  const link=await maybe<PublicLink>(env,'public-link',row.payload.guest.link);insist(link&&guestUsesWorkingVersions(link.payload),'guest_grant_revoked',403);const r=await resolveLinkRecord(env,link);insist(!('refused' in r),'guest_grant_revoked',403)
  const guest=await maybe<GuestSession>(env,'guest-session',row.payload.guest.session),identity=await guestIdentityForSession(env,r,guest??undefined);insist(identity,'guest_pin_required',403)
  const admission=row.payload.guest.admission?await maybe(env,'member-link-session',row.payload.guest.admission):null
  s=(await guestAuthorityForIdentity(env,r,identity,admission)).s
 }else{
  const auth=await env.DB.prepare("SELECT a.id AS session,a.operator_id,a.created_at,a.expires_at,a.kind,o.id,o.email,o.display_name,o.role,o.version,o.status FROM oa_sessions a JOIN oa_operators o ON o.id=a.operator_id WHERE a.id=? AND a.revoked_at IS NULL AND a.expires_at>? AND o.status='active' AND o.version=a.operator_version").bind(row.payload.staff!.session,Date.now()).first<any>();insist(auth&&auth.email===row.payload.email,'editor_identity_revoked',401)
  s={id:auth.session,operatorId:auth.id,kind:auth.kind,createdAt:auth.created_at,expiresAt:auth.expires_at,operator:{id:auth.id,email:auth.email,displayName:auth.display_name,role:auth.role,status:auth.status,version:auth.version}} as Session
  await assertDomainSession(env,s);await requireMfa(env,s)
 }
 const current=sessionPredicate(s),saved=snapshot(row);(s as any).predicate={sql:`(${current.sql}) AND (${saved.sql}) AND (julianday('now')-2440587.5)*86400000<?`,params:[...current.params,...saved.params,row.payload.expires]}
 const w=await who(env,s),ctx=await context(env,w,item);demandEditorAccess(ctx)
 return {s,w,ctx,row}
}
const conflict=(lock:string)=>new Response(null,{status:409,headers:{'X-WOPI-Lock':lock,'X-WOPI-LockFailureReason':'The current lock or file version changed','cache-control':'no-store'}})
export async function wopiResponse(request:Request,env:Bindings):Promise<Response|null>{
 const url=new URL(request.url),parts=url.pathname.split('/').filter(Boolean);if(parts[0]!=='wopi'||parts[1]!=='files'||!parts[2]||parts.length>4)return null
 const item=parts[2]
 try{
  if(parts[3]==='chest-link'){
   insist(request.method==='POST','method_not_allowed',405)
   const browser=await authenticated(env,request)
   insist(!url.searchParams.has('access_token'),'editor_token_required',401)
   const a=await editorAuthority(env,request,item)
   insist(a.row.payload.staff?.session===browser.id,'editor_identity_mismatch',403)
   insist(/\.docx$/i.test(a.ctx.chain.at(-1)!.payload.versions.at(-1)?.filename??''),'collabora_format_unavailable',415)
   insist(request.headers.get('content-type')?.includes('application/json'),'json_required')
   let input:unknown
   try{input=await request.json()}catch{throw new ChestError('invalid_json')}
   insist(input&&typeof input==='object'&&!Array.isArray(input),'invalid_input')
   return Response.json(await chestLinks(env,a.s,a.w,a.ctx,input),{headers:{'cache-control':'no-store'}})
  }
  const a=await editorAuthority(env,request,item),file=a.ctx.chain.at(-1)!,current=file.payload.versions.at(-1);insist(current,'version_not_found',404)
  if(request.method==='POST'&&parts[3]==='state'&&request.headers.get('content-type')?.includes('application/json')){
   const input=await request.json() as any;insist(input.event==='provider-refused'&&typeof input.kind==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(input.kind),'invalid_editor_outcome')
   const key='editor-outcome:'+a.row.id+':'+input.kind,prior=await maybe(env,'editor-outcome',key)
   if(!prior)await commit(env,a.s,[{row:fresh('editor-outcome',{session:a.row.id,kind:input.kind},key)}],{fences:[...a.ctx.fences,a.row],audits:[{action:'office.provider.refused',object:item,detail:{session:a.row.id,source:'Browser-reported provider outcome',code:input.kind==='limitreached'?'editor_capacity_reached':input.kind,limit:'provider',currentUse:null,maximum:null}}]})
   return Response.json({recorded:true},{headers:{'cache-control':'no-store'}})
  }
  if(request.method==='POST'&&parts[3]==='state'){await commit(env,a.s,[{row:a.row,previous:a.row,remove:true}],{fences:a.ctx.fences,audits:[{action:'office.collabora.close',object:item,detail:{session:a.row.id}}]});return Response.json({closed:true},{headers:{'cache-control':'no-store'}})}
  if(request.method==='GET'&&parts[3]==='state')return Response.json({version:current.id,restore:file.payload.versions.findLast(v=>v.arrival==='restore')?.id??'',...(bundledCollabora(env)?{editorAvailable:await collaboraAvailable(env)}:{})},{headers:{'cache-control':'no-store'}})
  const lock=await maybe<Lock>(env,'wopi-lock',lockKey(item)),active=lock&&lock.payload.expires>Date.now()?lock:null,provided=request.headers.get('X-WOPI-Lock')??'',override=request.headers.get('X-WOPI-Override')??''
  const writeRight=/\.(odt|ods|odp)$/i.test(current.filename)?'contribute':'comment'
  const readonly=!allowed(a.ctx,writeRight),commenter=!readonly&&!allowed(a.ctx,'contribute'),document=/\.docx$/i.test(current.filename)
  let editorSize=current.size
  if(request.method==='GET'&&!parts[3]&&commenter&&document){
   await assertContent(env,current.checksum)
   const original=await env.BLOBS.get(`sha256/${current.checksum}`);insist(original,'blob_missing',503)
   const source=new Uint8Array(await original.arrayBuffer());insist(source.length===current.size&&await digest(source)===current.checksum,'blob_integrity',503)
   editorSize=trackedSource(source).length
  }
  if(request.method==='GET'&&!parts[3])return Response.json({PostMessageOrigin:new URL(env.AUTH_ORIGIN).origin,BaseFileName:file.payload.name,OwnerId:file.payload.createdBy,Size:editorSize,UserId:await digest(new TextEncoder().encode(a.s.operator.email)),UserFriendlyName:a.s.operator.displayName||a.s.operator.email,Version:current.id,UserCanWrite:!readonly,ReadOnly:readonly,UserCanOnlyComment:commenter&&!document,...(commenter&&document?{DisableChangeTrackingRecord:false,HideChangeTrackingControls:true}:{}),EnableRemoteLinkPicker:document&&!!a.row.payload.staff&&allowed(a.ctx,'contribute'),IsAnonymousUser:false,SupportsLocks:!readonly,SupportsGetLock:true,SupportsUpdate:!readonly,SupportsRename:false,UserCanRename:false,UserCanNotWriteRelative:true,DisableExport:false,DisablePrint:false,LastModifiedTime:current.at},{headers:{'cache-control':'no-store'}})
  if(request.method==='GET'&&parts[3]==='contents'){
   const response=await bytes(env,a.s,a.w,item,current.id,true,null,'office.download')
   if(!commenter||!document)return response
   const content=trackedSource(new Uint8Array(await response.arrayBuffer())),headers=new Headers(response.headers);headers.set('content-length',String(content.length));return new Response(content as BodyInit,{headers})
  }
  if(request.method==='POST'&&!parts[3]){
   if(override==='GET_LOCK')return new Response(null,{status:200,headers:{'X-WOPI-Lock':active?.payload.lock??'','cache-control':'no-store'}})
   demand(a.ctx,writeRight)
   insist(['LOCK','REFRESH_LOCK','UNLOCK'].includes(override),'wopi_operation_unsupported',501);insist(provided.length>0&&provided.length<=1024,'invalid_wopi_lock')
   if(active&&active.payload.lock!==provided&&!(override==='LOCK'&&request.headers.get('X-WOPI-OldLock')===active.payload.lock))return conflict(active.payload.lock)
   if(!active&&override!=='LOCK')return conflict('')
   // Refreshing a lock must not adopt an externally restored version on behalf of an editor still holding old bytes.
   if(active&&override!=='UNLOCK'&&active.payload.version!==current.id)return conflict(active.payload.lock)
   const updated=lock?next(lock,{item,lock:provided,version:current.id,expires:Date.now()+30*60000}):fresh<Lock>('wopi-lock',{item,lock:provided,version:current.id,expires:Date.now()+30*60000},lockKey(item))
   await commit(env,a.s,[{row:override==='UNLOCK'?lock!:updated,previous:lock??undefined,...(override==='UNLOCK'?{remove:true}:{})}],{fences:a.ctx.fences});return new Response(null,{status:200})
  }
  if(request.method==='POST'&&parts[3]==='contents'){
   demand(a.ctx,writeRight)
   if(!active||active.payload.lock!==provided||active.payload.version!==current.id)return conflict(active?.payload.lock??'')
   insist(Number(request.headers.get('content-length')??0)<=SMALL,'office_file_too_large',413)
   let content:Uint8Array=new Uint8Array(await request.arrayBuffer());insist(content.length>0&&content.length<=SMALL,'office_file_too_large',413)
   if(await digest(content)===current.checksum){await commit(env,a.s,[],{fences:[...a.ctx.fences,active]});return new Response(null,{status:200,headers:{'X-WOPI-ItemVersion':current.id}})}
   await assertContent(env,current.checksum)
   const original=await env.BLOBS.get(`sha256/${current.checksum}`);insist(original,'blob_missing',503)
   const source=new Uint8Array(await original.arrayBuffer());insist(source.length===current.size&&await digest(source)===current.checksum,'blob_integrity',503)
   if(commenter)content=await preserveWopiParts(env,source,content,current)
   let review
   try{review=await validateWopiReview(env,source,content,current,{email:a.s.operator.email,name:a.s.operator.displayName||a.s.operator.email},commenter)}catch(error){
    if(error instanceof ChestError&&['author_mismatch','suggest_only'].includes(error.code))await commit(env,a.s,[],{fences:a.ctx.fences,audits:[{action:'office.collabora.refused',object:item,detail:{reason:error.code,source:current.id,...((error as any).reviewReason?{reviewReason:(error as any).reviewReason,...((error as any).reviewParts?{reviewParts:(error as any).reviewParts}:{})}:{})}}]})
    throw error
   }
   await protect(env,a.s,{item:file,space:file.payload.space,parent:file.payload.parent,name:current.filename},content)
   const {suggestion,comments}=review
   const version=await admit(env,content,current.filename,a.s.operator.email,'browser edit',{},suggestion?{suggestion}:{}),result=next(file,await versionPublication(env,a.ctx,file.payload,version))
   // The file and lock snapshots also fence the comment delta against concurrent saves.
   const threads=wordCommentPublication(item,version,comments)
   await commit(env,a.s,[{row:result,previous:file},{row:next(active,{...active.payload,version:version.id,expires:Date.now()+30*60000}),previous:active},...threads.ops],{
    fences:[...a.ctx.fences,a.row],changes:[{item,space:a.ctx.space.id,kind:'version'}],
    audits:[{action:suggestion?.decision?'suggestion.decide':suggestion?'suggestion.add':'version.upload',object:item,detail:{version:version.id,arrival:'browser edit',...suggestion}},...threads.audits],
   })
   return new Response(null,{status:200,headers:{'X-WOPI-ItemVersion':result.payload.versions.at(-1)!.id}})
  }
  insist(false,'method_not_allowed',405)
 }catch(e){
  if(String(e).includes('CHECK constraint failed'))return conflict('')
  if(parts[3]==='chest-link'&&e instanceof ChestError&&hasProblemWords(e.code))return Response.json({error:e.code,message:problemWords(e.code)},{status:e.status,headers:{'cache-control':'no-store'}})
  return failure(e)
 }
}
