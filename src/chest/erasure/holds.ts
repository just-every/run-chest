import type { Row } from '../model'
import type { ErasureTarget } from './model'

export const holdSubject = (scope: string, value: string) =>
 scope === 'identity' ? value.trim().toLowerCase() : value

// Keep the reason, release state and prior custody outcome readable after erasure.
export function anonymizeHold(row: Row, email: string, alias: string) {
 const redact = (text: string) => text.replace(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
  address => address.toLowerCase() === email ? alias : address)
 const p = row.payload
 if (row.kind === 'erasure-hold' && !p.active && p.scope === 'identity' && holdSubject(p.scope, p.subject) === email) {
  return {...p, subject: alias, reason: redact(p.reason)}
 }
 if (row.kind === 'erasure' && p.state === 'held') {
  const targets = p.targets.map((target: ErasureTarget) => target.store === 'preservation hold'
   ? {...target, detail: redact(target.detail)} : target)
  if (targets.some((target: ErasureTarget, i: number) => target.detail !== p.targets[i].detail)) return {...p, targets}
 }
}
