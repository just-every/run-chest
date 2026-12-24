// Move in: bring a folder from this computer, or the .zip files Google Takeout, Dropbox and Box give you, into a
// Chest space or folder with their folder tree. Folders are made through the ordinary folder API and each file goes
// up through the same resumable upload as a dropped file, so Chest checks every byte. Running the same move-in again
// skips what already arrived and continues files that were part-way through.
(() => {
  const panel = document.querySelector('[data-movein]')
  if (!panel || !window.fetch || !window.ChestZip || !window.DecompressionStream) return
  panel.hidden = false
  for (const note of document.querySelectorAll('[data-movein-needs-script]')) note.hidden = true
  const $ = s => panel.querySelector(s)
  const size = n => n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`
  const wait = ms => new Promise(r => setTimeout(r, ms))
  const problems = {
    invalid_name: 'Chest cannot use this name.', file_too_large: 'Larger than 4 GB, the most Chest takes in one file.', contribute_refused: 'You cannot add files there.',
    access_required: 'You cannot add files there.', checksum_mismatch: 'The bytes Chest received did not match. Nothing was saved.', upload_expired: 'Left unfinished too long. Run the move-in again.',
    not_zip: 'This is not a .zip file Chest can read.', encrypted: 'This file is password-protected inside the zip.', method: 'This file is compressed in a way Chest cannot read yet (unzip the archive on your computer and choose the folder instead).',
    crc: 'This file is damaged inside the zip, so it was not kept.',
    dropbox_history_bundle: 'Ask the owner to import this zip under Dropbox history and sharing.',
  }
  class Refused extends Error { constructor(code, detail) { super(code); this.code = code; this.detail = detail } }
  async function api(method, path, body) {
    let r
    try { r = await fetch('/api/chest' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' }) } catch { throw new Error('offline') }
    const data = await r.json().catch(() => ({}))
    if (r.status >= 500) throw new Error('server')
    if (!r.ok) throw new Refused(data.error || `http_${r.status}`, data.error === 'imports_closed' ? data.message : undefined)
    return data
  }
  // Network trouble is retried with backoff until it works or the person stops; a refusal is final.
  let stopped = false
  async function patiently(step) {
    for (let attempt = 0; ; attempt++) {
      if (stopped) throw new Refused('stopped')
      try { return await step() } catch (e) {
        if (e instanceof Refused || e instanceof ChestZip.ZipProblem) throw e
        $('[data-state]').textContent = 'Connection lost · carries on by itself'
        await Promise.race([wait(Math.min(30000, 1000 * 2 ** attempt)), new Promise(r => addEventListener('online', r, { once: true }))])
      }
    }
  }
  // What to bring in: every file and folder with its path. A Takeout download keeps only its Drive part, under a
  // "Google Drive" folder; Dropbox and Box zips already start with the folder that was downloaded.
  const junk = p => /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)/.test(p)
  async function plan(zips, picked) {
    const items = []
    for (const file of zips) {
      let list
      try { list = await ChestZip.entries(file) } catch (e) { items.push({ path: file.name, problem: e instanceof ChestZip.ZipProblem ? e.message : 'not_zip' }); continue }
      if (list.some(e => !e.folder && e.name === 'chest-dropbox.json')) {
        items.push({ path: file.name, problem: 'dropbox_history_bundle' })
        continue
      }
      const takeout = list.some(e => /^Takeout\/[^/]*Drive[^/]*\//.test(e.name))
      for (const e of list) {
        let path = e.name.replace(/^\/+/, '').replace(/\/+$/, '')
        if (!path || junk(path)) continue
        if (takeout) { const m = /^Takeout\/[^/]*Drive[^/]*\/(.+)$/.exec(path); if (!m) continue; path = `Google Drive/${m[1]}` }
        items.push(e.folder ? { path, folder: true } : { path, size: e.size, modified: e.modified, open: () => ChestZip.open(file, e) })
      }
    }
    for (const file of picked) {
      const path = file.webkitRelativePath || file.name
      if (junk(path)) continue
      items.push({ path, size: file.size, modified: file.lastModified, open: async () => ({ stream: file.stream(), check: () => {} }) })
    }
    return items
  }
  // Folders: made once each, or reused when one of that name is already there.
  const folders = new Map(), listed = new Map()
  async function folder(target, path, counts) {
    if (!path) return target
    if (folders.has(path)) return folders.get(path)
    const cut = path.lastIndexOf('/'), parent = await folder(target, path.slice(0, cut > 0 ? cut : 0), counts), name = path.slice(cut + 1)
    const made = await patiently(async () => {
      try { counts.folders++; return (await api('POST', '/items', { ...parent, type: 'folder', name })).id }
      catch (e) {
        counts.folders--
        if (!(e instanceof Refused) || e.code !== 'name_taken') throw e
        const key = parent.parent ?? `space:${parent.space}`
        if (!listed.has(key)) listed.set(key, (await api('GET', parent.parent ? `/items/${parent.parent}` : `/spaces/${parent.space}`)).children)
        const found = listed.get(key).find(c => c.name === name && c.type === 'folder')
        if (!found) throw new Refused('name_taken')
        return found.id
      }
    })
    const place = { parent: made }
    folders.set(path, place)
    return place
  }
  // One file: open (or reopen) its upload session, send the parts Chest does not hold yet, check the zip's CRC, finish.
  async function send(place, item, name, show) {
    const u = await patiently(() => api('POST', '/uploads', { ...place, name, size: item.size, lastModified: item.modified }))
    const have = new Set(u.parts), source = await item.open(), reader = source.stream.getReader()
    let n = 1, buffered = [], length = 0, sent = 0
    const flush = async last => {
      while (length >= u.partSize || (last && length > 0)) {
        const all = new Blob(buffered), take = Math.min(u.partSize, length), blob = all.slice(0, take), rest = all.slice(take)
        buffered = rest.size ? [new Uint8Array(await rest.arrayBuffer())] : []; length -= take
        if (!have.has(n)) await patiently(async () => { const r = await fetch(`/api/chest/uploads/${u.id}/parts/${n}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: blob, credentials: 'same-origin' }).catch(() => { throw new Error('offline') }); if (r.status >= 500) throw new Error('server'); if (!r.ok) throw new Refused((await r.json().catch(() => ({}))).error || `http_${r.status}`) })
        sent += take; n++; show(sent)
      }
    }
    for (;;) {
      if (stopped) { await reader.cancel(); throw new Refused('stopped') }
      const { done, value } = await reader.read()
      if (done) break
      buffered.push(value); length += value.length
      if (length >= u.partSize) await flush(false)
    }
    await flush(true)
    try { source.check() } catch (e) { await api('POST', `/uploads/${u.id}/cancel`, {}).catch(() => {}); throw e }
    await patiently(() => api('POST', `/uploads/${u.id}/complete`, {}))
  }
  function line(list, text) { const li = document.createElement('li'); li.textContent = text; $(list).append(li); $(list).parentElement.hidden = false }
  $('[data-start]').onclick = async () => {
    const zips = [...$('[data-zips]').files], picked = [...$('[data-folder]').files], chosen = $('[data-destination]').value, kind = chosen.slice(0, chosen.indexOf(':')), id = chosen.slice(chosen.indexOf(':') + 1)
    if (!zips.length && !picked.length) { $('[data-state]').textContent = 'Choose your .zip files or a folder first.'; return }
    const target = kind === 'space' ? { space: id } : { parent: id }
    stopped = false; folders.clear(); listed.clear()
    for (const list of ['[data-skipped]', '[data-failed]']) { $(list).replaceChildren(); $(list).parentElement.hidden = true }
    $('[data-start]').disabled = true; $('[data-stop]').hidden = false; $('[data-report]').hidden = false
    const counts = { folders: 0, files: 0, skipped: 0, failed: 0 }
    const tally = () => { $('[data-counts]').textContent = `${counts.files} file(s) and ${counts.folders} folder(s) added · ${counts.skipped} already there · ${counts.failed} not added` }
    $('[data-state]').textContent = 'Reading what you chose'
    const items = await plan(zips, picked), files = items.filter(i => !i.folder && !i.problem), total = files.reduce((n, i) => n + i.size, 0)
    let done = 0
    tally()
    for (const item of items) {
      if (stopped) break
      const cut = item.path.lastIndexOf('/'), dir = item.folder ? item.path : item.path.slice(0, Math.max(cut, 0)), name = item.path.slice(cut + 1)
      try {
        if (item.problem) throw new ChestZip.ZipProblem(item.problem)
        const place = await folder(target, dir, counts)
        if (item.folder) continue
        if (!item.size) { counts.skipped++; line('[data-skipped]', `${item.path} (empty file; Chest keeps no empty files)`); continue }
        $('[data-state]').textContent = `Uploading ${item.path}`
        await send(place, item, name, sent => { $('[data-bar]').value = total ? Math.floor((done + sent) * 100 / total) : 100; $('[data-bytes]').textContent = `${size(done + sent)} of ${size(total)}` })
        counts.files++
      } catch (e) {
        if (e instanceof Refused && e.code === 'stopped') break
        if (e instanceof Refused && e.code === 'name_taken') { counts.skipped++; line('[data-skipped]', `${item.path} (a file of this name is already there)`) }
        else { counts.failed++; line('[data-failed]', `${item.path}: ${problems[e.code ?? e.message] || `Chest refused it (${e.code ?? e.message}).`}`) }
      }
      if (!item.folder && !item.problem) done += item.size
      tally()
    }
    $('[data-bar]').value = stopped ? $('[data-bar]').value : 100
    $('[data-state]').textContent = stopped ? 'Stopped. Choose the same files and start again to carry on.' : 'Move-in finished'
    $('[data-start]').disabled = false; $('[data-stop]').hidden = true
    $('[data-open]').href = kind === 'space' ? `/app/spaces/${encodeURIComponent(id)}` : `/app/items/${id}`; $('[data-open]').hidden = false
  }
  $('[data-stop]').onclick = () => { stopped = true; $('[data-state]').textContent = 'Stopping after this part' }

  const dropbox = document.querySelector('[data-dropbox]')
  if (!dropbox) return
  dropbox.hidden = false
  const db = name => dropbox.querySelector(`[data-dropbox-${name}]`)
  const picker = db('zip'), previewButton = db('preview'), applyButton = db('apply'), status = db('state')
  const mappingList = db('mappings'), planList = db('plan'), results = db('results'), review = db('review')
  const issued = new Map()
  let archive, manifest, zipEntries, reviewed, bytesVerified
  const endpoint = (step, body) => api('POST', `/move-in/dropbox/${step}`, body)
  const message = e => e.detail || ({
    ...problems,
    dropbox_manifest_missing: 'The zip needs one chest-dropbox.json manifest at its root.',
    dropbox_revision_missing: 'An original is missing from the zip, repeated, or has a different size from the manifest.',
    invalid_dropbox_manifest: 'The zip needs a valid chest-dropbox-1 manifest.',
    unsupported_dropbox_manifest_field: 'This bundle has unsupported fields at the top of the manifest.',
    unsupported_dropbox_file_field: 'This bundle has unsupported file fields.',
    unsupported_dropbox_revision_field: 'This bundle has unsupported revision fields.',
    unsupported_dropbox_grant_field: 'This bundle has unsupported grant fields. Chest cannot apply those grants safely.',
    unsupported_dropbox_link_field: 'This bundle has unsupported link fields. Chest cannot replace those links safely.',
    dropbox_preview_changed: 'The review is out of date. Review the bundle again.',
    dropbox_recipient_inactive: 'A mapped recipient is no longer active. Choose an active account or leave access closed.',
    duplicate_dropbox_mapped_grant: 'Two grants on one file map to the same account. Leave one of them closed.',
    dropbox_source_already_imported: 'This Dropbox file has already been imported with different bytes, metadata or mappings.',
    dropbox_destination_or_policy_changed: 'The destination or policy changed during import. Review the bundle and try again.',
    invalid_expiry: 'The source access has expired.',
    guest_expiry_above_maximum: 'The source expiry exceeds Chest’s guest link policy.',
    expiry_beyond_maximum: 'The source expiry exceeds Chest’s grant policy.',
    expiry_required_by_policy: 'Chest’s grant policy requires an expiry.',
    sharing_policy_external_disabled: 'Chest’s sharing policy blocks external access.',
    unmapped_recipient: 'No recipient mapping',
    offline: 'Connection lost. Review and retry the same bundle.',
    server: 'Chest could not finish this request. Retry the same bundle.',
  }[e.code ?? e.message] || `Chest refused it (${e.code ?? e.message}).`)
  const element = (tag, text) => {
    const node = document.createElement(tag)
    if (text !== undefined) node.textContent = text
    return node
  }
  function busy(value) {
    picker.disabled = previewButton.disabled = value
    applyButton.disabled = value || !reviewed
    for (const select of mappingList.querySelectorAll('select')) select.disabled = value
  }
  function resetReview() {
    archive = manifest = zipEntries = reviewed = undefined
    bytesVerified = false
    issued.clear()
    for (const list of [mappingList, planList, results]) list.replaceChildren()
    review.hidden = true
    applyButton.disabled = true
    status.textContent = ''
  }
  picker.onchange = resetReview
  async function readEntry(entry, limit) {
    const source = await ChestZip.open(archive, entry), reader = source.stream.getReader()
    const chunks = []
    let length = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > limit) { await reader.cancel(); throw new Refused('dropbox_revision_missing') }
      chunks.push(value)
    }
    source.check()
    return new Blob(chunks)
  }
  async function readBundle(file) {
    archive = file
    zipEntries = new Map()
    for (const entry of await ChestZip.entries(file)) {
      if (entry.folder) continue
      zipEntries.set(entry.name, zipEntries.has(entry.name) ? null : entry)
    }
    const entry = zipEntries.get('chest-dropbox.json')
    if (!entry || entry.size > 256000) throw new Refused('dropbox_manifest_missing')
    const contents = await (await readEntry(entry, 256000)).text()
    try { manifest = JSON.parse(contents) } catch { throw new Refused('invalid_dropbox_manifest') }
  }
  async function verifyBundle(files) {
    const referenced = new Set(['chest-dropbox.json'])
    for (const file of files) for (const revision of file.revisions) referenced.add(revision.entry)
    const extra = [...zipEntries.keys()].find(path => !referenced.has(path))
    if (extra !== undefined) throw new Refused('dropbox_unlisted_entry', `ZIP entry is absent from the manifest: ${extra}`)
    for (const file of files) for (const revision of file.revisions) {
      const entry = zipEntries.get(revision.entry)
      const label = `${file.path} · Dropbox revision ${revision.id}`
      if (!entry || entry.size !== revision.size) throw new Refused('dropbox_revision_missing', `${label} · Original missing, repeated, or a different size from the manifest.`)
      const bytes = await (await readEntry(entry, revision.size)).arrayBuffer()
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const checksum = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
      if (bytes.byteLength !== revision.size || checksum !== revision.sha256) {
        throw new Refused('checksum_mismatch', `${label} · The original does not match the manifest size or SHA-256.`)
      }
    }
  }
  function renderPlan(plan) {
    mappingList.replaceChildren()
    planList.replaceChildren()
    const mapped = new Map(plan.mappings.map(m => [m.source, m.target]))
    for (const [index, { source, target }] of plan.mappings.entries()) {
      const field = element('label'), label = element('span', source), select = element('select')
      field.className = 'field'
      label.className = 'field-label'
      label.id = `dropbox-recipient-${index}`
      select.setAttribute('aria-labelledby', label.id)
      select.dataset.source = source
      const options = [{ email: '', name: 'Leave access closed' }, ...plan.people]
      for (const person of options) {
        const option = element('option', person.email ? `${person.name} · ${person.email}` : person.name)
        option.value = person.email
        select.append(option)
      }
      select.value = target ?? ''
      select.onchange = () => {
        reviewed = undefined
        applyButton.disabled = true
        planList.replaceChildren()
        results.replaceChildren()
        status.textContent = 'Review the bundle again to confirm the changed mappings.'
      }
      field.append(label, select)
      mappingList.append(field)
    }
    if (!plan.mappings.length) mappingList.append(element('p', 'This bundle has no named recipients.'))
    const revisions = plan.files.flatMap(file => file.revisions)
    db('inventory').textContent = `${plan.files.length} file(s) · ${revisions.length} revision(s) · ${revisions.reduce((total, revision) => total + revision.size, 0).toLocaleString()} bytes`
    for (const file of plan.files) {
      const item = element('li', `${file.path} · Dropbox file ${file.id}`), history = element('ul'), access = element('ul')
      for (const revision of file.revisions) {
        history.append(element('li', `Revision ${revision.id} · ${revision.modifiedAt} · ${revision.size.toLocaleString()} bytes · SHA-256 ${revision.sha256}`))
      }
      item.append(history)
      for (const grant of file.grants) {
        const who = mapped.get(grant.recipient)
        access.append(element('li', `${grant.recipient} · ${grant.role} grant · ${who || 'stays closed'}${grant.expires ? ' · expires ' + grant.expires : ''}`))
      }
      for (const link of file.links) {
        const who = mapped.get(link.recipient)
        access.append(element('li', `${link.recipient || 'Unknown audience'} · replacement link for ${link.id} · ${who || 'stays closed'} · ${link.download ? 'download allowed' : 'preview only'} · ${link.expires ? 'expires ' + link.expires : 'Chest guest expiry'}`))
      }
      if (access.children.length) item.append(access)
      planList.append(item)
    }
    review.hidden = false
  }
  previewButton.onclick = async () => {
    if (!picker.files.length) { status.textContent = 'Choose a Dropbox history bundle first.'; return }
    reviewed = undefined
    busy(true)
    status.textContent = 'Reading Dropbox bundle'
    try {
      if (!manifest) await readBundle(picker.files[0])
      const mappings = [...mappingList.querySelectorAll('select')].map(select => ({ source: select.dataset.source, target: select.value || null }))
      const plan = await endpoint('preview', { manifest, mappings })
      if (!bytesVerified) {
        if (!crypto.subtle) throw new Refused('secure_context_required', 'Open Chest on HTTPS or localhost to check the revision hashes.')
        status.textContent = 'Checking original revision hashes'
        await verifyBundle(plan.files)
        bytesVerified = true
      }
      renderPlan(plan)
      reviewed = plan
      status.textContent = 'Dropbox bundle ready to review'
    } catch (e) { status.textContent = message(e) }
    finally { busy(false) }
  }
  async function original(revision) {
    const bytes = new Uint8Array(await (await readEntry(zipEntries.get(revision.entry), revision.size)).arrayBuffer())
    const encoded = []
    for (let start = 0; start < bytes.length; start += 24576) {
      encoded.push(btoa(String.fromCharCode(...bytes.subarray(start, start + 24576))))
    }
    return encoded.join('')
  }
  function report(file, result, mapped) {
    const row = element('li'), link = element('a', file.path), access = element('ul')
    link.className = 'link'
    link.href = `/app/items/${encodeURIComponent(result.item)}`
    row.append(link, result.alreadyImported ? ' · Already imported' : ' · Imported')
    for (const { index, url } of result.urls) issued.set(`${file.id}:${index}`, url)
    for (const outcome of result.access) {
      const source = (outcome.kind === 'grant' ? file.grants : file.links)[outcome.index].recipient
      const recipient = mapped.get(source) ?? source ?? 'Unknown audience'
      const entry = element('li')
      if (outcome.status === 'closed') entry.textContent = `${recipient} · ${outcome.kind} closed · ${message(new Refused(outcome.reason))}`
      else if (outcome.kind === 'grant') entry.textContent = `${recipient} · ${result.alreadyImported ? 'grant previously applied' : 'grant applied'}`
      else {
        const url = issued.get(`${file.id}:${outcome.index}`)
        if (url) {
          const replacement = element('a', `Replacement link for ${recipient}`)
          replacement.className = 'link'
          replacement.href = url
          entry.append(replacement)
        } else entry.textContent = `${recipient} · replacement link already issued`
        if (outcome.expires) entry.append(` · expires ${outcome.expires}`)
      }
      access.append(entry)
    }
    if (access.children.length) row.append(access)
    results.append(row)
  }
  applyButton.onclick = async () => {
    if (!reviewed) return
    busy(true)
    results.replaceChildren()
    const { files, mappings, fingerprint } = reviewed
    const mapped = new Map(mappings.map(m => [m.source, m.target]))
    let failed = 0
    for (const file of files) {
      status.textContent = `Importing ${file.path}`
      try {
        const originals = []
        for (const revision of file.revisions) originals.push(await original(revision))
        const result = await endpoint('apply', { manifest, mappings, fingerprint, file: file.id, originals })
        report(file, result, mapped)
      } catch (e) { failed++; results.append(element('li', `${file.path} · ${message(e)}`)) }
    }
    status.textContent = failed ? `Dropbox move-in finished · ${failed} file(s) not imported` : 'Dropbox move-in finished'
    busy(false)
  }
})()
