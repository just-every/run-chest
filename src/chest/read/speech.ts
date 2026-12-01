import type { Bindings } from '../../auth.server'

export const SPEECH_TYPES = ['video/mp4', 'video/quicktime', 'audio/mpeg', 'audio/wav', 'audio/mp4']
export const SPEECH_BYTES = 50_000_000
export const SPEECH_SECONDS = 1800
export const SPEECH_PARSER = 'chest:whisper:1'
export type SpeechSegment = { startMs: number; endMs: number; offset: number }
export type Speech = {
 mediaType: string
 language: 'en' | 'es' | null
 confidence: number | null
 model: string
 segments: SpeechSegment[]
 indexedThroughMs: number
 partial: boolean
}
export type SpeechMatch = Omit<Speech, 'segments' | 'mediaType' | 'partial' | 'indexedThroughMs'> & { parser: string; startMs: number; endMs: number }

export function speechType(bytes: Uint8Array): string | null {
 const at = (n: number) => String.fromCharCode(...bytes.subarray(n, n + 4))
 const tag = at(0), box = at(4), brand = at(8)
 if (['RIFF', 'RF64', 'RIFX'].includes(tag) && brand === 'WAVE') return 'audio/wav'
 if (tag.startsWith('ID3') && bytes[3] >= 2 && bytes[3] <= 4 ||
     bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2 && (bytes[1] & 0x18) !== 8 &&
     (bytes[2] & 0xf0) > 0 && (bytes[2] & 0xf0) < 0xf0 && (bytes[2] & 0x0c) !== 0x0c) return 'audio/mpeg'
 if (box === 'ftyp') {
  if (brand === 'qt  ') return 'video/quicktime'
  if (['M4A ', 'M4B '].includes(brand)) return 'audio/mp4'
  if (/^(iso[m2-9]|mp4[12]|avc1|hvc1|dash|M4V |MSNV)$/.test(brand)) return 'video/mp4'
 }
 // QuickTime files written without a file type atom start with a legacy atom.
 if (['moov', 'mdat', 'wide'].includes(box) && bytes.length >= 8 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) >= 8) return 'video/quicktime'
 return null
}

export function speechEndpoint(env: Bindings): URL | null {
 if (!env.CHEST_SPEECH_URL || !env.CHEST_SPEECH_TOKEN) return null
 try {
  const url = new URL(env.CHEST_SPEECH_URL)
  if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port &&
      url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash) return url
 } catch { /* Invalid installation settings are shown as unavailable. */ }
 return null
}

type Transcript = { state: 'done'; speech: Speech; text: string }
type RunnerState = Transcript | { state: 'waiting' | 'busy' | 'missing' | 'failed' | 'unavailable' | 'no_audio' | 'unsupported_language' }

export async function eraseSpeech(env: Bindings, checksum: string) {
 const endpoint = speechEndpoint(env)
 if (!endpoint) return false
 try {
  const response = await fetch(new URL(`/transcriptions/${checksum}`, endpoint), {
   method: 'DELETE', headers: { authorization: `Bearer ${env.CHEST_SPEECH_TOKEN}` },
   redirect: 'manual', signal: AbortSignal.timeout(5000),
  })
  await response.body?.cancel()
  return response.status === 204
 } catch { return false }
}

export async function speechRequest(env: Bindings, endpoint: URL, checksum: string, mediaType: string, blob?: R2ObjectBody): Promise<RunnerState> {
 try {
  const headers = new Headers({ authorization: `Bearer ${env.CHEST_SPEECH_TOKEN}` })
  const signal = AbortSignal.timeout(10_000)
  const upload = blob && new FixedLengthStream(blob.size)
  if (blob && upload) {
   headers.set('content-type', mediaType)
   // Workerd derives the request length from the body. A busy runner may close
   // the upload early, and the runner verifies the checksum before accepting it.
   void blob.body.pipeTo(upload.writable, { signal }).catch(() => {})
  }
  const response = await fetch(new URL(`/transcriptions/${checksum}`, endpoint), {
   method: blob ? 'POST' : 'GET', headers, body: upload?.readable, redirect: 'manual', signal,
  })
  if (!response.ok || response.status === 202) {
   if (response.headers.get('content-length') === '0') await response.arrayBuffer()
   else await response.body?.cancel()
   switch (response.status) {
    case 400: return { state: 'failed' }
    case 202: return { state: 'waiting' }
    case 404: return { state: 'missing' }
    case 429: return { state: 'busy' }
    default: return { state: 'unavailable' }
   }
  }
  const length = Number(response.headers.get('content-length'))
  if (!length || length > 500_000) { await response.body?.cancel(); return { state: 'failed' } }
  const r = await response.json() as any
  if (r.checksum !== checksum) return { state: 'failed' }
  if (['failed', 'no_audio', 'unsupported_language'].includes(r.state)) return { state: r.state }
  if (r.state !== 'done' || typeof r.model !== 'string' || !/^faster-whisper\/[\w.-]{1,100}$/.test(r.model) ||
      ![null, 'en', 'es'].includes(r.language) || !(r.confidence === null || typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 1) ||
      !Number.isInteger(r.indexedThroughMs) || r.indexedThroughMs < 0 || r.indexedThroughMs > SPEECH_SECONDS * 1000 ||
      typeof r.partial !== 'boolean' || !Array.isArray(r.segments) || r.segments.length > 5000) return { state: 'failed' }

  const segments: SpeechSegment[] = [], parts: string[] = []
  let offset = 0
  for (const s of r.segments) {
   if (!s || typeof s.text !== 'string' || !Number.isInteger(s.startMs) || !Number.isInteger(s.endMs) ||
       s.startMs < (segments.at(-1)?.startMs ?? 0) || s.startMs >= s.endMs || s.endMs > r.indexedThroughMs) return { state: 'failed' }
   const text = s.text.normalize('NFC').replace(/\s+/g, ' ').trim()
   if (!text) continue
   segments.push({ startMs: s.startMs, endMs: s.endMs, offset })
   parts.push(text)
   offset += text.toLowerCase().length + 1
  }
  return { state: 'done', text: parts.join(' '), speech: { mediaType, language: r.language, confidence: r.confidence, model: r.model, segments, indexedThroughMs: r.indexedThroughMs, partial: r.partial } }
 } catch { return { state: 'unavailable' } }
}

export function speechMatch(speech: Speech, at: number, length: number): SpeechMatch | undefined {
 const start = speech.segments.findLast(s => s.offset <= at)
 const end = speech.segments.findLast(s => s.offset < at + length)
 if (!start || !end) return
 return { parser: SPEECH_PARSER, model: speech.model, language: speech.language, confidence: speech.confidence, startMs: start.startMs, endMs: end.endMs }
}

export function speechClock(ms: number) {
 const seconds = Math.floor(ms / 1000)
 return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function speechLanguage(language: Speech['language']) {
 return language === 'es' ? 'Spanish' : language === 'en' ? 'English' : 'Language undetected'
}
