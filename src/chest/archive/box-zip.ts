import { inflateRawSync } from 'node:zlib'

export const boxPathPart = (part: string) => part.length > 0 && part.length <= 240
 && part !== '.' && part !== '..' && !/[\\:\x00-\x1f\x7f]/.test(part) && part.trim() === part
export const boxPathKey = (path: string) => path.normalize('NFC').toLowerCase()
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

type ZipEntry = { path: string; directory: boolean; size: number; read(): Uint8Array }
const requireZip: (ok: unknown) => asserts ok = ok => { if (!ok) throw new Error('invalid_box_zip') }

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
 for (let bit = 0; bit < 8; bit++) byte = byte & 1 ? 0xedb88320 ^ byte >>> 1 : byte >>> 1
 return byte >>> 0
})
function crc32(bytes: Uint8Array) {
 let crc = 0xffffffff
 for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ crc >>> 8
 return (crc ^ 0xffffffff) >>> 0
}

export function boxZip(bytes: Uint8Array, maxEntries: number, maxBytes: number): ZipEntry[] {
 const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
 const u16 = (at: number) => view.getUint16(at, true)
 const u32 = (at: number) => view.getUint32(at, true)
 const endLimit = Math.max(0, bytes.length - 65557)
 let end = bytes.length - 22
 for (; end >= endLimit; end--) {
  if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break
 }
 requireZip(end >= endLimit)
 const count = u16(end + 10), start = u32(end + 16)
 requireZip(!u16(end + 4) && !u16(end + 6) && u16(end + 8) === count && count !== 65535)
 requireZip(count <= maxEntries && start + u32(end + 12) === end)
 const entries: ZipEntry[] = [], names = new Map<string, boolean>(), ranges: { start: number; end: number }[] = []
 let at = start, expanded = 0
 for (let index = 0; index < count; index++) {
  requireZip(at + 46 <= end && u32(at) === 0x02014b50)
  const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16)
  const packed = u32(at + 20), size = u32(at + 24), nameLength = u16(at + 28), offset = u32(at + 42)
  const extra = at + 46 + nameLength, next = extra + u16(at + 30) + u16(at + 32)
  requireZip(next <= end && !(flags & ~0x080e) && (method === 0 || method === 8) && !u16(at + 34))
  const rawName = bytes.subarray(at + 46, extra)
  requireZip(!!(flags & 0x800) || rawName.every(byte => byte < 128))
  const filename = utf8.decode(rawName), directory = filename.endsWith('/')
  const path = directory ? filename.slice(0, -1) : filename
  const key = boxPathKey(path), parts = path.split('/')
  const unixType = u32(at + 38) >>> 16 & 0xf000
  requireZip(path.length <= 4096 && parts.length <= 64 && parts.every(boxPathPart) && !names.has(key))
  requireZip(!unixType || unixType === (directory ? 0x4000 : 0x8000))
  requireZip(!directory || size === 0)
  requireZip(method !== 0 || size === packed)
  expanded += size
  requireZip(expanded <= maxBytes)

  requireZip(offset + 30 <= start && u32(offset) === 0x04034b50)
  requireZip(u16(offset + 6) === flags && u16(offset + 8) === method && u16(offset + 26) === nameLength)
  const data = offset + 30 + nameLength + u16(offset + 28)
  const packedEnd = data + packed
  requireZip(packedEnd <= start && rawName.every((byte, i) => byte === bytes[offset + 30 + i]))
  const localCrc = u32(offset + 14), localPacked = u32(offset + 18), localSize = u32(offset + 22)
  let entryEnd = packedEnd
  if (flags & 8) {
   requireZip((!localCrc || localCrc === crc) && (!localPacked || localPacked === packed) && (!localSize || localSize === size))
   const matches = (pos: number) => pos + 12 <= start && u32(pos) === crc && u32(pos + 4) === packed && u32(pos + 8) === size
   if (packedEnd + 16 <= start && u32(packedEnd) === 0x08074b50 && matches(packedEnd + 4)) entryEnd += 16
   else { requireZip(matches(packedEnd)); entryEnd += 12 }
  } else requireZip(localCrc === crc && localPacked === packed && localSize === size)

  entries.push({ path, directory, size, read: () => {
   const input = bytes.subarray(data, packedEnd)
   let content = input
   if (method === 8) {
    const output = inflateRawSync(input, { maxOutputLength: Math.max(size, 1), info: true }) as unknown as { buffer: Uint8Array; engine: { bytesWritten: number } }
    requireZip(output.engine.bytesWritten === input.length)
    content = output.buffer
   }
   requireZip(content.length === size && crc32(content) === crc)
   return content
  } })
  names.set(key, directory)
  ranges.push({ start: offset, end: entryEnd })
  at = next
 }
 requireZip(at === end)
 for (const path of names.keys()) {
  const parts = path.split('/')
  requireZip(parts.slice(1).every((_, i) => names.get(parts.slice(0, i + 1).join('/')) !== false))
 }
 ranges.sort((a, b) => a.start - b.start)
 let boundary = 0
 for (const range of ranges) {
  requireZip(range.start === boundary)
  boundary = range.end
 }
 requireZip(boundary === start)
 return entries
}
