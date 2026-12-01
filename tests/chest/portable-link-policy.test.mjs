import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import policy from '../../scripts/portability/policy.mjs';

test('native archives retain sharing history without carrying active URLs', () => {
 for (const kind of ['link', 'public-link', 'file-request']) {
  const history = { title: 'Quarterly paperwork', downloads: 3, uploads: 2, expires: '2027-01-01T00:00:00.000Z' };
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
  }
  if (kind === 'public-link') assert.ok(restored.revokedAt);
  assert.deepEqual(policy.exportRow('chest_records', result), result);
  assert.equal(JSON.parse(source.payload).tokenHash, 'synthetic digest');
 }
});

test('archive staging refuses credential-bearing legacy records', async () => {
 const sqlite = new DatabaseSync(':memory:');
 try {
  sqlite.exec('CREATE TABLE staged (kind TEXT NOT NULL, payload TEXT NOT NULL)');
  const input = {
   link: { tokenHash: 'synthetic link digest', password: null },
   'public-link': { tokenHash: 'synthetic link digest', password: { hash: 'synthetic proof' } },
   'file-request': { tokenHash: 'synthetic request digest' },
   'member-link-session': { sessionHash: 'synthetic session digest', passwordHash: 'synthetic proof' },
   'editor-session': { tokenHash: 'synthetic editor digest', item: 'original' },
   signature: { signers: [{ id: 'signer', tokenHash: 'synthetic digest', credential: { hash: 'synthetic PIN proof' } }] },
  };
  const db = { prepare: sql => ({ first: async () => sqlite.prepare(sql).get() ?? null }) };
  for (const [kind, value] of Object.entries(input)) {
   const payload = JSON.stringify(value);
   sqlite.prepare('INSERT INTO staged VALUES (?, ?)').run(kind, payload);
   assert.equal(await policy.validateStaged({db, tables: {chest_records: 'staged'}}), false, kind);
   const inert = policy.exportRow('chest_records', {kind, payload});
   assert.deepEqual(policy.exportRow('chest_records', inert), inert);
   sqlite.prepare('UPDATE staged SET payload = ?').run(inert.payload);
   assert.equal(await policy.validateStaged({db, tables: {chest_records: 'staged'}}), true, kind);
   sqlite.exec('DELETE FROM staged');
  }
 } finally { sqlite.close(); }
});

test('native archives preserve unrelated rows and existing closure dates', () => {
 const row = { kind: 'document', payload: JSON.stringify({ fields: { password: 'business label' } }) };
 assert.deepEqual(policy.exportRow('chest_records', row), row);
 const closedAt = '2024-01-01T10:00:00.000Z';
 const closed = { kind: 'file-request', payload: JSON.stringify({ closedAt, tokenHash: 'synthetic digest' }) };
 assert.equal(JSON.parse(policy.exportRow('chest_records', closed).payload).closedAt, closedAt);
});
