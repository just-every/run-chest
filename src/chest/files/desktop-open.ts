import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { context, demand, who, type Who } from './access'
import { ChestError, insist, text } from '../model'
import { sessionPredicate } from '../store'
import { commit } from './repo'

const desktopDevice = `SELECT c.device, json_extract(r.payload,'$.name') AS name
 FROM chest_device_credentials c JOIN chest_records r ON r.id=c.device AND r.kind='device'
 WHERE c.email=? AND c.revoked_at IS NULL
 AND json_extract(r.payload,'$.platform') IN ('macos','windows','linux','other')
 AND NOT EXISTS(SELECT 1 FROM chest_activity_pauses WHERE subject='device:'||c.device)`

export async function desktopDevices(env: Bindings, s: Session) {
 const { results } = await env.DB.prepare(desktopDevice + ' ORDER BY name, c.device').bind(s.operator.email).all<{ device: string; name: string }>()
 return results.map(row => ({ id: row.device, label: row.name }))
}

async function editableFile(env: Bindings, w: Who, key: string) {
 const ctx = await context(env, w, key), item = ctx.chain.at(-1)!
 demand(ctx, 'download')
 demand(ctx, 'contribute')
 const current = item.payload.versions.find(v => v.id === item.payload.current)
 insist(item.payload.type === 'file' && current, 'not_a_file', 404)
 insist(current.size < 20_000_000, 'desktop_file_too_large', 413)
 const { id, size, checksum } = current
 return { item: { id: item.id, name: item.payload.name, version: { id, size, checksum } }, fences: ctx.fences }
}

export async function queueDesktopOpen(env: Bindings, s: Session, w: Who, key: string, input: { device?: unknown }) {
 const { fences } = await editableFile(env, w, key)
 const device = text(input.device, 'device', 200), params = [s.operator.email, device]
 const lookup = desktopDevice + ' AND c.device=?'
 const paired = await env.DB.prepare(lookup).bind(...params).first<{ name: string }>()
 insist(paired, 'desktop_device_unavailable', 404)
 const now = Date.now()
 await commit(env, s, [], {
  fences,
  audits: [{ action: 'desktop.open', object: key, detail: { device } }],
  preconditions: [{ sql: `INSERT INTO chest_assert(ok) SELECT EXISTS(${lookup})`, params }],
  statements: [
   { sql: 'DELETE FROM chest_desktop_opens WHERE expires_at<=?', params: [now] },
   { sql: 'INSERT INTO chest_desktop_opens (device,item,expires_at) VALUES (?,?,?) ON CONFLICT(device,item) DO UPDATE SET expires_at=excluded.expires_at', params: [device, key, now + 120_000] },
  ],
 })
 return { deviceName: paired.name }
}

export async function desktopFile(env: Bindings, s: Session, key: string) {
 return (await editableFile(env, await who(env, s), key)).item
}

export async function takeDesktopOpen(env: Bindings, s: Session, device: string) {
 // Claim once for the exact device. Re-evaluate the file's ACL before returning metadata.
 const guard = sessionPredicate(s)
 const queued = await env.DB.prepare(`DELETE FROM chest_desktop_opens WHERE device=? AND item=(
  SELECT item FROM chest_desktop_opens WHERE device=? AND expires_at>? ORDER BY expires_at,item LIMIT 1
 ) AND (${guard.sql}) RETURNING item`).bind(device, device, Date.now(), ...guard.params).first<{ item: string }>()
 if (!queued) return { device, item: null }
 try { return { device, item: await desktopFile(env, s, queued.item) } }
 catch (error) {
  if (error instanceof ChestError && error.status >= 400 && error.status < 500) return { device, item: null }
  throw error
 }
}
