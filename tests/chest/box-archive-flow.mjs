import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const fixture = name => readFile(new URL('./fixtures/box/' + name, import.meta.url));
const reportName = 'folder_and_file_tree_run_on_2026-11-28-10-00-00_Page_1.csv';
const agreement = 'Supply agreement, café.txt';
const original = 'North Coast Supply and Blue Gum Foods agree to quarterly deliveries.\n';

export async function boxArchiveFlow(h, owner, member, collection) {
 const schema = await h.api('/schemas', owner, {name:'Box supplier records', fields:[{name:'Account reference',type:'text',required:false}]});
 const [zip, report] = await Promise.all([fixture('North Coast Supply.zip'), fixture(reportName)]);
 const input = {
  source:'Box', boxZip:zip.toString('base64'), boxReports:[{name:reportName, base64:report.toString('base64')}],
  collection, schema:schema.id, owner:h.vars.OWNER_EMAIL, reviewer:'reviewer@example.test',
 };
 const before = (await h.api('/library', owner)).count;
 const preview = await h.api('/archive/preview', owner, input);
 const admitted = preview.items.find(item => item.path.endsWith(agreement));
 assert.equal(preview.counts.effects, 2);
 assert.equal(admitted.status, 'admitted');
 assert.equal(admitted.checksum, createHash('sha256').update(original).digest('hex'));
 assert.equal(admitted.report.Metadata[0].fields['Account reference'], 'NC-2026-04');
 assert.deepEqual(admitted.destination, { title:agreement, collection, schema:schema.id, fields:{'Account reference':'NC-2026-04'}, owner:h.vars.OWNER_EMAIL, reviewer:'reviewer@example.test' });
 assert.ok(preview.items.some(item => item.path.endsWith('Pending signatures') && item.status === 'skipped' && item.reason));
 assert.ok(preview.items.some(item => item.path.endsWith('Signed addendum.txt') && item.checksum === null && item.reason));
 assert.equal((await h.api('/library', owner)).count, before);
 await h.api('/archive/preview', member, input, 403);
 const wrongFile = {...input, boxReports:[{name:reportName, base64:Buffer.from('Name,Notes\nBox,wrong report\n').toString('base64')}]};
 assert.equal((await h.api('/archive/preview', owner, wrongFile, 400)).error, 'invalid_box_report_columns');
 const changed = {...input, boxReports:[{name:reportName, base64:Buffer.from(report.toString().replace('NC-2026-04','NC-2026-05')).toString('base64')}]};
 assert.equal((await h.api('/archive/apply', owner, {...changed, fingerprint:preview.fingerprint}, 409)).error, 'reviewed_fingerprint_changed');
 assert.equal((await h.api('/library', owner)).count, before);
 const apply = {...input, fingerprint:preview.fingerprint};
 const job = await h.api('/archive/apply', owner, apply);
 assert.equal(job.state, 'completed');
 assert.deepEqual(await h.api('/archive/apply', owner, apply), job);
 const reconcile = () => h.api('/archive/'+job.id, owner, {action:'reconcile'});
 const reconciliation = await reconcile();
 assert.equal(reconciliation.ok, true);
 assert.equal(reconciliation.fingerprint, preview.fingerprint);
 assert.equal(reconciliation.items.length, 2);
 const matched = reconciliation.items.find(item => item.path === admitted.path);
 assert.equal(matched.state, 'matched');
 const record = (await h.api('/documents/'+matched.id, owner)).payload;
 assert.equal(record.source.box['Owner Login'], 'mara@example.test');
 assert.equal(record.source.box.Metadata[0].fields.Supplier, 'North Coast Supply');
 assert.equal(record.source.sourceId, admitted.sourceId);
 assert.deepEqual(record.fields, {'Account reference':'NC-2026-04'});
 assert.deepEqual(record.versions[0].migration, {archive:'Box', path:admitted.path, sourceId:admitted.sourceId, timestamp:'2026-11-25T12:00:00Z'});
 assert.equal(record.versions.length, 1);
 assert.equal(record.private, true);
 assert.equal(record.approved, null);
 assert.deepEqual(record.grants, []);
 const download = await h.raw('/api/chest/documents/'+matched.id+'/bytes/'+record.versions[0].id+'?download=true', owner);
 assert.equal(download.status, 200);
 assert.equal(await download.text(), original);
 await h.api('/documents/'+matched.id, member, undefined, 404);
 const originals = await h.api('/archive/'+job.id, owner, {action:'originals'});
 assert.deepEqual(originals.map(item => item.original.base64).sort(), [input.boxZip, input.boxReports[0].base64].sort());
 assert.equal((await h.api('/archive/'+job.id, owner, {action:'undo'})).state, 'undone');
 assert.equal((await h.api('/library', owner)).count, before);

 // An erased Box record must not remain recoverable from either retained export.
 const erasureCollection = await h.api('/collections', owner, {name:'Box erasure example'});
 const erasureInput = {...input, collection:erasureCollection.id};
 const erasurePlan = await h.api('/archive/preview', owner, erasureInput);
 const erasureJob = await h.api('/archive/apply', owner, {...erasureInput, fingerprint:erasurePlan.fingerprint});
 const erased = (await h.api('/library', owner)).documents.find(item => item.payload.collection === erasureCollection.id && item.payload.title === agreement);
 await h.api('/documents/'+erased.id+'/lifecycle', owner, {action:'trash'});
 const outcome = await h.api('/erasure', owner, {document:erased.id});
 assert.ok(outcome.payload.originals.removed.includes(admitted.checksum));
 const withdrawn = await h.api('/archive/'+erasureJob.id, owner, {action:'originals'});
 assert.equal(withdrawn.length, originals.length);
 assert.ok(withdrawn.every(item => item.original.reason === 'unavailable-after-erasure'));
 const remaining = (await h.api('/library', owner)).documents.find(item => item.payload.collection === erasureCollection.id);
 assert.equal(remaining.payload.title, 'Terms 2026.txt');
}
