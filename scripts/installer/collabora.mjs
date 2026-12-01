import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { freePort } from '@runeditrun/rer/adapter-settings';
import { readPrivateFile, writePrivateFile } from '@runeditrun/rer/private-files';
import { join } from 'node:path';

// The separate CODE service can reach the loopback WOPI host via Docker host
// networking. Keep its listener and its allowed Chest origin local and exact.
export async function prepareLocalCollabora(context) {
 const { root, input, vars, origin, store, signal } = context;
 if (vars.COLLABORA_URL || input.CHEST_LOCAL_EDITOR !== 'collabora' && !vars.CHEST_LOCAL_COLLABORA_URL) return;
 const app = new URL(origin);
 if (app.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(app.hostname) || !app.port) {
  await store.step('Local Collabora needs a direct loopback address. Run setup with --host 127.0.0.1 --port PORT');
  throw new Error('Local Collabora needs a direct loopback address.');
 }

 const container = 'chest-editor-' + createHash('sha256').update(root).digest('hex').slice(0, 16);
 const port = vars.CHEST_LOCAL_COLLABORA_URL ? new URL(vars.CHEST_LOCAL_COLLABORA_URL).port : String(await freePort());
 const editor = 'http://127.0.0.1:' + port;
 const label = 'Starting the bundled Collabora editor (requires Docker Compose with host networking)';
 await store.step(label);
 await context.run(label, 'docker', [
  'compose', '--project-name', container, '-f', 'services/collabora/compose.yaml',
  '-f', 'services/collabora/local.yaml', 'up', '--detach', 'collabora',
 ], { env: { ...process.env, CHEST_EDITOR_CONTAINER: container, CHEST_EDITOR_PORT: port, CHEST_ORIGIN: origin } });
 let ready = false;
 for (let attempt = 0; attempt < 40 && !ready; attempt++) {
  try {
   const response = await fetch(editor + '/hosting/discovery', { redirect: 'manual', signal: AbortSignal.timeout(1500) });
   const discovery = await response.text();
   ready = response.ok && discovery.includes('<wopi-discovery>') && discovery.includes(editor + '/browser/');
  } catch { /* The editor can take a moment to listen after Compose returns. */ }
  if (!ready) await setTimeout(500, undefined, { signal });
 }
 if (!ready) {
  await store.step('The bundled Collabora editor did not become ready. Check Docker host networking and run setup again');
  throw new Error('The bundled Collabora editor did not become ready.');
 }
 // Publish the local binding only after the service is ready. Compose
 // reconciles the same checkout-specific service on every setup retry.
 if (vars.CHEST_LOCAL_COLLABORA_URL !== editor || vars.CHEST_LOCAL_COLLABORA_ORIGIN !== origin) {
  const file = join(root, '.dev.vars');
  const previous = (await readPrivateFile(file)).replace(/^CHEST_LOCAL_COLLABORA_(URL|ORIGIN)=.*\r?\n?/gm, '');
  await writePrivateFile(file, previous.replace(/\n*$/, '\n') + `CHEST_LOCAL_COLLABORA_URL=${editor}\nCHEST_LOCAL_COLLABORA_ORIGIN=${origin}\n`);
  Object.assign(vars, { CHEST_LOCAL_COLLABORA_URL: editor, CHEST_LOCAL_COLLABORA_ORIGIN: origin });
 }
 await store.step(`Collabora is ready. Confirm CODE in Chest after signing in. To stop it, run docker stop ${container}.`);
}
