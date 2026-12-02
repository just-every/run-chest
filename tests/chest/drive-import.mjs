import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { openDriveArchive, moveDrive } from '../../scripts/drive-import.mjs'
import { harness } from './harness.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const archive = await openDriveArchive(fileURLToPath(new URL('./fixtures/google-drive-api.zip', import.meta.url)))
const names = Object.fromEntries(archive.inventory.users.users.map(u => [u.primaryEmail, u]))
const source = new Map([...archive.inventory.roots, ...archive.inventory.files.files].map(f => [f.id, f]))
const h = await harness({bindings:{OWNER_EMAIL:'owner@example.com'}})
try {
 const bootstrap = await h.raw('/auth/bootstrap', null, {token:h.vars.SETUP_TOKEN, displayName:'Marisol Vega'})
 assert.equal(bootstrap.status, 303)
 const owner = await h.signIn('owner@example.com')
 assert.equal((await h.fetch('/setup', {method:'POST', headers:{
  cookie:owner,origin:h.origin,'content-type':'application/x-www-form-urlencoded',
 }, body:'confirm=yes'})).status, 303)
 const request = (path, body) => h.api('/drive-import' + path, owner, body)
 const run = fingerprint => moveDrive({archive, request, fingerprint})
 const before = h.mails.length
 const readState = async () => (await h.sql(`SELECT
  (SELECT COUNT(*) FROM chest_records) AS records,
  (SELECT COUNT(*) FROM oa_operators) AS operators,
  (SELECT COUNT(*) FROM chest_changes) AS changes,
  (SELECT COUNT(*) FROM chest_audit) AS audits,
  (SELECT COUNT(*) FROM chest_records WHERE kind='notice') AS notices,
  (SELECT COUNT(*) FROM chest_records WHERE kind='integration-event') AS events,
  (SELECT COUNT(*) FROM oa_tokens) AS auth_links
 `)).results[0]
 const baseline = await readState()

 const preview = await run()
 assert.equal(preview.counts.people, 30)
 assert.equal(preview.counts.files, 88)
 assert.equal(preview.counts.folders, 12)
 assert.deepEqual(await readState(), baseline, 'preview is read-only')
 assert.equal((await h.api('/drive-import/preview', null, {export:archive.inventory}, 401)).error, 'authentication_required')
 assert.equal((await h.fetch('/api/chest/drive-import/preview', {method:'POST', headers:{
  cookie:owner,origin:'https://example.com','content-type':'application/json',
 },body:JSON.stringify({export:archive.inventory})})).status, 403)
 const incomplete = {...archive.inventory, files:{...archive.inventory.files, nextPageToken:'more'}}
 assert.equal((await h.api('/drive-import/preview', owner, {export:incomplete}, 400)).error, 'drive_export_incomplete')
 const changed = structuredClone(archive.inventory)
 changed.files.files.find(f => f.id === '0BTextOne').description += 'Changed after preview.'
 assert.equal((await h.api('/drive-import/approve', owner, {export:changed,fingerprint:preview.fingerprint}, 409)).error, 'drive_preview_changed')
 const {tickets} = await request('/approve', {export:archive.inventory,fingerprint:preview.fingerprint})
 const headTicket = tickets.find(t => t.media === '0BTextOne')
 assert.equal((await h.api('/drive-import/publish', owner, {ticket:headTicket.ticket + 'a'}, 403)).error, 'invalid_drive_ticket')
 const spacePublication = await request('/publish', {ticket:tickets[0].ticket})
 assert.deepEqual(spacePublication.outcomes, [])
 assert.equal((await request('/publish', {ticket:tickets[1].ticket})).outcomes[0].status, 'carried')
 const interrupted = await readState()
 assert.equal(h.mails.length, before)

 const imported = await run(preview.fingerprint)
 const expected = {
  people:[30,30,0], folders:[12,12,0], files:[88,84,4],
  permissions:[104,96,8], revisions:[2,1,1], comments:[1,0,1], replies:[1,0,1], links:[4,0,4],
 }
 const triple = counts => Object.fromEntries(Object.entries(counts).map(([key,v]) => [key,[v.in,v.carried,v.reportedNotCarried]]))
 assert.deepEqual(triple(imported.counts), expected)
 const gap = (id, reason) => assert.ok(imported.outcomes.some(x => x.id === id && x.status === 'not-carried' && x.reason === reason))
 gap('0BNoBytes','file_bytes_unavailable')
 gap('0BOffsite','drive_shortcut_target_not_remapped')
 gap('0BZero','empty_file_unsupported')
 gap('0BOrphan','parent_unavailable')
 gap('anyoneWithLink','provider_link_requires_replacement')
 gap('0BEarlierHandover','earlier_revision_not_imported_by_this_door')
 assert.ok(imported.notes.some(x => x.id === '0BTextTwo' && x.reason === 'destination_name_changed'))
 assert.equal(h.mails.length, before, 'the mail edge received nothing during preview, provisioning or file publication')
 const loaded = await readState()
 const kept = (await h.sql(`SELECT id,payload FROM chest_records WHERE kind='item' AND payload->>'$.space'=?`, imported.space)).results
 const keptItems = new Map(kept.map(row=>[row.id,JSON.parse(row.payload)]))
 assert.equal(kept.length,expected.files[1]+expected.folders[1])
 const explicitGrants = kept.reduce((count,row)=>count+JSON.parse(row.payload).grants.length,0)
 let custodyGrants = 0
 for (const outcome of imported.outcomes.filter(o=>o.entity==='permissions' && o.status==='carried')) {
  const permission = archive.inventory.permissions[outcome.file].permissions.find(p=>p.id===outcome.id)
  if(permission.role==='owner') { custodyGrants++; continue }
  const role = {reader:'viewer',commenter:'commenter',writer:'contributor'}[permission.role]
  const actual = keptItems.get(outcome.target).grants.find(g=>g.principal===permission.emailAddress && g.role===role)
  assert.ok(actual)
  assert.equal(actual.expires,permission.expirationTime ? new Date(permission.expirationTime).toISOString() : undefined)
 }
 assert.equal(explicitGrants+custodyGrants,expected.permissions[1])
 assert.equal(loaded.operators - baseline.operators, 29)
 assert.equal(loaded.auth_links, baseline.auth_links)
 assert.equal(loaded.events, baseline.events)
 assert.equal(loaded.notices, baseline.notices)
 assert.ok(loaded.records > interrupted.records, 'the interrupted import continued')

 const repeated = await run(preview.fingerprint)
 assert.deepEqual(triple(repeated.counts), expected)
 for (const value of Object.values(repeated.counts)) assert.equal(value.alreadyCarried, value.carried)
 assert.deepEqual(await readState(), loaded, 'no entity, notification, integration, sync, or audit changes on replay')
 assert.equal(h.mails.length, before)

 const people = new Map((await h.api('/library', owner)).people.map(p => [p.id,p.payload]))
 assert.equal(people.size, Object.keys(names).length)
 for (const [email, u] of Object.entries(names)) {
  assert.equal(people.get(email).name, u.name.fullName)
  assert.equal(people.get(email).status, u.suspended || u.archived ? 'inactive' : 'active')
 }
 const peoplePage = await (await h.raw('/app/admin', owner)).text()
 assert.ok(peoplePage.includes('Chloé Tran'))
 assert.ok(peoplePage.includes('Noah Tan'))
 // Ordinary sign-in, initiated by the customer after the migration. This is the local
 // provider test sink and requires no invitation or setup action from the customer.
 const buyer = await h.signIn('buyer@example.com'), writer = await h.signIn('writer@example.com')
 assert.equal((await h.api('/drive-import/preview', buyer, {export:archive.inventory}, 403)).error, 'installation_owner_required')
 assert.equal((await h.api('/drive-import/publish', buyer, {ticket:headTicket.ticket}, 403)).error, 'installation_owner_required')
 const target = id => imported.outcomes.find(o => o.id === id && ['folders','files'].includes(o.entity)).target
 const list = new Map()
 async function walk(view) {
  for (const child of view.children) {
   assert.ok(!list.has(child.id))
   list.set(child.id,child)
   if (child.type === 'folder') await walk(await h.api('/items/' + child.id, owner))
  }
 }
 await walk(await h.api('/spaces/' + imported.space, owner))
 const trashed = await h.api('/trash', owner)
 assert.deepEqual(new Set(trashed.map(r=>r.id)),new Set(['0BTrashFolder','0BTomb'].map(target)))
 assert.equal(trashed.find(r=>r.id===target('0BTomb')).trashedAt,'2025-02-01T11:55:09.000Z')
 const folderCount = [...list.values()].filter(row=>row.type==='folder').length
 assert.equal(folderCount + 1, expected.folders[1])
 assert.equal(list.size - folderCount + 2, expected.files[1])
 assert.ok(list.has(target('0BEmptyFolder')))
 assert.equal((await h.api('/items/' + target('0BEmptyFolder'), buyer)).children.length,0)
 assert.ok(list.get(target('0BLongName')).name.length <= 240)
 await h.api('/items/' + target('0BTrashChild'), buyer, undefined, 404)
 await h.api('/items/' + target('0BLocked'), buyer, undefined, 403)
 assert.equal((await h.api('/items/' + target('0BLocked'), writer)).role,'viewer')
 assert.ok(!(await (await h.raw('/app/items/' + target('0BLocked'), buyer)).text()).includes('salary-notes.txt'))
 const noDownload = await h.api('/items/' + target('0BNoDownload'), buyer)
 assert.equal(noDownload.can.download, false)
 assert.equal((await h.raw(`/api/chest/items/${noDownload.id}/bytes/${noDownload.item.current}?download=true`, buyer)).status,403)
 const publicItem = await h.api('/items/' + target('0BPublic'), owner)
 assert.deepEqual(publicItem.publicLinks, [])
 assert.equal((await h.raw('/api/chest/items/' + publicItem.id, null)).status,401)
 assert.ok(!(await h.api('/search?q=Internal%20payroll', buyer)).results.length)
 const sourceVersion = imported.outcomes.find(o=>o.entity==='revisions' && o.status==='carried').target

 const sample = [
  ['0BTextOne','Échéancier — 11月.txt','commenter'],
  ['0BTextTwo','Échéancier — 11月 (2).txt','viewer'],
  ['0BTwin','Échéancier delivery copy.txt','viewer'],
  ['0BNative','Assembly Handoff.docx','viewer'],
  ['0BPhoto','Calibration marker.png','viewer'],
 ]
 for (const [sourceId, destinationName, customerRole] of sample) {
  const f = source.get(sourceId), key = target(sourceId)
  for (const [session, expectedRole] of [[owner,'manager'],[buyer,customerRole]]) {
   const view = await h.api('/items/' + key, session)
   assert.equal(view.item.name,destinationName)
   assert.equal(view.item.driveSource.id,f.id)
   assert.equal(view.item.driveSource.mimeType,f.mimeType)
   assert.equal(view.item.driveSource.description,f.description)
   assert.equal(view.item.createdAt,new Date(f.createdTime).toISOString())
   assert.equal(view.item.updatedAt,new Date(f.modifiedTime).toISOString())
   assert.equal(view.item.parent,target(f.parents[0]))
   assert.equal(view.role,expectedRole)
   const current = view.versions.find(v=>v.id===view.item.current)
   assert.equal(current.at,view.item.updatedAt)
   assert.equal(current.checksum,sha(archive.originals.get(sourceId)))
   assert.equal(current.size,archive.originals.get(sourceId).length)
   const response = await h.raw(`/api/chest/items/${key}/bytes/${current.id}?download=true`,session)
   assert.equal(response.status,200)
   assert.deepEqual(new Uint8Array(await response.arrayBuffer()),archive.originals.get(sourceId))
   const html = await h.raw('/app/items/' + key, session)
   assert.equal(html.status,200)
   const body = await html.text()
   assert.ok(body.includes(destinationName) && body.includes('From Google Drive'))
   if (f.description) assert.ok(body.includes(f.description.split('\n')[0]))
   if (sourceId === '0BTextOne') assert.equal(current.id,sourceVersion)
  }
 }
 const twin = await h.api('/items/' + target('0BTwin'),owner)
 const named = await h.api('/items/' + target('0BTextOne'),owner)
 assert.notEqual(twin.id,named.id)
 assert.equal(twin.versions[0].checksum,named.versions[0].checksum)
 assert.equal(named.grants.find(g=>g.principal==='writer@example.com').expires, '2032-09-14T12:40:07.000Z')
 assert.equal((await h.api('/items/' + named.id, writer)).role,'contributor')
 await h.api('/items/' + named.id + '/rename', owner, {name:'Native edit after import.txt'})
 await h.stop()
 await h.start()
 const final = await run(preview.fingerprint)
 assert.deepEqual(triple(final.counts),expected)
 assert.equal((await h.api('/items/' + named.id, owner)).item.name,'Native edit after import.txt')
 console.log('GOOGLE DRIVE counts',JSON.stringify(expected))
 console.log('GOOGLE DRIVE seconds',JSON.stringify({preview:preview.seconds, apply:imported.seconds, replay:repeated.seconds}))
 console.log('GOOGLE DRIVE passed: 5 owner/customer page and original checks, permissions, trash, no delivery, and restart-safe replay')
} finally { await h.close() }
