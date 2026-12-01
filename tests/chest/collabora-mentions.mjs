import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { docx } from './office-fixtures.mjs';

export async function collaboraMentionJourney(h, owner, browser, stage) {
 const reader = 'review-zed@example.test', unshared = 'review-ada@example.test', blocked = 'review-bea@blocked.test';
 const sessions = new Map();
 for (const [email, name] of [[reader, 'Review Zed'], [unshared, 'Review Ada'], [blocked, 'Review Bea']]) {
  await h.api('/people', owner, {action:'invite', email, name});
  sessions.set(email, await h.signIn(email, true));
 }
 const space = await h.api('/spaces', owner, {name:'Office mention review'});
 const policy = allowNonMembers => h.api('/link-policy', owner, {scope:`space:${space.id}`, allowPublic:false, allowOrganisation:true,
  allowDiscovery:false, defaultAudience:'restricted', defaultRole:'viewer', trustedDomains:['partner.test'], allowNonMembers});
 await policy(true);

 for (const width of [1440, 390]) {
  const file = await h.api('/items', owner, {space:space.id, name:`Mention review ${width}.docx`, base64:Buffer.from(docx()).toString('base64')});
  const item = `/items/${file.id}`, endpoint = `${item}/office-mentions`;
  await h.api(`${item}/shares`, owner, {principal:reader, role:'viewer'});
  await h.api(`${endpoint}?q=Review`, sessions.get(reader), undefined, 403);
  assert.deepEqual(await h.api(`${endpoint}?q=${encodeURIComponent(blocked)}`, owner), {people:[],refusal:'sharing_policy_domain_not_trusted'});
  await h.api(item, sessions.get(unshared), undefined, 403);
  const mailFor = email => h.mails.filter(m => [m.to].flat().includes(email) && m.text.includes(`Mention review ${width}.docx`) && m.text.includes('mentioned you'));
  const noticesFor = async email => (await h.api('/notices', sessions.get(email))).filter(n => n.payload.type === 'comment.mention' && n.payload.item === file.id);
  const ctx = await browser.newContext({viewport:{width,height:1000}, ignoreHTTPSErrors:true,
   ...(width === 390 ? {isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36'} : {})});
  try {
   await ctx.addCookies(owner.split('; ').map(cookie => {
    const at = cookie.indexOf('='); return {name:cookie.slice(0,at),value:cookie.slice(at+1),url:h.origin};
   }));
   const page = await ctx.newPage();
   await page.goto(h.origin + '/app' + item);
   await page.getByRole('button', {name:'Open in Collabora Online', exact:true}).click();
   await page.getByRole('button', {name:'Continue to Collabora', exact:true}).click();
   await page.getByText('Editor connected. Restores are checked automatically.').waitFor({timeout:60000});
   const frame = page.frameLocator('iframe[name=chest-collabora]');
   const welcome = frame.locator('.iframe-welcome-wrap');
   // CODE can show its welcome slide after reporting that the document loaded.
   await page.addLocatorHandler(welcome, () => frame.frameLocator('iframe[name=iframe-welcome-form]').locator('#welcome-close').dispatchEvent('click'));
   const mobileEdit = frame.locator('#mobile-edit-button');
   if (await mobileEdit.isVisible()) await mobileEdit.click();
   const mobile = width === 390;
   await frame.locator(mobile ? '#insertion_mobile_wizard' : '#Review-tab-label').click();
   await frame.getByText('Comment', {exact:true}).filter({visible:true}).click();
   const draft = frame.locator(mobile ? '#input-modal-input' : '#annotation-modify-textarea-new');
   await draft.pressSequentially('@Review');
   const popup = frame.locator('#mentionPopupList');
   await expect(popup.getByText('Review Ada', {exact:true})).toBeVisible();
   await expect(popup.getByText(/^Review /)).toHaveText(['Review Zed', 'Review Ada']);
   await expect(popup.getByText('Review Bea', {exact:true})).toHaveCount(0);
   await popup.getByText('Review Zed', {exact:true}).click();
   await draft.pressSequentially('please check clause four. ');
   await draft.pressSequentially('@Review A');
   await popup.getByText('Review Ada', {exact:true}).click();
   await draft.pressSequentially('please check the same clause.');
   await frame.locator(mobile ? '#response-ok' : '#annotation-save-new').click();
   await page.keyboard.press('Control+s');

   const pending = () => h.api(endpoint, owner).then(result => result.offers.map(offer => offer.email));
   await expect.poll(pending, {timeout:60000}).toEqual([unshared]);
   const grant = page.getByRole('button', {name:`Grant commenter access to ${unshared} and notify`, exact:true});
   await expect(grant).toBeVisible({timeout:60000});
   await expect.poll(async () => (await noticesFor(reader)).length).toBe(1);
   const [notice] = await noticesFor(reader);
   assert.equal(notice.payload.from, h.vars.OWNER_EMAIL);
   assert.match(notice.payload.message, /Alex Morgan .*mentioned you/);
   assert.match(notice.payload.message, /@Review Zed please check clause four/);
   await expect.poll(() => mailFor(reader).length).toBe(1);
   assert.ok(mailFor(reader)[0].text.includes(h.origin + '/app' + item));
   assert.equal(mailFor(unshared).length, 0);
   assert.deepEqual(await noticesFor(unshared), []);
   await h.api(item, sessions.get(unshared), undefined, 403);
   const [offer] = (await h.api(endpoint, owner)).offers;
   assert.equal(offer.email, unshared);
   await h.api(endpoint, owner, {comment:offer.comment,email:blocked}, 404);
   await policy(false);
   const refusal = await h.api(endpoint, owner, {comment:offer.comment,email:unshared}, 403);
   assert.equal(refusal.error, 'sharing_policy_non_members_disabled');
   assert.deepEqual(await noticesFor(unshared), []);
   await h.api(item, sessions.get(unshared), undefined, 403);
   await policy(true);

   await grant.click();
   await expect(page.getByText(`Mention sent to ${unshared}.`)).toBeVisible();
   await expect.poll(async () => (await noticesFor(unshared)).length).toBe(1);
   const sharedFile = await h.api(item, sessions.get(unshared));
   assert.equal(sharedFile.role, 'commenter');
   assert.equal(sharedFile.comments[0].author, h.vars.OWNER_EMAIL);
   assert.deepEqual(sharedFile.comments[0].mentions, [reader, unshared]);
   assert.equal(mailFor(unshared).length, 1);
   await h.api(endpoint, owner, {comment:offer.comment,email:unshared});
   assert.equal((await noticesFor(unshared)).length, 1, 'retry does not send a duplicate mention');
   assert.deepEqual(await noticesFor(blocked), []);
   assert.equal(mailFor(blocked).length, 0);
   stage(`${width} native Office mention picker, attribution, grant and blocked recipient passed`);
  } finally { await ctx.close(); }
 }
}
