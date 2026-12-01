import assert from 'node:assert/strict';
import {expect} from '@playwright/test';
import {strFromU8, unzipSync} from 'fflate';
import {docx} from './office-fixtures.mjs';

export async function liveCollaboraChestLinksJourney(h, owner, browser, {stage}) {
 const staff = {};
 for (const [key, name] of Object.entries({author: 'Document author', allowed: 'Reader A', blocked: 'Reader B', outsider: 'Other colleague'})) {
  const email = `chest-link-${key}@example.test`;
  await h.api('/people', owner, {action: 'invite', email, name});
  staff[key] = {name, email, cookie: await h.signIn(email, true)};
 }
 const external = {name: 'External Reader', email: 'zz-external@partner.test'};
 await h.api('/people', owner, {action: 'invite', email: external.email, name: external.name});
 external.cookie = await h.signIn(external.email, true);
 await h.api('/people', owner, {action: 'invite', email: 'another-colleague@example.test', name: 'Unrelated colleague'});
 await h.signIn('another-colleague@example.test', true);
 const space = (await h.api('/files', owner)).personal;
 const create = (name, bytes, parent) => h.api('/items', owner, {
  space, name, ...(bytes ? {base64: Buffer.from(bytes).toString('base64')} : {type: 'folder'}), ...(parent ? {parent} : {}),
 });
  const share = (id, person, role) => h.api(`/items/${id}/shares`, owner, {principal: person.email, role, confirmExternal: person === external});
 for (const width of [1440, 390]) {
  const source = await create(`Renewal memo ${width}.docx`, docx());
  const folder = await create(`Restricted agreements ${width}`);
  await h.api(`/items/${folder.id}/settings`, owner, {restricted: true});
  const visible = await create(`Approved contract ${width}.txt`, 'Approved renewal', folder.id);
  const secret = await create(`Hidden contract ${width}.txt`, 'Confidential draft', folder.id);
  const noShare = await create(`Reference contract ${width}.txt`, 'Reference copy', folder.id);
  const setSharing = (allowEditors, warnExternal = false) => h.api('/link-policy', owner, {
   scope: 'organisation', allowPublic: true, allowOrganisation: true, allowDiscovery: true,
   defaultAudience: 'organisation', defaultRole: 'viewer', organizationDomains: ['example.test'],
   allowExternal: true, allowNonMembers: true, allowEditors, warnExternal, trustedDomains: null,
  });
  for (const person of [staff.allowed, staff.blocked]) await share(source.id, person, 'viewer');
  await share(source.id, staff.author, 'editor');
  await share(visible.id, staff.author, 'editor');
  await share(visible.id, staff.allowed, 'viewer');
  await share(noShare.id, staff.author, 'viewer');
  await share(noShare.id, staff.allowed, 'viewer');

  const sessions = [];
  const open = async person => {
   const ctx = await browser.newContext({
    viewport: {width, height: 1000}, ignoreHTTPSErrors: true,
    ...(width === 390 ? {isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36'} : {}),
   });
   sessions.push(ctx);
   await ctx.addCookies(person.cookie.split('; ').map(cookie => {
    const i = cookie.indexOf('=');
    return {name: cookie.slice(0, i), value: cookie.slice(i + 1), url: h.origin};
   }));
   const page = await ctx.newPage();
   await page.goto(`${h.origin}/app/items/${source.id}`);
   await page.getByRole('button', {name: 'Open in Collabora Online', exact: true}).click();
   const token = await page.locator('input[name=access_token]').inputValue();
   await page.getByRole('button', {name: 'Continue to Collabora', exact: true}).click();
   await page.getByRole('status').filter({hasText: 'Editor connected'}).waitFor({timeout: 60000});
   const frame = page.frameLocator('iframe[name=chest-collabora]');
   const welcome = frame.locator('.iframe-welcome-wrap');
   if (await welcome.isVisible()) {
    await page.keyboard.press('Escape');
    if (await welcome.isVisible()) {
     const box = await frame.locator('.iframe-welcome-content').boundingBox();
     assert.ok(box);
     await page.mouse.click(box.x + box.width - 28, box.y + 26);
    }
    await welcome.waitFor({state: 'hidden', timeout: 5000});
   }
   return {ctx, page, frame, token};
  };
  const select = async (dialog, name) => {
   await dialog.getByLabel('Search Chest files').fill('contract ' + width);
   await dialog.getByRole('button', {name: 'Search', exact: true}).click();
   await expect(dialog.getByRole('button', {name: visible.payload.name, exact: true})).toBeVisible();
   await expect(dialog.getByRole('button', {name: secret.payload.name, exact: true})).toHaveCount(0);
   await dialog.getByRole('button', {name, exact: true}).click();
   await expect(dialog.getByRole('heading', {name, exact: true})).toBeVisible();
  };
  const linkPath = `/app/items/${visible.id}`;
  const url = h.origin + linkPath;
  const endpoint = `/wopi/files/${source.id}/chest-link`;
  const post = (token, person, input, origin = h.origin) => h.fetch(endpoint, {
   method: 'POST', headers: {authorization: 'Bearer ' + token, cookie: person.cookie, origin, 'content-type': 'application/json'},
   body: JSON.stringify(input),
  });
  try {
   const editor = await open(staff.author);
   const mobileEdit = editor.frame.locator('#mobile-edit-button');
   if (await mobileEdit.isVisible()) await mobileEdit.click();
   const openPicker = editor.page.getByRole('button', {name: 'Insert Chest link', exact: true});
   const dialog = editor.page.getByRole('dialog', {name: 'Insert Chest link'});
   await editor.frame.locator('#document-container').click({position: {x: Math.min(200, width - 60), y: 160}});
   await editor.page.keyboard.press('Control+Home');
   if (width === 1440) {
    await editor.frame.locator('#Insert-tab-label').click();
    await editor.frame.getByText('Smart Picker', {exact: true}).filter({visible: true}).click();
   } else await openPicker.click();
   await select(dialog, noShare.payload.name);
   await expect(dialog.getByText('Your role here does not allow sharing.')).toBeVisible();
   await expect(dialog.getByRole('button', {name: /Grant viewer access/})).toHaveCount(0);
   assert.equal((await post(editor.token, staff.author, {action: 'grant', file: noShare.id, email: staff.blocked.email})).status, 403);
   assert.equal((await post(editor.token, staff.author, {action: 'inspect', file: secret.id})).status, 403);
   assert.equal((await post(editor.token, staff.blocked, {action: 'search', q: 'contract'})).status, 403);
   assert.equal((await post(editor.token, staff.author, {action: 'search', q: 'contract'}, 'https://other.example.test')).status, 403);
   assert.equal((await post(editor.token, staff.author, {action: 'grant', file: visible.id, email: staff.outsider.email})).status, 403);
   await dialog.getByRole('button', {name: 'Cancel', exact: true}).click();
   await openPicker.focus();
   await editor.page.keyboard.press('Alt+Shift+K');
   await select(dialog, visible.payload.name);
   await expect(dialog.getByRole('button', {name: 'Grant viewer access to Reader B'})).toBeVisible();
   await expect(dialog.getByText(/Reader A/)).toHaveCount(0);
   if (width === 1440) {
    await setSharing(false);
    await dialog.getByRole('button', {name: 'Grant viewer access to Reader B'}).click();
    await expect(dialog.getByRole('status')).toHaveText('Sharing policy allows only space managers to share this file.');
    await setSharing(true);
   }
   await dialog.getByRole('button', {name: 'Insert without sharing', exact: true}).click();
   await expect(dialog).toBeHidden();
   await editor.frame.locator('#document-container').press('Control+s');
   await expect.poll(async () => {
    const file = await h.api(`/items/${source.id}`, owner);
    return file.versions.length;
   }, {timeout: 60000}).toBeGreaterThan(1);
   const file = await h.api(`/items/${source.id}`, owner);
   const bytes = await h.raw(`/api/chest/items/${source.id}/bytes/${file.item.current}?download=true`, owner);
   const parts = unzipSync(new Uint8Array(await bytes.arrayBuffer()));
   assert.ok(strFromU8(parts['word/document.xml']).includes(visible.payload.name));
   assert.ok(strFromU8(parts['word/_rels/document.xml.rels']).includes(url));
   assert.equal(file.versions[0].actor, staff.author.email);
   await editor.ctx.close();
   stage(width + ' saved a named hyperlink through Collabora');

   for (const person of [staff.allowed, staff.blocked]) {
    const reader = await open(person);
    assert.equal((await post(reader.token, person, {action: 'search', q: 'contract'})).status, 403);
    const canvas = reader.frame.locator('#document-container');
    const hyperlink = reader.frame.locator('#hyperlink-pop-up').filter({visible: true});
    const openExternal = reader.frame.getByRole('button', {name: 'Open link', exact: true});
    const linkControl = hyperlink.or(openExternal).first();
    if (width === 1440) await canvas.click({position: {x: 265, y: 231}});
    else {
     const position = {x: 70, y: 92};
     await canvas.tap({position});
     await expect(async () => {
      if (!await linkControl.isVisible()) await canvas.click({position});
      await expect(linkControl).toBeVisible({timeout: 1500});
     }).toPass({timeout: 6000});
    }
    await linkControl.waitFor({timeout: 5000});
    if (await hyperlink.isVisible()) await hyperlink.click();
    const [destination] = await Promise.all([reader.page.waitForEvent('popup'), openExternal.click()]);
    await destination.waitForURL(url);
    await expect(destination.getByRole('heading', {name: person === staff.allowed ? visible.payload.name : 'Request access', exact: true})).toBeVisible();
    if (person === staff.blocked) await expect(destination.getByText(visible.payload.name, {exact: true})).toHaveCount(0);
    await reader.ctx.close();
   }
   const reopened = await open(staff.author);
   await reopened.page.getByRole('button', {name: 'Insert Chest link', exact: true}).click();
   const picker = reopened.page.getByRole('dialog', {name: 'Insert Chest link'});
   await select(picker, visible.payload.name);
   await picker.getByRole('button', {name: 'Grant viewer access to Reader B'}).click();
   await expect(picker.getByText('Viewer access granted.', {exact: true})).toBeVisible();
   assert.equal((await h.api(`/items/${visible.id}`, staff.blocked.cookie)).role, 'viewer');
   await picker.getByRole('button', {name: 'Cancel', exact: true}).click();
   await setSharing(true, true);
   await share(source.id, external, 'viewer');
   const firstPage = await post(reopened.token, staff.author, {action: 'inspect', file: visible.id});
   assert.equal(firstPage.status, 200);
   const readers = await firstPage.json();
   assert.ok(readers.nextOffset > 0);
   assert.deepEqual(readers.readers, []);
   await reopened.page.getByRole('button', {name: 'Insert Chest link', exact: true}).click();
   await select(picker, visible.payload.name);
   await expect(picker.getByText('Sharing policy requires confirmation before sharing outside the organization.')).toBeVisible();
   await expect(picker.getByText('Unrelated colleague', {exact: false})).toHaveCount(0);
   const externalGrant = {action: 'grant', file: visible.id, email: external.email};
   assert.equal((await post(reopened.token, staff.author, externalGrant)).status, 409);
   assert.equal((await h.fetch(`/api/chest/items/${visible.id}`, {headers: {cookie: external.cookie}})).status, 403);
   await picker.getByRole('button', {name: 'Confirm external viewer grant to External Reader'}).click();
   await expect(picker.getByText('Viewer access granted.', {exact: true})).toBeVisible();
   assert.equal((await h.api(`/items/${visible.id}`, external.cookie)).role, 'viewer');
   const audit = await h.api(`/audit?paginate=true&action=share.grant&object=${visible.id}`, owner);
   const externalGrants = audit.rows
    .filter(row => row.actor === staff.author.email)
    .map(row => JSON.parse(row.detail))
    .filter(detail => detail.principal === external.email);
   assert.equal(externalGrants.length, 1);
   assert.equal(externalGrants[0].humanConfirmed, true);
   await setSharing(true);
   await h.api(`/items/${source.id}/unshare`, owner, {principal: staff.author.email});
   assert.equal((await post(reopened.token, staff.author, {action: 'search', q: 'contract'})).status, 403);
   stage(width + ' reopened the document, verified both readers and accepted internal and confirmed external viewer grants');
  } catch (error) {
   for (const [index, ctx] of sessions.entries()) {
    for (const page of ctx.pages()) await page.screenshot({path: `test-results/${width}-chest-link-${index}.png`, fullPage: true}).catch(() => {});
   }
   throw error;
  } finally {
   await Promise.all(sessions.map(ctx => ctx.close()));
  }
 }
}
