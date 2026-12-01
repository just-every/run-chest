import type { Json } from '../../modules/import-kit/src/types'
import { fieldIssues } from '../fields'
import type { Schema } from '../model'

/** Only an exact, unambiguous name with a valid value enters a Chest typed
 * field. All report fields and template values still survive in provenance. */
export function boxFields(schema: Schema, report: Record<string, Json>) {
 const candidates = new Map<string, Json[]>()
 const add = (name: string, value: Json) => {
  if (!schema.fields.some(field => field.name === name)) return
  if (value === null || typeof value === 'object' || value === '') return
  candidates.set(name, [...(candidates.get(name) ?? []), value])
 }
 for (const [name, value] of Object.entries(report)) add(name, value)
 const nested = [report.Metadata]
 while (nested.length) {
  const value = nested.pop()
  if (!value || typeof value !== 'object') continue
  if (Array.isArray(value)) { nested.push(...value); continue }
  for (const [name, child] of Object.entries(value)) {
   if (child !== null && typeof child === 'object') nested.push(child)
   else if (name !== 'templateId') add(name, child)
  }
 }
 const mapped = new Map<string, Json>()
 for (const field of schema.fields) {
  const values = candidates.get(field.name)
  if (values?.length !== 1) continue
  const value = values[0]
  if (!fieldIssues({ ...schema, fields: [field] }, { [field.name]: value }).length) mapped.set(field.name, value)
 }
 return Object.fromEntries(mapped)
}
