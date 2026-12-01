// Files and folders can be picked or dropped. Each file goes up in parts with its own progress and result.
// Reselecting after a reload continues from the parts Chest already holds. The plain file form works without JS.
(() => {
  const panels = [...document.querySelectorAll('[data-upload]')]
  if (!panels.length || !window.fetch) return
  const problems = {
    name_taken: 'A file with this name is already here. Rename one of them and try again.',
    folder_name_taken: 'A file or differently capitalized folder blocks this path. Rename it and try again.',
    local_read_failed: 'Chest could not read this path. Check that it is available on this device and try again.',
    local_hash_unavailable: 'Open Chest in a secure browser connection to upload folders.',
    file_too_large: 'This file is larger than 4 GB, the most Chest takes in one file today.',
    suspect_upload_held: 'This upload source was paused. Suspect bytes were held before publication. Open Upload protection from Files to review and resume.',
    incident_downloads_paused: 'Downloads in this affected folder are paused. Open Upload protection from Files.',
    storage_limit_exceeded: 'This space has reached its storage limit. Ask the owner to raise the limit or permanently erase retained files.',
    invalid_size: 'Empty files cannot be uploaded.',
    invalid_name: 'Chest cannot use this name. Rename the file or folder and try again.',
    contribute_refused: 'You cannot add files here.',
    access_required: 'You cannot add files here.',
    checksum_mismatch: 'The bytes Chest received do not match this file. Nothing was saved.',
    upload_expired: 'This upload was left unfinished for too long. Choose the file again to start over.',
  }
  const size = n => n < 1024 ? `${n} bytes` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`
  const wait = ms => new Promise(r => setTimeout(r, ms))
  const clock = s => s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
  // Checking every byte reads the whole file through twice on the server, one request with no progress of its own.
  // Measured locally at 17 to 22 MB a second (1 GB took about 60 s), so the estimate uses the slower figure.
  const CHECK_RATE = 16 * 1048576
  class Refused extends Error { constructor(code, detail) { super(code); this.code = code; this.detail = detail } }
  async function api(method, path, body) {
    let response
    try { response = await fetch('/api/chest' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' }) }
    catch { throw new Error('offline') }
    const data = await response.json().catch(() => ({}))
    if (response.status >= 500) throw new Error('server')
    if (!response.ok) throw new Refused(data.error || `http_${response.status}`, data)
    return data
  }
  async function folder(target, path, folders) {
    if (!path) return target
    if (folders.has(path)) return folders.get(path)
    const cut = path.lastIndexOf('/'), name = path.slice(cut + 1)
    if (name !== name.trim()) throw new Refused('invalid_name')
    const parent = await folder(target, cut < 0 ? '' : path.slice(0, cut), folders)
    let child
    try { child = await api('POST', '/items', { ...parent, name, type: 'folder' }) }
    catch (e) {
      if (!(e instanceof Refused) || e.code !== 'name_taken') throw e
      const view = await api('GET', parent.parent ? `/items/${parent.parent}` : `/spaces/${parent.space}`)
      child = view.children.find(c => c.type === 'folder' && c.name === name)
      if (!child) throw new Refused('folder_name_taken')
    }
    const place = { parent: child.id }
    folders.set(path, place)
    return place
  }
  async function* dropped(entry, path = entry.name) {
    try {
      if (entry.isFile) {
        yield { path, file: await new Promise((resolve, reject) => entry.file(resolve, reject)) }
        return
      }
      const reader = entry.createReader()
      let empty = true
      // Browsers can return several batches for a single directory.
      for (let children; (children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))).length;) {
        empty = false
        for (const child of children) yield* dropped(child, `${path}/${child.name}`)
      }
      if (empty) yield { path, directory: true }
    } catch { yield { path, error: 'local_read_failed' } }
  }
  async function partsChecksum(file, partSize, maxSize) {
    if (!crypto.subtle) throw new Refused('local_hash_unavailable')
    if (!file.size) throw new Refused('invalid_size')
    if (file.size > maxSize) throw new Refused('file_too_large')
    const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      byte => byte.toString(16).padStart(2, '0')).join('')
    const checksums = []
    // Read at most one part at a time, including for multi-GB originals.
    try {
      for (let start = 0; start < file.size; start += partSize) {
        checksums.push(await hash(await file.slice(start, start + partSize).arrayBuffer()))
      }
      return await hash(new TextEncoder().encode(checksums.join('')))
    } catch { throw new Refused('local_read_failed') }
  }
  // One part with upload progress; resolves when Chest has recorded it.
  function put(job, n, blob) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); job.xhr = xhr
      xhr.open('PUT', `/api/chest/uploads/${job.id}/parts/${n}`)
      xhr.setRequestHeader('content-type', 'application/octet-stream')
      xhr.upload.onprogress = e => { job.inflight = e.loaded; draw(job) }
      xhr.onload = () => { job.xhr = null; job.inflight = 0; if (xhr.status === 200) resolve(JSON.parse(xhr.responseText)); else if (xhr.status >= 500) reject(new Error('server')); else { let code = `http_${xhr.status}`; try { code = JSON.parse(xhr.responseText).error || code } catch {} reject(new Refused(code)) } }
      xhr.onerror = () => { job.xhr = null; job.inflight = 0; reject(new Error('offline')) }
      xhr.onabort = () => { job.xhr = null; job.inflight = 0; reject(new Error('paused')) }
      xhr.send(blob)
    })
  }
  function draw(job) {
    const total = job.file?.size ?? 0, got = Math.min(total, job.received + (job.inflight || 0)), pct = total ? Math.floor(got * 100 / total) : 0
    const label = { waiting: 'Waiting', starting: 'Starting', uploading: `Uploading ${pct}%`, paused: `Paused at ${pct}%`, retrying: `Connection lost at ${pct}% · resumes by itself`, verifying: 'Checking every byte', done: job.directory ? 'Folder ready' : job.already ? 'Already uploaded' : 'Uploaded', failed: 'Not uploaded', cancelled: 'Cancelled' }[job.state]
    job.row.dataset.state = job.state
    job.status.textContent = label
    if (job.state === 'verifying') {
      job.checking ??= { since: Date.now(), tick: setInterval(() => draw(job), 1000) }
      job.bar.removeAttribute('value')
      job.bytes.textContent = `${clock(Math.round((Date.now() - job.checking.since) / 1000))} so far · up to about ${clock(Math.max(1, Math.round(total / CHECK_RATE)))} for ${size(total)}`
    } else {
      if (job.checking) { clearInterval(job.checking.tick); job.checking = null }
      job.bar.value = job.state === 'done' ? 100 : pct
      job.bytes.textContent = !job.file ? '' : job.state === 'done' ? `${size(total)} · SHA-256 ${job.checksum.slice(0, 6)}…${job.checksum.slice(-7)}` : `${size(got)} of ${size(total)}`
    }
    job.pause.hidden = !['uploading', 'retrying', 'paused'].includes(job.state)
    job.pause.textContent = job.state === 'paused' ? 'Resume' : 'Pause'
    job.cancel.hidden = ['done', 'failed', 'cancelled', 'verifying'].includes(job.state)
  }
  // A resumed upload shows its live progress only: its line under Unfinished uploads goes, and the list with its last.
  function resumed(job) {
    const panel = job.row.closest('[data-upload]'), line = panel.querySelector(`[data-waiting="${CSS.escape(job.id)}"]`)
    for (const summary of document.querySelectorAll(`[data-upload-summary="${CSS.escape(job.id)}"]`)) {
      const section = summary.closest('section'); summary.remove()
      if (section && !section.querySelector('[data-upload-summary]')) section.remove()
    }
    if (!line) return
    line.remove()
    const waiting = panel.querySelector('.upload-waiting')
    if (waiting && !waiting.querySelector('[data-waiting]')) waiting.remove()
  }
  async function send(job) {
    job.state = 'starting'; job.problem.textContent = ''; draw(job)
    for (let attempt = 0; ; attempt++) {
      try {
        if (job.error) throw new Refused(job.error)
        const panel = job.row.closest('[data-upload]')
        if (job.folders && job.file && !job.partsChecksum) {
          if (job.file.name !== job.file.name.trim()) throw new Refused('invalid_name')
          job.partsChecksum = await partsChecksum(job.file, Number(panel.dataset.partSize), Number(panel.dataset.maxSize))
        }
        if (job.state === 'cancelled') return
        const dir = job.directory ? job.path : job.path.slice(0, Math.max(0, job.path.lastIndexOf('/')))
        const place = job.folders ? await folder(job.target, dir, job.folders) : job.target
        if (job.state === 'cancelled') return
        if (job.directory) { job.state = 'done'; draw(job); return }
        const u = await api('POST', '/uploads', { ...place, ...Object.fromEntries([...panel.querySelectorAll('input[name],select[name]')].filter(el=>el.type!=='radio'||el.checked).map(el=>[el.name,el.value])), name: job.file.name, size: job.file.size, lastModified: job.file.lastModified, partsChecksum: job.partsChecksum })
        if (job.state === 'cancelled') {
          if (u.state === 'open') await api('POST', `/uploads/${u.id}/cancel`, {}).catch(() => {})
          return
        }
        job.already = u.state === 'complete'
        job.id = u.id; job.received = u.received; job.state = 'uploading'; draw(job); resumed(job)
        const have = new Set(u.parts), count = Math.ceil(job.file.size / u.partSize)
        let done = u
        if (!job.already) {
          for (let n = 1; n <= count; n++) {
            if (have.has(n)) continue
            if (job.state === 'paused' || job.state === 'cancelled') return
            const start = (n - 1) * u.partSize, part = job.file.slice(start, Math.min(job.file.size, start + u.partSize))
            job.state = 'uploading'; draw(job)
            const after = await put(job, n, part); job.received = after.received; attempt = 0; draw(job)
          }
          job.state = 'verifying'; draw(job)
          done = await api('POST', `/uploads/${job.id}/complete`, {})
        }
        const item = await api('GET', `/items/${done.result.item}`)
        if (job.state === 'paused' || job.state === 'cancelled') return
        job.result = done.result; job.checksum = (item.versions.find(v => v.id === done.result.version) || item.versions[0]).checksum
        job.state = 'done'; draw(job); return
      } catch (e) {
        if (job.state === 'paused' || job.state === 'cancelled') return
        if (e instanceof Refused) { job.state = 'failed'; job.problem.textContent = e.code === 'storage_limit_exceeded' && e.detail ? `${e.detail.scope === 'user' ? 'Personal area' : 'Space'} storage limit: ${e.detail.usedBytes} bytes used of ${e.detail.limitBytes} bytes. Ask a service settings admin to raise the limit or permanently erase retained files.` : problems[e.code] || `Chest refused this file (${e.code}).`; draw(job); return }
        job.state = 'retrying'; draw(job)
        await Promise.race([wait(Math.min(30000, 1000 * 2 ** attempt)), new Promise(r => addEventListener('online', r, { once: true }))])
        if (job.state !== 'retrying') return
      }
    }
  }
  function row(panel, entry) {
    const li = document.createElement('li'); li.className = 'upload-item'
    li.innerHTML = '<div class="upload-line"><strong class="upload-name"></strong><span class="upload-status mono"></span></div><progress max="100" value="0"></progress><div class="upload-line"><span class="upload-bytes mono"></span><span class="upload-buttons"><button type="button" class="upload-button" data-pause>Pause</button><button type="button" class="upload-button" data-cancel>Cancel</button></span></div><p class="upload-problem" role="alert"></p>'
    li.querySelector('.upload-name').textContent = entry.path
    li.querySelector('progress').hidden = !entry.file
    panel.querySelector('[data-list]').append(li)
    return li
  }
  for (const panel of panels) {
    panel.hidden = false
    for (const fallback of document.querySelectorAll('[data-upload-fallback]')) fallback.hidden = true
    const target = { space: panel.dataset.space || undefined, parent: panel.dataset.parent || undefined, item: panel.dataset.item || undefined }
    const jobs = []
    const refresh = panel.querySelector('[data-refresh]')
    let running = null, folderBatch = false
    async function drain() {
      if (running) return running
      running = (async () => {
        for (let job; (job = jobs.find(j => j.state === 'waiting')); ) await send(job)
        running = null
        const settled = jobs.filter(j => j.state !== 'cancelled')
        if (!folderBatch && settled.length && settled.every(j => j.state === 'done')) {
          await wait(500)
          if (!folderBatch && jobs.every(j => ['done', 'cancelled'].includes(j.state))) location.href = !target.item && settled.length === 1 ? `/app/items/${settled[0].result.item}` : location.pathname
        } else if (settled.some(j => j.state === 'done') && !jobs.some(j => ['waiting', 'starting', 'uploading', 'retrying', 'paused', 'verifying'].includes(j.state))) panel.querySelector('[data-refresh]').hidden = false
      })()
      return running
    }
    function add(entries, tree = false) {
      if (!entries.length) return
      refresh.hidden = true
      const folders = tree ? new Map() : null
      if (tree) { folderBatch = true; entries.sort((a, b) => a.path.localeCompare(b.path)) }
      for (const entry of entries) {
        const li = row(panel, entry), job = { ...entry, target, folders: entry.directory || entry.path.includes('/') ? folders : null, state: 'waiting', received: 0, inflight: 0, row: li, bar: li.querySelector('progress'), status: li.querySelector('.upload-status'), bytes: li.querySelector('.upload-bytes'), pause: li.querySelector('[data-pause]'), cancel: li.querySelector('[data-cancel]'), problem: li.querySelector('.upload-problem') }
        job.pause.onclick = () => { if (job.state === 'paused') { job.state = 'waiting'; draw(job); drain() } else { job.state = 'paused'; job.xhr?.abort(); draw(job) } }
        job.cancel.onclick = async () => { const was = job.state; job.state = 'cancelled'; job.xhr?.abort(); draw(job); if (job.id && was !== 'waiting') await api('POST', `/uploads/${job.id}/cancel`, {}).catch(() => {}) }
        jobs.push(job); draw(job)
      }
      drain()
    }
    for (const input of panel.querySelectorAll('input[data-pick]')) input.addEventListener('change', () => { add([...input.files].map(file => ({ file, path: file.name }))); input.value = '' })
    const picker = panel.querySelector('[data-pick-folder]')
    if (picker && 'webkitdirectory' in picker) {
      picker.parentElement.hidden = false
      picker.addEventListener('change', () => {
        add([...picker.files].map(file => file.webkitRelativePath
          ? { file, path: file.webkitRelativePath }
          : { path: file.name, error: 'local_read_failed' }), true)
        picker.value = ''
      })
    }
    // Read drag items while the drop event still has access to their FileSystemEntry handles.
    let depth = 0
    const over = on => panel.classList.toggle('upload-over', on)
    const carries = e => [...(e.dataTransfer?.types || [])].includes('Files')
    addEventListener('dragenter', e => { if (carries(e)) { depth++; over(true) } })
    addEventListener('dragleave', e => { if (carries(e) && --depth <= 0) { depth = 0; over(false) } })
    addEventListener('dragover', e => { if (carries(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } })
    addEventListener('drop', async e => {
      if (!carries(e)) return
      e.preventDefault(); depth = 0; over(false)
      const items = [...e.dataTransfer.items].filter(item => item.kind === 'file')
      const sources = items.map(item => ({ item, entry: item.webkitGetAsEntry?.() }))
      const files = (sources.length
        ? sources.filter(({ entry }) => !entry?.isDirectory).map(({ item }) => item.getAsFile())
        : [...e.dataTransfer.files]).filter(file => file && (file.size || file.type)).map(file => ({ file, path: file.name }))
      const directories = target.item ? [] : sources.map(({ entry }) => entry).filter(entry => entry?.isDirectory)
      if (!directories.length) { if (files.length) add(target.item ? files.slice(0, 1) : files); return }
      folderBatch = true
      for (const directory of directories) for await (const entry of dropped(directory)) files.push(entry)
      add(files, true)
    })
    refresh.onclick = () => location.reload()
  }
})()
