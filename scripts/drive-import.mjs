import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { openAsBlob } from 'node:fs'
import { ChestZip } from '../public/chest-zip.js'

const maxArchive = 192 * 1024 * 1024
const mediaLimit = 8_000_000
const responseLimit = 8_000_000
const member = /^(roots|permissions|revisions|comments|media)\/([\w-]{1,180})(\.json)?$/
const checksum = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex')
const refuse = message => { throw new Error(message) }

export async function openDriveArchive(path) {
 const file = await openAsBlob(path)
 if (file.size > maxArchive) refuse('Drive ZIP exceeds the archive size limit')
 const names = new Set(), originals = new Map()
 const inventory = {permissions:Object.create(null), revisions:Object.create(null), comments:Object.create(null),
  media:Object.create(null), roots:[]}
 let expanded = 0, metadata = 0
 for (const entry of await ChestZip.entries(file, 15_000)) {
  const {name, size} = entry
  if (names.has(name)) refuse('Duplicate name in Drive ZIP')
  names.add(name)
  if (['roots/','permissions/','revisions/','comments/','media/'].includes(name) && size === 0) continue
  const manifest = name === 'files.json' || name === 'users.json', match = member.exec(name)
  if (!manifest && (!match || (match[1] === 'media') === Boolean(match[3]))) refuse('Unexpected member in Drive ZIP')
  const kind = match?.[1], id = match?.[2]
  if (!Number.isSafeInteger(size) || size < 0) refuse('Invalid ZIP member size')
  if (kind === 'media' && size > mediaLimit) { inventory.media[id] = {size}; continue }
  expanded += size
  if (kind !== 'media') metadata += size
  if (expanded > maxArchive || metadata > responseLimit) refuse('Expanded Drive ZIP exceeds the inventory limit')
  const {stream, check} = await ChestZip.open(file,entry), bytes = new Uint8Array(size)
  let offset = 0
  for await (const chunk of stream) {
   if (offset + chunk.length > size) refuse('Invalid ZIP member size')
   bytes.set(chunk,offset)
   offset += chunk.length
  }
  if (offset !== size) refuse('Invalid ZIP member size')
  check()
  if (kind === 'media') {
   inventory.media[id] = {size, sha256:checksum(bytes), md5:checksum(bytes,'md5'), sha1:checksum(bytes,'sha1')}
   originals.set(id,bytes)
  } else {
   let data
   try { data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) }
   catch { refuse('Invalid JSON in Drive ZIP') }
   if (manifest) inventory[name.slice(0,-5)] = data
   else if (kind === 'roots') {
    if (data?.id !== id) refuse('Drive root ID does not match the ZIP member')
    inventory.roots.push(data)
   } else inventory[kind][id] = data
  }
 }
 if (!inventory.files || !inventory.users) refuse('Drive ZIP requires files.json and users.json')
 return {inventory, originals}
}

export async function moveDrive({archive, request, fingerprint}) {
 const start = performance.now(), report = await request(fingerprint ? '/approve' : '/preview', {
  export:archive.inventory, ...(fingerprint ? {fingerprint} : {}),
 })
 const {tickets, ...preview} = report
 if (!fingerprint) return { ...preview, seconds:(performance.now() - start) / 1000 }
 const outcomes = preview.gaps.map(gap => ({ ...gap, status:'not-carried' }))
 // Publish in dependency order. If a connection drops, repeating the approved
 // archive resolves the uncertain request through the same atomic receipts.
 for (const {ticket, media} of tickets) {
  const base64 = media ? Buffer.from(archive.originals.get(media)).toString('base64') : undefined
  outcomes.push(...(await request('/publish', {ticket, base64})).outcomes)
 }
 const counts = Object.fromEntries(Object.entries(preview.counts).map(([entity, input]) => [entity, {
  in:input, carried:0, alreadyCarried:0, reportedNotCarried:0,
 }]))
 const seen = new Set()
 for (const outcome of outcomes) {
  const identity = JSON.stringify([outcome.entity, outcome.file, outcome.id])
  if (seen.has(identity)) refuse('Drive receipt repeated a source record')
  seen.add(identity)
  const count = counts[outcome.entity]
  if (outcome.status === 'not-carried' && outcome.reason) count.reportedNotCarried++
  else if (outcome.status === 'carried') count.carried++
  else if (outcome.status === 'already-carried') { count.carried++; count.alreadyCarried++ }
  else refuse('Drive receipt has an unaccounted record')
 }
 if (Object.values(counts).some(row => row.in !== row.carried + row.reportedNotCarried)) refuse('Drive receipt did not reconcile')
 return { fingerprint, space:preview.space, counts, notes:preview.notes, outcomes, seconds:(performance.now() - start) / 1000 }
}

async function main() {
 const {values, positionals} = parseArgs({allowPositionals:true, options:{
  'base':{type:'string'}, 'cookie-file':{type:'string'}, 'apply':{type:'string'},
 }})
 if (positionals.length !== 1 || !values.base || !values['cookie-file']) {
  refuse('Usage: node scripts/drive-import.mjs <export.zip> --base <Chest origin> --cookie-file <private file> [--apply <fingerprint>]')
 }
 if (values.apply !== undefined && !/^[a-f0-9]{64}$/.test(values.apply)) refuse('Supply the exact fingerprint from the preview')
 const url = new URL(values.base)
 if (url.href !== url.origin + '/' || url.username || url.password ||
  (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) refuse('Use the HTTPS Chest origin or a loopback HTTP origin')
 const cookieFile = values['cookie-file']
 if ((await stat(cookieFile)).mode & 0o077) refuse('The cookie file must be private (chmod 600)')
 const cookie = (await readFile(cookieFile, 'utf-8')).trim()
 if (!cookie || /[\r\n]/.test(cookie)) refuse('The cookie file must contain one Cookie header value')
 const archive = await openDriveArchive(positionals[0])
 const request = async (step, body) => {
  const response = await fetch(url.origin + '/api/chest/drive-import' + step, {
   method:'POST', redirect:'error', signal:AbortSignal.timeout(120_000),
   headers:{cookie, origin:url.origin, 'content-type':'application/json'}, body:JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) refuse(`Chest ${step} returned HTTP ${response.status}${/^[\w]+$/.test(result.error ?? '') ? ' (' + result.error + ')' : ''}`)
  return result
 }
 process.stdout.write(JSON.stringify(await moveDrive({archive, request, fingerprint:values.apply}), null, 2) + '\n')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
 try { await main() }
 catch (error) { console.error(error.message); process.exitCode = 1 }
}
