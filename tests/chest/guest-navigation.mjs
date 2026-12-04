import assert from 'node:assert/strict';

// Check the native submission and its final main document. A file preview in a
// child frame has its own load lifecycle and assertions.
export async function guestNavigation(control, name) {
 const page = control.page();
 const target = await control.evaluate(element => element.tagName === 'A'
  ? {url:element.href, method:'GET'}
  : {url:new URL(element.form.getAttribute('action'),element.baseURI).href, method:element.form.method.toUpperCase()});
 const [response] = await Promise.all([
  page.waitForNavigation({waitUntil:'domcontentloaded'}),
  control.click(),
 ]);
 assert.equal(response?.status(),200,name+' must reach a successful document');
 let request = response.request();
 assert.ok(request.isNavigationRequest() && request.frame() === page.mainFrame(),name+' must navigate the main frame');
 while (request.redirectedFrom()) request = request.redirectedFrom();
 assert.equal(request.method(),target.method,name+' submission method');
 assert.ok(request.url() === target.url,name+' must follow its native target');
}
