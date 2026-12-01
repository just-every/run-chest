import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { canonicalJson, sha256, type Json, type SourceBundle } from '../../modules/import-kit/src/d1/index'
import { digest, inspect } from '../blobs'
import { filing } from '../metadata'
import { fieldIssues } from '../fields'
import type { Document, Schema, Version } from '../model'
import { get } from '../store'
import { boxFields } from './box-fields'
import { boxSource, readBoxArchive } from './box'

export async function boxArchivePlan(env: Bindings, s: Session, input: any, namespace: string) {
 const { rows, artifacts, diagnostics, blocked } = readBoxArchive(input.boxZip, input.boxReports)
 const documentType = await get<Schema>(env, 'schema', input.schema)
 const source: SourceBundle = { artifacts, records: [], diagnostics }
 const prepared = new Map<string, { doc: Document; bytes: Uint8Array; v: Version }>()
 const hashes = new Set<string>()
 const unmapped = new Map<string, string>()
 const results = []
 for (const row of rows) {
  const checksum = row.bytes ? await digest(row.bytes) : null
  const size = row.bytes?.length ?? null
  const duplicateBytes = checksum !== null && hashes.has(checksum)
  if (checksum) hashes.add(checksum)
  const kind = row.kind === 'File' ? 'box-file' : 'box-folder'
  const identity = `Box:${input.collection}:${row.id}`
  const filename = String(row.fields['Item Name'])
  const provenance = {
   archive: boxSource, path: String(row.fields.Path), sourceId: row.id,
   timestamp: String(row.fields['Last Modified'] || row.fields.Created || '') || null,
  }
  const payload = { box: row.fields, checksum, size }
  const payloadHash = sha256(canonicalJson(payload))
  let rejection = row.reason ?? '', admitted: { doc: Document; bytes: Uint8Array; v: Version } | undefined
  if (!rejection && row.bytes) {
   const fields = boxFields(documentType.payload, row.fields)
   const missing = fieldIssues(documentType.payload, fields)
   if (missing.length) rejection = 'No unambiguous Box value fits the required Library fields: ' + missing.map(issue => issue.field).join(', ')
   else try {
    const values = await filing(env, { title: filename, schema: documentType.id, fields, owner: input.owner, reviewer: input.reviewer })
    const v = await inspect(row.bytes, filename, s.operator.email, values.reviewer)
    v.id = sha256(`${identity}:${v.checksum}:version`)
    v.at = ''; v.arrival = 'migration'; v.migration = provenance
    const doc: Document = {
     ...values, collection: input.collection, approved: null, versions: [v], private: true, grants: [],
     trash: false, completions: [], source: { ...provenance, box: row.fields }
    }
    admitted = { doc, v, bytes: row.bytes }
   } catch (error) {
    rejection = error instanceof Error ? error.message : 'invalid_metadata'
   }
  }
  // A gap remains in custody, but it must not claim the identity that a later
  // complete export needs to publish.
  const sourceId = admitted ? identity : `${identity}:gap:${sha256(canonicalJson([payloadHash, rejection]))}`
  if (admitted) prepared.set(sourceId, admitted)
  else unmapped.set(sourceId, rejection)
  const summary = {
   path: provenance.path, sourceId: row.id, kind: row.kind, size, checksum, duplicateBytes,
   status: admitted ? 'admitted' as const : 'skipped' as const, reason: rejection,
   gaps: rejection ? [rejection] : [], report: row.fields,
   ...(admitted ? { destination: { title: admitted.doc.title, collection: admitted.doc.collection,
    schema: admitted.doc.schema, fields: admitted.doc.fields, owner: admitted.doc.owner, reviewer: admitted.doc.reviewer } } : {}),
  }
  results.push(summary)
  const reportRecord = { namespace, kind, sourceId, payload, payloadHash, artifactHash: row.artifact.sha256,
   location: { artifact: row.artifact.name, row: row.row } }
  source.records.push(reportRecord)
  if (row.bytes) {
   // The CSV row and the ZIP member describe the same Box item. The planner
   // collapses both observations. Erasure can withdraw both containing originals.
   const zip = artifacts[0]
   source.records.push({ ...reportRecord, artifactHash: zip.sha256,
    location: { artifact: zip.name, pointer: '/' + row.path.replace(/~/g, '~0').replace(/\//g, '~1') } })
  }
 }
 return {
  source, prepared, results, blocked, documentType: documentType.payload.name,
  map(record: SourceBundle['records'][number]) {
   const item = prepared.get(record.sourceId)
   return item
    ? { effects: [{ targetKind: 'document', targetId: sha256(`${record.sourceId}:document`), value: item.doc as unknown as Json }] }
    : { effects: [], unmapped: [{ reason: unmapped.get(record.sourceId)! }] }
  }
 }
}
