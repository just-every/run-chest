import { strFromU8, unzipSync } from 'fflate'
import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { meterOriginal } from '../administration/egress'
import { digest, SMALL } from '../blobs'
import { activity } from '../content-security/activity'
import { assertContent } from '../content-security/scan'
import { ChestError, insist } from '../model'
import { collaboraConversion, collaboraConverter } from '../office/collabora-conversion'
import { downloadFormats, downloadMediaTypes } from '../office/download-formats'
import { guardDownload } from '../upload-protection/guard'
import { context, demand, who, type Who } from './access'
import { memberLinkDownload } from './member-link-controls'
import { commit } from './repo'

function matchesFormat(bytes: Uint8Array, format: keyof typeof downloadMediaTypes) {
 if (format === 'pdf') return strFromU8(bytes.subarray(0, 5)) === '%PDF-'
 const main = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' }
 try {
  let hasDocument = false
  const isOffice = format in main
  const archive = unzipSync(bytes, { filter: entry => {
   if (entry.name === (isOffice ? main[format as keyof typeof main] : 'content.xml')) hasDocument = entry.originalSize > 0
   return !isOffice && entry.name === 'mimetype' && entry.originalSize <= 128
  } })
  return hasDocument && (isOffice || !!archive.mimetype && strFromU8(archive.mimetype) === downloadMediaTypes[format])
 } catch { return false }
}

export async function downloadAs(env: Bindings, s: Session, w: Who, key: string, versionId: string | undefined, requestedFormat: string | null) {
 const ctx = await context(env, w, key); demand(ctx, 'download')
 const item = ctx.chain.at(-1)!, versions = item.payload.versions
 const index = versions.findIndex(v => v.id === (versionId ?? item.payload.current)), version = versions[index]
 insist(item.payload.type === 'file' && version, 'version_not_found', 404)
 memberLinkDownload(ctx, key, version.id, true)
 const format = downloadFormats(version.filename).find(option => option === requestedFormat)
 insist(format, 'download_format_unsupported', 415)
 insist(version.size <= SMALL, 'conversion_source_too_large', 413)
 const endpoint = collaboraConverter(env)
 await guardDownload(env, s, item)
 await assertContent(env, version.checksum)
 const blob = await env.BLOBS.get(`sha256/${version.checksum}`)
 insist(blob && blob.size === version.size, 'blob_integrity', 503)
 const original = new Uint8Array(await blob.arrayBuffer())
 insist(original.length === version.size && await digest(original) === version.checksum, 'blob_integrity', 503)

 let converted: Uint8Array
 try {
  const response = await collaboraConversion(env, original, version.filename, { endpoint, format, object: key, actor: 'chest:converter' })
  insist(response.ok, 'collabora_conversion_unavailable', 503)
  converted = new Uint8Array(await response.arrayBuffer())
 } catch { throw new ChestError('collabora_conversion_unavailable', 503) }
 insist(matchesFormat(converted, format), 'collabora_conversion_invalid', 503)

 // A conversion can finish after access has changed. Fence the audit and any
 // organization link use with the live ACL and session before serving bytes.
 const current = await context(env, await who(env, s), key); demand(current, 'download')
 const row = current.chain.at(-1)!
 insist(row.payload.versions.some(v => v.id === version.id && v.checksum === version.checksum), 'version_not_found', 404)
 await guardDownload(env, s, row)
 await assertContent(env, version.checksum)
 const link = memberLinkDownload(current, key, version.id, true)
 await activity(env, s, 'download', converted.length)
 const versionNumber = index + 1
 await commit(env, s, link ? [link.op] : [], { fences: current.fences, audits: [
  ...(link ? [link.audit] : []),
  { action: 'version.download', object: key, detail: { version: version.id, versionNumber, format } },
 ] })
 const filename = `${version.filename.slice(0, version.filename.lastIndexOf('.'))} - version ${versionNumber}.${format}`
 const response = new Response(converted as BodyInit, { headers: {
  'content-type': downloadMediaTypes[format],
  'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
  'content-length': String(converted.length),
  'cache-control': 'no-store',
  'content-security-policy': "sandbox; default-src 'none'",
  'x-content-type-options': 'nosniff',
 } })
 return meterOriginal(env, response, key, s.operator.email, 'converted download', converted.length)
}
