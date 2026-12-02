import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {png,pdf} from './fixtures.mjs';
import {pdfReady} from './browser-preview.mjs';
import {browserSignIn,json} from './local.mjs';
import {createReviewerGroup,retainRecoveryRecords,chooseType} from './browser-custody.mjs';
import {signOutFlow} from './browser-session.mjs';
// The rail's links, as a person reaches them: behind the "Menu" disclosure at phone width (760px and below), and
// the workspace pages under the rail's "Workspace" fold.
async function nav(page,name){if(page.viewportSize().width<=760)await page.getByText('Menu',{exact:true}).click();const rail=page.getByRole('navigation',{name:'Chest'}),link=rail.getByRole('link',{name,exact:true});if(!await link.isVisible())await rail.getByText('Workspace',{exact:true}).click();await link.click()}

async function brandedRequest(browser, owner, origin, width, branding) {
 const visitor = await browser.newPage({viewport:{width,height:1000}});
 const signIn = await owner.context().newPage();
 try {
  const assertBrand = async (page, accent) => {
   assert.equal(await page.locator('[data-rer-name]').textContent(), branding.name);
   assert.equal(await page.locator('html').evaluate((html, property) => getComputedStyle(html).getPropertyValue(property).trim(), accent), branding.primaryColor);
  };
  // Local sign-in requires the gate cookie. Keep the request visitor sessionless.
  await signIn.goto(origin+'/signin');
  await assertBrand(signIn, '--rer-accent');
  const space = (await json(owner,origin,'/files')).personal;
  const folder = await json(owner,origin,'/items',{space,type:'folder',name:`Warranty intake ${width}`});
  const title = 'Send photos for your Saltmarsh warranty claim';
  const message = 'Put your Saltmarsh order number in each filename.';
  const request = await json(owner,origin,`/items/${folder.id}/file-requests`,{title,message,types:'png',duplicates:'quarantine'});
  try {
   for (const [file, receipt] of [['SM-10428.png','Files received'], ['SM-10428-copy.png','Files held for review']]) {
    await visitor.goto(request.url);
    await assertBrand(visitor, '--chest-action');
    await visitor.getByText(message,{exact:true}).waitFor();
    await visitor.getByLabel('Files',{exact:true}).setInputFiles({name:file,mimeType:'image/png',buffer:png});
    await visitor.getByRole('button',{name:'Upload',exact:true}).click();
    await visitor.getByRole('heading',{name:receipt,exact:true}).waitFor();
    await assertBrand(visitor, '--chest-action');
   }
  } catch {
   throw Error('The branded upload-only request or duplicate receipt did not render as expected');
  }
  assert.equal((await json(owner,origin,`/items/${folder.id}`)).children.length,1,'the duplicate stays outside the folder');
 } finally { await signIn.close(); await visitor.close(); }
}

// The Library work list and the ordinary completion form share this journey with push Verify.
export async function libraryWorkJourney({page,origin,docId,width,assertions=width===1440}){
 const path=`/app/documents/${docId}`,before=(await json(page,origin,`/documents/${docId}`)).payload;
 const work=page.getByRole('complementary',{name:'Review and expiry work'});
 const rows=()=>work.getByRole('listitem').filter({has:page.locator(`a[href="${path}"]`)});
 const review=()=>rows().filter({hasText:'review Dec 1, 2026'}),expiry=()=>rows().filter({hasText:'expiry Jan 1, 2027'});
 await page.goto(origin+'/app/library');
 if(assertions){
  assert.equal(await rows().count(),2,'each scheduled date has its own work row');
  assert.equal(await review().count(),1,'the review date is labeled in the work list');
  assert.equal(await expiry().count(),1,'the expiry date is labeled in the work list');
  for(const item of [review(),expiry()])assert.match(await item.locator('.chip').innerText(),/^(Due|Upcoming)$/);
 }
 await page.screenshot({path:`test-results/${width}-library-work-before.png`,fullPage:true});
 await page.goto(origin+path);await page.getByRole('combobox',{name:'Check',exact:true}).selectOption('review');
 const evidence='Called supplier and verified coverage against original.';
 await page.getByLabel('What you checked').fill(evidence);
 await Promise.all([page.waitForNavigation(),page.getByRole('button',{name:'Mark done'}).click()]);
 await page.reload();
 const after=(await json(page,origin,`/documents/${docId}`)).payload;
 if(assertions){
  assert.equal(after.completions.length,1);
  assert.equal(after.completions[0].kind,'review');assert.equal(after.completions[0].date,'2026-12-01');
  assert.equal(after.completions[0].evidence,evidence);
  assert.deepEqual(after.versions,before.versions,'completion preserves every retained original and version');
  assert.equal(after.expiryDate,'2027-01-01');assert.equal(after.trash,false);
  const record=page.locator('section').filter({has:page.getByRole('heading',{name:'Mark a check done',exact:true})}).locator('.events li');
  assert.equal(await record.count(),1,'the completion record is visible after reload');
  const recorded=await record.innerText();
  assert.ok(recorded.includes('review Dec 1, 2026'),'the record identifies the completed work date');
  assert.ok(recorded.includes((await json(page,origin,'/library')).me.name),'the record names the completing person');
  assert.equal(await record.locator('time').getAttribute('datetime'),after.completions[0].at,'the record shows when the work was completed');
  assert.equal(await record.locator('p').innerText(),evidence,'the investigation evidence remains visible');
 }
 await page.screenshot({path:`test-results/${width}-library-work-completion.png`,fullPage:true});
 await page.goto(origin+'/app/library');await page.reload();
 if(assertions){
  assert.equal(await rows().count(),2,'completion retains both scheduled work rows');
  assert.equal(await review().locator('.chip').innerText(),'Completed with evidence');
  assert.match(await expiry().locator('.chip').innerText(),/^(Due|Upcoming)$/,'expiry remains outstanding');
 }
 await page.screenshot({path:`test-results/${width}-library-work-after.png`,fullPage:true});
 console.log(`Library work dates and independent review completion passed at ${width}`);
}
export async function browserFlow({browser,origin,devKey,width,branding}){
 const ownerContext=await browser.newContext({viewport:{width,height:1000}}),owner=await ownerContext.newPage();await browserSignIn(owner,origin,devKey);
 if(branding){
  const wordmark=owner.locator('.wordmark');
  assert.equal(await wordmark.locator('[data-rer-name]').textContent(),branding.name);
  assert.ok(await wordmark.evaluate(mark=>mark.scrollWidth<=mark.clientWidth),'the full name fits in the app header');
  assert.equal(await owner.locator('html').evaluate(html=>getComputedStyle(html).getPropertyValue('--chest-action').trim()),branding.primaryColor);
  await brandedRequest(browser,owner,origin,width,branding);
 }
 // Staff are dev personas, real operators at <as>@dev.localhost; each width has its own.
 const persona=width>760?'member':'admin',email=`${persona}@dev.localhost`,collectionName=`Supplier records ${width}`,schemaName=`Certificate ${width}`;
 const reviewerContext=await browser.newContext({viewport:{width,height:1000}}),reviewer=await reviewerContext.newPage();await browserSignIn(reviewer,origin,devKey,persona);
 await nav(owner,'People & settings');await owner.locator('.person').filter({hasText:email}).waitFor();
 await owner.getByLabel('Collection name').fill(collectionName);await owner.getByRole('button',{name:'Create collection'}).click();const createType=owner.locator('form').filter({has:owner.getByRole('button',{name:'Create document type',exact:true})});await createType.getByLabel('Type name').fill(schemaName);await createType.getByLabel('Field 1 name').fill('reference');await createType.locator('[name="f.0.required"]').check();await createType.locator('[name="f.0.showInList"]').check();await owner.getByRole('button',{name:'Create document type'}).click();
 const data=await json(owner,origin,'/library'),collection=data.collections.find(r=>r.payload.name===collectionName),schema=data.schemas.find(r=>r.payload.name===schemaName);
 const group=await createReviewerGroup(owner,origin,email,width);
 // Collections are closed rows: open the named one, remove each grant on its row, then give each group its role.
 const card=()=>owner.locator('details').filter({has:owner.getByText(collectionName,{exact:true})});
 const access=async(grants)=>{await owner.goto(origin+'/app/admin');await card().locator('summary').click();while(await card().locator('li.member').count()){await Promise.all([owner.waitForNavigation(),card().locator('li.member').first().getByRole('button',{name:'Remove'}).click()]);await card().locator('summary').click()}
  for(const g of grants){const form=card().locator('form').filter({has:owner.getByRole('button',{name:'Give group access'})});await form.getByLabel('Group').selectOption(g.principal);await form.getByLabel('Role').selectOption(g.role);await Promise.all([owner.waitForNavigation(),form.getByRole('button',{name:'Give group access'}).click()]);await card().locator('summary').click()}};
 await access([{principal:group.id,role:'reviewer'}]);await nav(owner,'Library');await owner.getByText('Upload a document',{exact:true}).click();await owner.getByLabel('Title',{exact:true}).fill(`Acme certificate ${width}`);await owner.getByLabel(/^Collection/).selectOption(collection.id);await chooseType(owner,schemaName,{reference:'CERT-1'});await owner.getByLabel(/^Reviewer/).selectOption(email);await owner.getByLabel('Business relationship').selectOption('supplier');await owner.getByLabel('Relationship name').fill('Acme');await owner.getByLabel('Next review').fill('2026-12-01');await owner.getByLabel('Expiry',{exact:true}).fill('2027-01-01');await owner.getByLabel('Original file').setInputFiles({name:'certificate-A.txt',mimeType:'text/plain',buffer:Buffer.from('Approved supplier evidence A')});await owner.getByRole('button',{name:'Upload and submit'}).click();await owner.waitForURL('**/app/documents/*');const docId=owner.url().split('/').at(-1),docPath=`/app/documents/${docId}`;
 assert.deepEqual((await json(owner,origin,`/documents/${docId}`)).payload.fields,{reference:'CERT-1'});
 const resultRow=reviewer.locator('article.rec').filter({has:reviewer.locator(`a[href="${docPath}"]`)});
 await reviewer.goto(origin+'/app/library');
 assert.equal(await resultRow.locator('.rec-fields dd').innerText(),'CERT-1');
 await reviewer.locator('.lib-tools input[type=search]').fill('cert-1');
 await reviewer.locator('.lib-tools').getByRole('button',{name:'Search',exact:true}).click();
 await reviewer.waitForURL('**/app/library?q=cert-1');
 assert.equal(await resultRow.locator('.rec-fields dt').innerText(),'reference');
 assert.equal(await resultRow.locator('.rec-fields dd').innerText(),'CERT-1');
 // One click approves the exact version for its assigned reviewer; nobody else is offered the button.
 await owner.goto(origin+docPath);assert.equal(await owner.getByRole('button',{name:'Approve',exact:true}).count(),0);
 await reviewer.goto(origin+docPath);await reviewer.getByRole('button',{name:'Approve',exact:true}).click();await reviewer.waitForURL('**'+docPath);assert.equal(await reviewer.getByRole('button',{name:'Approve',exact:true}).count(),0);
 const approved=(await json(owner,origin,`/documents/${docId}`)).payload;assert.equal(approved.approved,approved.versions[0].id);assert.deepEqual(approved.versions[0].events.map(e=>[e.action,e.actor]),[['approve',email]]);
 await owner.goto(origin+docPath);await owner.getByText('Submit replacement',{exact:true}).click();await owner.getByLabel('Replacement file').setInputFiles({name:'certificate-B.txt',mimeType:'text/plain',buffer:Buffer.from('Replacement evidence B')});await owner.getByRole('button',{name:'Submit new immutable version'}).click();let doc=await json(owner,origin,`/documents/${docId}`);assert.equal(doc.payload.approved,doc.payload.versions[0].id);
 await reviewer.reload();const replacement=reviewer.locator('article').filter({has:reviewer.getByRole('heading',{name:/certificate-B/})});await replacement.getByLabel('Decision').selectOption('approve');await replacement.getByRole('button',{name:'Record action'}).click();doc=await json(owner,origin,`/documents/${docId}`);assert.equal(doc.payload.approved,doc.payload.versions[1].id);
 await signOutFlow({browser,origin,devKey,persona,width,other:reviewer});
 await libraryWorkJourney({page:owner,origin,docId,width});assert.equal((await json(owner,origin,`/documents/${docId}`)).payload.completions.length,1);
 await access([]);await reviewer.goto(origin+'/app/library?q=cert-1');assert.equal(await resultRow.count(),0);
 assert.equal((await reviewer.goto(origin+docPath)).status(),404);await access([{principal:group.id,role:'reviewer'}]);assert.equal((await reviewer.goto(origin+docPath)).status(),200);
 const content='Archive original retained with source gaps',archive={format:'chest-archive-1',source:`browser-archive-${width}`,items:[{path:'Acme/archive.txt',base64:Buffer.from(content).toString('base64'),size:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex'),fields:{reference:'ARCH-1'},principals:['unresolved@example.test'],decisions:[{actor:'original owner',decision:'approved'}]}]};
 await owner.goto(origin+'/app/archive');await owner.getByLabel('Archive JSON file').setInputFiles({name:'archive.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(archive))});await owner.getByLabel('Destination collection').selectOption(collection.id);await owner.getByLabel(/^Document type/).selectOption(schema.id);await owner.getByLabel(/^Reviewer/).selectOption(email);const before=(await json(owner,origin,'/library')).count;await owner.getByRole('button',{name:'Preview archive'}).click();assert.equal((await json(owner,origin,'/library')).count,before);await owner.getByRole('button',{name:'Apply this reviewed fingerprint'}).click();const job=JSON.parse(await owner.locator('pre').innerText());assert.equal(job.state,'completed');assert.equal((await json(owner,origin,'/library')).count,before+1);
 await owner.goto(origin+'/app/archive');await owner.getByLabel('Batch reference').fill(job.id);await owner.getByLabel(/^Action/).selectOption('undo');await owner.getByRole('button',{name:'Run batch action'}).click();assert.equal(JSON.parse(await owner.locator('pre').innerText()).state,'undone');assert.equal((await json(owner,origin,'/library')).count,before);
 await owner.goto(origin+docPath);await owner.getByRole('button',{name:'Move to trash',exact:true}).click();assert.ok(!(await json(owner,origin,'/library')).documents.some(r=>r.id===docId));await owner.getByRole('button',{name:'Restore from trash'}).click();assert.ok((await json(owner,origin,'/library')).documents.some(r=>r.id===docId));
 for(const path of ['/app/library',docPath,'/app/admin','/app/archive']){await owner.goto(origin+path);assert.equal(await owner.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`no horizontal overflow at ${width}: ${path}`);await owner.screenshot({path:`test-results/${width}-${path.split('/').filter(Boolean).join('-')}.png`,fullPage:true})}
 const previewVersion = async filename => {
  const version = owner.getByRole('article').filter({has:owner.getByRole('heading',{name:filename,exact:true})});
  const link = version.getByRole('link',{name:'Preview',exact:true});
  await link.waitFor({state:'visible'});
  const href = await link.getAttribute('href');
  assert.ok(href, 'the visible version preview links to its original');
  const preview = await owner.context().newPage();
  const response = await preview.goto(new URL(href,owner.url()).href);
  assert.equal(response.status(),200);
  return preview;
 };
 await owner.goto(origin+docPath);
 const textPage=await previewVersion('certificate-B.txt');
 assert.ok((await textPage.locator('body').innerText()).includes('Replacement evidence B'));
 await textPage.screenshot({path:`test-results/${width}-text-preview.png`});await textPage.close();
 for(const [name,bytes,mime] of [['pixel.png',png,'image/png'],['certificate.pdf',pdf(),'application/pdf']]){
  await owner.getByText('Submit replacement',{exact:true}).click();
  await owner.getByLabel('Replacement file').setInputFiles({name,mimeType:mime,buffer:bytes});
  await Promise.all([owner.waitForNavigation(),owner.getByRole('button',{name:'Submit new immutable version'}).click()]);
 }
 const imagePage=await previewVersion('pixel.png');
 await imagePage.waitForFunction(()=>document.images.length===1&&document.images[0].naturalWidth>0);
 await imagePage.screenshot({path:`test-results/${width}-raster-preview.png`});await imagePage.close();
 const pdfPage=await previewVersion('certificate.pdf');
 assert.equal(await pdfReady(pdfPage),'Chest supplier evidence','native viewer renders the PDF text');
 await pdfPage.screenshot({path:`test-results/${width}-pdf-preview.png`});await pdfPage.close();
 // The same signed-in reviewer must lose every preview/download immediately
 // when the collection grant is removed, then regain the exact original bytes.
 const originals=new Map([['certificate-B.txt',Buffer.from('Replacement evidence B')],['pixel.png',png],['certificate.pdf',pdf()]]);
 const versions=(await json(owner,origin,`/documents/${docId}`)).payload.versions.filter(v=>originals.has(v.filename));
 for(const v of versions){const response=await reviewer.request.get(origin+`/api/chest/documents/${docId}/bytes/${v.id}`);assert.equal(response.status(),200);assert.deepEqual(await response.body(),originals.get(v.filename));assert.equal(response.headers()['cache-control'],'no-store');assert.equal(response.headers()['x-content-type-options'],'nosniff');assert.ok(response.headers()['content-security-policy'].includes('sandbox'));assert.equal(response.headers()['content-type'],v.mediaType)}
 await access([]);
 for(const v of versions)for(const suffix of ['', '?download=true']){const denied=await reviewer.request.get(origin+`/api/chest/documents/${docId}/bytes/${v.id}`+suffix);assert.equal(denied.status(),404);assert.deepEqual(await denied.json(),{error:'not_found'})}
 await access([{principal:group.id,role:'reviewer'}]);
 for(const v of versions){const restored=await reviewer.request.get(origin+`/api/chest/documents/${docId}/bytes/${v.id}?download=true`);assert.equal(restored.status(),200);assert.deepEqual(await restored.body(),originals.get(v.filename));assert.match(restored.headers()['content-disposition'],/^attachment;/)}
 console.log(`Native text/raster/PDF previews, original bytes, safe headers and current preview/download ACL passed at ${width}`);
 const custody=await retainRecoveryRecords({owner,reviewer,origin,collection,schema,email,width,archive,group});
 const expected=await json(owner,origin,`/documents/${docId}`),cookie=async context=>(await context.cookies()).filter(c=>c.name!=='rer_dev_gate').map(c=>`${c.name}=${c.value}`).join('; ');const result={expected,schema,custody,oldCookie:await cookie(ownerContext),oldMemberCookie:await cookie(reviewerContext),reviewerEmail:email,reviewerPersona:persona};await ownerContext.close();await reviewerContext.close();console.log(`Built UI journey passed at ${width}: typed field display/search, upload/replacement/approval, due evidence, grant/revoke, archive preview/apply/undo and reversible trash`);return result;
}
