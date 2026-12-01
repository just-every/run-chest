import assert from 'node:assert/strict';
import {expect} from '@playwright/test';
import {xlsx} from './office-fixtures.mjs';

export async function liveCollaboraPresenceJourney(h, owner, browser, {stage}) {
 const staffEmail = 'luis@example.test', guestEmail = 'guest-editor@outside.test';
 await h.api('/people', owner, {action:'invite', email:staffEmail, name:'Luis Navarro'});
 const staff = await h.signIn(staffEmail, true), space = (await h.api('/files', owner)).personal;
 const post = (path, data) => h.fetch(path, {
  method:'POST', headers:{origin:h.origin, 'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams(data).toString(),
 });
 const filePath = id => '/app/items/' + id;
 const names = ['Alex Morgan', 'Luis Navarro', guestEmail];
 for (const width of [1440, 390]) {
  const workbook = await h.api('/items', owner, {space, name:`Pricing ${width}.xlsx`, base64:Buffer.from(xlsx()).toString('base64')});
  if (width===390) await h.api(`/items/${workbook.id}/rename`, owner, {name:'Pricing without a filename extension'});
  await h.api(`/items/${workbook.id}/shares`, owner, {principal:staffEmail, role:'editor'});
  const {link, url} = await h.api(`/items/${workbook.id}/links`, owner, {audience:'guests', guests:[guestEmail], role:'editor'});
  const base = new URL(url).pathname, guestFile = `${base}/guest/${workbook.id}`;
  assert.equal((await h.fetch(`${base}/presence/${workbook.id}`)).status, 403, 'a link alone cannot read presence');
  const challengePage = await post(base+'/verify', {email:guestEmail});
  const challenge = (await challengePage.text()).match(/name="challenge" value="([^"]+)"/)[1];
  const pin = h.mails.at(-1).text.match(/PIN is (\d{6})/)[1];
  const verified = await post(base+'/pin', {email:guestEmail, challenge, pin});
  assert.equal(verified.status, 303);
  const guest = verified.headers.getSetCookie()[0].split(';')[0];
  const contexts = [];
  try {
   const editors = [];
   for (const [cookie, path] of [[owner, filePath(workbook.id)], [staff, filePath(workbook.id)], [guest, guestFile]]) {
    const context = await browser.newContext({
     viewport:{width, height:900}, ignoreHTTPSErrors:true,
     ...(width===390 ? {
      isMobile:true, hasTouch:true,
      userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36',
     } : {}),
    });
    contexts.push(context);
    await context.addCookies(cookie.split('; ').map(value => {
     const separator = value.indexOf('=');
     return {
      name:value.slice(0, separator), value:value.slice(separator+1),
      domain:new URL(h.origin).hostname, path:cookie===guest ? base : '/', secure:true, httpOnly:true, sameSite:'Lax',
     };
    }));
    const page = await context.newPage();
    await page.addInitScript(() => {
     window.editorLoading = [];
     window.addEventListener('message', event => {
      if (event.source !== document.querySelector('iframe[name="chest-collabora"]')?.contentWindow) return;
      try {
       const message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
       if (message?.MessageId === 'App_LoadingStatus') window.editorLoading.push(message.Values?.Status);
      } catch {}
     });
    });
    await page.goto(h.origin + path);
    await page.getByRole('button', {name:'Open in Collabora Online', exact:true}).click();
    const roster = page.locator('[data-collabora-presence]');
    await expect(roster).toBeHidden();
    const heartbeat = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/presence') &&
     response.request().method()==='POST', {timeout:60000});
    const [joined] = await Promise.all([heartbeat, (async () => {
     await page.getByRole('button', {name:'Continue to Collabora', exact:true}).click();
     await expect(page.frameLocator('iframe[title="Collabora Online editor"]').locator('#document-container')).toBeVisible({timeout:60000});
     await expect(page.locator('[data-collabora-status]')).toContainText('Editor connected', {timeout:60000});
    })()]).catch(async error => {
     const loading = await page.evaluate(() => window.editorLoading).catch(() => []);
     throw new Error(`Workbook ${width}, editor ${editors.length+1}, Collabora loading events ${JSON.stringify(loading)}: ${error.message}`);
    });
    assert.equal(joined.status(), 200, `editor ${editors.length+1} heartbeat: ${joined.ok() ? '' : JSON.stringify(await joined.json())}`);
    editors.push({page, roster, path});
   }
   const files = [];
   for (const [i, {roster, path}] of editors.entries()) {
    const others = names.filter((_, index) => index!==i).sort((a,b) => a.localeCompare(b));
    await expect(roster).toHaveText('Also editing: '+others.join(', '), {timeout:20000});
    const page = await contexts[i].newPage();
    await page.goto(h.origin + path);
    const presence = page.locator('.office-presence');
    await expect(presence).toHaveText(others.map(name => name+' · editing').join(' · '), {timeout:20000});
    files.push(presence);
   }

   await h.api(`/public-links/${link.id}/revoke`, owner, {});
   for (const [i, {roster}] of editors.slice(0,2).entries()) {
    const other = names[1-i];
    await expect(roster).toHaveText('Also editing: '+other, {timeout:20000});
    await expect(files[i]).toHaveText(other+' · editing', {timeout:20000});
   }
   await expect(editors[2].roster).toHaveText('Co-author presence is unavailable.', {timeout:20000});
   await expect(files[2]).toContainText('Presence is unavailable', {timeout:20000});
   stage(width+' workbook roster on the editor and all file pages, with guest revocation');
  } finally {
   for (const context of contexts) await context.close();
  }
 }
}
