import type { Bindings } from '../auth.server'
import { branding } from '../branding'
import { importsClosed } from '../modules/owner-claim/import-switch.mjs'
import { ChestError } from './model'

/** The owner turned imports off, or agents are paused. The message says why and who can open them again. */
export class ImportsClosed extends ChestError {
 constructor(message: string) { super('imports_closed', 409); this.message = message }
}
/** Asked before a move-in writes. A review, undo, progress and the kept originals bring nothing in and do not ask. */
export async function requireImports(env: Bindings) {
 const closed = await importsClosed(env.DB, { setting: env.RER_IMPORT_DOOR, app: branding.name, origin: env.AUTH_ORIGIN })
 if (closed) throw new ImportsClosed(`${closed.message} ${closed.next}`)
}
