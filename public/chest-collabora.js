// Collabora performs its own save, close and reload handshake. Chest never discards the frame on a timer.
for (const host of document.querySelectorAll('[data-collabora]')) {
 const form = host.querySelector('form'), frame = host.querySelector('iframe'), status = host.querySelector('[data-collabora-status]');
 const origin = host.dataset.origin, token = form.elements.access_token.value;
 let loaded = false, started = false, stopped = false, checking = false, pending = false, offline = false, notified = host.dataset.restore;
 const send = (MessageId, Values = {}) => frame.contentWindow.postMessage(JSON.stringify({MessageId, SendTime: Date.now(), Values}), origin);
 const links = host.querySelector('[data-chest-links]');
 const linkPicker = links && chestLinkPicker(links, token, send, () => loaded && !stopped && !pending);
 for (const button of host.querySelectorAll('[data-review-decision]')) button.addEventListener('click', () => {
  if (!loaded || stopped || pending) return;
  send('Send_UNO_Command', {Command: '.uno:NextTrackedChange'});
  send('Send_UNO_Command', {Command: button.dataset.reviewDecision === 'accept' ? '.uno:AcceptTrackedChange' : '.uno:RejectTrackedChange'});
  send('Action_Save', {DontTerminateEdit: true, DontSaveIfUnmodified: true, Notify: true});
  status.textContent = 'Collabora is saving the suggestion decision.';
 });
 form.addEventListener('submit', () => {
  started = true; loaded = false; frame.hidden = false; form.hidden = true;
  status.textContent = 'Opening Collabora Online…';
 });
 window.addEventListener('message', event => {
  if (stopped || event.origin !== origin || event.source !== frame.contentWindow) return;
  let message; try { message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
  if (message?.MessageId === 'Error' && /^[a-zA-Z0-9_-]{1,80}$/.test(message.Values?.Kind ?? '')) {
   status.textContent = 'The editor reported a refusal. Keep your work; the file preview remains available.';
   fetch(host.dataset.state, {method:'POST', headers:{authorization:'Bearer '+token,'content-type':'application/json'}, body:JSON.stringify({event:'provider-refused',kind:message.Values.Kind}), cache:'no-store'}).catch(()=>{status.textContent='The editor reported a refusal; its report could not be saved. Keep your work.';});
  }
  if (message?.MessageId === 'App_LoadingStatus') {
   if (message.Values?.Status === 'Frame_Ready') send('Host_PostmessageReady');
   if (message.Values?.Status === 'Document_Loaded') {
    loaded = true; pending = false;
    linkPicker?.ready();
    for (const button of host.querySelectorAll('[data-review-decision]')) button.disabled = false;
    status.textContent = 'Editor connected. Restores are checked automatically.';
    check();
   }
  }
  if (message?.MessageId === 'Action_Save_Resp' && !offline) {
   if (message.Values?.result === 'unmodified') status.textContent = 'No changes are waiting to be saved.';
   else if (message.Values?.success === true) status.textContent = 'Collabora saved the document.';
   else status.textContent = 'Collabora did not confirm the save. Keep your work and check your current access.';
  }
  if (message?.MessageId === 'UI_PickLink') linkPicker?.open();
  if (message?.MessageId === 'App_VersionRestore' && message.Values?.Status === 'Pre_Restore_Ack' && pending) {
   // Collabora acknowledges only after its save and close; it reloads the current WOPI original itself.
   loaded = false; pending = false;
   status.textContent = 'Collabora is loading the restored version.';
  }
 });
 async function check() {
  if (!started || (!loaded && !host.hasAttribute('data-auto-start')) || stopped || checking) return;
  checking = true;
  try {
   const response = await fetch(host.dataset.state, {headers: {authorization: 'Bearer ' + token}, cache: 'no-store'});
   if (!response.ok) {
    status.textContent = 'Cannot check restores. Your access may have ended; keep any unsaved work in the editor.';
    return;
   }
   const state = await response.json();
   if (stopped) return;
   if (state.editorAvailable === false) {
    offline = true;
    status.textContent = 'Collabora Online is unavailable. Keep any unsaved work. The original remains downloadable from the file page.';
    return;
   }
   if (offline) {
    offline = false;
    status.textContent = 'Collabora Online is reachable again. Check the editor before closing any unsaved work.';
   }
   if (!loaded || pending) return;
   if (state.restore !== notified) {
    notified = state.restore; pending = true;
    status.textContent = 'A version was restored. Collabora is reconciling the change. If it reports unsaved work, keep that work before reopening the editor.';
    send('Host_VersionRestore', {Status: 'Pre_Restore'});
   }
  } catch { status.textContent = 'Restore checks are offline. Keep any unsaved work in the editor.'; }
  finally { checking = false; }
 }
 const timer = setInterval(check, 12000);
 document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
 window.addEventListener('pagehide', () => { stopped = true; clearInterval(timer); fetch(host.dataset.state, {method:'POST', headers:{authorization:'Bearer '+token}, keepalive:true, cache:'no-store'}).catch(()=>{}); });
 if (host.hasAttribute('data-auto-start')) form.requestSubmit();
}

function chestLinkPicker(panel, token, send, editable) {
 const trigger = panel.querySelector('[data-chest-link-open]');
 const dialog = panel.querySelector('dialog');
 const form = panel.querySelector('form');
 const query = form.querySelector('input');
 const status = panel.querySelector('[data-chest-link-status]');
 const results = panel.querySelector('[data-chest-link-results]');
 const selection = panel.querySelector('[data-chest-link-selection]');
 let activeRequest;

 function open() {
  if (!editable() || dialog.open) return;
  dialog.showModal();
 }
 const button = (label, onClick, variant = 'btn-outline') => {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'btn ' + variant;
  element.textContent = label;
  element.addEventListener('click', onClick);
  return element;
 };
 const text = (tag, content) => {
  const element = document.createElement(tag);
  element.textContent = content;
  return element;
 };
 async function fetchAction(input, signal) {
  const response = await fetch(panel.dataset.endpoint, {
   method: 'POST',
   headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
   body: JSON.stringify(input), signal,
  });
  const data = await response.json();
  return response.ok ? {data} : {error: data.message || 'Chest could not finish that action. Check your access and try again.'};
 }
 async function inspect(input, signal) {
  const result = await fetchAction(input, signal);
  if (result.error) return result;
  const readers = new Map();
  let page = result.data;
  for (;;) {
   for (const reader of page.readers) readers.set(reader.email, reader);
   if (page.nextOffset === null) return {data: {...result.data, readers: [...readers.values()]}};
   const next = await fetchAction({...input, offset: page.nextOffset}, signal);
   if (next.error) return next;
   page = next.data;
  }
 }
 async function request(input, message, receive, load = fetchAction) {
  if (!editable() || activeRequest) return;
  const controller = new AbortController();
  activeRequest = controller;
  status.textContent = message;
  dialog.setAttribute('aria-busy', 'true');
  try {
   const {data, error} = await load(input, controller.signal);
   if (controller.signal.aborted || !dialog.open) return;
   if (error) {
    status.textContent = error;
    return;
   }
   if (!editable()) {
    status.textContent = 'Wait for the editor to reconnect and try again.';
    return;
   }
   status.textContent = '';
   receive(data);
  } catch {
   if (!controller.signal.aborted) status.textContent = 'Chest could not be reached. Try again.';
  } finally {
   if (activeRequest === controller) {
    activeRequest = undefined;
    dialog.removeAttribute('aria-busy');
   }
  }
 }

 function choose(file) {
  selection.hidden = true;
  request({action: 'inspect', file: file.id}, 'Checking who can open the link…', ({name, readers}) => {
   const heading = text('h3', name);
   heading.tabIndex = -1;
   selection.replaceChildren(heading);
   const insert = button(readers.length ? 'Insert without sharing' : 'Insert link', () => {
    request({action: 'insert', file: file.id}, 'Checking the file…', link => {
     send('Send_UNO_Command', {Command: '.uno:SetHyperlink', Args: {
      'Hyperlink.Text': {type: 'string', value: link.name},
      'Hyperlink.URL': {type: 'string', value: link.url},
     }});
     dialog.close();
    });
   }, '');
   let missing = readers.length;
   if (missing) {
    selection.append(text('p', 'These document readers need access to open this link.'));
    const list = document.createElement('ul');
    list.className = 'chest-link-list';
    for (const reader of readers) {
     const row = document.createElement('li');
     row.append(text('p', reader.name ? `${reader.name} (${reader.email})` : reader.email));
     if (reader.refusal) row.append(text('p', reader.refusal.message));
     else {
      if (reader.warning) row.append(text('p', reader.warning));
      const label = reader.warning ? 'Confirm external viewer grant' : 'Grant viewer access';
      const grant = button(label, () => {
       request({action: 'grant', file: file.id, email: reader.email, confirmExternal: Boolean(reader.warning)}, 'Checking sharing policy…', () => {
        grant.replaceWith(text('p', 'Viewer access granted.'));
        status.textContent = `Viewer access granted to ${reader.name || reader.email}.`;
        if (--missing === 0) insert.textContent = 'Insert link';
       });
      });
      grant.setAttribute('aria-label', `${label} to ${reader.name || reader.email}`);
      row.append(grant);
     }
     list.append(row);
    }
    selection.append(list);
   }
   selection.append(insert);
   selection.hidden = false;
   results.replaceChildren();
   heading.focus();
  }, inspect);
 }
 form.addEventListener('submit', event => {
  event.preventDefault();
  if (activeRequest) return;
  selection.hidden = true;
  results.replaceChildren();
  request({action: 'search', q: query.value}, 'Searching…', ({files}) => {
   status.textContent = files.length ? `${files.length} matching files.` : 'No matching files.';
   for (const file of files) {
    const row = document.createElement('li');
    row.append(button(file.name, () => choose(file)), text('span', file.space));
    results.append(row);
   }
  });
 });
 trigger.addEventListener('click', open);
 panel.querySelector('[data-chest-link-close]').addEventListener('click', () => dialog.close());
 dialog.addEventListener('close', () => {
  activeRequest?.abort();
  activeRequest = undefined;
  dialog.removeAttribute('aria-busy');
  form.reset();
  status.textContent = '';
  results.replaceChildren();
  selection.replaceChildren();
  selection.hidden = true;
 });
 document.addEventListener('keydown', event => {
  if (event.altKey && event.shiftKey && event.code === 'KeyK' && editable()) {
   event.preventDefault();
   open();
  }
 });
 return {open, ready() { panel.hidden = false; trigger.disabled = false; }};
}
