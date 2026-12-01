import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { assertDomainSession } from '../organisation/domains'
import { sessionSecurity } from '../security/session'
import { insist, type Row } from '../model'
import { sessionPredicate, snapshot } from '../store'
import { maybe } from '../files/repo'
import { context, demand, who } from '../files/access'
import { guestIdentityForSession, type GuestSession } from '../files/guest-links'
import { guestAuthorityForIdentity, guestLiveOffice } from '../files/guest-mutations'
import { resolveLinkRecord } from '../files/public-links'
import type { PublicLink } from '../files/model'

export type EditorSession = {
 item: string; email: string; tokenHash: string; expires: number
 staff?: { session: string; kind: Session['kind'] }
 guest?: { link: string; session: string; admission?: string }
}

// WOPI calls and roster reads apply the same live authority to the admitted editor session.
export async function editorAccess(env: Bindings, row: Row<EditorSession>, item: string, { touch = true } = {}) {
 insist(row.payload.item === item && row.payload.expires > Date.now(), 'editor_session_expired', 401)
 let s:Session
 if(row.payload.guest){
  const link=await maybe<PublicLink>(env,'public-link',row.payload.guest.link);insist(link,'guest_grant_revoked',403);const r=await resolveLinkRecord(env,link);insist(!('refused' in r),'guest_grant_revoked',403)
  insist(guestLiveOffice(r.link.payload),'guest_live_office_unavailable',403)
  const guest=await maybe<GuestSession>(env,'guest-session',row.payload.guest.session),identity=await guestIdentityForSession(env,r,guest??undefined);insist(identity && identity.email === row.payload.email,'guest_pin_required',403)
  const admission=row.payload.guest.admission?await maybe(env,'member-link-session',row.payload.guest.admission):null
  s=(await guestAuthorityForIdentity(env,r,identity,admission)).s
 }else{
  const auth=await env.DB.prepare("SELECT a.id AS session,a.operator_id,a.created_at,a.expires_at,a.kind,o.id,o.email,o.display_name,o.role,o.version,o.status FROM oa_sessions a JOIN oa_operators o ON o.id=a.operator_id WHERE a.id=? AND a.revoked_at IS NULL AND a.expires_at>? AND o.status='active' AND o.version=a.operator_version").bind(row.payload.staff!.session,Date.now()).first<any>();insist(auth&&auth.email===row.payload.email,'editor_identity_revoked',401)
  s={id:auth.session,operatorId:auth.id,kind:auth.kind,createdAt:auth.created_at,expiresAt:auth.expires_at,operator:{id:auth.id,email:auth.email,displayName:auth.display_name,role:auth.role,status:auth.status,version:auth.version}} as Session
  await assertDomainSession(env,s)
  const security = await sessionSecurity(env, s, touch)
  insist(security.allowed, security.reason, 403)
 }
 const current=sessionPredicate(s),saved=snapshot(row);(s as any).predicate={sql:`(${current.sql}) AND (${saved.sql}) AND (julianday('now')-2440587.5)*86400000<?`,params:[...current.params,...saved.params,row.payload.expires]}
 const w=await who(env,s),ctx=await context(env,w,item);demand(ctx,'view');demand(ctx,'download')
 return {s,w,ctx,row}
}
