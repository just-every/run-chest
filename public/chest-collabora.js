// Collabora performs its own save, close and reload handshake. Chest never discards the frame on a timer.
for (const host of document.querySelectorAll('[data-collabora]')) {
 const form = host.querySelector('form'), frame = host.querySelector('iframe'), status = host.querySelector('[data-collabora-status]');
 const origin = host.dataset.origin, token = form.elements.access_token.value;
 const mentions = host.dataset.mentions, mentionStatus = host.querySelector('[data-mention-status]'), offers = host.querySelector('[data-mention-offers]');
 let search, offerSnapshot, readingOffers = false, granting = false;
 let loaded = false, started = false, stopped = false, checking = false, pending = false, notified = host.dataset.restore;
 const send = (MessageId, Values = {}) => frame.contentWindow.postMessage(JSON.stringify({MessageId, SendTime: Date.now(), Values}), origin);
 const setMentionStatus = message => { mentionStatus.textContent = message; mentionStatus.hidden = !message; };
 const refusalText = code => ({
  sharing_policy_domain_not_trusted: 'Sharing policy blocks this email domain.',
  sharing_policy_external_disabled: 'Sharing policy blocks external recipients.',
  sharing_policy_external_confirmation_required: 'Sharing policy now requires confirmation for this external recipient.',
  sharing_policy_managers_only: 'Sharing policy allows only managers to grant access.',
  sharing_policy_non_members_disabled: 'Sharing policy allows only space members.',
  space_non_member_access_disabled: 'This space allows only member access.',
  comment_recipient_unavailable: 'This teammate cannot receive this comment.',
  share_refused: 'Your role does not allow sharing this file.',
  mention_needs_grant: 'This teammate now needs a grant to receive the mention.',
  editor_sharing_off: 'Editor sharing is turned off for this space.',
 })[code] ?? 'Chest could not complete this mention. Check current access and try again.';
 async function findMentions(query) {
  search?.abort();
  const current = new AbortController(); search = current;
  try {
   const response = await fetch(`${mentions}?${new URLSearchParams({q: query})}`, {signal: current.signal, cache: 'no-store'});
   if (!response.ok) throw new Error();
   const result = await response.json();
   if (search !== current || stopped || !loaded) return;
   send('Action_Mention', {list: result.people});
   setMentionStatus(result.refusal ? refusalText(result.refusal) : '');
  } catch {
   if (search !== current || stopped || !loaded) return;
   send('Action_Mention', {list: []});
   setMentionStatus('Chest could not look up teammates. Try again.');
  }
 }
 async function refreshOffers() {
  if (!mentions || !loaded || stopped || readingOffers || granting) return;
  readingOffers = true;
  try {
   const response = await fetch(mentions, {cache: 'no-store'});
   const result = response.ok ? (await response.json()).offers : [];
   const snapshot = JSON.stringify(result);
   if (stopped || granting || snapshot === offerSnapshot) return;
   offerSnapshot = snapshot;
   const list = document.createElement('ul');
   for (const offer of result) {
    const entry = document.createElement('li');
    if (offer.refusal) entry.textContent = `${offer.email} · ${refusalText(offer.refusal)}`;
    else {
     const button = document.createElement('button');
     button.type = 'button'; button.className = 'action';
     button.textContent = !offer.needsGrant ? `Send mention to ${offer.email}` : `Grant commenter access to ${offer.email} and notify${offer.external ? ' (external recipient)' : ''}`;
     button.addEventListener('click', () => grantMention(offer, button));
     entry.append(button);
    }
    list.append(entry);
   }
   offers.replaceChildren(list); offers.hidden = !result.length;
  } catch { /* Keep the last offers visible if a refresh loses its connection. */ }
  finally { readingOffers = false; }
 }
 async function grantMention(offer, button) {
  if (granting || !loaded || stopped) return;
  granting = true; button.disabled = true;
  try {
   const response = await fetch(mentions, {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({comment: offer.comment, email: offer.email, confirmExternal: offer.external, notifyOnly: !offer.needsGrant}), cache: 'no-store'});
   const result = await response.json();
   setMentionStatus(response.ok ? `Mention sent to ${offer.email}.` : refusalText(result.error));
  } catch { setMentionStatus('Chest could not confirm the grant. Try again.'); }
  finally { granting = false; button.disabled = false; refreshOffers(); }
 }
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
  if (mentions && loaded && !pending && message?.MessageId === 'UI_Mention' && message.Values?.type === 'autocomplete' && typeof message.Values.text === 'string') {
   findMentions(message.Values.text);
  }
  if (message?.MessageId === 'Error' && /^[a-zA-Z0-9_-]{1,80}$/.test(message.Values?.Kind ?? '')) {
   status.textContent = 'The editor reported a refusal. Keep your work; the file preview remains available.';
   fetch(host.dataset.state, {method:'POST', headers:{authorization:'Bearer '+token,'content-type':'application/json'}, body:JSON.stringify({event:'provider-refused',kind:message.Values.Kind}), cache:'no-store'}).catch(()=>{status.textContent='The editor reported a refusal; its report could not be saved. Keep your work.';});
  }
  if (message?.MessageId === 'App_LoadingStatus') {
   if (message.Values?.Status === 'Frame_Ready') send('Host_PostmessageReady');
   if (message.Values?.Status === 'Document_Loaded') {
    loaded = true; pending = false;
    for (const button of host.querySelectorAll('[data-review-decision]')) button.disabled = false;
    if (mentions) host.querySelector('[data-mention-help]').hidden = false;
    status.textContent = 'Editor connected. Restores are checked automatically.';
    check();
   }
  }
  if (message?.MessageId === 'Action_Save_Resp') status.textContent = message.Values?.result === 'unmodified' ? 'No changes are waiting to be saved.' : message.Values?.success === false ? 'The save was refused. Keep your work and check your current access.' : 'Collabora saved the document.';
  if (message?.MessageId === 'Action_Save_Resp' || message?.MessageId === 'Doc_ModifiedStatus' && message.Values?.Modified === false) refreshOffers();
  if (message?.MessageId === 'App_VersionRestore' && message.Values?.Status === 'Pre_Restore_Ack' && pending) {
   // Collabora acknowledges only after its save and close; it reloads the current WOPI original itself.
   loaded = false; pending = false;
   status.textContent = 'Collabora is loading the restored version.';
  }
 });
 async function check() {
  if (!started || !loaded || stopped || checking || pending) return;
  refreshOffers();
  checking = true;
  try {
   const response = await fetch(host.dataset.state, {headers: {authorization: 'Bearer ' + token}, cache: 'no-store'});
   if (!response.ok) {
    status.textContent = 'Cannot check restores. Your access may have ended; keep any unsaved work in the editor.';
    return;
   }
   const state = await response.json();
   if (stopped) return;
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
}
