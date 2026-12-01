import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { assertContent } from '../content-security/scan'
import { guardDownload } from '../upload-protection/guard'
import { decode, get } from '../store'
import { ChestError, insist, now, type Row } from '../model'
import { allowed, context, demand, everything, start, who, type Entry } from './access'
import { addVersion, bytes, createItem, move, rename, siblings } from './items'
import { trash, trashItem } from './trash'
import { name, personalId, type Item } from './model'
import { commit, fresh, maybe, next } from './repo'
import { personal, visibleSpaces } from './spaces'
import { androidOfflineGrant, type Device } from './devices'
import { SMALL } from '../blobs'
import { conflictKey, type SyncConflict } from '../sync-repair/model'
// The sync protocol a desktop or mobile client speaks with its device credential: enumerate what the person can see,
// read the ordered change journal from a cursor, hydrate original bytes (ranges allowed), and send new files, new
// versions, renames, moves and deletions. A save based on an outdated version keeps both: the remote version stays
// current and the client's bytes become a named conflict copy beside it. Every call uses current access.
const offlineMaxBytes = 16 * 1024 * 1024
const view = (e: Entry) => { const v = e.row.payload.versions.find(v => v.id === e.row.payload.current)
 return { id: e.row.id, space: e.space.id, parent: e.row.payload.parent, type: e.row.payload.type, name: e.row.payload.name, updatedAt: e.row.payload.updatedAt, role: e.state.role, download: allowed(e, 'download'), version: v ? { id: v.id, checksum: v.checksum, size: v.size, mediaType: v.mediaType, arrival: v.arrival } : null } }
const head = async (env: Bindings) => Number((await env.DB.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM chest_changes').first<{ seq: number }>())!.seq)

const deviceId = (s: Session) => (s as Session & { device: string }).device
const deviceFolder = (device: string) => `backup-device:${device}`
const backupView = (row: Row<Item>) => ({ id: row.id, name: row.payload.name, device: row.payload.backup!.device, lastSuccess: row.payload.backup!.lastSuccess })
const backupEntry = (row: Row<Item>) => ({ id: row.id, revision: row.revision, version: row.payload.current })

// A restore can use any of the person's devices. Only the enrolling device can
// publish to the backup, and only while it remains under that device in My files.
async function backupScope(env: Bindings, s: Session, w: Awaited<ReturnType<typeof who>>, folder: string, key = folder, write = false) {
 const ctx = await context(env, w, key)
 const [container, source] = ctx.chain, backup = source?.payload.backup
 insist(ctx.space.payload.kind === 'personal' && ctx.space.payload.owner === s.operator.email &&
  source?.id === folder && backup && container?.id === deviceFolder(backup.device) && (!write || backup.device === deviceId(s)), 'not_found', 404)
 demand(ctx, write ? 'contribute' : 'view')
 return ctx
}

const unusedBackupName = (space: string, parent: string | null, value: string) => [{
 sql: "INSERT INTO chest_assert(ok) SELECT NOT EXISTS(SELECT 1 FROM chest_records WHERE kind='item' AND json_extract(payload,'$.space')=? AND json_extract(payload,'$.parent') IS ? AND json_extract(payload,'$.trash') IS NULL AND lower(json_extract(payload,'$.name'))=lower(?))",
 params: [space, parent, value],
}]

export async function enrolBackup(env: Bindings, s: Session, input: { source?: string; name?: string; folder?: string }) {
 const value = name(input?.name), source = input?.source
 insist(typeof source === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(source), 'invalid_backup_source')
 const device = deviceId(s), key = `backup:${device}:${source}`, parent = deviceFolder(device)
 insist(input.folder === undefined || input.folder === key, 'backup_state_scope_mismatch', 409)
 const existing = await maybe<Item>(env, 'item', key)
 const w = await who(env, s)
 if (existing) {
  await backupScope(env, s, w, key, key, true)
  return backupView(existing)
 }
 insist(input.folder === undefined, 'backup_folder_missing', 404)
 const space = (await personal(env, s)).id
 let container = await maybe<Item>(env, 'item', parent)
 if (!container) {
  const enrolled = await get<Device>(env, 'device', device)
  const label = name(enrolled.payload.name.replace(/[\x00-\x1f\x7f/\\]/g, ' ').trim().replace(/^\.{1,2}$/, '') || 'Computer')
  const taken = (await siblings(env, space, null)).some(row => row.payload.name.toLowerCase() === label.toLowerCase())
  const title = taken ? `${label} (${device.slice(0, 8)})` : label
  container = await createItem(env, s, w, { space, name: title, type: 'folder' }, 'sync client', undefined, { key: parent, preconditions: unusedBackupName(space, null, title) })
 }
 insist(container.payload.space === space && !container.payload.parent, 'backup_device_folder_moved', 409)
 const row = await createItem(env, s, w, { parent, name: value, type: 'folder' }, 'sync client', undefined, {
  key, backup: { backup: { device, lastSuccess: null } },
  fences: [container], preconditions: unusedBackupName(space, parent, value),
 })
 return backupView(row)
}

export async function completeBackup(env: Bindings, s: Session, folder: string, input: { cursor?: number }) {
 const ctx = await backupScope(env, s, await who(env, s), folder, folder, true), previous = ctx.chain[1]
 const cursor = input?.cursor
 insist(Number.isSafeInteger(cursor) && cursor! >= 0 && cursor! <= await head(env), 'invalid_cursor')
 const row = next(previous, { ...previous.payload, backup: { ...previous.payload.backup!, lastSuccess: now() } })
 await commit(env, s, [{ row, previous }], { fences: ctx.fences, preconditions: [{
  sql: "INSERT INTO chest_assert(ok) SELECT NOT EXISTS(SELECT 1 FROM chest_changes WHERE seq>? AND space IN (?,'erased'))",
  params: [cursor, ctx.space.id],
 }], audits: [{ action: 'device.backup.complete', object: folder }] })
 return backupView(row)
}

export async function backupFolders(env: Bindings, s: Session) {
 const rows = await env.DB.prepare(`SELECT f.*, json_extract(d.payload,'$.name') AS deviceName
  FROM chest_records f JOIN chest_records d ON d.id=json_extract(f.payload,'$.parent') AND d.kind='item'
  WHERE f.kind='item' AND json_extract(f.payload,'$.space')=? AND json_type(f.payload,'$.backup')='object'
  AND d.id='backup-device:'||json_extract(f.payload,'$.backup.device')
  AND json_extract(d.payload,'$.space')=? AND json_extract(d.payload,'$.parent') IS NULL
  AND json_extract(f.payload,'$.trash') IS NULL AND json_extract(d.payload,'$.trash') IS NULL
  ORDER BY json_extract(f.payload,'$.name'),f.id`).bind(personalId(s.operator.email), personalId(s.operator.email)).all()
 return rows.results.map(row => ({ ...backupView(decode<Item>(row)), deviceName: String(row.deviceName) }))
}

export async function tree(env: Bindings, s: Session, url: URL) {
 const latest = await head(env), cursor = Number(url.searchParams.get('cursor') ?? latest), after = url.searchParams.get('after') ?? '', limit = Number(url.searchParams.get('limit') ?? 500), space = url.searchParams.get('space') ?? ''
 insist(Number.isSafeInteger(cursor) && cursor >= 0 && cursor <= latest && Number.isSafeInteger(limit) && limit >= 1 && limit <= 500 && after.length <= 200 && space.length <= 200, 'invalid_cursor')
 const folder = url.searchParams.get('backup'), w = await who(env, s)
 const scope = folder ? await backupScope(env, s, w, folder) : null
 const query = scope ? env.DB.prepare(`WITH RECURSIVE descendants(id) AS (
  SELECT ? UNION SELECT r.id FROM chest_records r JOIN descendants d ON json_extract(r.payload,'$.parent')=d.id
  WHERE r.kind='item' AND json_extract(r.payload,'$.space')=? AND json_extract(r.payload,'$.trash') IS NULL
 ) SELECT id FROM descendants WHERE id>? ORDER BY id LIMIT ?`).bind(folder, scope.space.id, after, limit+1)
 : space ? env.DB.prepare("SELECT id FROM chest_records WHERE kind='item' AND json_extract(payload,'$.space')=? AND id>? ORDER BY id LIMIT ?").bind(space,after,limit+1)
 : env.DB.prepare("SELECT id FROM chest_records WHERE kind='item' AND id>? ORDER BY id LIMIT ?").bind(after,limit+1)
 const rows = (await query.all()).results as { id: string }[]
 const page = rows.slice(0,limit), all = await everything(env, w, page.map(r=>r.id)), entries = page.map(r=>all.get(r.id)).filter((e): e is Entry => !!e && !!e.state.role && !e.state.trash)
 if (scope && page.length) {
  const root = all.get(folder!)
  const inBackup = (entry: Entry) => {
   let current: Entry | undefined = entry
   while (current && current.space.id === scope.space.id) {
    if (current === root) return true
    current = all.get(current.row.payload.parent ?? '')
   }
   return false
  }
  insist(root?.row.revision === scope.chain[1].revision && entries.length === page.length && entries.every(inBackup), 'backup_tree_changed_or_inaccessible', 409)
 }
 const spaces = new Map(entries.map(e => [e.space.id, { id: e.space.id, name: e.space.payload.kind === 'personal' ? (e.space.payload.owner === s.operator.email ? 'My files' : 'Shared with me') : e.space.payload.name, kind: e.space.payload.kind }]))
 const result = { cursor, next: rows.length > limit ? page.at(-1)!.id : null, spaces: [...spaces.values()] }
 if (scope) return { ...result, items: entries.map(e => ({ ...view(e), revision: e.row.revision, managed: e.row.payload.backupFolder === folder })) }
 if (url.searchParams.get('offline') !== '1') return { ...result, items: entries.map(view) }
 const items = entries.flatMap(entry => {
  const item = view(entry)
  if (!item.download || !item.version || item.version.size > offlineMaxBytes) return []
  const names = [item.name]
  for (let parent = item.parent; parent;) {
   const ancestor = all.get(parent)
   if (!ancestor || !allowed(ancestor, 'view')) break
   names.unshift(ancestor.row.payload.name)
   parent = ancestor.row.payload.parent
  }
  return [{ ...item, offlinePath: [spaces.get(item.space)!.name, ...names].join(' / ') }]
 })
 return { ...result, items }
}
export async function uploadDestinations(env: Bindings, s: Session, url: URL) {
 const w = await who(env, s), after = url.searchParams.get('after') ?? ''
 insist(after.length <= 200, 'invalid_cursor')
 if (!after) await personal(env, s)
 const roots = after ? [] : (await visibleSpaces(env, w)).filter(space => allowed({ space, state: start(space.payload, w) }, 'contribute'))
 const rows = (await env.DB.prepare("SELECT id FROM chest_records WHERE kind='item' AND json_extract(payload,'$.type')='folder' AND id>? ORDER BY id LIMIT 201").bind(after).all()).results as { id: string }[]
 const page = rows.slice(0, 200), all = await everything(env, w, page.map(row => row.id))
 const destinations: { space: string; parent: string | null; label: string }[] = roots.map(space => ({ space: space.id, parent: null, label: space.payload.name }))
 for (const { id } of page) {
  const entry = all.get(id)
  if (!entry || entry.state.trash || !allowed(entry, 'contribute')) continue
  const names = [entry.row.payload.name]
  for (let parent = entry.row.payload.parent; parent;) {
   const ancestor = all.get(parent)
   if (!ancestor || !allowed(ancestor, 'view')) break
   names.unshift(ancestor.row.payload.name)
   parent = ancestor.row.payload.parent
  }
  const space = entry.space
  const root = allowed({ space, state: start(space.payload, w) }, 'view') ? space.payload.name : 'Shared with me'
  destinations.push({ space: space.id, parent: id, label: [root, ...names].join(' / ') })
 }
 return { destinations, next: rows.length > page.length ? page.at(-1)!.id : null }
}
export async function changes(env: Bindings, s: Session, url: URL) {
 const cursor = Number(url.searchParams.get('cursor') ?? '0'); insist(Number.isSafeInteger(cursor) && cursor >= 0, 'invalid_cursor')
 const latest = await head(env); if (cursor > latest) return { resync: true, cursor: latest, changes: [] }
 const until = Number(url.searchParams.get('until') ?? latest); insist(Number.isSafeInteger(until) && until >= cursor && until <= latest, 'invalid_cursor')
 const window = (await env.DB.prepare('SELECT item,seq,kind FROM chest_changes WHERE seq>? AND seq<=? ORDER BY seq LIMIT 501').bind(cursor,until).all()).results as { item: string; seq: number; kind: string }[]
 const consumed = window.slice(0,500), merged = new Map<string,{item:string;seq:number;kinds:string}>()
 for(const row of consumed){const previous=merged.get(row.item);merged.set(row.item,{item:row.item,seq:row.seq,kinds:previous?`${previous.kinds},${row.kind}`:row.kind})}
 const rows = [...merged.values()]
 const all = await everything(env, await who(env, s), rows.map(r=>r.item)), result = rows.map(r => {
  const e = all.get(r.item), access = r.kinds.split(',').includes('access')
  // A space's membership or settings changed (or an item went away): rescan that space, or drop the item.
  if (!e) return access && !r.kinds.includes('erase') ? { id: r.item, state: 'rescan' } : { id: r.item, state: 'removed' }
  if (!e.state.role || e.state.trash) return { id: r.item, state: 'removed' }
  return { id: r.item, state: 'present', rescan: access && e.row.payload.type === 'folder', item: view(e) }
 })
 return { cursor: consumed.length ? consumed.at(-1)!.seq : until, until, more: window.length > 500, changes: result }
}
export async function hydrate(env: Bindings, s: Session, key: string, url: URL, request: Request) {
 const w = await who(env, s), params = url.searchParams, backup = params.get('backup')
 if (backup) await backupScope(env, s, w, backup, key)
 const folder = params.get('folder'), path = params.get('path')
 const scoped = folder !== null || path !== null
 if (scoped) insist(folder && path && params.get('version'), 'invalid_snapshot')
 const version = params.get('version') ?? (await get<Item>(env, 'item', key)).payload.current
 insist(version, 'not_a_file')
 return bytes(env, s, w, key, version, true, request.headers.get('range'), 'sync.hydrate',
  scoped ? { folder: folder!, path: path! } : undefined)
}
async function offlineVersion(env: Bindings, s: Session, key: string, url: URL) {
 const w = await who(env, s), ctx = await context(env, w, key)
 demand(ctx, 'download')
 const item = ctx.chain.at(-1)!, version = item.payload.versions.find(v => v.id === url.searchParams.get('version'))
 insist(version, 'version_not_found', 404)
 insist(version.size <= offlineMaxBytes, 'offline_file_too_large', 413)
 return { w, item, version }
}
export async function checkOffline(env: Bindings, s: Session, key: string, url: URL) {
 await androidOfflineGrant(env, s)
 const { item, version } = await offlineVersion(env, s, key, url)
 await guardDownload(env, s, item)
 await assertContent(env, version.checksum)
 return { available: true }
}
export async function pinOffline(env: Bindings, s: Session, key: string, url: URL) {
 const grant = await androidOfflineGrant(env, s), { w, version } = await offlineVersion(env, s, key, url)
 const response = await bytes(env, s, w, key, version.id, true, null, 'sync.offline.download')
 const headers = new Headers(response.headers)
 headers.set('x-chest-offline-issued-at', String(grant.issuedAt))
 headers.set('x-chest-offline-expires-at', String(grant.expiresAt))
 return new Response(response.body, { status: response.status, headers })
}
// The copy is named after the device that made it; a second copy from the same device in the same folder is numbered.
const conflictName = (name: string, device: string, taken: Set<string>) => {
 const dot = name.lastIndexOf('.'), hasExtension = dot > 0 && name.length - dot <= 32
 const stem = hasExtension ? name.slice(0, dot) : name, ext = hasExtension ? name.slice(dot) : ''
 const from = device.replace(/[\x00-\x1f\/\\]/g, ' ').slice(0, 60)
 for (let n = 1; ; n++) {
  const suffix = ` (conflicted copy${n > 1 ? ` ${n}` : ''} from ${from})${ext}`
  const copy = stem.slice(0, 240 - suffix.length).trimEnd() + suffix
  if (!taken.has(copy.toLowerCase())) return copy
 }
}
export async function upload(env: Bindings, s: Session, key: string, request: Request, folder: string | null) {
 const w = await who(env, s), base = request.headers.get('if-match'), device = deviceId(s)
 if (folder) {
  const ctx = await backupScope(env, s, w, folder, key, true), item = ctx.chain.at(-1)!
  insist(item.payload.backupFolder === folder, 'not_found', 404)
  insist(base === item.revision, 'backup_item_changed', 409)
  return backupEntry(await addVersion(env, s, w, key, await backupBytes(request), { device }, 'sync client', { expectedRevision: base, fences: ctx.fences }))
 }
 const body = new Uint8Array(await request.arrayBuffer())
 const ctx = await context(env, w, key), item = ctx.chain.at(-1)!; demand(ctx, 'contribute'); insist(item.payload.type === 'file', 'not_a_file'); insist(base, 'base_version_required', 428)
 if (base === item.payload.current) return { conflict: false, item: (await addVersion(env, s, w, key, body, { device }, 'sync client', { expectedVersion: base })).id }
 insist(item.payload.versions.some(v => v.id === base), 'unknown_base_version', 409)
 const deviceName = (await get<{ name: string }>(env, 'device', device)).payload.name
 const copy = await createItem(env, s, w, { space: item.payload.space, parent: item.payload.parent, name: conflictName(item.payload.name, deviceName, new Set((await siblings(env, item.payload.space, item.payload.parent)).map(r => r.payload.name.toLowerCase()))), device }, 'conflict copy', body, {
  conflictSource: item,
  fences: ctx.fences,
  ops: row => [{ row: fresh<SyncConflict>('sync-conflict', {
   owner: s.operator.email, device, item: key, offlineVersion: row.payload.current!,
  }, conflictKey(row.id)) }],
 })
 return { conflict: true, current: item.payload.current, kept: copy.id }
}
async function backupBytes(request: Request) {
 insist(Number(request.headers.get('content-length') ?? 0) <= SMALL, 'backup_file_too_large', 413)
 const reader = request.body?.getReader()
 if (!reader) return new Uint8Array(0)
 const chunks: Uint8Array[] = []
 let size = 0
 try {
  for (;;) {
   const { value, done } = await reader.read()
   if (done) break
   size += value.length
   insist(size <= SMALL, 'backup_file_too_large', 413)
   chunks.push(value)
  }
 } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
 const data = new Uint8Array(size)
 let offset = 0
 for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length }
 return data
}
export async function create(env: Bindings, s: Session, url: URL, request: Request) {
 const q = url.searchParams, type = q.get('type') === 'folder' ? 'folder' : 'file', folder = q.get('backup')
 if (folder) {
  const w = await who(env, s), parent = q.get('parent'), value = name(q.get('name'))
  insist(parent, 'invalid_parent')
  const ctx = await backupScope(env, s, w, folder, parent, true)
  insist(parent === folder || ctx.chain.at(-1)!.payload.backupFolder === folder, 'not_found', 404)
  return backupEntry(await createItem(env, s, w, { parent, name: value, type, device: deviceId(s) }, 'sync client', type === 'file' ? await backupBytes(request) : undefined, {
   backup: { backupFolder: folder }, fences: ctx.fences, preconditions: unusedBackupName(ctx.space.id, parent, value),
  }))
 }
 const body = type === 'file' ? new Uint8Array(await request.arrayBuffer()) : undefined
 const row = await createItem(env, s, await who(env, s), { space: q.get('space'), parent: q.get('parent'), name: q.get('name'), type, device: (s as any).device }, 'sync client', body)
 return { item: row.id, version: row.payload.current }
}
export async function relocate(env: Bindings, s: Session, key: string, url: URL) {
 const q = url.searchParams, w = await who(env, s); let row: Row<Item> | undefined
 if (q.has('name')) row = await rename(env, s, w, key, { name: q.get('name') })
 if (q.has('parent') || q.has('space')) row = await move(env, s, w, key, { space: q.get('space') ?? undefined, parent: q.get('parent') || null })
 if (!row) throw new ChestError('nothing_to_change')
 return { item: row.id, parent: row.payload.parent, name: row.payload.name }
}
export async function remove(env: Bindings, s: Session, key: string, request: Request, folder: string | null) {
 const w = await who(env, s)
 if (folder) {
  const ctx = await backupScope(env, s, w, folder, key, true), item = ctx.chain.at(-1)!, revision = request.headers.get('if-match')
  insist(item.payload.backupFolder === folder, 'not_found', 404)
  insist(revision === item.revision, 'backup_item_changed', 409)
  await trashItem(env, s, w, key, { revision, fences: ctx.fences })
 } else await trash(env, s, w, key)
 return { trashed: true }
}
