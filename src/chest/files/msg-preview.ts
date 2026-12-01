// Outlook MSG stores MAPI properties in a compound file (MS-CFB / MS-OXMSG).
// Follow only the message's own fields and direct attachment names. Embedded
// messages, attachment payloads and other storages are never interpreted.
const END = 0xfffffffe, FREE = 0xffffffff
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
function check(ok: unknown): asserts ok {
 if (!ok) throw new Error('Invalid MSG directory or property stream.')
}
type Entry = { name: string; type: number; left: number; right: number; child: number; start: number; size: number }

function compoundFile(bytes: Uint8Array) {
 const header = view(bytes)
 check(bytes.length >= 512 && header.getUint32(0) === 0xd0cf11e0 && header.getUint32(4) === 0xa1b11ae1)
 const version = header.getUint16(26, true), shift = header.getUint16(30, true)
 check((version === 3 && shift === 9 || version === 4 && shift === 12) && header.getUint16(28, true) === 0xfffe)
 check(header.getUint16(32, true) === 6 && header.getUint32(56, true) === 4096)
 const width = 2 ** shift, sectorCount = bytes.length / width - 1
 check(Number.isInteger(sectorCount))
 function sector(id: number) {
  check(id < sectorCount)
  return bytes.subarray((id + 1) * width, (id + 2) * width)
 }
 // Within the 2 MiB input cap all FAT pointers fit in the header's DIFAT.
 const fatCount = header.getUint32(44, true)
 check(fatCount > 0 && fatCount <= 109 && header.getUint32(72, true) === 0)
 const fat: DataView[] = [], used = new Set<number>(), miniUsed = new Set<number>()
 for (let i = 0; i < fatCount; i++) {
  const id = header.getUint32(76 + i * 4, true)
  check(!used.has(id))
  used.add(id)
  fat.push(view(sector(id)))
 }
 const fatNext = (id: number) => fat[Math.floor(id / (width / 4))].getUint32(id * 4 % width, true)
 // Reject cycles, aliased sectors, inflated size declarations and short chains
 // before allocating. The directory alone has no declared byte length in v3.
 function chain(start: number, size: number | null, mini = false): Uint8Array {
  const step = mini ? 64 : width, limit = size ?? 2048 * 128
  check(size === null || size <= bytes.length)
  const seen = mini ? miniUsed : used, chunks: Uint8Array[] = []
  for (let id = start; id !== END; ) {
   check(!seen.has(id) && chunks.length < Math.ceil(limit / step))
   seen.add(id)
   if (mini) {
    check((id + 1) * 64 <= miniStream.length && (id + 1) * 4 <= miniFat.byteLength)
    chunks.push(miniStream.subarray(id * 64, (id + 1) * 64))
    id = miniFat.getUint32(id * 4, true)
   } else {
    chunks.push(sector(id))
    id = fatNext(id)
   }
  }
  check(size === null || chunks.length === Math.ceil(size / step))
  const result = new Uint8Array(size ?? chunks.length * step)
  chunks.forEach((chunk, i) => result.set(chunk.subarray(0, result.length - i * step), i * step))
  return result
 }
 const directory = chain(header.getUint32(48, true), null), entries: Entry[] = []
 const fields = view(directory), unicode = new TextDecoder('utf-16le', { fatal: true })
 for (let at = 0; at < directory.length; at += 128) {
  const type = directory[at + 66], length = fields.getUint16(at + 64, true)
  check(!type || (length >= 2 && length <= 64 && length % 2 === 0 && fields.getUint16(at + length - 2, true) === 0))
  const word = (offset: number) => fields.getUint32(at + offset, true)
  if (type === 2 || type === 5) check(version === 3 || word(124) === 0)
  entries.push({ name: type ? unicode.decode(directory.subarray(at, at + length - 2)).toUpperCase() : '', type,
   left: word(68), right: word(72), child: word(76), start: word(116), size: word(120) })
 }
 const root = entries[0]
 check(root?.type === 5 && root.name === 'ROOT ENTRY')
 const miniFat = view(chain(header.getUint32(60, true), header.getUint32(64, true) * width))
 const miniStream = chain(root.start, root.size)
 const visited = new Set([0])
 function children(parent: Entry) {
  const result = new Map<string, Entry>(), pending = [parent.child]
  while (pending.length) {
   const id = pending.pop()!
   if (id === FREE) continue
   const entry = entries[id]
   check(!visited.has(id) && entry && (entry.type === 1 || entry.type === 2) && !result.has(entry.name))
   visited.add(id)
   result.set(entry.name, entry)
   pending.push(entry.left, entry.right)
  }
  return result
 }
 function read(entry: Entry) {
  check(entry.type === 2)
  return entry.size ? chain(entry.start, entry.size, entry.size < 4096) : new Uint8Array()
 }
 return { root: children(root), children, read }
}

export function readMsg(bytes: Uint8Array) {
 const file = compoundFile(bytes), properties = file.root.get('__PROPERTIES_VERSION1.0')
 check(properties)
 const table = view(file.read(properties))
 check(table.byteLength >= 32 && (table.byteLength - 32) % 16 === 0)
 function codepage(tag: number) {
  for (let at = 32; at < table.byteLength; at += 16) {
   if (table.getUint32(at, true) === tag) return table.getUint32(at + 8, true)
  }
 }
 const encoding = (cp = 1252) => ({ 65001: 'utf-8', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 28591: 'iso-8859-1' }[cp] ?? `windows-${cp}`)
 const ansi = codepage(0x3ffd0003), internet = codepage(0x3fde0003)
 function field(storage: Map<string, Entry>, id: string) {
  for (const type of ['001F', '001E']) {
   const entry = storage.get('__SUBSTG1.0_' + id + type)
   if (entry) return new TextDecoder(type === '001F' ? 'utf-16le' : encoding(ansi), { fatal: true }).decode(file.read(entry)).replace(/\0+$/, '')
  }
  return ''
 }
 const name = field(file.root, '0C1A') || field(file.root, '0042')
 const address = field(file.root, '5D01') || field(file.root, '0C1F') || field(file.root, '0065')
 const subject = field(file.root, '0037'), text = field(file.root, '1000')
 let html = ''
 if (!text) {
  html = field(file.root, '1013')
  const binary = file.root.get('__SUBSTG1.0_10130102')
  if (!html && binary) html = new TextDecoder(encoding(internet ?? ansi)).decode(file.read(binary))
  if (!html && file.root.has('__SUBSTG1.0_10090102')) throw new Error('Compressed RTF bodies are unsupported.')
 }
 check(name || address || subject || text || html)
 const attachments: string[] = []
 for (const entry of file.root.values()) {
  if (entry.type !== 1 || !/^__ATTACH_VERSION1\.0_#[A-F0-9]{8}$/.test(entry.name)) continue
  const files = file.children(entry)
  attachments.push(field(files, '3707') || field(files, '3704') || field(files, '3001') || 'Unnamed attachment')
 }
 return { sender: name && address && name !== address ? `${name} <${address}>` : name || address, subject, text, html, attachments }
}
