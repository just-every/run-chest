import type { Bindings } from '../../auth.server'
import { ChestError, insist } from '../model'

export function collaboraOrigin(env: Bindings) {
 insist(env.COLLABORA_URL, 'collabora_not_configured', 503)
 let origin: URL
 try { origin = new URL(env.COLLABORA_URL) } catch { throw new ChestError('collabora_requires_https', 503) }
 const loopback = ['localhost', '127.0.0.1', '[::1]']
 const local = loopback.includes(origin.hostname) && loopback.includes(new URL(env.AUTH_ORIGIN).hostname)
 insist((origin.protocol === 'https:' || local && origin.protocol === 'http:') &&
  !origin.username && !origin.password && !origin.search && !origin.hash, 'collabora_requires_https', 503)
 return origin
}

export async function collaboraAvailable(env: Bindings) {
 try {
  const response = await fetch(new URL('/hosting/discovery', collaboraOrigin(env)), {
   redirect: 'manual', signal: AbortSignal.timeout(3000),
  })
  await response.body?.cancel()
  return response.ok
 } catch { return false }
}

export const bundledCollabora = (env: Bindings) => env.AUTH_LOCAL === 'true' && !env.RER_DEMO &&
 env.AUTH_ORIGIN === env.CHEST_LOCAL_COLLABORA_ORIGIN && !!env.CHEST_LOCAL_COLLABORA_URL &&
 (!env.COLLABORA_URL || env.COLLABORA_URL === env.CHEST_LOCAL_COLLABORA_URL)
