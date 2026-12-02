import assert from 'node:assert/strict';
import {chromium, expect} from '@playwright/test';
import {harness} from './harness.mjs';

const h = await harness();
const ownerEmail = h.vars.OWNER_EMAIL, memberEmail = 'colleague@example.test';
const settingsPath = '/notices/comment-preferences';
let browser;
try {
 assert.equal((await h.raw('/auth/bootstrap', null, {token: h.vars.SETUP_TOKEN, displayName: 'Owner'})).status, 303);
 const owner = await h.signIn(ownerEmail);
 assert.equal((await h.fetch('/setup', {method: 'POST', headers: {cookie: owner, origin: h.origin, 'content-type': 'application/x-www-form-urlencoded'}, body: 'confirm=yes'})).status, 303);
 await h.api('/people', owner, {action: 'invite', email: memberEmail, name: 'Colleague'});
 const member = await h.signIn(memberEmail, true);
 const create = async (cookie, name) => h.api('/items', cookie, {space: (await h.api('/files', cookie)).personal, name, base64: Buffer.from(name).toString('base64')});
 const file = await create(owner, 'Delivery terms.txt'), other = await create(owner, 'Other terms.txt'), shared = await create(member, 'Followed terms.txt');
 for (const item of [file, other]) await h.api(`/items/${item.id}/shares`, owner, {principal: memberEmail, role: 'commenter'});
 await h.api(`/items/${shared.id}/shares`, member, {principal: ownerEmail, role: 'viewer'});

 const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
 browser = await chromium.launch({headless: true, ...(executablePath ? {executablePath} : {}), args: ['--use-mock-keychain', '--password-store=basic']});
 const pageFor = async cookie => {
  const ctx = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: 1440, height: 900}});
  await ctx.addCookies(cookie.split('; ').map(c => {
   const i = c.indexOf('=');
   return {name: c.slice(0, i), value: c.slice(i + 1), url: h.origin};
  }));
  return ctx.newPage();
 };
 const recipient = await pageFor(owner), author = await pageFor(member);
 const go = (page, path) => page.goto(h.origin + path);
 const press = async (page, scope, button) => {
  const [response] = await Promise.all([page.waitForNavigation(), scope.getByRole('button', {name: button, exact: true}).click()]);
  assert.equal(response.status(), 200);
 };
 const open = (page, item = file) => go(page, `/app/items/${item.id}`);
 const setModes = async (inApp, email) => {
  await go(recipient, '/app/notices');
  await recipient.getByLabel('In-app comment notifications').selectOption(inApp);
  await recipient.getByLabel('Email comment notifications').selectOption(email);
  await press(recipient, recipient, 'Save comment preferences');
  await expect(recipient.getByLabel('In-app comment notifications')).toHaveValue(inApp);
  await expect(recipient.getByLabel('Email comment notifications')).toHaveValue(email);
 };
 const post = async (message, {mentions = '', assignee = '', item = file} = {}) => {
  await open(author, item);
  const form = author.locator('form').filter({has: author.getByRole('button', {name: 'Post comment', exact: true})});
  await form.getByLabel('Comment', {exact: true}).fill(message);
  if (mentions) await form.getByLabel('Mention people (email addresses, comma separated)').fill(mentions);
  if (assignee) await form.getByLabel('Assign comment (email address)').fill(assignee);
  await press(author, form, 'Post comment');
  await expect(author.getByText(message, {exact: true})).toBeVisible();
  return author.locator('[data-comment]').filter({has: author.getByText(message, {exact: true})}).getAttribute('data-comment');
 };
 const reply = async (id, message, mention = '') => {
  await open(author);
  const thread = author.locator(`[data-comment="${id}"]`);
  await thread.locator('summary').filter({hasText: /^Reply$/}).click();
  await thread.getByLabel('Reply', {exact: true}).fill(message);
  if (mention) await thread.getByLabel('Mention in reply (email addresses, comma separated)').fill(mention);
  await press(author, thread, 'Post reply');
  await expect(thread.getByText(message, {exact: true})).toBeVisible();
 };
 const checkDelivery = async (message, inApp, email) => {
  await go(recipient, '/app/notices');
  const notes = recipient.locator('ol.events > li').filter({hasText: message}).filter({has: recipient.getByRole('link', {name: 'Open', exact: true})});
  await expect(notes).toHaveCount(Number(inApp));
  assert.equal(h.mails.filter(m => [m.to].flat().includes(ownerEmail) && m.text.includes(message)).length, Number(email), message);
 };
 const checkTask = async (id, message) => {
  await go(recipient, '/app/notices#tasks');
  const task = recipient.getByRole('region', {name: 'Comment tasks'}).locator(`[data-task="${id}"]`);
  await expect(task).toContainText(message);
  await expect(task.getByRole('link')).toHaveAttribute('href', new RegExp(`#comment-${id}$`));
 };

 await open(recipient);
 await recipient.getByRole('link', {name: 'Comment notification settings'}).click();
 await expect(recipient.getByLabel('In-app comment notifications')).toHaveValue('all');
 await post('Default settings deliver this ordinary comment.');
 await checkDelivery('Default settings deliver this ordinary comment.', true, true);

 await recipient.setViewportSize({width: 390, height: 844});
 await setModes('direct', 'direct');
 assert.deepEqual(await h.api(settingsPath, member), {inApp: 'all', email: 'all'});
 await h.api(settingsPath, owner, {inApp: 'invalid', email: 'none'}, 400);
 const crossOrigin = await h.fetch('/api/chest' + settingsPath, {method: 'POST', headers: {cookie: owner, origin: 'https://outside.example.test', 'content-type': 'application/json'}, body: JSON.stringify({inApp: 'none', email: 'none'})});
 assert.equal(crossOrigin.status, 403);
 await post('Ordinary comment in mentions-only mode.');
 await checkDelivery('Ordinary comment in mentions-only mode.', false, false);
 await post('Explicit mention in mentions-only mode.', {mentions: ownerEmail});
 await checkDelivery('Explicit mention in mentions-only mode.', true, true);

 const assigned = await post('Please verify the payment terms.', {assignee: ownerEmail});
 await checkDelivery('Please verify the payment terms.', true, true);
 await reply(assigned, 'An ordinary reply to your assigned thread.');
 await checkDelivery('An ordinary reply to your assigned thread.', true, true);
 await open(recipient);
 const thread = recipient.locator(`[data-comment="${assigned}"]`);
 await press(recipient, thread, 'Mute thread');
 await expect(thread.getByRole('button', {name: 'Unmute thread'})).toBeVisible();
 await reply(assigned, 'Muted thread reply with an explicit mention.', ownerEmail);
 await checkDelivery('Muted thread reply with an explicit mention.', false, false);
 await checkTask(assigned, 'Please verify the payment terms.');
 await post('A different thread can still mention you.', {mentions: ownerEmail});
 await checkDelivery('A different thread can still mention you.', true, true);
 await open(recipient);
 await press(recipient, thread, 'Unmute thread');
 await reply(assigned, 'Thread notices return after unmuting.');
 await checkDelivery('Thread notices return after unmuting.', true, true);

 await open(recipient);
 await press(recipient, recipient, 'Mute file comments');
 await expect(recipient.getByRole('button', {name: 'Unmute file comments'})).toBeVisible();
 await h.stop();
 await h.start();
 const mutedMention = await post('Mention while this file is muted.', {mentions: ownerEmail});
 await checkDelivery('Mention while this file is muted.', false, false);
 await checkTask(mutedMention, 'Mention while this file is muted.');
 const mutedAssignment = await post('Assignment while this file is muted.', {assignee: ownerEmail});
 await checkDelivery('Assignment while this file is muted.', false, false);
 await checkTask(mutedAssignment, 'Assignment while this file is muted.');
 await post('Another file can still mention you.', {mentions: ownerEmail, item: other});
 await checkDelivery('Another file can still mention you.', true, true);
 await h.api(`/items/${other.id}/comments/${assigned}/subscription`, owner, {action: 'mute'}, 404);
 await open(recipient);
 await press(recipient, recipient, 'Unmute file comments');

 await setModes('direct', 'none');
 await post('In-app channel only.', {mentions: ownerEmail});
 await checkDelivery('In-app channel only.', true, false);
 await setModes('none', 'direct');
 await post('Email channel only.', {mentions: ownerEmail});
 await checkDelivery('Email channel only.', false, true);

 await setModes('all', 'all');
 await open(recipient, shared);
 await press(recipient, recipient, 'Follow file comments');
 await post('A followed file delivers an ordinary comment.', {item: shared});
 await checkDelivery('A followed file delivers an ordinary comment.', true, true);
 await open(recipient, shared);
 await press(recipient, recipient, 'Unfollow file comments');
 await post('An unfollowed file stays quiet.', {item: shared});
 await checkDelivery('An unfollowed file stays quiet.', false, false);

 await h.api(`/items/${file.id}/versions`, owner, {base64: Buffer.from('Updated delivery terms').toString('base64')});
 const ownerThread = await h.api(`/items/${file.id}/comments`, owner, {message: 'A private comment assigned to the colleague.', assignee: memberEmail});
 const legacyMessage = 'A comment notice saved before version binding.';
 await h.api(`/items/${file.id}/comments`, owner, {message: legacyMessage, mentions: memberEmail});
 const legacy = (await h.api('/notices', member)).find(n => n.payload.message.includes(legacyMessage));
 assert.ok(legacy);
 // Simulate a notice written by an earlier Chest release. All visibility checks use public routes.
 await h.sql("UPDATE chest_records SET payload=json_remove(payload,'$.commentVersion') WHERE id=?", legacy.id);
 await go(author, '/app/notices');
 await expect(author.getByText('A private comment assigned to the colleague.', {exact: true})).toBeVisible();
 assert.ok((await h.api('/notices', member)).some(n => n.payload.item === file.id && n.payload.type === 'comment.assignment'));

 await h.api(`/items/${file.id}/unshare`, owner, {principal: memberEmail});
 await h.api(`/items/${file.id}/comment-subscription`, member, {action: 'mute'}, 403);
 assert.ok(!(await h.api('/tasks', member)).some(t => t.id === ownerThread.id));
 assert.ok(!(await h.api('/notices', member)).some(n => n.payload.item === file.id && n.payload.type.startsWith('comment')));
 const pinned = await h.api(`/items/${file.id}/links`, owner, {audience: 'organisation', role: 'viewer', versionMode: 'pinned', version: file.payload.current});
 await h.api('/links/open', member, {token: new URL(pinned.url).pathname.split('/s/')[1]});
 assert.equal((await h.api(`/items/${file.id}`, member)).item.current, file.payload.current);
 assert.ok(!(await h.api('/notices', member)).some(n => n.payload.item === file.id && n.payload.type.startsWith('comment')));
 await h.api(`/items/${file.id}/comments`, owner, {message: 'A comment on the version the colleague can open.', version: file.payload.current, mentions: memberEmail});
 assert.equal((await h.api('/notices', member)).filter(n => n.payload.item === file.id && n.payload.type.startsWith('comment')).length, 1);
 await go(author, '/app/notices');
 await expect(author.getByText('A private comment assigned to the colleague.', {exact: true})).toHaveCount(0);
 console.log('FOLLOW-003 browser preferences, independent channels, file and thread mutes, follow, and retained comment tasks passed');
} finally {
 await browser?.close();
 await h.close();
}
