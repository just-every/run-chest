import type { SourceArtifact, SourceBundle } from '../../modules/import-kit/src/types'
import { sha256 } from '../../modules/import-kit/src/d1/index'
import { fromBase64 } from '../blobs'
import { ChestError, insist } from '../model'
import { boxReport, boxReportName, type BoxReportRow } from './box-report'
import { boxPathKey, boxZip } from './box-zip'

export const boxLimits = { zip: 8_000_000, report: 1_000_000, pages: 10, records: 100, expanded: 8_000_000 }
export const boxSource = 'Box'
const omitted = [
 'Older versions, collaborators and permissions, shared links, comments, tasks, approvals and ad-hoc metadata are absent from these exports.',
 'The Library keeps Box paths and report rows as provenance. Folder objects, Box ownership and template definitions are not recreated.',
 'Box governance is not activated. Files covered by a hold or retention policy in this report stay in Box. Verify any policies that the report omits.',
]
type BoxItem = BoxReportRow & { artifact: SourceArtifact }
type MatchedItem = BoxItem & { bytes?: Uint8Array; reason?: string; held?: boolean }

export function readBoxArchive(zipInput: unknown, reportInput: unknown) {
 insist(typeof zipInput === 'string' && zipInput.length <= 4 * Math.ceil(boxLimits.zip / 3)
  && Array.isArray(reportInput) && reportInput.length > 0 && reportInput.length <= boxLimits.pages, 'box_export_required')
 const zip = fromBase64(zipInput)
 insist(zip.length > 0 && zip.length <= boxLimits.zip, 'box_export_limit', 413)
 const pages = reportInput.map(page => {
  insist(page && typeof page.name === 'string' && typeof page.base64 === 'string', 'box_export_required')
  const match = boxReportName.exec(page.name)
  insist(match, 'invalid_box_report_name')
  return { name: page.name as string, run: match[1], page: Number(match[2]), base64: page.base64 as string }
 }).sort((a, b) => a.page - b.page)
 insist(pages.every((page, index) => page.run === pages[0].run && page.page === index + 1), 'invalid_box_report_pages')
 let reportBytes = 0, reportColumns: string | undefined
 const artifacts = [artifact('box-download.zip', zip, zipInput)]
 const byPath = new Map<string, BoxItem>(), ids = new Set<string>()
 for (const page of pages) {
  insist(page.base64.length <= 4 * Math.ceil(boxLimits.report / 3), 'box_export_limit', 413)
  const bytes = fromBase64(page.base64)
  reportBytes += bytes.length
  insist(reportBytes <= boxLimits.report, 'box_export_limit', 413)
  const parsed = boxReport(bytes, boxLimits.records - byPath.size)
  insist(reportColumns === undefined || reportColumns === parsed.columns, 'invalid_box_report_columns')
  reportColumns = parsed.columns
  const original = artifact(page.name, bytes, page.base64)
  artifacts.push(original)
  for (const row of parsed.rows) {
   const id = `${row.kind}:${row.id}`, key = boxPathKey(row.path)
   insist(!byPath.has(key) && !ids.has(id), 'ambiguous_box_report')
   byPath.set(key, { ...row, artifact: original })
   ids.add(id)
  }
 }
 const files = [...byPath.values()].filter(row => row.kind === 'File')
 insist(files.length, 'invalid_box_report')
 let members: ReturnType<typeof boxZip>
 try { members = boxZip(zip, boxLimits.records, boxLimits.expanded) } catch { throw new ChestError('invalid_box_zip') }
 const fileMembers = members.filter(entry => !entry.directory)
 insist(fileMembers.length, 'invalid_box_zip')
 // Box ZIPs start at the downloaded selection; the report paths start at the
 // account root. Require one shared prefix, never join using only a basename.
 const first = fileMembers[0].path
 const prefixes = files.flatMap(row => row.path === first ? [''] : row.path.endsWith('/' + first) ? [row.path.slice(0, -first.length)] : [])
  .filter(prefix => fileMembers.every(entry => {
   const path = prefix + entry.path
   const row = byPath.get(boxPathKey(path))
   return row?.kind === 'File' && row.path === path
  }))
 insist(prefixes.length === 1, 'box_report_zip_mismatch')
 const prefix = prefixes[0]
 const folderPaths = new Set(files.flatMap(row => {
  const parts = row.path.split('/')
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'))
 }))
 insist(members.every(entry => !entry.directory || folderPaths.has(prefix + entry.path)
  || byPath.get(boxPathKey(prefix + entry.path))?.kind === 'Folder'), 'box_report_zip_mismatch')
 const hasGovernedParent = (path: string) => {
  const parts = path.split('/')
  return parts.slice(1).some((_, index) => byPath.get(boxPathKey(parts.slice(0, index + 1).join('/')))?.governed)
 }
 const contents = new Map<string, Uint8Array>()
 try {
  for (const entry of members) {
   const bytes = entry.read()
   if (!entry.directory) contents.set(prefix + entry.path, bytes)
  }
 } catch { throw new ChestError('invalid_box_zip') }
 const rows: MatchedItem[] = [...byPath.values()].map(row => {
  if (row.kind === 'Folder') return { ...row, reason: 'The Box folder is retained in the report and paths. The Library has no folder records.' }
  const bytes = contents.get(row.path)
  if (row.governed || hasGovernedParent(row.path)) return { ...row, bytes, held: !!bytes, reason: 'Box reports a legal hold or retention policy. Keep this file with its source preservation controls.' }
  if (!bytes) return { ...row, reason: 'This file appears in the Box report but has no original in the ZIP.' }
  if (!bytes.length) return { ...row, bytes, reason: 'The Library cannot publish an empty original.' }
  const reportedBytes = /^(\d+)\s*B$/i.exec(String(row.fields.Size ?? '').trim())
  if (reportedBytes && Number(reportedBytes[1]) !== bytes.length) return { ...row, bytes, reason: 'The exact size in the Box report differs from the ZIP original. Download the matching version.' }
  return { ...row, bytes }
 })
 const blocked = rows.some(row => row.held)
 const diagnostics: SourceBundle['diagnostics'] = omitted.map(message => ({ severity: 'warning', code: 'BOX_EXPORT_GAP', message }))
 if (blocked) diagnostics.push({ severity: 'error', code: 'BOX_GOVERNED_ORIGINALS',
  message: 'This ZIP contains a governed original. Keep the governed original in Box and download the remaining files for a new preview.' })
 return { rows, artifacts, diagnostics, blocked }
}

function artifact(name: string, bytes: Uint8Array, base64: string): SourceArtifact {
 return { name, sha256: sha256(bytes), size: bytes.length, original: { status: 'available', base64 } }
}
