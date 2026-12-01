import { policy as contentPolicy } from '../content-security/policy'
import { guestExpiry, newGuestExpiry } from './guest-policy'
import { contentReadable } from '../content-security/scan'
import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { get } from '../store'
import { insist, now, type Row } from '../model'
import { commit, fresh, maybe, next, spaceItems, where } from './repo'
import { chain, context, demand, descend, isAdmin, start, stillSharing, type Ctx, type State, type Who } from './access'
import { hashPassword, randomToken, tokenHash, tokenShape } from './capability'
import type { Item, PublicLink } from './model'
import { normalizeLinkVersion, linkedVersion } from './link-versions'
import { effectiveLinkPolicy, creatorLinkPolicy, demandLinkPolicy } from './link-policy'
import { dayEnd } from './zone'
import { folderSnapshot, publicVersion } from './link-snapshots'
import { sharePolicy,publicPolicyReason } from './sharing-policy'
import { externalAudience } from './guest-links'
// Links for anyone (SHARE-001): a file or folder opens without an account, behind an optional password, until an
// optional expiry and for an optional number of downloads. Every request re-reads the link, the item's path and the
// custodian's current right to share it, so revoking, trashing, restricting or removing the sharer ends the link at
// once. Folder links never reach restricted or trashed descendants.
export const publicPrefix = 'chest_pub_'
const nobody: Who = { email: '', principals: [], groups: [], opened: [] }
export function linkDate(value: unknown, zone?: unknown) {
 if (value === undefined || value === null || value === '') return null
 insist(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 'invalid_expiry')
 const at = dayEnd(value, zone); insist(Number.isFinite(Date.parse(at)) && Date.parse(at) > Date.now(), 'invalid_expiry'); return at
}
export function limitOf(value: unknown) {
 if (value === undefined || value === null || value === '') return null
 const n = typeof value === 'string' ? Number(value) : value; insist(Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 100_000, 'invalid_download_limit'); return n as number
}
export async function createPublicLink(env: Bindings, s: Session, w: Who, key: string, input: any) {
 const ctx = await context(env, w, key), plan = await preparePublicLink(env, s, w, ctx, input)
 await commit(env, s, [{ row: plan.row }], { fences: plan.fences, changes: [{ item: key, space: ctx.space.id, kind: 'access' }], audits: [plan.audit] })
 return { link: describe(plan.row), url: plan.url }
}
// An import can publish the same policy-checked link in the batch that creates its file.
export async function preparePublicLink(env: Bindings, s: Session, w: Who, ctx: Ctx, input: any, sourceExpiry?: string | null) {
 const key = ctx.chain.at(-1)!.id
 demand(ctx, 'share'); insist(!ctx.state.noDownload || input.download === false, 'download_restricted', 403)
 insist(await contentReadable(env,ctx.chain.at(-1)!.payload.versions,w.email,true),'classification_external_sharing_refused',403)
 const audience=externalAudience(input),policy=await sharePolicy(env,w,ctx,audience.guests??(audience.domain?[audience.domain]:['Anyone with this link']),input,audience.audience)
 insist(input.download === undefined || typeof input.download === 'boolean','invalid_download')
 insist(input.role===undefined||['viewer','commenter','editor','contributor'].includes(input.role),'invalid_external_link_role')
 if(input.role==='editor'||input.role==='contributor'){insist(audience.audience==='guests','named_guests_required');insist(!input.versionMode||input.versionMode==='current','writable_links_require_current_versions');insist(input.role!=='contributor'||ctx.chain.at(-1)!.payload.type==='folder','contributor_requires_folder')}
 insist(input.noReshare!==false,'guest_resharing_not_available')
 const choice=normalizeLinkVersion(ctx.chain.at(-1)!.payload,input)
 const snapshot=ctx.chain.at(-1)!.payload.type==='folder' && choice.versionMode==='pinned'?await folderSnapshot(env,ctx.chain.at(-1)!):null
 const password = input.password === undefined || input.password === '' ? null : await hashPassword(input.password)
 const expiry=sourceExpiry===undefined?linkDate(input.expires,input.zone):sourceExpiry
 insist(!expiry || Date.parse(expiry)>Date.now(),'invalid_expiry')
 const expires=audience.audience==='guests'?await newGuestExpiry(env,expiry):expiry
 const secret = randomToken(publicPrefix), row = fresh<PublicLink>('public-link', { ...audience, ...choice, role:input.role ?? 'viewer', noReshare:true, ...(snapshot?{snapshot:snapshot.files}:{}), download: input.download ?? true, item: key, tokenHash: await tokenHash(secret), password, expires, limit: limitOf(input.limit), downloads: 0, createdBy: s.operator.email, at: now() })
 return { row, url: `${env.AUTH_ORIGIN}/l/${secret}`, fences: [...ctx.fences,...policy.fences,...(snapshot?.fences??[])], audit: { action: 'link.create', object: key, detail: { ...policy.audit, link: row.id, audience: audience.audience, role:row.payload.role, versionMode: choice.versionMode, version: choice.version, download: row.payload.download, password: !!password, expires: row.payload.expires, limit: row.payload.limit } } }
}
// The creator, anyone who may share the item now, or an admin revokes in one step; it only narrows access, so it works
// on a trashed item too.
export async function revokePublicLink(env: Bindings, s: Session, w: Who, id: string) {
 const link = await get<PublicLink>(env, 'public-link', id), item=await maybe<Item>(env,'item',link.payload.item)
 if (link.payload.createdBy !== s.operator.email && !isAdmin(s)) {const ctx=await context(env,w,link.payload.item);demand({ ...ctx, state: { ...ctx.state, trash: null } }, 'share')}
 if (link.payload.revokedAt) return { link: describe(link) }
 const row = next(link, { ...link.payload, revokedAt: now(), revokedBy: s.operator.email })
 await commit(env, s, [{ row, previous: link }], { changes: item?[{ item: link.payload.item, space: item.payload.space, kind: 'access' }]:[], audits: [{ action: 'link.revoke', object: link.payload.item, detail: { link: id, audience: 'public' } }] })
 return { link: describe(row) }
}
export type LinkState = 'active' | 'revoked' | 'expired' | 'limit reached'
export function linkState(l: PublicLink, at = Date.now()): LinkState { return l.revokedAt || l.custodyRevokedAt ? 'revoked' : l.expires && Date.parse(l.expires) <= at ? 'expired' : l.limit !== null && l.downloads >= l.limit ? 'limit reached' : 'active' }
const monthDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
// "Expires Nov 30 · 3 of 10 downloads", the way the item's link list and the Links view show every link.
export function linkSummary(l: PublicLink) {
 const state = linkState(l), parts = [state === 'revoked' ? `Revoked ${monthDay((l.revokedAt ?? l.custodyRevokedAt)!)}` : state === 'expired' ? `Expired ${monthDay(l.expires!)}` : l.expires ? `Expires ${monthDay(l.expires)}` : 'No expiry']
 parts.push(l.limit === null ? `${l.downloads} download${l.downloads === 1 ? '' : 's'}` : `${l.downloads} of ${l.limit} downloads`)
 if (l.password) parts.push('password')
 if(l.versionMode === 'pinned')parts.push(l.snapshot?'pinned folder snapshot':'pinned version')
 if(l.versionMode === 'approved')parts.push('approved versions only')
 if(l.download === false)parts.push('preview only')
 return parts.join(' · ')
}
export const describe = (row: Row<PublicLink>) => ({ id: row.id, item: row.payload.item, audience: row.payload.audience ?? 'public', role:row.payload.role ?? 'viewer', snapshot:!!row.payload.snapshot, versionMode: row.payload.versionMode ?? 'current', version: row.payload.version, download: row.payload.download ?? true, guests: row.payload.guests, domain: row.payload.domain, password: !!row.payload.password, expires: row.payload.expires, limit: row.payload.limit, downloads: row.payload.downloads, createdBy: row.payload.createdBy, at: row.payload.at, revokedAt: row.payload.revokedAt ?? row.payload.custodyRevokedAt ?? null, state: linkState(row.payload), summary: linkSummary(row.payload) })
export async function describePolicy(env: Bindings,row: Row<PublicLink>,space: string | undefined){if(!space)return {...describe(row),unavailable:true,policyBlocked:false};const p=await creatorLinkPolicy(env,row.payload.custodian ?? row.payload.createdBy,space);return {...describe(row),policyBlocked:!!publicPolicyReason(p.rules,row.payload),policyReason:publicPolicyReason(p.rules,row.payload)}}
export async function linksOn(env: Bindings,key:string){const item=await get<Item>(env,'item',key);return Promise.all((await where<PublicLink>(env,'public-link','$.item',key)).map(l=>describePolicy(env,l,item.payload.space)))}
// The public door. Resolution answers why a link cannot be used, never which item it was for.
export type Resolved = { link: Row<PublicLink>; root: Row<Item>; state: State; fences: Row[] }
export type Refusal = { refused: 'not_found' | 'revoked' | 'expired' | 'limit' | 'unavailable' | 'policy' }
export async function resolveLink(env: Bindings, secret: string): Promise<Resolved | Refusal> {
 if (!tokenShape(publicPrefix).test(secret)) return { refused: 'not_found' }
 const [link] = await where<PublicLink>(env, 'public-link', '$.tokenHash', await tokenHash(secret)); if (!link) return { refused: 'not_found' }
 return resolveLinkRecord(env,link)
}
export async function resolveLinkRecord(env:Bindings,link:Row<PublicLink>,{startedDownload=false}={}):Promise<Resolved|Refusal>{
 if (link.payload.custodyRevokedAt && !link.payload.revokedAt) return { refused: 'unavailable' }
 if(link.payload.audience==='guests'&&await guestExpiry(env,link.payload)<=Date.now())return {refused:'expired'}
 const s = linkState(link.payload); if (s !== 'active' && !(startedDownload && s === 'limit reached')) return { refused: s === 'revoked' ? 'revoked' : s === 'expired' ? 'expired' : 'limit' }
 const ctx = await stillSharing(env, link.payload.custodian ?? link.payload.createdBy, link.payload.item); if (!ctx) return { refused: 'unavailable' }
 const policy=await creatorLinkPolicy(env,link.payload.custodian ?? link.payload.createdBy,ctx.space.id);if(publicPolicyReason(policy.rules,link.payload))return {refused:'policy'}
 if(!await contentReadable(env,ctx.chain.at(-1)!.payload.versions,'',true))return {refused:'policy'}
 if(ctx.chain.at(-1)!.payload.type==='file' && !linkedVersion(ctx.chain.at(-1)!.payload,link.payload))return {refused:'unavailable'}
 let state = start(ctx.space.payload, nobody); for (const node of ctx.chain) state = descend(state, node, nobody, [])
 if (state.trash) return { refused: 'unavailable' }
 state.noDownload ||= link.payload.download === false
 return { link, root: ctx.chain.at(-1)!, state, fences: [link, ...ctx.fences, ...policy.fences] }
}
// A folder link reaches only live, unrestricted descendants. Above the declared bound it refuses explicitly.
export async function reachable(env: Bindings, r: Resolved) {
 if (r.root.payload.type === 'file') return [{ row: r.root, path: '', canDownload: !r.state.noDownload }]
 const rows = (await spaceItems(env, r.root.payload.space)).filter(x => !x.payload.trash && !x.payload.restricted), out: { row: Row<Item>; path: string; canDownload: boolean }[] = []
 const seen=new Set<string>(),children=new Map<string,Row<Item>[]>()
 for(const row of rows){if(row.payload.parent){const list=children.get(row.payload.parent)??[];list.push(row);children.set(row.payload.parent,list)}}
 const walk = (parent: string, path: string, canDownload: boolean, depth = 0) => {
  insist(depth <= 100, 'folder_link_too_deep', 413)
  for (const row of (children.get(parent) ?? []).sort((a, b) => a.payload.name.localeCompare(b.payload.name))) {
   insist(!seen.has(row.id), 'tree_corrupt', 503)
   seen.add(row.id)
   insist(seen.size <= 5000, 'folder_link_too_large', 413)
   const allowed = canDownload && !row.payload.noDownload
   if (row.payload.type === 'folder') walk(row.id, `${path}${row.payload.name} / `, allowed, depth + 1)
   else out.push({ row, path, canDownload: allowed })
  }
 }
 walk(r.root.id, '', !r.state.noDownload)
 const safe=[],security=await contentPolicy(env);for(const file of out)if(await contentReadable(env,file.row.payload.versions,'',true,security))safe.push(file);if(!r.link.payload.snapshot)return safe
 const current=new Map(safe.map(f=>[f.row.id,f]));return r.link.payload.snapshot.flatMap(f=>{const live=current.get(f.item);return live && publicVersion(live.row,r.link.payload)?[{...live,row:{...live.row,payload:{...live.row.payload,name:f.name}},path:f.path}]:[]})
}
// One file through the link: in the linked tree, with no restricted, trashed or no-download step on the way down.
export async function fileThrough(env: Bindings, r: Resolved, key: string, preview = false) {
 const candidate=await maybe<Item>(env,'item',key);if(!candidate||!await contentReadable(env,candidate.payload.versions,'',true))return null
 if(r.link.payload.snapshot && !r.link.payload.snapshot.some(f=>f.item===key))return null
 if (key === r.root.id) return r.root.payload.type === 'file' && (preview || !r.state.noDownload) ? { row: r.root, fences: r.fences, below: [] } : null
 const { chain: nodes } = await chain(env, key), at = nodes.findIndex(n => n.id === r.root.id)
 if (at < 0) return null
 const below = nodes.slice(at + 1), row = nodes.at(-1)!
 if (row.payload.type !== 'file' || below.some(n => n.payload.restricted || n.payload.trash || (!preview && n.payload.noDownload)) || (!preview && r.state.noDownload)) return null
 return { row, fences: [...r.fences, ...below], below }
}
