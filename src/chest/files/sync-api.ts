import { attempt } from '../audit/journal'
import type { Bindings } from '../../auth.server'
import { insist } from '../model'
import { deviceSession } from './devices'
import { sweep } from './shares'
import { changes, completeBackup, create, enrolBackup, hydrate, relocate, remove, tree, upload } from './sync'
import { receiveReport, repairInstructions, applyConflict } from '../sync-repair/service'
// /api/chest/sync: device-credential routes for sync clients. No cookie or browser origin is involved.
export async function syncRoute(env: Bindings, request: Request, path: string): Promise<unknown> {
 const s = await deviceSession(env, request), url = new URL(request.url), [, , key, sub] = path.split('/').filter(Boolean), method = request.method
 return attempt(env,s.operator.email,`device.${method.toLowerCase()}.${sub ?? key ?? 'request'}`,key ?? 'sync',{authority:`device:${(s as any).device}`},async()=>{
 await sweep(env)
 if (path === '/sync/repair' && method === 'GET') return repairInstructions(env,s,url.searchParams.get('folder')!)
 if (path === '/sync/repair' && method === 'POST') return receiveReport(env,s,await request.json())
 if (path === '/sync/repair/conflict' && method === 'POST') return applyConflict(env,s,await request.json())
 if (method === 'GET' && path === '/sync/tree') return tree(env, s, url)
 if (method === 'GET' && path === '/sync/changes') return changes(env, s, url)
 if (method === 'POST' && path === '/sync/backups') return enrolBackup(env, s, await request.json())
 if (method === 'POST' && key && sub === 'complete' && path === `/sync/backups/${key}/complete`) return completeBackup(env, s, decodeURIComponent(key), await request.json())
 if (method === 'POST' && path === '/sync/items') return create(env, s, url, request)
 if (key && sub === 'content' && method === 'GET') return hydrate(env, s, key, url, request)
 if (key && sub === 'content' && method === 'PUT') return upload(env, s, key, request, url.searchParams.get('backup'))
 if (key && sub === 'move' && method === 'POST') return relocate(env, s, key, url)
 if (key && !sub && method === 'DELETE') return remove(env, s, key, request, url.searchParams.get('backup'))
 insist(false, 'not_found', 404)
 })
}
