import { attempt } from '../audit/journal'
import type { Bindings } from '../../auth.server'
import { insist } from '../model'
import { who } from './access'
import { androidOfflineGrant, confirmOfflineWipe, deviceSession } from './devices'
import { sweep } from './shares'
import { changes, checkOffline, completeBackup, create, enrolBackup, hydrate, pinOffline, relocate, remove, tree, upload, uploadDestinations } from './sync'
import { receiveReport, repairInstructions, applyConflict } from '../sync-repair/service'
import { begin, complete, receive, status } from './uploads'
// /api/chest/sync: device-credential routes for sync clients. No cookie or browser origin is involved.
export async function syncRoute(env: Bindings, request: Request, path: string): Promise<unknown> {
 if (path === '/sync/offline/wipe' && request.method === 'POST') return confirmOfflineWipe(env, request)
 const s = await deviceSession(env, request), url = new URL(request.url), [, resource, key, sub, part, extra] = path.split('/').filter(Boolean), method = request.method
 if (path === '/sync/offline' && method === 'GET') {
  await androidOfflineGrant(env, s)
  return { active: true }
 }
 return attempt(env,s.operator.email,`device.${method.toLowerCase()}.${sub ?? key ?? 'request'}`,key ?? 'sync',{authority:`device:${(s as any).device}`},async()=>{
 await sweep(env)
 if (path === '/sync/repair' && method === 'GET') return repairInstructions(env,s,url.searchParams.get('folder')!)
 if (path === '/sync/repair' && method === 'POST') return receiveReport(env,s,await request.json())
 if (path === '/sync/repair/conflict' && method === 'POST') return applyConflict(env,s,await request.json())
 if (method === 'GET' && path === '/sync/tree') return tree(env, s, url)
 if (method === 'GET' && path === '/sync/changes') return changes(env, s, url)
 if (method === 'POST' && path === '/sync/backups') return enrolBackup(env, s, await request.json())
 if (method === 'POST' && key && sub === 'complete' && path === `/sync/backups/${key}/complete`) return completeBackup(env, s, decodeURIComponent(key), await request.json())
 if (method === 'GET' && key && path === `/sync/items/${key}/offline`) return pinOffline(env, s, key, url)
 if (method === 'GET' && key && path === `/sync/items/${key}/offline/check`) return checkOffline(env, s, key, url)
 if (method === 'GET' && path === '/sync/upload-destinations') return uploadDestinations(env, s, url)
 if (resource === 'uploads' && !extra) {
  const w = await who(env, s)
  if (method === 'POST' && path === '/sync/uploads') {
   const input = await request.json().catch(() => null) as { queueId?: unknown } | null
   const queueId = input?.queueId
   insist(typeof queueId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(queueId), 'invalid_queue_id')
   return begin(env, s, w, input, queueId)
  }
  if (key && !sub && method === 'GET') return status(env, w, key, s)
  if (key && sub === 'parts' && part && method === 'PUT') return receive(env, s, w, key, Number(part), request)
  if (key && sub === 'complete' && !part && method === 'POST') {
   try { return await complete(env, s, w, key) }
   catch (error) {
    // A concurrent attempt may have published the file before this attempt reached R2 or D1.
    const receipt = await (async () => {
     const current = await deviceSession(env, request)
     return status(env, await who(env, current), key, current)
    })().catch(() => null)
    if (receipt?.state === 'complete') return receipt
    throw error
   }
  }
  insist(false, 'not_found', 404)
 }
 if (method === 'POST' && path === '/sync/items') return create(env, s, url, request)
 if (key && sub === 'content' && method === 'GET') return hydrate(env, s, key, url, request)
 if (key && sub === 'content' && method === 'PUT') return upload(env, s, key, request, url.searchParams.get('backup'))
 if (key && sub === 'move' && method === 'POST') return relocate(env, s, key, url)
 if (key && !sub && method === 'DELETE') return remove(env, s, key, request, url.searchParams.get('backup'))
 insist(false, 'not_found', 404)
 })
}
