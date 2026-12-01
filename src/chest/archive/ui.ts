import { insist } from '../model'
import { card, esc, form, hidden, json } from '../ui-shared'
import { boxLimits, boxSource } from './box'

export function boxArchiveForm(destination: string) {
 const files = `<label class="field"><span class="field-label">Box folder download (.zip)</span><input name="boxZipFile" type="file" accept=".zip" required></label>
 <label class="field"><span class="field-label">Box Folders and Files report (.csv)</span><input name="boxReportFiles" type="file" accept=".csv" multiple required></label>`
 return card('Box export', `<p>Choose the folder ZIP and the report CSVs for that folder. Include Path, Item ID and Item Type. <a class="link" href="https://support.box.com/hc/en-us/articles/4415104536339-Folders-and-Files-Report">Get the export from Box</a>.</p>${
  form('/archive/preview', hidden('source', boxSource) + files + destination, 'Preview Box export', '/app/archive')
 }`)
}

// Encode the exact uploaded bytes for the stateless preview and confirmation
// forms. The server retains no Box source data until the reviewed apply.
export async function boxArchiveInput(fields: FormData, input: any) {
 if (input.source !== boxSource) return
 if (input.path === '/archive/apply') {
  insist(typeof input.boxReports === 'string', 'box_export_required')
  try { input.boxReports = JSON.parse(input.boxReports) } catch { insist(false, 'box_export_required') }
  return
 }
 if (input.path !== '/archive/preview') return
 const zip = fields.get('boxZipFile'), reports = fields.getAll('boxReportFiles')
 insist(zip && typeof zip !== 'string' && zip.size && reports.length > 0 && reports.length <= boxLimits.pages
  && reports.every(report => typeof report !== 'string' && report.size), 'box_export_required')
 const files = reports as File[]
 insist(zip.size <= boxLimits.zip && files.reduce((sum, report) => sum + report.size, 0) <= boxLimits.report, 'box_export_limit', 413)
 const base64 = async (file: File) => Buffer.from(await file.arrayBuffer()).toString('base64')
 input.boxZip = await base64(zip)
 input.boxReports = await Promise.all(files.map(async report => ({ name: report.name, base64: await base64(report) })))
}

export function boxMappingPage(input: any, result: any) {
 const controls = !result.blocked && result.counts.effects > 0
  ? form('/archive/apply', hidden('source', boxSource) + hidden('boxZip', input.boxZip)
   + hidden('boxReports', JSON.stringify(input.boxReports)) + hidden('collection', input.collection)
   + hidden('schema', input.schema) + hidden('owner', input.owner) + hidden('reviewer', input.reviewer)
   + hidden('fingerprint', result.fingerprint), 'Apply this reviewed fingerprint', '/app/archive')
  : '<p>There is no eligible batch to apply. Return to Move in and choose a new export.</p>'
 const items = result.items.map((item: any) => `<li><strong>${esc(item.path)}</strong>
  <p>${item.status === 'admitted' ? 'Ready to import' : 'No Library record'} · ${esc(item.kind)} · Box ID ${esc(item.sourceId)}${item.size === null ? '' : ` · ${item.size} bytes`}</p>
  ${item.reason ? `<p>${esc(item.reason)}</p>` : ''}
  <details><summary>Source fields${item.destination ? ' and Library mapping' : ''}</summary>
  <pre class="receipt">${json({ ...item.report, ...(item.checksum ? { SHA256: item.checksum, 'Duplicate bytes': item.duplicateBytes } : {}), ...(item.destination ? { 'Library mapping': item.destination } : {}) })}</pre></details></li>`).join('')
 return `<div class="page-head"><h1>Review Box import</h1><p class="lede">Check which originals will become private, unapproved Library records.</p></div>
 ${card('Box export plan', `<p><strong>${result.counts.effects} ready</strong> · ${result.items.length - result.counts.effects} without a Library record · ${result.bytes} bytes in the download</p>
 <p>Destination: ${esc(result.collection)} · ${esc(result.documentType)}</p>
 <ul class="events">${items}</ul><h3>Import gaps</h3><ul>${result.gaps.map((gap: string) => `<li>${esc(gap)}</li>`).join('')}</ul>
 <p>Plan fingerprint <code>${esc(result.fingerprint)}</code></p>
 ${controls}<p><a class="link" href="/app/archive">Back to archive move-in</a></p>`)}`
}
