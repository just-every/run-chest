import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { digest } from '../blobs'
import { assertContent } from '../content-security/scan'
import { guardDownload } from '../upload-protection/guard'
import { insist } from '../model'
import { context, demand, type Who } from './access'
import type { FileVersion } from './model'

// Resolve through the selected item's current ACL, including during the final check after rendering.
export async function previewSource(env: Bindings, s: Session, w: Who, key: string, version: string, checksum?: string) {
 insist(!w.guest, 'staff_required', 403)
 const ctx = await context(env, w, key)
 demand(ctx, 'download')
 const item = ctx.chain.at(-1)!, v = item.payload.versions.find(v => v.id === version)
 insist(v && (!checksum || v.checksum === checksum), 'version_not_found', 404)
 await guardDownload(env, s, item)
 await assertContent(env, v.checksum)
 return { v, current: item.payload.current }
}

// Call after checking the renderer's input limit. Check R2 size before buffering.
export async function previewBytes(env: Bindings, v: FileVersion) {
 const blob = await env.BLOBS.get(`sha256/${v.checksum}`)
 insist(blob && blob.size === v.size, 'blob_integrity', 503)
 const bytes = new Uint8Array(await blob.arrayBuffer())
 insist(bytes.length === v.size && await digest(bytes) === v.checksum, 'blob_integrity', 503)
 return bytes
}
