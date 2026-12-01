import PostalMime from 'postal-mime'
import { Parser } from 'htmlparser2'
import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { esc } from '../ui-shared'
import { who, type Who } from './access'
import { previewBytes, previewSource } from './preview-source'
import { readMsg } from './msg-preview'

const MAX_ORIGINAL = 2 * 1024 * 1024, MAX_BODY = 64 * 1024
const renderer = 'chest-email-text-v1'
const hidden = new Set(['head', 'script', 'style', 'template', 'iframe', 'object'])
const blocks = new Set(['p', 'div', 'br', 'li', 'tr', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
class PreviewLimit extends Error {}

function htmlText(source: string) {
 const text: string[] = []
 let depth = 0, skipped = 0, tags = 0
 const parser = new Parser({
  onopentag(name) {
   if (++depth > 128 || ++tags > 16384) throw new PreviewLimit('The HTML body exceeds the markup limit.')
   if (hidden.has(name)) skipped++
   if (!skipped && blocks.has(name)) text.push('\n')
  },
  ontext(value) { if (!skipped) text.push(value) },
  onclosetag(name) {
   if (!skipped && blocks.has(name)) text.push('\n')
   if (hidden.has(name)) skipped--
   depth--
  }
 })
 parser.end(source)
 return text.join('').trim()
}

async function readEml(bytes: Uint8Array) {
 let lines = 0
 for (const byte of bytes) if (byte === 10 && ++lines > 40000) throw new PreviewLimit('The message exceeds the 40,000-line preview limit.')
 const mail = await PostalMime.parse(bytes, { maxHeadersSize: 65536, maxNestingDepth: 16, maxPartCount: 128, forceRfc822Attachments: true })
 if (!mail.headers.some(h => ['from', 'sender', 'subject', 'to', 'date', 'message-id'].includes(h.key))) throw new Error('Missing message headers.')
 const from = mail.from || mail.sender
 const sender = from?.name && from.address ? `${from.name} <${from.address}>` : from?.address || from?.name || ''
 return { sender, subject: mail.subject || '', text: mail.text, html: mail.html, attachments: mail.attachments.map(a => a.filename || 'Unnamed attachment') }
}

function messageView(mail: Awaited<ReturnType<typeof readEml>>) {
 if (mail.attachments.length > 100 || mail.attachments.some(name => name.length > 1024) || mail.sender.length > 4096 || mail.subject.length > 4096)
  throw new PreviewLimit('The message headers or attachment list exceed the preview limit.')
 const body = mail.text || htmlText(mail.html || '')
 return `<h2>${esc(mail.subject || '(No subject)')}</h2><p><strong>From</strong> ${esc(mail.sender || '(Unknown sender)')}</p>
 <pre>${esc(body.slice(0, MAX_BODY) || '(Empty body)')}</pre>${body.length > MAX_BODY ? '<p role="status">Showing the first 65,536 characters.</p>' : ''}
 <h2>Attachments (${mail.attachments.length})</h2>${mail.attachments.length ? `<ul>${mail.attachments.map(name => `<li>${esc(name)}</li>`).join('')}</ul>` : ''}`
}

export async function emailPreview(env: Bindings, s: Session, w: Who, key: string, version: string) {
 const { v } = await previewSource(env, s, w, key, version)
 const format = v.filename.split('.').pop()?.toLowerCase()
 let content: string
 if (format !== 'eml' && format !== 'msg') content = '<p role="status">This version is not a saved email.</p>'
 else if (v.size > MAX_ORIGINAL) content = '<p role="status">This message exceeds the 2 MiB email preview limit.</p>'
 else {
  const bytes = await previewBytes(env, v)
  try {
   content = messageView(format === 'eml' ? await readEml(bytes) : readMsg(bytes))
  } catch (error) {
   let reason = `The ${format.toUpperCase()} message is damaged or unsupported.`
   if (error instanceof PreviewLimit || error instanceof Error && error.message === 'Compressed RTF bodies are unsupported.') reason = error.message
   else if (error instanceof Error && /^Maximum .* exceeded/.test(error.message)) reason = 'The message exceeds the MIME structure limit.'
   content = `<p role="status">${esc(reason)}</p>`
  }
 }
 const { current } = await previewSource(env, s, await who(env, s), key, version, v.checksum)
 return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Email preview</title>
 <style>body{font:15px/1.5 system-ui;margin:16px;overflow-wrap:anywhere}pre{font:inherit;white-space:pre-wrap}h2{font-size:1.2em}</style>
 <h1>Email preview</h1><p>${esc(v.filename)} · ${version === current ? 'Current version' : 'Retained version'}</p>${content}
 <p><a href="/api/chest/items/${esc(key)}/bytes/${esc(version)}?download=true">Download original</a></p>
 <small>Source version: ${esc(version)}<br>Renderer: ${renderer}</small></html>`, { headers: {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "sandbox allow-same-origin allow-downloads; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
 } })
}
