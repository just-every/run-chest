import type { Bindings } from '../auth.server'
import type { Session } from '../modules/operator-auth/index.mjs'
import { roles } from './access'
import type { ContentReadGuard } from './content-security/scan'
import { documentNotice } from './files/notify'
import { commit, maybe } from './files/repo'
import type { Document } from './model'
import { decode } from './store'

async function reminderAccess(env: Bindings, doc: Document, email: string, contentGuards?: ContentReadGuard[]) {
 if (doc.trash) return null
 const operator = await env.DB.prepare("SELECT id,email,role FROM oa_operators WHERE email=? AND status='active'")
  .bind(email).first<{ id: string } & Pick<Session['operator'], 'email'|'role'>>()
 if (!operator) return null
 const access = await roles(env, { operator }, doc, undefined, contentGuards)
 return access.roles.length ? { operator, fences: access.fences } : null
}

export async function canReadDocumentNotice(env: Bindings, key: string, email: string) {
 const row = await maybe<Document>(env, 'document', key)
 return !!row && !!await reminderAccess(env, row.payload, email)
}

// Dates in the Library are calendar days in UTC. A delayed tick may still send
// a reminder during its lead window, which closes at the start of the due date.
export async function sweepDocumentReminders(env: Bindings, scheduledTime: number) {
 const at = new Date(scheduledTime).toISOString()
 const today = at.slice(0, 10)
 const due = await env.DB.prepare(`
  WITH checks(kind, field) AS (VALUES ('review', '$.reviewDate'), ('expiry', '$.expiryDate')),
  pending AS (
   SELECT d.*, checks.kind AS check_kind, json_extract(d.payload, checks.field) AS due_date,
    json_extract(d.payload, '$.reminder.days') AS lead_days
   FROM chest_records d CROSS JOIN checks
   WHERE d.kind='document' AND json_extract(d.payload, '$.trash')=0
    AND json_type(d.payload, '$.reminder.days')='integer'
  )
  SELECT pending.*, 'document-reminder:'||id||':'||check_kind||':'||due_date AS notice_id
  FROM pending
  WHERE due_date>?1 AND date(due_date, '-'||lead_days||' days')<=?1
   AND NOT EXISTS (
    SELECT 1 FROM json_each(pending.payload, '$.completions') c
    WHERE json_extract(c.value, '$.kind')=pending.check_kind AND json_extract(c.value, '$.date')=pending.due_date
   )
   AND NOT EXISTS (SELECT 1 FROM chest_records n WHERE n.id='document-reminder:'||pending.id||':'||check_kind||':'||due_date)
 `).bind(today).all<{ id: string; kind: string; revision: string; payload: string; check_kind: 'review'|'expiry'; due_date: string; notice_id: string }>()

 for (const check of due.results) {
  const row = decode<Document>(check)
  const recipient = row.payload.reminder?.recipient
  const contentGuards: ContentReadGuard[] = []
  const access = recipient && await reminderAccess(env, row.payload, recipient, contentGuards)
  if (!recipient || !access) continue
  const { operator, fences } = access
  const { check_kind: kind, due_date: date } = check
  const told = documentNotice(check.notice_id, recipient, `document.${kind}.reminder`, row.id, `“${row.payload.title}” has a ${kind} check due on ${date}.`, at)
  try {
   // The notice ID is also the delivery receipt. Commit it against the exact
   // record and current grants, so a concurrent tick or edit cannot send it twice.
   await commit(env, null, [{ row: told }], {
    fences: [row, ...fences],
    preconditions: [...contentGuards.map(({ sql, params }) => ({
     sql: `INSERT INTO chest_assert(ok) SELECT CASE WHEN (${sql}) THEN 1 ELSE 0 END`,
     params,
    })), {
     sql: "INSERT INTO chest_assert(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=? AND role=? AND status='active') THEN 1 ELSE 0 END",
     params: [operator.id, recipient, operator.role],
    }],
   })
  } catch (error) {
   if (!String(error).includes('CHECK constraint failed: ok=1')) throw error
  }
 }
}
