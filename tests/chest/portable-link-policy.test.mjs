import assert from 'node:assert/strict';
import test from 'node:test';
import policy from '../../scripts/portability/policy.mjs';

test('native archives retain sharing history without carrying active URLs', () => {
 for (const kind of ['link', 'public-link', 'file-request']) {
  const history = { title: 'Quarterly paperwork', downloads: 3, uploads: ['retained-original'] };
  const source = { id: 'shared-record', kind, revision: 'original-revision', payload: JSON.stringify({
   ...history, tokenHash: 'synthetic digest', ...(kind === 'file-request' ? {} : { password: { hash: 'mock digest' } }),
  }) };
  const result = policy.exportRow('chest_records', source);
  const { payload, ...record } = result;
  const restored = JSON.parse(payload);
  assert.deepEqual(record, { id: source.id, kind, revision: source.revision });
  for (const [field, value] of Object.entries(history)) assert.deepEqual(restored[field], value);
  assert.equal(restored.tokenHash, '');
  if (kind === 'file-request') assert.ok(restored.closedAt);
  else {
   assert.equal(restored.password, null);
   assert.equal(Date.parse(restored.expires), 0);
  }
  if (kind === 'public-link') assert.ok(restored.revokedAt);
  assert.deepEqual(policy.exportRow('chest_records', result), result);
  assert.equal(JSON.parse(source.payload).tokenHash, 'synthetic digest');
 }
});

test('native archives preserve unrelated rows and existing closure dates', () => {
 const row = { kind: 'document', payload: JSON.stringify({ fields: { password: 'business label' } }) };
 assert.deepEqual(policy.exportRow('chest_records', row), row);
 const closedAt = '2024-01-01T10:00:00.000Z';
 const closed = { kind: 'file-request', payload: JSON.stringify({ closedAt, tokenHash: 'synthetic digest' }) };
 assert.equal(JSON.parse(policy.exportRow('chest_records', closed).payload).closedAt, closedAt);
});
