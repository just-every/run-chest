import type { Row } from '../model'
import type { ErasureTarget } from './model'

export const holdSubject = (scope: string, value: string) =>
 scope === 'identity' ? value.trim().toLowerCase() : value

type ResolveAlias = (address: string) => string | undefined

function redactAddresses(text: string, resolve: ResolveAlias) {
 return text.replace(/[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, (address, offset: number) => {
  const normalized = address.toLowerCase()
  const alias = resolve(normalized)
  if (alias) return alias
  // Apostrophes are legal inside a mailbox. Only peel paired quotation
  // marks around the whole address, never a prefix of another mailbox.
  const quotes = /^'+/.exec(address)?.[0]
  if (quotes && text.startsWith(quotes, offset + address.length)) {
   const quoted = resolve(normalized.slice(quotes.length))
   if (quoted) return quotes + quoted
  }
  return address
 })
}

// The live transaction knows the selected address. Archive projections resolve
// candidates against the committed identity digests in the erasure journal.
export function anonymizeHold(row: Pick<Row, 'kind' | 'payload'>, resolve: ResolveAlias) {
 const p = row.payload
 if (row.kind === 'erasure-hold' && !p.active && p.scope === 'identity') {
  const subject = resolve(holdSubject(p.scope, p.subject)) ?? p.subject
  const reason = redactAddresses(p.reason, address => {
   const alias = resolve(address)
   return alias === subject ? alias : undefined
  })
  if (subject !== p.subject || reason !== p.reason) return {...p, subject, reason}
 }
 if (row.kind === 'erasure' && p.state === 'held') {
  const targets = p.targets.map((target: ErasureTarget) => target.store === 'preservation hold'
   ? {...target, detail: redactAddresses(target.detail, resolve)} : target)
  if (targets.some((target: ErasureTarget, i: number) => target.detail !== p.targets[i].detail)) return {...p, targets}
 }
}
