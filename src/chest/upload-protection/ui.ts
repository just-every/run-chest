import { card, esc, form, hidden, stamp, bytes } from '../ui-shared'

function changeView(c:any) {
 const label = c.item ? `<a class="link" href="/app/items/${esc(c.item)}">${esc(c.name)}</a>` : esc(c.name)
 const description = c.kind === 'rename' && c.before ? `${esc(c.before)} → ${label}` : label
 const size = c.kind === 'rename' ? '' : ` · ${bytes(c.size)}`
 const state = c.state === 'observed' ? 'Renamed before the pause' : esc(c.state)
 return `<li><strong>${description}</strong>${size} · ${state}<p>${esc(c.reasons.join('; '))}</p>${c.checksum?`<p>SHA-256 <code>${esc(c.checksum)}</code></p>`:''}${c.outcome?`<p>${esc(c.outcome)}</p>`:''}</li>`
}

export function protectionPage(rows:any[]) {
 const back='/app/upload-protection'
 const panels = rows.map(r => {
  const held = r.changes.filter((c:any) => c.state === 'held')
  const hasRename = held.some((c:any) => c.kind === 'rename')
  const controls = held.length
   ? form('/upload-protection/'+r.id,hidden('action','keep'),hasRename?'Discard held changes':'Keep originals',back,{buttonClass:'btn btn-outline'})
     +form('/upload-protection/'+r.id,hidden('action','release'),hasRename?'Release held changes':'Release held replacements',back,{buttonClass:'btn btn-outline'})
   : form('/upload-protection/'+r.id,hidden('action','resume'),'Resume this upload source',back)
  return card(r.paused?'Uploads paused':'Upload source resumed',`
   <p>${esc(r.actor)} · ${r.device?'device '+esc(r.deviceName??r.device):'browser session'} · first detected ${stamp(r.detectedAt)}</p>
   <ul class="events">${r.changes.map(changeView).join('')}</ul>
   ${r.paused?`<p>Release applies held changes when the file still matches the reviewed state and you can still edit it. Resolve held changes before resuming this source.</p>${controls}`:`<p>Resumed ${stamp(r.resumedAt)}</p>`}`)
 })
 return `<div class="page-head"><h1>Upload protection</h1><p class="lede">Chest holds suspect uploads and extension changes before publication. Other sessions and devices can keep working.</p></div><p><a class="link" href="/app/files">Back to Files</a></p><p class="quiet">Detection looks for scrambled content, lost file signatures, ransom-note filenames, and bursts of file extension changes.</p>${panels.join('') || '<p class="quiet">No suspect changes detected.</p>'}`
}
