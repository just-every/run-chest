// Real FFmpeg and multilingual Whisper, with the built Worker and ordinary accounts.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { harness } from './harness.mjs';

const model = process.env.CHEST_SPEECH_MODEL;
assert.ok(model, 'Set CHEST_SPEECH_MODEL to the local multilingual Whisper model directory');
const token = randomBytes(32).toString('hex');
const runner = spawn(process.env.CHEST_SPEECH_PYTHON || 'python3', [
 'services/transcription/server.py', '--port', '0', '--model', model,
], { env: { ...process.env, CHEST_SPEECH_TOKEN: token }, stdio: ['ignore', 'pipe', 'inherit'] });
const exited = once(runner, 'exit');
const lines = createInterface({ input: runner.stdout });
let h;
try {
 const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(30_000) });
 const port = /^CHEST_SPEECH_READY (\d+)$/.exec(line)?.[1];
 assert.ok(port, 'the transcription runner started');
 const local = `http://127.0.0.1:${port}`;
 assert.equal((await fetch(local + '/transcriptions/' + '0'.repeat(64))).status, 401);
 h = await harness({ bindings: { CHEST_SPEECH_URL: local, CHEST_SPEECH_TOKEN: token } });
 await h.raw('/auth/bootstrap', null, { token: h.vars.SETUP_TOKEN, displayName: 'Alex Morgan' });
 const owner = await h.signIn(h.vars.OWNER_EMAIL), email = 'dana@example.test';
 const form = (path, user, data) => h.fetch(path, { method: 'POST', headers: {
  ...(user ? { cookie: user } : {}), origin: user ? h.origin : 'https://client.example.test',
  'content-type': 'application/x-www-form-urlencoded',
 }, body: new URLSearchParams(data) });
 assert.equal((await form('/setup', owner, { confirm: 'yes' })).status, 303);
 await h.api('/people', owner, { action: 'invite', email, name: 'Dana Flores' });
 const dana = await h.signIn(email, true);
 const team = await h.api('/spaces', owner, { name: 'Meeting archive' });
 const managers = [{ principal: h.vars.OWNER_EMAIL, role: 'manager' }];
 await h.api(`/spaces/${team.id}/members`, owner, { members: [...managers, { principal: email, role: 'viewer' }] });

 // The harness captures mail while creating real sessions. Switch to the
 // ordinary Workerd network for the local runner calls.
 await h.stop();
 h.vars.MAIL_PROVIDER = 'none';
 delete h.vars.MAIL_API_KEY;
 h.vars.CHEST_OUTBOUND_HOSTS = '127.0.0.1';
 await h.start({ directOutbound: true });

 const fixture = language => new URL(`./speech-fixtures/${language === 'en' ? '01' : '02'}.mp3`, import.meta.url);
 async function encode(language, format) {
  if (format === 'mp3') return readFile(fixture(language));
  const video = ['mp4', 'mov'].includes(format);
  return execFileSync('ffmpeg', [
   '-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '1', '-i', fileURLToPath(fixture(language)),
   ...(video ? ['-f', 'lavfi', '-i', 'color=c=black:s=32x32:r=8', '-map', '1:v', '-map', '0:a', '-c:v', 'libx264', '-threads', '1', '-shortest'] : []),
   '-c:a', format === 'wav' ? 'pcm_s16le' : 'aac', '-map_metadata', '-1',
   ...(format === 'wav' ? [] : ['-movflags', 'frag_keyframe+empty_moov']),
   '-f', format === 'm4a' ? 'ipod' : format, 'pipe:1',
  ]);
 }
 const settled = async (item, version = item.payload.current) => {
  const deadline = Date.now() + 65_000;
  let state;
  do {
   state = (await h.api(`/items/${item.id}/reading/${version}?work=1`, owner)).reading;
   if (state?.state === 'done') return state;
   assert.ok(['queued', 'reading', 'unavailable'].includes(state?.state), JSON.stringify(state));
   await pause(500);
  } while (Date.now() < deadline);
  assert.fail(`transcript for ${item.payload.name} did not finish: ${JSON.stringify(state)}`);
 };
 const search = (q, user = dana, params = {}) => h.api('/search?' + new URLSearchParams({ q, ...params }), user);
 const page = async (q, user = dana, params = {}) => {
  const response = await h.raw('/app/files/search?' + new URLSearchParams({ q, ...params }), user);
  assert.equal(response.status, 200);
  return response.text();
 };
 const upload = async (name, bytes, parent) => h.api('/items', owner, {
  space: team.id, parent, name, base64: bytes.toString('base64'),
 });
 async function scopedToken(client, folder, scope) {
  const redirect_uri = 'https://client.example.test/callback', code_verifier = randomBytes(32).toString('base64url');
  const params = new URLSearchParams({
   client_id: client.id, redirect_uri, response_type: 'code', state: randomBytes(32).toString('base64url'),
   code_challenge_method: 'S256', code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
   scope, resource: folder.id,
  });
  const approval = await h.raw('/oauth/chest/authorize?' + params, dana);
  assert.equal(approval.status, 200);
  const intent = /name="intent" value="([^"]+)"/.exec(await approval.text())?.[1];
  assert.ok(intent);
  const allowed = await form('/oauth/chest/authorize', dana, { intent, decision: 'allow' });
  assert.equal(allowed.status, 303);
  const code = new URL(allowed.headers.get('location')).searchParams.get('code');
  const exchange = await form('/oauth/chest/token', null, {
   grant_type: 'authorization_code', client_id: client.id, redirect_uri, code, code_verifier,
  });
  assert.equal(exchange.status, 200);
  return (await exchange.json()).access_token;
 }
 const scopedSearch = async (credential, q, params = {}, status = 200) => {
  const response = await h.fetch('/api/chest/integrations/v1/search?' + new URLSearchParams({ q, ...params }), {
   headers: { authorization: `Bearer ${credential}` },
  });
  assert.equal(response.status, status);
  return response.json();
 };
 const phrases = { en: 'purple lantern', es: 'ESTÁ FRENTE A LA BIBLIOTECA' };
 const check = async (item, language, category, params = {}) => {
  const result = await search(phrases[language], dana, params);
  assert.equal(result.count, 1);
  assert.equal(result.types[category], 1);
  const [hit] = result.results;
  assert.equal(hit.id, item.id);
  assert.equal(hit.matchedVersion, item.payload.current);
  assert.ok(hit.snippet.toLowerCase().includes(phrases[language].toLowerCase()));
  assert.equal(hit.speech.language, language);
  assert.equal(hit.speech.parser, 'chest:whisper:1');
  assert.match(hit.speech.model, /^faster-whisper\//);
  assert.ok(hit.speech.confidence > 0 && hit.speech.confidence <= 1);
  assert.ok(hit.speech.startMs >= 1000 && hit.speech.endMs > hit.speech.startMs);
  return hit;
 };

 const scopedFolder = await h.api('/items', owner, { space: team.id, type: 'folder', name: 'Recordings' });
 const english = await upload('Capture 01.bin', await encode('en', 'mp4'), scopedFolder.id);
 const spanish = await upload('Capture 02.bin', await encode('es', 'wav'));
 await settled(english);
 await settled(spanish);
 await check(english, 'en', 'videos');
 await check(spanish, 'es', 'audio');

 // Check both the searchable derivative and the runner's transient receipt.
 const erased = await upload('Scratch recording.wav', await encode('en', 'wav'));
 await settled(erased);
 const erasedChecksum = erased.payload.versions[0].checksum;
 const runnerResult = () => fetch(local + '/transcriptions/' + erasedChecksum, {
  headers: { authorization: `Bearer ${token}` },
 });
 const cached = await runnerResult();
 assert.equal(cached.status, 200);
 await cached.body.cancel();
 await h.stop();
 delete h.vars.CHEST_SPEECH_URL;
 await h.start({ directOutbound: true });
 await h.api(`/items/${erased.id}/trash`, owner, {});
 const erasure = await h.api('/erasure', owner, { item: erased.id });
 assert.equal(erasure.payload.state, 'pending');
 assert.ok(erasure.payload.originals.pending.includes(erasedChecksum));
 assert.ok(!(await search(phrases.en, owner)).results.some(hit => hit.id === erased.id));
 await h.stop();
 h.vars.CHEST_SPEECH_URL = local;
 await h.start({ directOutbound: true });
 const confirmed = await h.api(`/erasure/${erasure.id}/retry`, owner, {});
 assert.equal(confirmed.payload.state, 'complete');
 assert.ok(confirmed.payload.originals.removed.includes(erasedChecksum));
 assert.equal((await runnerResult()).status, 404);

 const policy = await h.fetch('/agents/api/policy', { method: 'PUT', headers: { cookie: owner, origin: h.origin, 'content-type': 'application/json' },
  body: JSON.stringify({ document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1',
   rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true } } }),
 });
 assert.equal(policy.status, 200);
 const client = (await h.api('/integrations/clients', owner, {
  name: 'Recording search', redirects: ['https://client.example.test/callback'], actions: ['search', 'download'],
 })).client;
 const scoped = await scopedToken(client, scopedFolder, 'search download');
 const searchOnly = await scopedToken(client, scopedFolder, 'search');
 assert.equal((await scopedSearch(scoped, phrases.en)).items[0].matchedVersion, english.payload.current);
 assert.deepEqual((await scopedSearch(scoped, phrases.es)).items, [], 'the OAuth root excludes the Spanish recording');
 assert.deepEqual((await scopedSearch(searchOnly, phrases.en)).items, [], 'a search-only grant cannot disclose speech');
 const rendered = await page(phrases.es);
 assert.match(rendered, /Transcript · 0:0[1-3]–0:0[6-9] · Spanish · faster-whisper\//);
 assert.ok(rendered.includes(`/app/items/${spanish.id}#version-${spanish.payload.current}`));
 assert.match(rendered, /está frente a la biblioteca/i);

 const original = english.payload.current;
 await h.api(`/items/${english.id}/versions`, owner, { base64: Buffer.from('A replacement without the recorded words.').toString('base64') });
 assert.equal((await search(phrases.en)).count, 0);
 const retained = await check(english, 'en', 'videos', { versions: 'any', type: 'videos' });
 assert.match(retained.versionLabel, /Earlier version 1/);
 assert.equal(retained.matchedVersion, original);
 assert.match(await page(phrases.en, dana, { versions: 'any' }), /Earlier version 1[\s\S]*Transcript ·/);
 const versionLink = `/app/items/${english.id}#version-${original}`;
 assert.ok((await page(phrases.en, dana, { versions: 'any' })).includes(versionLink));
 assert.ok((await (await h.raw(`/app/items/${english.id}`, dana)).text()).includes(`id="version-${original}"`));
 assert.deepEqual((await scopedSearch(scoped, phrases.en)).items, []);
 const [scopedHit] = (await scopedSearch(scoped, phrases.en, { versions: 'any', type: 'videos' })).items;
 assert.equal(scopedHit?.matchedVersion, original);
 assert.equal(scopedHit.snippet, retained.snippet);
 assert.deepEqual(scopedHit.speech, retained.speech);

 await h.api(`/spaces/${team.id}/settings`, owner, { noDownload: true });
 assert.equal((await search(phrases.en, dana, { versions: 'any' })).count, 0);
 assert.deepEqual((await scopedSearch(scoped, phrases.en, { versions: 'any' })).items, []);
 assert.equal((await h.api(`/items/${english.id}/reading/${original}`, dana)).reading, null);
 assert.equal((await h.api(`/items/${spanish.id}`, dana)).reading, null);
 await h.api(`/spaces/${team.id}/settings`, owner, { noDownload: false });

 for (const [format, language, category] of [['mov', 'en', 'videos'], ['mp3', 'es', 'audio'], ['m4a', 'en', 'audio']]) {
  const folder = await h.api('/items', owner, { space: team.id, type: 'folder', name: `Set ${format}` });
  const recording = await upload(`Clip.${format}`, await encode(language, format), folder.id);
  await settled(recording);
  await check(recording, language, category, { location: folder.id, type: category });
 }

 await h.api(`/spaces/${team.id}/members`, owner, { members: managers });
 assert.deepEqual((await scopedSearch(scoped, phrases.en, { versions: 'any' })).items, []);
 for (const [language, item] of [['en', english], ['es', spanish]]) {
  const revoked = await search(phrases[language], dana, { versions: 'any' });
  assert.equal(revoked.count, 0);
  assert.deepEqual(revoked.results, []);
  assert.deepEqual(revoked.types, {});
  assert.ok(!revoked.options.locations.some(location => location.id === team.id));
  const html = await page(phrases[language], dana, { versions: 'any' });
  assert.ok(!html.includes(item.payload.name) && !html.includes('ft-snippet') && !html.includes('Transcript ·'));
  assert.equal((await h.raw(`/api/chest/items/${item.id}/reading/${item.payload.current}`, dana)).status, 403);
  assert.ok((await search(phrases[language], owner, { versions: 'any' })).results.some(hit => hit.id === item.id));
 }
 console.log('SEARCH-004 local English and Spanish transcripts, exact versions, scoped access, live revocation and erasure passed');
} finally {
 try { await h?.close(); }
 finally { lines.close(); runner.kill(); await exited; }
}
