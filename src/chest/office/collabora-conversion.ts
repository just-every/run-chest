import type { Bindings } from '../../auth.server'
import { providerFetch } from '../administration/provider-usage'
import { ChestError, insist } from '../model'

export function collaboraConverter(env: Bindings) {
 insist(env.COLLABORA_URL, 'collabora_not_configured', 503)
 let base: URL
 try { base = new URL(env.COLLABORA_URL) } catch { throw new ChestError('collabora_requires_https', 503) }
 const loopback = ['localhost', '127.0.0.1', '[::1]']
 const local = loopback.includes(base.hostname) && loopback.includes(new URL(env.AUTH_ORIGIN).hostname)
 insist((base.protocol === 'https:' || local && base.protocol === 'http:') && !base.username && !base.password && !base.search && !base.hash, 'collabora_requires_https', 503)
 return base
}

export function collaboraConversion(env: Bindings, bytes: Uint8Array, filename: string, options: { endpoint: URL; format: string; object: string; actor: string }) {
 const endpoint = new URL(`/cool/convert-to/${options.format}`, options.endpoint), body = new FormData()
 body.set('data', new Blob([bytes as BlobPart]), filename)
 return providerFetch(env, 'Collabora Online', options.object, options.actor, new Request(endpoint, {
  method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(60_000),
 }))
}
