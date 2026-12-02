import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { sessionAgent } from '../agent-attribution'
import { insist } from '../model'
import { seal, unseal } from '../seal'
import { publishDriveStep } from './apply'
import { planDrive, type Step } from './plan'

const ticketPurpose = (s: Session) => `chest-drive-import-v1:${s.operator.id}:${s.id}`
const ticketLifetime = 60 * 60 * 1000
export async function driveImport(env: Bindings, s: Session, path: string, input: any) {
 insist(s.operator.role === 'owner' && !sessionAgent(s), 'installation_owner_required', 403)
 if (path === '/drive-import/preview' || path === '/drive-import/approve') {
  const {steps, ...report} = planDrive(input.export, s.operator)
  if (path.endsWith('/preview')) return report
  insist(input.fingerprint === report.fingerprint, 'drive_preview_changed', 409)
  const expires = Date.now() + ticketLifetime
  const tickets = []
  for (const step of steps) {
   const ticket = await seal(env.SESSION_SECRET, ticketPurpose(s), JSON.stringify({expires, step}))
   tickets.push({ ticket, type:step.type, ...(step.type === 'item' && !step.folder ? { media:step.entry.id } : {}) })
  }
  return { ...report, tickets }
 }
 insist(path === '/drive-import/publish', 'not_found', 404)
 insist(typeof input.ticket === 'string' && input.ticket.length <= 100_000 && /^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/.test(input.ticket), 'invalid_drive_ticket', 403)
 const data = await unseal(env.SESSION_SECRET, ticketPurpose(s), input.ticket)
 insist(data, 'invalid_drive_ticket', 403)
 const {expires, step} = JSON.parse(data) as {expires:number; step:Step}
 insist(expires > Date.now(), 'drive_ticket_expired', 403)
 return { outcomes:await publishDriveStep(env, s, step, input.base64) }
}
