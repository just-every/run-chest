import type { Bindings } from '../../auth.server'
import { meterOriginal } from '../administration/egress'
import { facts } from '../audit/journal'
import { identityRedactor } from '../audit/privacy'
import { serve } from '../blobs'
import { one, streaming, zip64, zip64Size, type ZipEntry } from '../bulk/zip'
import { activity } from '../content-security/activity'
import { ChestError, id, insist, now, type Version } from '../model'
import { passwordAdmission } from './capability'
import { guestIdentity, verifyPage } from './guest-links'
import { publicVersion } from './link-snapshots'
import type { FileVersion, PublicLink } from './model'
import { fileThrough, reachable, resolveLink, resolveLinkRecord, type Resolved } from './public-links'
import { maybe, next } from './repo'
import { passwordPage, refusedLink } from './ui-public'

type Member = { item: string; path: string; version: FileVersion }
type Exclusion = { item: string; path: string; reason: 'download_restricted' }
const checkEveryBytes = 128 * 1024 ** 2
const checkEveryMs = 5000

async function admission(env: Bindings, request: Request, r: Resolved) {
 const isPublic = !r.link.payload.audience || r.link.payload.audience === 'public'
 const guest = isPublic ? null : await guestIdentity(env, request, r)
 const actor = isPublic ? 'anyone with the link' : guest?.email
 const password = r.link.payload.password
 const unlock = password && actor ? await passwordAdmission(env, request, r.link.id, password.hash) : null
 return { actor, locked: !!password && !unlock, fences: [...r.fences, ...(guest ? [guest.session] : []), ...(unlock ? [unlock] : [])] }
}

// A valid folder name can start with a Windows drive prefix. Keep it in the
// archive under a relative component so extraction never treats it as a drive.
const archiveRoot = (name: string) => /^[A-Z]:/i.test(name) ? `Shared folder/${name}` : name

async function archiveStream(env: Bindings, request: Request, r: Resolved, actor: string, members: Member[], excluded: Exclusion[], manifestName: string, manifest: Uint8Array) {
 async function currentLink() {
  const link = await maybe<PublicLink>(env, 'public-link', r.link.id)
  insist(link, 'link_unavailable', 410)
  // The archive already used its slot. Other downloads reaching the limit do
  // not end this stream, but revocation, expiry and permission changes do.
  const current = await resolveLinkRecord(env, link, { startedDownload: true })
  insist(!('refused' in current) && !current.state.noDownload, 'link_unavailable', 410)
  const access = await admission(env, request, current)
  insist(access.actor === actor && !access.locked, 'link_unavailable', 410)
  return current
 }
 async function authorizedFile(current: Resolved, entry: Member | Exclusion) {
  const file = await fileThrough(env, current, entry.item, 'reason' in entry)
  insist(file, 'archive_member_unavailable', 410)
  const version = publicVersion(file.row, current.link.payload)
  insist(version && (!('version' in entry) || version.id === entry.version.id), 'archive_member_unavailable', 410)
  const pinned = current.link.payload.snapshot?.find(f => f.item === entry.item)
  const relative = pinned ? pinned.path.replaceAll(' / ', '/') + pinned.name : file.below.map(row => row.payload.name).join('/')
  insist(`${archiveRoot(current.root.payload.name)}/${relative}` === entry.path, 'archive_member_unavailable', 410)
 }
 const authorize = async (member: Member) => authorizedFile(await currentLink(), member)
 async function* entries(): AsyncGenerator<ZipEntry> {
  for (const member of members) {
   await authorize(member)
   const original = await serve(env, member.version as unknown as Version, true)
   const body = original.body!
   try {
    await authorize(member)
    async function* chunks() {
     const reader = body.getReader()
     let checkedAt = Date.now(), uncheckedBytes = 0
     try {
      while (true) {
       const chunk = await reader.read()
       if (chunk.done) break
       uncheckedBytes += chunk.value.byteLength
       if (uncheckedBytes >= checkEveryBytes || Date.now() - checkedAt >= checkEveryMs) {
        await authorize(member)
        checkedAt = Date.now()
        uncheckedBytes = 0
       }
       yield chunk.value
      }
      await authorize(member)
     } finally {
      try { await reader.cancel().catch(() => {}) } finally { reader.releaseLock() }
     }
    }
    yield { path: member.path, chunks: chunks() }
   } finally { await body.cancel().catch(() => {}) }
  }
  const current = await currentLink()
  for (const entry of excluded) await authorizedFile(current, entry)
  await currentLink()
  yield { path: manifestName, chunks: one(manifest) }
 }
 const filename = encodeURIComponent(r.root.payload.name + '.zip').replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
 const headers = {
  'content-type': 'application/zip',
  'content-disposition': `attachment; filename*=UTF-8''${filename}`,
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
 }
 const size = zip64Size([...members.map(m => ({ path: m.path, size: m.version.size })), { path: manifestName, size: manifest.byteLength }])
 return meterOriginal(env, new Response(streaming(zip64(entries())), { headers }), r.root.id, actor, 'shared folder archive', size)
}

export async function downloadFolder(env: Bindings, request: Request, secret: string) {
 const base = `/l/${secret}`
 for (let attempt = 0; attempt < 6; attempt++) {
  const r = await resolveLink(env, secret)
  if ('refused' in r) return refusedLink(r.refused)
  if (r.root.payload.type !== 'folder') return refusedLink('not_found')
  const { actor, locked, fences } = await admission(env, request, r)
  if (!actor) return verifyPage(base, '', 403)
  if (locked) return passwordPage(base, false, 401)
  if (r.state.noDownload) return refusedLink('download_off')

  const members: Member[] = [], excluded: Exclusion[] = []
  for (const { row, path, canDownload } of await reachable(env, r)) {
   const version = publicVersion(row, r.link.payload)
   if (!version) continue
   const name = `${archiveRoot(r.root.payload.name)}/${path.replaceAll(' / ', '/')}${row.payload.name}`
   if (canDownload) members.push({ item: row.id, path: name, version })
   else excluded.push({ item: row.id, path: name, reason: 'download_restricted' })
  }
  if (!members.length) return refusedLink('no_archive_members')
  const included = members.map(({ path, version }) => ({ path, version: version.id, size: version.size, sha256: version.checksum }))
  const manifest = new TextEncoder().encode(JSON.stringify({ format: 'chest-shared-folder-v1', complete: !excluded.length, included, excluded: excluded.map(({path, reason}) => ({path, reason})) }, null, 2))
  const manifestName = r.root.payload.name.toLowerCase() === 'chest-manifest.json' ? 'chest-manifest (download).json' : 'chest-manifest.json'
  const link = r.link.payload, downloads = link.downloads + 1, after = next(r.link, { ...link, downloads })
  const bytes = included.reduce((sum, file) => sum + file.size, 0)
  try {
   await activity(env, null, 'download', bytes, {
    actor, source: `link:${r.link.id}`, fences,
    // The activity batch has fenced this link revision, so only the accepted
    // request can log the activity and advance the download count together.
    async onAdmitted(unpaused, subjects) {
     const redact = await identityRedactor(env)
     const detail = await redact(JSON.stringify(facts({ version: null, link: r.link.id, format: 'zip64', downloads, limit: link.limit }, actor)))
     return [
      env.DB.prepare(`UPDATE chest_records SET payload=?,revision=? WHERE id=? AND ${unpaused}`).bind(JSON.stringify(after.payload), after.revision, after.id, subjects),
      env.DB.prepare(`INSERT INTO chest_audit SELECT ?,?,'link.download',?,?,? WHERE ${unpaused}`).bind(id(), await redact(actor), r.root.id, detail, now(), subjects),
     ]
    },
   }, members.length)
  } catch (error) {
   if (String(error).includes('CHECK constraint failed')) continue
   throw error
  }
  return archiveStream(env, request, r, actor, members, excluded, manifestName, manifest)
 }
 throw new ChestError('busy_try_again', 503)
}
