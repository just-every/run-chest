import { sessionAgent } from '../agent-attribution'
import { attempt } from '../audit/journal'
import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { operatorMail } from '../../mail.server.mjs'
import { now, type Person, type Row } from '../model'
import { commit, fresh, maybe, next } from './repo'
import type { Notice } from './model'
import { personName } from '../names'
import { commentChannels } from './comment-preferences'
// Notices record the mail outcome, including suppression when that channel is disabled.
export const notice = (to: string, type: string, item: string | null, from: string, message: string, request?: string) => fresh<Notice>('notice', { to, type, item, from, message, at: now(), read: false, email: 'queued', ...(request ? { request } : {}) })
export async function commentNotices(env: Bindings, from: string, comment: { item: string; thread: string; version: string | null }, recipients: Iterable<[string, { type: string; direct: boolean; requiresFollow?: boolean }]>, message: (type: string) => string) {
 const rows: Row<Notice>[] = [], preconditions: { sql: string; params: unknown[] }[] = []
 for (const [to, { type, direct, requiresFollow }] of recipients) {
  if (to === from) continue
  const channels = await commentChannels(env, to, comment.item, comment.thread, direct, requiresFollow)
  preconditions.push(...channels.preconditions)
  if (!channels.inApp && !channels.email) continue
  const row = notice(to, type, comment.item, from, message(type))
  if (comment.version) row.payload.commentVersion = comment.version
  if (!channels.inApp) row.payload.inApp = false
  if (!channels.email) row.payload.email = 'suppressed:preference'
  rows.push(row)
 }
 return { rows, preconditions }
}
export function documentNotice(key: string, to: string, type: string, document: string, message: string, at: string) {
 return fresh<Notice>('notice', { to, type, item: null, document, from: 'chest:system', message, at, read: false, email: 'in_app_only' }, key)
}
// `from` is the sender's name, or their address before they set one.
function compose(env: Bindings, n: Notice, from: string) {
 const base = env.AUTH_ORIGIN, open = n.item ? `${base}/app/items/${n.item}` : `${base}/app/files`
 if (n.type === 'security.activity') return {subject:'Chest mass activity alert',text:`${n.message}\n\nReview: ${base}/app/upload-protection`}
 if (n.type === 'security.incident') return {subject:'Chest paused suspect uploads',text:`${n.message}\n\nReview: ${base}/app/upload-protection`}
 if (n.type.startsWith('ownership')) return { subject: n.type === 'ownership.request' ? `${from} offered you ownership` : 'Ownership request updated', text: `${n.message}\n\nOpen the ownership request: ${base}/app/ownership/${n.request}` }
 if(n.type==='filing')return {subject:'Chest filed a file',text:`${n.message}\n\nReview the evidence and Undo in Chest: ${base}/app/filing`}
 if (n.type === 'link.repair') return { subject: 'Chest link repair', text: `${n.message}\n\nReview the record and request owner-approved Undo: ${base}/app/links` }
 if (n.type.startsWith('signature.')) return { subject: n.message.slice(0, 120), text: `${n.message}\n\nOpen the request: ${base}/app/items/${n.item}` }
 if (n.type === 'share') return { subject: `${from} shared a file with you`, text: `${n.message}\n\nOpen it in Chest: ${open}\nFind everything shared with you: ${base}/app/shared` }
 if (n.type === 'request') return { subject: `${from} asked for access`, text: `${n.message}\n\nApprove or decline: ${base}/app/requests/${n.request}` }
 if (n.type === 'request.decision' || n.type === 'request.expired') return { subject: 'Your access request', text: `${n.message}\n\n${open}` }
 if (n.type === 'file-request.upload') return { subject: 'New files from your file request', text: `${n.message}\n\nOpen them in Chest: ${open}` }
 if (n.type === 'share.expiring') return { subject: 'Access expires tomorrow', text: `${n.message}\n\nOpen the item to extend access: ${open}` }
 if (n.type === 'comment') return { subject: `${from} commented on your file`, text: `${n.message}\n\nOpen the comment in Chest: ${open}` }
 return { subject: 'Chest notice', text: `${n.message}\n\n${open}` }
}
export async function deliver(env: Bindings, actor: Session | null, rows: Row<Notice>[]) {
 const sender = operatorMail(env), updated: { row: Row<Notice>; previous: Row<Notice> }[] = []
 for (const row of rows) {
  if (row.payload.email === 'suppressed:preference') continue
  let outcome = 'not_configured'
  if (env.MAIL_PROVIDER === 'none') outcome = 'failed:mail_off'
  else if (sender && env.MAIL_FROM) {
   try { const message = compose(env, row.payload, (actor&&sessionAgent(actor)?.label)||personName((await maybe<Person>(env, 'person', row.payload.from))?.payload.name, row.payload.from)), result = await attempt(env,actor?.operator.email ?? 'chest:notifications','provider.mail',row.payload.item ?? row.id,{authority:actor?`${actor.kind}:${actor.operator.role}`:'notice delivery',notice:row.id,provider:String(env.MAIL_PROVIDER)},()=>sender.send({ deliveryId: row.id, from: env.MAIL_FROM!, to: [row.payload.to], subject: message.subject, text: message.text, html: `<p>${message.text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`).replace(/\n/g, '<br>')}</p>`, headers: { 'Auto-Submitted': 'auto-generated' } })); outcome = result.status === 'development' ? 'suppressed' : `${result.status}${result.providerMessageId ? ':' + result.providerMessageId : ''}` }
   catch (e: any) { outcome = `failed:${typeof e?.code === 'string' ? e.code : 'send_error'}` }
  }
  updated.push({ row: next(row, { ...row.payload, email: outcome }), previous: row })
 }
 if (updated.length) await commit(env, actor, updated)
 return updated.map(change => change.row)
}
