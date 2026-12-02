import { effectiveGovernance, prepareFiling } from './folder-metadata'
import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { custody, digest, fromBase64, inspect, retain, signature, SMALL, streamDigest } from '../blobs'
import { ChestError, id, insist, now, type Row } from '../model'
import { commit, fresh, maybe, next, where, type Op } from './repo'
import { context, demand, descend, type Ctx, type Who } from './access'
import { addVersion, createItem, folderOf, place, siblings, unique } from './items'
import { day, name, type DropboxSource, type FileVersion, type Item } from './model'
import { protect } from '../upload-protection/guard'
import { versionPublication } from './governance'

export const DROPBOX_FILE_BYTES = 12_000_000
type DropboxOriginal = { id: string; modifiedAt: string; size: number; sha256: string }
// Verify every original before creating destination folders or passing bytes to upload protection.
export async function verifyDropboxOriginals(w: Who, filename: string, revisions: DropboxOriginal[], originals: unknown) {
 insist(Array.isArray(originals) && originals.length === revisions.length, 'dropbox_revision_bytes_required')
 const verified = []
 for (const [index, revision] of revisions.entries()) {
  const encoded = originals[index]
  insist(typeof encoded === 'string' && encoded.length === Math.ceil(revision.size / 3) * 4, 'size_mismatch')
  const bytes = fromBase64(encoded)
  insist(bytes.length === revision.size, 'size_mismatch')
  const inspected = await inspect(bytes, filename, w.email, '')
  insist(inspected.checksum === revision.sha256, 'checksum_mismatch')
  verified.push({ revision, bytes, inspected })
 }
 return verified
}

// Admit every verified original before publishing a file. Source revisions never become Chest approvals.
export async function prepareDropboxFile(env: Bindings, s: Session, w: Who, p: Ctx, filename: string, sourceId: string, originals: Awaited<ReturnType<typeof verifyDropboxOriginals>>) {
 const parent = folderOf(p), space = p.space.id, at = now()
 unique(await siblings(env, space, parent), filename)
 let payload: Item = { space, parent, type: 'file', name: filename, createdBy: w.email, createdAt: at, updatedAt: at, restricted: true, noDownload: false, grants: [], trash: null, versions: [], current: null }
 for (const { revision, bytes, inspected } of originals) {
  await protect(env, s, { space, parent, name: filename }, bytes)
  await retain(env, bytes, inspected)
  const source: DropboxSource = { provider: 'Dropbox', file: sourceId, revision: revision.id, modifiedAt: revision.modifiedAt }
  const { id, checksum, size, mediaType, preview, text, parser, actor } = inspected
  const version: FileVersion = { id, filename, checksum, size, mediaType, preview, text, parser, at, actor, arrival: 'migration', name: '', source }
  payload = await versionPublication(env, p, payload, version)
 }
 insist(new TextEncoder().encode(JSON.stringify(payload)).length < 750_000, 'dropbox_history_metadata_too_large', 413)
 const item = fresh('item', payload)
 return { item, ctx: { ...p, chain: [...p.chain, item], state: descend(p.state, item, w, []) } }
}
// Resumable uploads (TRANSFER-001). A browser or client opens an upload session for a new file in a folder or a new
// version of a file, sends the bytes as numbered parts to an R2 multipart upload, and completes it. Parts already
// received survive a lost connection, a reload or a restart: choosing the same file again in the same place resumes
// the open session and sends only the missing parts. Completion verifies every byte before the file appears.
export const PART = 8 * 1024 * 1024, MAX = 4 * 1024 ** 3
type Target = { space: string; parent: string | null; item: string | null }
export type Upload = Target & { filing?: Item['filing']; owner: string; device?: string; guestLink?: string; partChecksums?: string[]; name: string; size: number; lastModified: number; checksum: string | null; partSize: number; key: string; multipart: string; state: 'open' | 'complete'; result?: { item: string; version: string }; createdAt: string; expiresAt: string }
type Part = { upload: string; n: number; etag: string; size: number }
const count = (u: Upload) => Math.ceil(u.size / u.partSize)
const expected = (u: Upload, n: number) => n < count(u) ? u.partSize : u.size - (count(u) - 1) * u.partSize
const parts = (env: Bindings, key: string) => where<Part>(env, 'upload-part', '$.upload', key)
const deviceOf = (s?: Session) => (s as (Session & { device?: string }) | undefined)?.device
const expired = (u: Upload) => Date.parse(u.expiresAt) <= Date.now()
const sha256 = /^[0-9a-f]{64}$/
// Guest reservations belong to one invitation and verified email, including after re-verification.
const owns = (w: Who, u: Upload, s?: Session) => u.owner === w.email && u.guestLink === w.guest?.link && u.device === deviceOf(s)
export async function readUploadBody(request: Request, max: number, code: string) {
 insist(request.body && Number(request.headers.get('content-length') ?? 0) <= max, code)
 const reader = request.body.getReader(), bytes = new Uint8Array(max)
 let size = 0
 for (;;) {
  const { done, value } = await reader.read()
  if (done) return bytes.subarray(0, size)
  if (size + value.length > max) { await reader.cancel(); throw new ChestError(code) }
  bytes.set(value, size); size += value.length
 }
}
// The person may still add to the place (or replace the file) on every request, not only when the session opened.
async function allowedTarget(env: Bindings, w: Who, t: { space?: unknown; parent?: unknown; item?: unknown }) {
 if (typeof t.item === 'string' && t.item) { const ctx = await context(env, w, t.item), item = ctx.chain.at(-1)!; demand(ctx, 'contribute'); insist(item.payload.type === 'file', 'not_a_file'); return { ctx, target: { space: ctx.space.id, parent: item.payload.parent, item: item.id } } }
 const ctx = await place(env, w, t.space, t.parent); return { ctx, target: { space: ctx.space.id, parent: folderOf(ctx), item: null } }
}
async function mine(env: Bindings, w: Who, key: string, s?: Session) {
 const row = await maybe<Upload>(env, 'upload', key); if (!row || !owns(w, row.payload, s)) throw new ChestError('not_found', 404)
 return row
}
async function view(env: Bindings, row: Row<Upload>) {
 const u = row.payload, done = (await parts(env, row.id)).map(p => p.payload)
 return { id: row.id, name: u.name, size: u.size, partSize: u.partSize, parts: done.map(p => p.n).sort((a, b) => a - b), received: u.device && u.state === 'complete' ? u.size : done.reduce((n, p) => n + p.size, 0), state: u.state, result: u.result ?? null, target: { space: u.space, parent: u.parent, item: u.item }, createdAt: u.createdAt, expiresAt: u.expiresAt }
}
export async function begin(env: Bindings, s: Session, w: Who, input: any, queueId?: string) {
 const { target, ctx } = await allowedTarget(env, w, input), value = name(input.name), size = input.size, lastModified = Number.isSafeInteger(input.lastModified) ? input.lastModified : 0
 insist(Number.isSafeInteger(size) && size > 0, 'invalid_size'); insist(size <= MAX, 'file_too_large', 413)
 insist(input.checksum === undefined || (typeof input.checksum === 'string' && sha256.test(input.checksum)), 'invalid_checksum')
 const device = deviceOf(s)
 insist(!device || (queueId && input.checksum && !target.item), 'invalid_device_upload')
 // A retry after a lost begin or complete response finds the very same reservation.
 const key = device ? `device-upload-${await digest(new TextEncoder().encode(`${device}:${queueId}`))}` : id()
 const prior = device ? await maybe<Upload>(env, 'upload', key) : null
 if (prior) {
  const u = prior.payload
  insist(u.owner === w.email && u.device === device && u.space === target.space && u.parent === target.parent && u.name === value && u.size === size && u.checksum === input.checksum, 'upload_identity_mismatch', 409)
  if (u.state === 'complete' || !expired(u)) return view(env, prior)
 }
 const partChecksums: unknown = w.guest ? input.partChecksums : undefined
 if (w.guest) insist(Array.isArray(partChecksums) && partChecksums.length === Math.ceil(size / PART) && partChecksums.every(hash => typeof hash === 'string' && sha256.test(hash)), 'invalid_part_checksums')
 const checksums = partChecksums as string[] | undefined
 const candidates = device ? [] : (await where<Upload>(env, 'upload', '$.owner', w.email)).filter(({ payload: u }) =>
  owns(w,u) && !expired(u) && u.space === target.space && u.parent === target.parent && u.item === target.item &&
  u.name === value && u.size === size && u.lastModified === lastModified)
 const matching = candidates.filter(({ payload: u }) =>
  !checksums || (u.checksum === (input.checksum ?? null) && checksums.every((hash, index) => hash === u.partChecksums?.[index])))
 if (!target.item) {
  const children = await siblings(env, target.space, target.parent)
  // A reload after a lost completion response can recover the same result, while it is still in this folder.
  const completed = w.guest && matching.find(({ payload: u }) => u.state === 'complete' && children.some(child => child.id === u.result?.item && child.payload.name === value && !child.payload.restricted))
  if (completed) return status(env, w, completed.id)
  unique(children, value)
 }
 const open = matching.find(r => r.payload.state === 'open')
 insist(!w.guest || open || !candidates.some(({ payload: u }) => u.state === 'open' && u.partChecksums), 'upload_file_changed', 409)
 const existingItem = target.item ? ctx.chain.at(-1)!.payload : {type:'file',createdBy:w.email} as Item
 // Reservations have no trusted media type yet. A scan-intake reservation may defer missing values;
 // completion inspects actual bytes and applies the folder rule before publishing any file.
 const filing = (await prepareFiling(env,ctx,existingItem,input,w.email,!!effectiveGovernance(ctx,existingItem)?.scanIntake)).filing
 if (open) {
  const updated=next(open,{...open.payload,filing});await commit(env,s,[{row:updated,previous:open}],{fences:ctx.fences});return view(env,updated)
 }
 const oldParts = prior ? await parts(env, key) : []
 const staging = `uploads/${device ? id() : key}`, multipart = await env.BLOBS.createMultipartUpload(staging), at = now()
 const row = fresh<Upload>('upload', { ...target, filing, owner: w.email, device, guestLink: w.guest?.link, partChecksums: checksums, name: value, size, lastModified, checksum: input.checksum ?? null, partSize: PART, key: staging, multipart: multipart.uploadId, state: 'open', createdAt: at, expiresAt: new Date(Date.now() + 6 * day).toISOString() }, key)
 try {
  await commit(env, s, [{ row, previous: prior ?? undefined }, ...oldParts.map(p => ({ row: p, previous: p, remove: true }))], { fences:ctx.fences, audits: [{ action: 'upload.begin', object: key, detail: { ...target, size } }] })
 } catch (error) {
  const persisted = await maybe<Upload>(env, 'upload', key).catch(() => row)
  if (persisted?.revision !== row.revision) await multipart.abort().catch(() => {})
  throw error
 }
 if (prior) {
  await env.BLOBS.resumeMultipartUpload(prior.payload.key, prior.payload.multipart).abort().catch(() => {})
  await env.BLOBS.delete(prior.payload.key).catch(() => {})
 }
 return view(env, row)
}
export async function status(env: Bindings, w: Who, key: string, s?: Session) {
 const row = await mine(env, w, key, s), u = row.payload
 if (u.device) await allowedTarget(env, w, u)
 if (w.guest) {
  if (u.result) demand(await context(env, w, u.result.item), 'view')
  else {
   insist(u.partChecksums && !expired(u), 'upload_expired', 410)
   await allowedTarget(env, w, u)
  }
 }
 return view(env, row)
}
export async function receive(env: Bindings, s: Session, w: Who, key: string, n: number, request: Request) {
 const row = await mine(env, w, key, s), u = row.payload; insist(u.state === 'open', 'upload_complete', 409); insist(!expired(u), 'upload_expired', 410)
 insist(Number.isSafeInteger(n) && n >= 1 && n <= count(u), 'invalid_part')
 if (w.guest) insist(u.partChecksums, 'upload_expired', 410)
 const { ctx } = await allowedTarget(env, w, u)
 const length = Number(request.headers.get('content-length') ?? -1); insist(length === -1 || length === expected(u, n), 'part_size')
 const bytes = await readUploadBody(request, expected(u, n), 'part_size'); insist(bytes.length === expected(u, n), 'part_size')
 if (u.partChecksums) insist(await digest(bytes) === u.partChecksums[n - 1], 'checksum_mismatch')
 const sent = await env.BLOBS.resumeMultipartUpload(u.key, u.multipart).uploadPart(n, bytes), previous = await maybe<Part>(env, 'upload-part', `${key}:${n}`)
 const part: Part = { upload: key, n, etag: sent.etag, size: bytes.length }
 await commit(env, s, previous ? [{ row: next(previous, part), previous }] : [{ row: fresh('upload-part', part, `${key}:${n}`) }], { fences: [row, ...ctx.fences] })
 return view(env, row)
}
// Completing twice never makes a second file: the session closes in the same batch that publishes the file.
export async function complete(env: Bindings, s: Session, w: Who, key: string) {
 const row = await mine(env, w, key, s), u = row.payload
 if (u.state === 'complete') return w.guest || u.device ? status(env, w, key, s) : view(env, row)
 if (w.guest) insist(u.partChecksums && !expired(u), 'upload_expired', 410)
 if (u.device) insist(!expired(u), 'upload_expired', 410)
 const { target } = await allowedTarget(env, w, u), received = (await parts(env, key)).sort((a, b) => a.payload.n - b.payload.n)
 insist(received.length === count(u) && received.every((p, i) => p.payload.n === i + 1 && p.payload.size === expected(u, i + 1)), 'upload_incomplete', 409)
 if (!await env.BLOBS.head(u.key)) await env.BLOBS.resumeMultipartUpload(u.key, u.multipart).complete(received.map(p => ({ partNumber: p.payload.n, etag: p.payload.etag })))
 const closing = (made: Row<Item>): Op[] => [{ row: next(row, { ...u, state: 'complete', result: { item: made.id, version: made.payload.current! } }), previous: row }, ...received.map(p => ({ row: p, previous: p, remove: true }))]
 let small: Uint8Array | undefined, version: FileVersion | undefined
 if (u.size <= SMALL) {
  const blob = await env.BLOBS.get(u.key); insist(blob, 'blob_missing', 503); small = new Uint8Array(await blob.arrayBuffer()); insist(small.length === u.size, 'size_mismatch')
 } else {
  const { checksum, size } = await streamDigest(env, u.key); insist(size === u.size, 'size_mismatch'); insist(!u.checksum || u.checksum === checksum, 'checksum_mismatch')
  const head = await env.BLOBS.get(u.key, { range: { offset: 0, length: 1024 } }); insist(head, 'blob_missing', 503)
  const kind = signature(new Uint8Array(await head.arrayBuffer()), size) ?? { mediaType: 'application/octet-stream', preview: 'unsupported' }
  await custody(env, u.key, checksum, size, kind.mediaType, {filename:u.name,actor:w.email})
  version = { id: id(), filename: u.name, checksum, size, ...kind, text: '', parser: 'chest:signature-only:1', at: now(), actor: s.operator.email, arrival: 'upload', name: '', device: u.device }
 }
 const input = { ...(u.filing ? { schema:u.filing.schema, fields:u.filing.fields, owner:u.filing.owner } : {}), checksum: u.checksum ?? undefined, size: u.size }
 if (u.item) await addVersion(env, s, w, u.item, small ?? null, { ...input, filename: u.name }, 'upload', { version, ops: closing })
 else await createItem(env, s, w, { ...input, space: target.space, parent: target.parent, name: u.name, type: 'file', device: u.device }, 'upload', small, { version, ops: closing })
 await env.BLOBS.delete(u.key)
 return view(env, (await maybe<Upload>(env, 'upload', key))!)
}
export async function cancel(env: Bindings, s: Session, w: Who, key: string) {
 const row = await mine(env, w, key, s), u = row.payload; insist(u.state === 'open', 'upload_complete', 409)
 try { await env.BLOBS.resumeMultipartUpload(u.key, u.multipart).abort() } catch { /* already completed or expired at R2 */ }
 await env.BLOBS.delete(u.key)
 await commit(env, s, [{ row, previous: row, remove: true }, ...(await parts(env, key)).map(p => ({ row: p, previous: p, remove: true }))], { audits: [{ action: 'upload.cancel', object: key, detail: { name: u.name, size: u.size } }] })
 return { id: key, state: 'cancelled' }
}
// Open uploads in one place, for the folder page: what was received and how to continue.
export async function unfinished(env: Bindings, w: Who, t: { space?: string; parent?: string | null; item?: string | null }) {
 const rows = (await where<Upload>(env, 'upload', '$.owner', w.email)).filter(r => owns(w,r.payload) && (!w.guest || r.payload.partChecksums) && r.payload.state === 'open' && !expired(r.payload) && (t.item ? r.payload.item === t.item : !r.payload.item && r.payload.parent === (t.parent ?? null) && (t.parent || r.payload.space === t.space)))
 return Promise.all(rows.map(r => view(env, r)))
}
