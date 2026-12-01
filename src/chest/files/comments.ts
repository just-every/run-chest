import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { ChestError, insist, now, text, type Row } from '../model'
import { assertContent, contentReadable } from '../content-security/scan'
import { commit, fresh, maybe, next, where } from './repo'
import { allowed, context, demand, start, whoFor, type Ctx, type Who } from './access'
import { deliver, notice } from './notify'
import { personLine, personName } from '../names'
import { digest } from '../blobs'
import type { ImportedSource } from './comment-import'
import { effectiveLinkPolicy } from './link-policy'
import { externalReason, namedExternalRecipients } from './sharing-policy'
import { prepareShare } from './shares'
import type { Item } from './model'
import { memberProjection } from './member-link-controls'

export type PdfAnchor = { kind: 'pdf'; page: number; region: [number, number, number, number] }
export type Reply = { id: string; author: string; message: string; at: string; mentions?: string[]; imported?: Pick<ImportedSource, 'provider'|'file'|'id'|'authorId'|'authorName'> }
export type Comment = {
 item: string; version: string | null; author: string; message: string; at: string
 mentions?: string[]; assignee?: string; anchor?: PdfAnchor; replies?: Reply[]
 carriedFrom?: { thread: string; version: string; anchor: PdfAnchor; by: string; at: string }
 resolved?: { by: string; at: string; source?: true } | null
 imported?: ImportedSource
 assignmentGap?: string
 taskCustodians?: string[]
 office?: { pending: string[] }
}
const activePerson = (env: Bindings, email: string) => env.DB.prepare("SELECT 1 FROM oa_operators WHERE email=? AND status='active'").bind(email).first()
const activeGuard = (email: string) => ({ sql: "INSERT INTO chest_assert(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM oa_operators WHERE email=? AND status='active') THEN 1 ELSE 0 END", params: [email] })
function mentionsOf(input: any): string[] {
 const values = typeof input.mentions === 'string' ? input.mentions.split(',') : input.mentions ?? []
 insist(Array.isArray(values) && values.length <= 20 && values.every(v => typeof v === 'string'), 'invalid_mentions')
 return [...new Set<string>(values.map((v: string) => v.trim().toLowerCase()).filter(Boolean))]
}
function canViewVersion(ctx: Ctx, version: string | null) {
 return !ctx.state.trash && allowed(ctx, 'view') &&
  (version === null || ctx.chain.at(-1)!.payload.versions.some(v => v.id === version))
}
async function recipient(env: Bindings, key: string, version: string | null, email: string, required: boolean) {
 const active = await activePerson(env, email)
 const ctx = active ? await context(env, await whoFor(env, email), key) : null
 const available = ctx && canViewVersion(ctx, version)
 if (required) insist(available, 'comment_recipient_unavailable', 403)
 return available ? ctx : null
}

type MentionPolicy = Awaited<ReturnType<typeof effectiveLinkPolicy>>['rules']
const mentionEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
function mentionDomainReason(rules: MentionPolicy, email: string) {
 const external = namedExternalRecipients(rules, [email])
 return external.length ? externalReason(rules, 'named', external) : null
}
const mentionMember = (ctx: Ctx, rules: MentionPolicy, person: Who) =>
 rules.allowNonMembers || ctx.space.payload.kind === 'personal' || !!start(ctx.space.payload, person).role
const mayGrantMention = (ctx: Ctx, rules: MentionPolicy) => allowed(ctx, 'share') && (rules.allowEditors || ctx.state.manager)

async function officeMentionContext(env: Bindings, w: Who, key: string) {
 const ctx = await context(env, w, key)
 demand(ctx, 'comment'); demand(ctx, 'download')
 insist(!w.guest && /\.docx$/i.test(ctx.chain.at(-1)!.payload.versions.at(-1)?.filename ?? ''), 'office_mentions_unavailable', 403)
 return ctx
}
export async function officeMentionPicker(env: Bindings, w: Who, key: string, query: string) {
 const ctx = await officeMentionContext(env, w, key), { rules } = await effectiveLinkPolicy(env, w, ctx.space.id)
 const q = query.trim().toLowerCase()
 if (!q || q.length > 254) return { people: [] }
 const refusal = mentionEmail.test(q) ? mentionDomainReason(rules, q) : null
 if (refusal) return { people: [], refusal }
 const records = (await env.DB.prepare(`SELECT email, display_name FROM oa_operators
  WHERE status='active' AND email<>? AND (instr(lower(display_name),?)>0 OR instr(lower(email),?)>0)
  ORDER BY lower(display_name), email`).bind(w.email, q, q).all<{ email: string; display_name: string }>()).results
 const version = ctx.chain.at(-1)!.payload.versions.at(-1)!.id
 const accessible = [], grantable = [], canGrant = mayGrantMention(ctx, rules)
 for (const { email, display_name } of records) {
  if (mentionDomainReason(rules, email)) continue
  const person = await whoFor(env, email)
  if (!mentionMember(ctx, rules, person)) continue
  const target = await context(env, person, key), hasAccess = canViewVersion(target, version)
  const label = personName(display_name, email)
  // CODE filters on the visible label. Use the address for matches found only by email.
  const choice = { username: email, label: label.toLowerCase().includes(q) ? label : email,
   profile: `${env.AUTH_ORIGIN}/app/items/${key}#mention-${encodeURIComponent(email)}` }
  if (hasAccess) accessible.push(choice)
  else if (canGrant && grantable.length < 12 && await contentReadable(env, target.chain.at(-1)!.payload.versions, email)) grantable.push(choice)
  if (accessible.length === 12) break
 }
 return { people: [...accessible, ...grantable].slice(0, 12) }
}

function officeMentionNotice(s: Session, ctx: Ctx, comment: Comment, to: string) {
 const name = ctx.chain.at(-1)!.payload.name
 return notice(to, 'comment.mention', comment.item, s.operator.email, `${personLine(s.operator.displayName, s.operator.email)} mentioned you on "${name}":\n\n${comment.message}`)
}

// The caller publishes these rows in the same batch as the author-validated WOPI version.
export async function prepareOfficeMentions(env: Bindings, s: Session, w: Who, ctx: Ctx, publication: Row<Item>, entries: { message: string; emails: string[] }[]) {
 const item = ctx.chain.at(-1)!, { rules, fences } = await effectiveLinkPolicy(env, w, ctx.space.id)
 const version = publication.payload.versions.at(-1)!
 const rows: Row<Comment>[] = [], notes = [], recipients = new Set<string>()
 for (const { message, emails } of entries) {
  const mentions: string[] = [], pending: string[] = []
  for (const email of emails) {
   const reason = mentionDomainReason(rules, email)
   insist(!reason, reason ?? 'sharing_policy_refused', 403)
   if (email === w.email || !await activePerson(env, email)) continue
   const person = await whoFor(env, email)
   insist(mentionMember(ctx, rules, person), 'sharing_policy_non_members_disabled', 403)
   const target = await context(env, person, item.id)
   fences.push(...target.fences)
   recipients.add(email)
   // A pinned or approved-only link may still expose just the previous version after this save.
   const nodes = [...target.chain.slice(0, -1), publication]
   const projected = memberProjection(target.space, nodes, target.links, person, target.directState!, target.state)
   if (allowed({space: target.space, state: projected.state}, 'view') && projected.row.payload.versions.some(v => v.id === version.id) && await contentReadable(env, [version], email)) mentions.push(email)
   else pending.push(email)
  }
  if (!mentions.length && !pending.length) continue
  const row = fresh<Comment>('comment', { item: item.id, version: version.id, author: w.email, message, at: now(), mentions, office: { pending } })
  rows.push(row)
  notes.push(...mentions.map(email => officeMentionNotice(s, ctx, row.payload, email)))
 }
 return { ops: [...rows, ...notes].map(row => ({ row })), notes, fences, preconditions: [...recipients].map(activeGuard),
  audits: rows.map(row => ({ action: 'comment.add', object: item.id, detail: { comment: row.id, version: version.id, source: 'Collabora' } })) }
}

export async function pendingOfficeMentions(env: Bindings, w: Who, key: string) {
 const ctx = await officeMentionContext(env, w, key), { rules } = await effectiveLinkPolicy(env, w, ctx.space.id)
 const offers = []
 for (const row of await comments(env, key)) {
  if (row.payload.author !== w.email || !canViewVersion(ctx, row.payload.version)) continue
  for (const email of row.payload.office?.pending ?? []) {
   let refusal = mentionDomainReason(rules, email)
   const person = await whoFor(env, email)
   const target = await context(env, person, key), needsGrant = !canViewVersion(target, row.payload.version)
   if (!refusal && !mentionMember(ctx, rules, person)) refusal = 'sharing_policy_non_members_disabled'
   if (!refusal && (!await activePerson(env, email) || !await contentReadable(env, ctx.chain.at(-1)!.payload.versions, email))) refusal = 'comment_recipient_unavailable'
   if (!refusal && needsGrant && !rules.allowEditors && !ctx.state.manager) refusal = 'sharing_policy_managers_only'
   if (!refusal && needsGrant && !allowed(ctx, 'share')) refusal = 'share_refused'
   offers.push({ comment: row.id, email, refusal, needsGrant, external: needsGrant && rules.warnExternal && namedExternalRecipients(rules, [email]).length > 0 })
  }
 }
 return { offers }
}

export async function grantOfficeMention(env: Bindings, s: Session, w: Who, key: string, input: any) {
 const ctx = await officeMentionContext(env, w, key), item = ctx.chain.at(-1)!
 const { email, comment: id } = input
 insist(typeof email === 'string' && typeof id === 'string', 'invalid_mentions')
 const row = await maybe<Comment>(env, 'comment', id)
 insist(row?.payload.item === key && row.payload.author === w.email && row.payload.office, 'comment_not_found', 404)
 if (row.payload.mentions?.includes(email)) return { notified: true }
 insist(row.payload.office.pending.includes(email), 'comment_not_found', 404)
 versionOf(ctx, { version: row.payload.version })
 const policy = await effectiveLinkPolicy(env, w, ctx.space.id), reason = mentionDomainReason(policy.rules, email)
 insist(!reason, reason ?? 'sharing_policy_refused', 403)
 insist(await activePerson(env, email), 'comment_recipient_unavailable', 403)
 const person = await whoFor(env, email), target = await context(env, person, key)
 insist(mentionMember(ctx, policy.rules, person), 'sharing_policy_non_members_disabled', 403)
 insist(await contentReadable(env, item.payload.versions, email), 'comment_recipient_unavailable', 403)
 const needsGrant = !canViewVersion(target, row.payload.version)
 insist(!needsGrant || input.notifyOnly !== true, 'mention_needs_grant', 409)
 const share = !needsGrant ? null : await prepareShare(env, s, w, ctx, { principal: email, role: 'commenter', confirmExternal: input.confirmExternal })
 const updated = next(row, { ...row.payload, mentions: [...row.payload.mentions ?? [], email], office: { pending: row.payload.office.pending.filter(value => value !== email) } })
 const note = officeMentionNotice(s, ctx, updated.payload, email)
 await commit(env, s, [...share?.ops ?? [], { row: updated, previous: row }, { row: note }], {
  fences: [...ctx.fences, ...target.fences, ...policy.fences, ...share?.fences ?? []], preconditions: [activeGuard(email)],
  changes: share?.changes, audits: [...share?.audits ?? [], { action: 'comment.mention', object: key, detail: { comment: row.id, version: row.payload.version } }],
 })
 await deliver(env, s, [...share?.notices ?? [], note])
 return { notified: true }
}
// Coordinates are fractions of the visible page, measured from its top left. The page is checked against
// the retained PDF itself, so replacing the file cannot retarget an annotation.
export async function anchorOf(env: Bindings, ctx: Ctx, version: string | null, input: any): Promise<PdfAnchor | undefined> {
 const raw = input.anchor ?? (input.anchorType === 'pdf' ? { kind: 'pdf', page: Number(input.page), region: [input.left, input.top, input.right, input.bottom].map(v => v === '' || v === undefined ? NaN : Number(v) / 100) } : undefined)
 if (raw === undefined) return undefined
 insist(raw && raw.kind === 'pdf' && Number.isSafeInteger(raw.page) && raw.page > 0, 'invalid_annotation_page')
 const region = raw.region
 insist(Array.isArray(region) && region.length === 4 && region.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) && region[0] < region[2] && region[1] < region[3], 'invalid_annotation_region')
 const v = ctx.chain.at(-1)!.payload.versions.find(v => v.id === version)
 insist(v?.mediaType === 'application/pdf', 'annotation_requires_pdf')
 await assertContent(env, v.checksum)
 const blob = await env.BLOBS.get(`sha256/${v.checksum}`); insist(blob, 'blob_missing', 503)
 const { PDFDocument } = await import('pdf-lib')
 let pdf
 try { pdf = await PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false }) } catch { throw new ChestError('annotation_pdf_unreadable', 422) }
 insist(raw.page <= pdf.getPageCount(), 'annotation_page_not_found')
 return { kind: 'pdf', page: raw.page, region: [...region] as PdfAnchor['region'] }
}
function versionOf(ctx: Ctx, input: any) {
 const item = ctx.chain.at(-1)!.payload, version = input.version === undefined ? item.current : input.version
 if (item.type === 'folder') { insist(version === null, 'folder_comment_has_no_version'); return null }
 insist(typeof version === 'string' && item.versions.some(v => v.id === version), 'version_not_found', 404)
 return version
}
async function publish(env: Bindings, s: Session, ctx: Ctx, row: Row<Comment>, previous: Row<Comment> | undefined, action: string, emails: Map<string, { ctx: Ctx; type: string }>, message: string) {
 const notes = [...emails].filter(([email]) => email !== s.operator.email).map(([email, info]) => notice(email, info.type, row.payload.item, s.operator.email, message))
 await commit(env, s, [{ row, ...(previous ? { previous } : {}) }, ...notes.map(row => ({ row }))], {
  fences: [...ctx.fences, ...[...emails.values()].flatMap(r => r.ctx.fences)],
  preconditions: [...emails.keys()].map(activeGuard),
  audits: [{ action, object: row.payload.item, detail: { comment: row.id, version: row.payload.version, ...(row.payload.anchor ? { anchor: row.payload.anchor } : {}) } }],
 })
 const delivered = await deliver(env, s, notes)
 return { ...row, email: delivered[0]?.payload.email ?? null }
}
export async function comment(env: Bindings, s: Session, w: Who, key: string, input: any) {
 const ctx = await context(env, w, key), item = ctx.chain.at(-1)!; demand(ctx, 'comment')
 const version = versionOf(ctx, input), mentions = mentionsOf(input)
 const assignee = typeof input.assignee === 'string' ? input.assignee.trim().toLowerCase() : ''
 const recipients = new Map<string, { ctx: Ctx; type: string }>()
 for (const email of new Set([...mentions, ...(assignee ? [assignee] : [])])) recipients.set(email, { ctx: (await recipient(env, key, version, email, true))!, type: assignee === email ? 'comment.assignment' : 'comment.mention' })
 const owner = ctx.space.payload.kind === 'personal' ? ctx.space.payload.owner : item.payload.createdBy
 if (!recipients.has(owner)) { const ownerCtx = await recipient(env, key, version, owner, false); if (ownerCtx) recipients.set(owner, { ctx: ownerCtx, type: 'comment' }) }
 const anchor = await anchorOf(env, ctx, version, input)
 const row = fresh<Comment>('comment', { item: key, version, author: s.operator.email, message: text(input.message, 'comment', 4000), at: now(), mentions, ...(assignee ? { assignee } : {}), ...(anchor ? { anchor } : {}) })
 const label = personLine(s.operator.displayName, s.operator.email)
 // Keep recipient-specific wording while every recipient is checked before publication.
 const notes = [...recipients].filter(([email]) => email !== s.operator.email).map(([email, info]) => notice(email, info.type, key, s.operator.email, `${label} ${info.type === 'comment.assignment' ? 'assigned a comment to you' : info.type === 'comment.mention' ? 'mentioned you' : 'commented'} on "${item.payload.name}":\n\n${row.payload.message}`))
 await commit(env, s, [{ row }, ...notes.map(row => ({ row }))], {
  fences: [...ctx.fences, ...[...recipients.values()].flatMap(r => r.ctx.fences)], preconditions: [...recipients.keys()].map(activeGuard),
  audits: [{ action: 'comment.add', object: key, detail: { comment: row.id, version, ...(anchor ? { anchor } : {}) } }],
 })
 const delivered = await deliver(env, s, notes)
 return { ...row, email: delivered[0]?.payload.email ?? null }
}
async function thread(env: Bindings, w: Who, key: string, id: string) {
 const ctx = await context(env, w, key); demand(ctx, 'comment')
 const row = await maybe<Comment>(env, 'comment', id); insist(row?.payload.item === key, 'comment_not_found', 404)
 versionOf(ctx, { version: row.payload.version })
 return { ctx, row }
}
async function participants(env: Bindings, key: string, row: Row<Comment>, explicit: string[] = [], version = row.payload.version) {
 const people = new Map<string, { ctx: Ctx; type: string }>()
 for (const email of new Set([row.payload.author, ...(row.payload.mentions ?? []), ...(row.payload.assignee ? [row.payload.assignee] : []), ...(row.payload.taskCustodians ?? []), ...(row.payload.replies?.map(r => r.author) ?? []), ...explicit])) {
  const ctx = await recipient(env, key, version, email, explicit.includes(email))
  if (ctx) people.set(email, { ctx, type: explicit.includes(email) ? 'comment.mention' : 'comment.reply' })
 }
 return people
}
export async function replyComment(env: Bindings, s: Session, w: Who, key: string, id: string, input: any) {
 const { ctx, row } = await thread(env, w, key, id)
 insist(!row.payload.resolved, 'comment_resolved', 409)
 insist(input.version === undefined || input.version === row.payload.version, 'comment_version_mismatch', 409)
 insist(input.anchor === undefined && input.anchorType === undefined, 'comment_anchor_immutable')
 const mentions = mentionsOf(input), recipients = await participants(env, key, row, mentions)
 const reply: Reply = { id: crypto.randomUUID(), author: s.operator.email, message: text(input.message, 'reply', 4000), at: now(), mentions }
 const updated = next(row, { ...row.payload, replies: [...(row.payload.replies ?? []), reply] })
 return publish(env, s, ctx, updated, row, 'comment.reply', recipients, `${personLine(s.operator.displayName, s.operator.email)} replied on "${ctx.chain.at(-1)!.payload.name}":\n\n${reply.message}`)
}
export async function resolveComment(env: Bindings, s: Session, w: Who, key: string, id: string, input: any) {
 const { ctx, row } = await thread(env, w, key, id)
 insist(input.decision === 'resolve' || input.decision === 'reopen', 'invalid_comment_decision')
 const resolved = input.decision === 'resolve'; insist(Boolean(row.payload.resolved) !== resolved, 'comment_state_unchanged', 409)
 const updated = next(row, { ...row.payload, resolved: resolved ? { by: s.operator.email, at: now() } : null })
 return publish(env, s, ctx, updated, row, resolved ? 'comment.resolve' : 'comment.reopen', await participants(env, key, row), `${personLine(s.operator.displayName, s.operator.email)} ${resolved ? 'resolved' : 'reopened'} a comment on "${ctx.chain.at(-1)!.payload.name}".`)
}
export const comments = (env: Bindings, key: string) => where<Comment>(env, 'comment', '$.item', key)

export async function assignedComments(env: Bindings, w: Who) {
 const { decode } = await import('../store')
 const rows = (await env.DB.prepare("SELECT * FROM chest_records WHERE kind='comment' AND (json_extract(payload,'$.assignee')=? OR EXISTS(SELECT 1 FROM json_each(payload,'$.taskCustodians') WHERE value=?)) ORDER BY id").bind(w.email, w.email).all()).results.map(decode<Comment>), result = []
 for (const row of rows) {
  if (row.payload.resolved) continue
  const ctx = await context(env, w, row.payload.item)
  if (ctx.state.trash || !allowed(ctx, 'view') || row.payload.version && !ctx.chain.at(-1)!.payload.versions.some(v => v.id === row.payload.version)) continue
  result.push({ id: row.id, item: row.payload.item, name: ctx.chain.at(-1)!.payload.name, message: row.payload.message, at: row.payload.at })
 }
 return result.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
}

// Navigation includes only unresolved annotations on this item's retained PDF originals.
export function pdfThreads(rows: { id: string; version: string | null; anchor?: PdfAnchor; resolved?: Comment['resolved']; at: string }[], versions: { id: string; mediaType: string }[]) {
 return rows.filter(c => !c.resolved && c.anchor?.kind === 'pdf' && versions.some(v => v.id === c.version && v.mediaType === 'application/pdf'))
  .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map(c => ({ id: c.id, version: c.version, anchor: c.anchor! }))
}
export function pdfNavigation(threads: ReturnType<typeof pdfThreads>, selected: string | null) {
 return threadNavigation(threads, selected)
}
export function threadNavigation<T extends { id: string }>(threads: T[], selected: string | null) {
 const index = selected ? threads.findIndex(c => c.id === selected) : 0
 insist(!selected || index >= 0, 'comment_not_found', 404)
 return { threads, selected: threads[index]?.id ?? null, position: threads.length ? index + 1 : 0,
  previous: threads.length > 1 ? threads[(index + threads.length - 1) % threads.length].id : null,
  next: threads.length > 1 ? threads[(index + 1) % threads.length].id : null }
}
export async function unresolvedComments(env: Bindings, w: Who, key: string, selected: string | null, all = false) {
 const ctx = await context(env, w, key); demand(ctx, 'view')
 const versions = ctx.chain.at(-1)!.payload.versions, rows = (await comments(env, key)).map(c => ({ id: c.id, ...c.payload }))
 if (all) return threadNavigation(rows.filter(c => !c.resolved && (c.version === null || versions.some(v => v.id === c.version))).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map(c => ({ id: c.id, version: c.version, ...(c.anchor ? { anchor: c.anchor } : {}) })), selected)
 return pdfNavigation(pdfThreads(rows, versions), selected)
}
export async function carryComment(env: Bindings, s: Session, w: Who, key: string, id: string, input: any) {
 const { ctx, row: source } = await thread(env, w, key, id), item = ctx.chain.at(-1)!
 insist(source.payload.anchor?.kind === 'pdf' && source.payload.version, 'annotation_requires_pdf')
 insist(typeof input.key === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(input.key), 'caller_key_required')
 insist(typeof input.version === 'string' && input.version !== source.payload.version, 'annotation_destination_required')
 const version = versionOf(ctx, input), anchor = await anchorOf(env, ctx, version, input)
 insist(anchor, 'annotation_destination_required')
 // Never silently transplant an old region. The caller chooses a version and region and binds
 // that choice to the current pointer they saw, even when selecting an earlier retained version.
 const fingerprint = await digest(new TextEncoder().encode(JSON.stringify([key, id, version, anchor, input.expectedCurrent])))
 const receipt = `comment:carry:${await digest(new TextEncoder().encode(JSON.stringify([s.operator.email, input.key])))}`
 const recipients = await participants(env, key, source, [...new Set([...(source.payload.mentions ?? []), ...(source.payload.assignee ? [source.payload.assignee] : [])])], version)
 const owner = ctx.space.payload.kind === 'personal' ? ctx.space.payload.owner : item.payload.createdBy
 if (!recipients.has(owner)) { const ownerCtx = await recipient(env, key, version, owner, false); if (ownerCtx) recipients.set(owner, { ctx: ownerCtx, type: 'comment.carry' }) }
 const replay = (winner: Row<Comment>) => {
  insist((winner.payload as Comment & { carryFingerprint?: string }).carryFingerprint === fingerprint, 'caller_key_conflict', 409)
  return winner
 }
 const existing = await maybe<Comment>(env, 'comment', receipt); if (existing) return replay(existing)
 insist(input.expectedCurrent === item.payload.current, 'annotation_target_changed', 409)
 const at = now(), row = fresh<Comment & { carryFingerprint: string }>('comment', {
  item: key, version, anchor, author: s.operator.email, message: source.payload.message, at,
  mentions: source.payload.mentions ?? [], ...(source.payload.assignee ? { assignee: source.payload.assignee } : {}),
  carriedFrom: { thread: source.id, version: source.payload.version, anchor: source.payload.anchor, by: s.operator.email, at }, carryFingerprint: fingerprint,
 }, receipt)
 const message = `${personLine(s.operator.displayName, s.operator.email)} carried a PDF thread forward on "${item.payload.name}":\n\n${row.payload.message}`
 const notes = [...recipients].filter(([email]) => email !== s.operator.email).map(([email]) => notice(email, 'comment.carry', key, s.operator.email, message))
 try {
  await commit(env, s, [{ row }, ...notes.map(row => ({ row }))], {
   fences: [...ctx.fences, source, ...[...recipients.values()].flatMap(r => r.ctx.fences)], preconditions: [...recipients.keys()].map(activeGuard),
   audits: [{ action: 'comment.carry', object: key, detail: { comment: row.id, version, anchor, sourceThread: source.id, sourceVersion: source.payload.version, sourceAnchor: source.payload.anchor } }],
  })
 } catch (error) {
  const winner = await maybe<Comment>(env, 'comment', receipt); if (winner) return replay(winner)
  throw error
 }
 await deliver(env, s, notes)
 return row
}
