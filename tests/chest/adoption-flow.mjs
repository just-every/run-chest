import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserSignIn, json } from './local.mjs';
import { chooseType } from './browser-custody.mjs';

const example = 'examples/kettle-and-crumb';
const accountCode = 'AKL-042';
const fieldName = 'Café account code';
const title = 'Country sourdough allergen sheet';
const submit = (page, button) => Promise.all([page.waitForNavigation(), button.click()]);

export async function adoptionAnswers(root, filename) {
 const brand = JSON.parse(await readFile(join(root, filename), 'utf8'));
 const answers = '.seed/adoption-answers.json';
 await mkdir(join(root, '.seed'), { recursive: true, mode: 0o700 });
 await writeFile(join(root, answers), JSON.stringify({ ...brand, OWNER_EMAIL: 'owner@example.test' }), { mode: 0o600 });
 return { answers, brand };
}

export async function adoptionFlow({ root, browser, origin, devKey, brand }) {
 for (const width of [1440, 390]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  try {
   await page.goto(origin);
   assert.equal(await page.locator('h1 [data-rer-name]').textContent(), brand.APP_NAME);
   if (brand.APP_PURPOSE) await page.getByText(brand.APP_PURPOSE, { exact: true }).waitFor();
   assert.equal(await page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--rer-accent').trim()), brand.PRIMARY_COLOR);
   assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
   // Enter the local dev gate without choosing a signed-in persona.
   try {
    await page.goto(`${origin}/__dev/key#rer-dev=${devKey}&next=%2Fsignin`);
    await page.waitForURL('**/signin');
   } catch {
    throw new Error('Local sign-in did not open after the dev gate');
   }
   await page.getByRole('heading', { name: `Sign in to ${brand.APP_NAME}`, exact: true }).waitFor();
   assert.equal(await page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--chest-action').trim()), brand.PRIMARY_COLOR);
  } finally { await page.close(); }
 }

 const page = await browser.newPage();
 try {
  await browserSignIn(page, origin, devKey);
  assert.equal(await page.locator('.wordmark [data-rer-name]').textContent(), brand.APP_NAME);
  await page.goto(origin + '/app/admin');
  await page.getByLabel('Collection name').fill('Wholesale records');
  await submit(page, page.getByRole('button', { name: 'Create collection' }));
  const typeName = 'Café allergen sheet';
  const type = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create document type', exact: true }) });
  await type.getByLabel('Type name').fill(typeName);
  await type.getByLabel('Field 1 name').fill(fieldName);
  await type.locator('[name="f.0.required"]').check();
  await type.locator('[name="f.0.showInList"]').check();
  await submit(page, type.getByRole('button', { name: 'Create document type', exact: true }));

  await page.goto(origin + '/app/library');
  await page.getByText('Upload a document', { exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Collection').selectOption({ label: 'Wholesale records' });
  await chooseType(page, typeName, { [fieldName]: accountCode });
  const originalPath = join(root, example, 'allergen-sheet.txt');
  await page.getByLabel('Original file').setInputFiles(originalPath);
  await submit(page, page.getByRole('button', { name: 'Upload and submit' }));
  await page.waitForURL('**/app/documents/*');

  await page.goto(origin + '/app/library');
  const row = page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await row.getByText(accountCode, { exact: true }).waitFor();
  const search = code => page.goto(`${origin}/app/library?q=${code}`);
  await search('AKL-043');
  assert.equal(await row.count(), 0);
  await search(accountCode);
  await row.getByText(accountCode, { exact: true }).waitFor();
  const library = await json(page, origin, '/library?q=' + accountCode);
  assert.equal(library.count, 1);
  const [record] = library.documents;
  const schema = library.schemas.find(entry => entry.id === record.payload.schema);
  assert.deepEqual(record.payload.fields, { [fieldName]: accountCode });
  assert.deepEqual(schema.payload.fields, [{ name: fieldName, type: 'text', required: true, showInList: true }]);

  const space = (await json(page, origin, '/files')).personal;
  const original = await readFile(originalPath);
  const delivery = await json(page, origin, '/items', { space, name: 'Café delivery.txt', base64: original.toString('base64') });
  const publicLink = await json(page, origin, `/items/${delivery.id}/public-links`, {});
  const links = [publicLink];
  const visitor = await browser.newContext();
  try {
   assert.equal((await visitor.request.get(publicLink.url)).status(), 200);
   await page.goto(origin + '/app/links');
   const policy = page.locator('#link-policy');
   await policy.locator('summary').click();
   await policy.locator('select[name=allowPublic]').selectOption({ label: 'Blocked' });
   await policy.locator('select[name=defaultAudience]').selectOption({ label: 'Only people already given access' });
   await submit(page, policy.getByRole('button', { name: 'Save link policy' }));
   assert.equal((await visitor.request.get(publicLink.url)).status(), 410);
   await page.goto(`${origin}/app/items/${delivery.id}`);
   const createLink = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create link', exact: true }) });
   assert.equal(await createLink.getByLabel('Audience').inputValue(), 'restricted');
   const path = `/items/${delivery.id}/links`;
   assert.equal((await page.request.post(origin + '/api/chest' + path, { headers: { origin }, data: { audience: 'public' } })).status(), 403);
   const guest = await json(page, origin, path, { audience: 'guests', guests: ['manager@cafe.example'] });
   links.push(guest, await json(page, origin, path, { audience: 'organisation', discoverable: true }));
   const gate = await visitor.request.get(guest.url);
   assert.equal(gate.status(), 200);
   const gatePage = await visitor.newPage();
   await gatePage.setContent(await gate.text());
   await gatePage.getByRole('heading', { name: 'Verify your email', exact: true }).waitFor();
   assert.equal(await gatePage.locator('[data-rer-name]').textContent(), brand.APP_NAME, 'guest verification uses the installation name');
  } finally { await visitor.close(); }

  const policy = (await json(page, origin, '/link-policy')).defaults;
  assert.equal(policy.allowPublic, false);
  assert.equal(policy.defaultAudience, 'restricted');
  console.log(`${brand.APP_NAME} setup, typed Library filing, field search and recipient-scoped link policy passed.`);
  return { brand, record, schema, original, policy, accountCode, links, delivery: delivery.id };
 } finally { await page.close(); }
}
