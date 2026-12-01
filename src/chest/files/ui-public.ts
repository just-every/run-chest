import { branding } from '../../branding'
import { headers } from '../api'
import { head, policy } from '../ui-shell'
import { esc, stamp } from '../ui-shared'
import { size } from './ui-item'
import { kindOf } from './ui-table'
import { identity } from '../../identity'
// Pages for people without a Chest account: a link for anyone and a file request. They read like sign-in (the
// wordmark above one card), and never show more than the link itself reveals.
// Request limits are set in decimal megabytes, so they read back that way.
export const megabytes = (n: number) => `${+(n / 1_000_000).toFixed(1)} MB`
export function publicPage(title: string, body: string, status = 200, extra: Record<string, string> = {}) {
 return new Response(`<!doctype html><html lang="en" class="rer-themed"><head>${head(title)}</head><body><main><p class="brand"><span data-rer-name>${esc(branding.name)}</span></p><h1>${esc(title)}</h1>${body}</main></body></html>`, { status, headers: { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy, 'x-robots-tag': 'noindex', ...extra } })
}
const gone: Record<string, [string, string]> = {
 policy: ['Link blocked by sharing policy', 'The organization’s current link policy blocks this link. Ask the person who shared it for access by name.'],
 not_found: ['Link not found', 'This link does not exist. Check that you copied all of it, or ask the person who sent it.'],
 unavailable: ['Link not available', 'This link no longer opens anything. Ask the person who sent it for a new one.'],
 revoked: ['Link turned off', 'The person who shared this link turned it off. Ask them for a new one if you still need the file.'],
 expired: ['Link expired', 'This link has expired. Ask the person who shared it for a new one.'],
 limit: ['Download limit reached', 'This link has been used for all the downloads it allows. Ask the person who shared it for a new one.'],
 download_off: ['Downloads turned off', 'The owner turned off original downloads for this link. Ask the person who shared it if you need the original.'],
 no_archive_members: ['No files available to download', 'There are no downloadable files in this shared folder.'],
}
export const refusedLink = (reason: string) => { const [title, text] = gone[reason] ?? gone.not_found; return publicPage(title, `<p>${esc(text)}</p>`, reason === 'not_found' || reason === 'unavailable' ? 404 : 410) }
export const passwordPage = (action: string, wrong = false, status = 200) => publicPage('Enter the password', `<p>The person who shared this link protected it with a password.</p>${wrong ? '<p class="notice" role="alert">That password is not right. Try again.</p>' : ''}<form method="post" action="${esc(action)}"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus><button class="action">Open</button></form>`, status)
const until = (link: { expires: string | null; limit: number | null; downloads: number }) => [link.expires ? `Open until ${stamp(link.expires)}` : '', link.limit !== null ? `${link.limit - link.downloads} of ${link.limit} downloads left` : ''].filter(Boolean).join(' · ')
export const uploadProgress = '<p role="status" data-request-progress aria-live="polite"></p><progress data-request-meter max="100" value="0" hidden aria-label="Upload progress"></progress><button type="button" data-request-pause hidden>Pause upload</button>'
export const unfinishedUploads = (uploads: {name:string;received:number;size:number}[]) => uploads.length ? `<h2>Unfinished uploads</h2><p>Choose the same file again to resume the stored parts.</p><ul>${uploads.map(u=>`<li>${esc(u.name)} · ${Math.floor(u.received*100/u.size)}% of ${esc(size(u.size))} received</li>`).join('')}</ul>` : ''
export function linkPage(base: string, link: { expires: string | null; limit: number | null; downloads: number }, root: { name: string; type: string }, files: { id: string; path: string; name: string; size: number; mediaType: string; canPreview: boolean; canDownload: boolean }[], downloads: boolean, discussion = '', sharer = '') {
 const terms = until(link)
 const facts = (f: { size: number; name: string }) => `${esc(size(f.size))} · ${esc(kindOf(f.name))}`
 const rows = root.type === 'folder' ? files.map(f => `<p><strong>${esc(f.path)}${esc(f.name)}</strong><br><span class="mono">${facts(f)}</span>${f.canPreview ? ` · <a href="${esc(`${base}/p/${f.id}`)}">Preview</a>` : ''}${f.canDownload ? ` · <a href="${esc(`${base}/f/${f.id}`)}" download>Download</a>` : ''}</p>`).join('') : files[0] ? `<p class="mono">${facts(files[0])}</p>` : ''
 const from = `${esc(sharer || 'Someone')}${identity.deployment !== identity.product ? ` at ${esc(identity.deployment)}` : ''}`
 const lede = root.type === 'folder' ? `<p>${from} shared this folder with you. ${files.length ? `${files.length} file${files.length === 1 ? '' : 's'}.` : 'It has no files yet.'}</p>` : `<p>${from} shared this file with you. You do not need an account to open it.</p>`
 const archive = root.type === 'folder' && files.some(f => f.canDownload) ? `<p><a class="action" href="${esc(base + '/archive')}" download>Download folder ZIP</a></p>` : ''
 return publicPage(root.name, `${lede}${terms ? `<p class="mono">${terms}</p>` : ''}${archive}${rows}${root.type === 'file' && files[0]?.canPreview ? `<p><a class="action" href="${esc(`${base}/p/${files[0].id}`)}">Preview</a></p>` : ''}${downloads ? root.type === 'file' && files[0] ? `<p><a class="action" href="${esc(`${base}/f/${files[0].id}`)}" download>Download</a></p>` : '' : `<p class="notice">${esc(gone.download_off[1])}</p>`}${discussion}`)
}
export const closedRequest = () => publicPage('File request closed', '<p>This file request is no longer accepting files. Ask the person who sent it whether they still need them.</p>', 410)
export const missingRequest = () => publicPage('File request not found', '<p>This file request does not exist. Check that you copied all of the link.</p>', 404)
type Receipt = { id?:string;title:string;at:string;status?:string;reasons?:string[];checklist?:string;canReplace?:boolean;files:{name:string;size:number;checksum:string}[] }
export function requestPage(action: string, r: { title: string; message: string; types: string[]; maxBytes: number; deadline: string | null; asker: string; checklist?:string[];verification?:string;verifiedEmail?:string;allowReplacement?:boolean;late?:string;duplicates?:string;submissions?:Receipt[];unfinished?:{name:string;received:number;size:number}[] }, error = '', status = 200, filing = '') {
 const limits = [`Up to 10 files, each up to ${esc(megabytes(r.maxBytes))}`, r.types.length ? `Accepted: ${esc(r.types.join(', '))}` : '', r.deadline ? `Deadline ${stamp(r.deadline)}` : ''].filter(Boolean).join(' · ')
 const receipts=r.submissions??[],replaceable=receipts.filter(s=>s.canReplace),completed=new Set(receipts.filter(s=>s.status==='accepted').map(s=>s.checklist))
 const checklist=r.checklist?.length?`<h2>Requested files</h2><ul>${r.checklist.map(v=>`<li>${completed.has(v)?'Received':'Still needed'} · ${esc(v)}</li>`).join('')}</ul><label for="checklist">This upload supplies</label><select id="checklist" name="checklist" required><option value="">Choose a requested item</option>${r.checklist.map(v=>`<option value="${esc(v)}">${esc(v)}</option>`).join('')}</select>`:''
 const replace=replaceable.length?`<label for="replace">Submission</label><select id="replace" name="replace"><option value="">Send a new submission</option>${replaceable.map(s=>`<option value="${esc(s.id!)}">Replace ${esc(s.files[0].name)} · ${esc(s.at)}</option>`).join('')}</select><p>Replacing keeps earlier versions. Choose one file for a replacement.</p>`:''
 const history=receipts.length?`<h2>Your receipts</h2><ul>${receipts.map(s=>`<li><a href="${esc(action)}/receipt/${esc(s.id!)}">${esc(s.files.map(f=>f.name).join(', '))}</a> · ${esc(s.status??'accepted')}${s.reasons?.length?` · ${esc(s.reasons.join(', '))}`:''}</li>`).join('')}</ul>`:''

 return publicPage(r.title, `<p>${esc(r.asker)} asked you for files. You do not need an account, and you will not see anything else in ${esc(branding.name)}.</p>${r.message ? `<p class="notice">${esc(r.message)}</p>` : ''}<p class="mono">${limits}</p><p>Late files: ${r.late==='quarantine'?'held for review':'refused'}. Duplicate content: ${r.duplicates==='reject'?'refused':r.duplicates==='quarantine'?'held for review':'kept as a separate submission'}. Active or executable content is held outside the library.</p>${r.verifiedEmail?`<p>Verified email: ${esc(r.verifiedEmail)}</p>`:''}${error ? `<p class="notice" role="alert">${esc(error)}</p>` : ''}${unfinishedUploads(r.unfinished??[])}<form data-request-upload method="post" action="${esc(action)}" enctype="multipart/form-data"><label for="name">Your name (optional)</label><input id="name" name="name" autocomplete="name">${r.verifiedEmail?'':`<label for="email">Your email (optional, unverified)</label><input id="email" name="email" type="email" autocomplete="email">`}${checklist}${replace}${filing}<label for="files">Files</label><input id="files" name="files" type="file" multiple required${r.types.length ? ` accept="${esc(r.types.map(t => `.${t}`).join(','))}"` : ''}><button class="action">Upload</button><p class="quiet">Large files upload in parts. Keep this browser’s cookies to resume uploads and view your receipts.</p>${uploadProgress}</form>${history}<script src="/chest-request.js" defer></script>`, status)
}
export function receiptPage(action: string, receipt: Receipt) {
 const held=receipt.status==='quarantined',rejected=receipt.status==='rejected',title=held?'Files held for review':rejected?'Submission rejected':'Files received'
 return publicPage(title, `<p>Your submission for “${esc(receipt.title)}” was received at <span class="mono">${stamp(receipt.at)}</span>. ${held?'It is isolated outside the library until the recipient reviews it.':rejected?'It was rejected by the recipient.':'The person who asked has been told.'}</p>${receipt.id?`<p class="mono">Receipt ${esc(receipt.id)} · ${esc(receipt.status??'accepted')}</p>`:''}${receipt.reasons?.length?`<p class="notice">${esc(receipt.reasons.join(', '))}</p>`:''}${receipt.files.map(f => `<p><strong>${esc(f.name)}</strong><br><span class="mono">${esc(size(f.size))} · SHA-256 <span class="request-checksum">${esc(f.checksum)}</span></span></p>`).join('')}${receipt.id?`<p><a href="${esc(action)}/receipt/${esc(receipt.id)}">Save this receipt link</a> (opens only in your submitting browser).</p>`:''}<p class="secondary-link"><a href="${esc(action)}">${receipt.canReplace?'Replace this submission or send more files':'Return to request'}</a></p>`)
}
