import { CsvIntake } from '../../modules/import-kit/src/door/intake/csv'
import { parseJson } from '../../modules/import-kit/src/readers/json'
import type { Json } from '../../modules/import-kit/src/types'
import { ChestError, insist } from '../model'
import { boxPathPart } from './box-zip'

export const boxReportName = /^folder_and_file_tree_run_on_(\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d)_Page_([1-9]\d*)\.csv$/
const required = ['Owner Name', 'Path', 'Item Name', 'Item ID', 'Item Type']
const governance = ['Data Retention Policy', 'Retention Start Date', 'Disposition Date', 'Disposition Action', 'Legal Hold Policies']
const known = new Set([...required, ...governance, 'Owner Login', 'Path ID', 'Size', 'Created', 'Last Modified', 'Uploaded', 'Metadata'])

export type BoxReportRow = {
 kind: 'File' | 'Folder'; path: string; id: string; row: number
 fields: Record<string, Json>; governed: boolean
}

export function boxReport(bytes: Uint8Array, remaining: number) {
 try {
  const report = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const columns = report.split(/\r\n|\n|\r/, 1)[0].split(',').map(value => value.replace(/^"([^"]*)"$/, '$1'))
  insist(columns.every(column => known.has(column)) && required.every(column => columns.includes(column))
   && !(columns.includes('Metadata') && governance.some(column => columns.includes(column))), 'invalid_box_report_columns')
  const parser = new CsvIntake(columns, { maxBytes: bytes.length, maxRecordBytes: 64_000, maxRecords: remaining })
  const rows: BoxReportRow[] = []
  const add = (line: string | undefined) => {
   if (line === undefined) return
   const cells: Record<string, string> = JSON.parse(line)
   const kind = cells['Item Type'], id = cells['Item ID'], name = cells['Item Name']
   const path = cells.Path.replace(/^\//, '').replace(/\/$/, '')
   const parts = path.split('/')
   insist((kind === 'File' || kind === 'Folder') && /^\d{1,40}$/.test(id) && cells['Owner Name'].trim()
    && path.length <= 4096 && parts.length <= 64 && parts.every(boxPathPart) && parts.at(-1) === name, 'invalid_box_report_row')
   const fields: Record<string, Json> = { ...cells }
   if (cells.Metadata !== undefined) {
    try {
     const metadata = cells.Metadata.trim() ? parseJson(cells.Metadata, { artifact: 'Box report', row: rows.length + 2 }) : null
     insist(metadata === null || typeof metadata === 'object', 'invalid_box_report_metadata')
     fields.Metadata = metadata
    } catch { throw new ChestError('invalid_box_report_metadata') }
   }
   const governed = governance.some(column => {
    const value = cells[column]?.trim()
    return value && !(column === 'Disposition Action' && value === 'None')
   })
   rows.push({ kind, path, id, row: rows.length + 2, fields, governed })
  }
  for (const character of report) add(parser.push(character))
  add(parser.finish())
  return { rows, columns: [...columns].sort().join(',') }
 } catch (error) {
  if (error instanceof ChestError) throw error
  throw new ChestError('invalid_box_report')
 }
}
