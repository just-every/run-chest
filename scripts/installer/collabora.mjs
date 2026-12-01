import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { freePort } from '@runeditrun/rer/adapter-settings';
import { writePrivateFile } from '@runeditrun/rer/private-files';
import { join } from 'node:path';

// The separate CODE service can reach the loopback WOPI host via Docker host
// networking. Keep its listener and its allowed Chest origin local and exact.
export async function prepareLocalCollabora(context) {
 const { root, input, vars, origin, store, signal } = context;
 if (input.CHEST_LOCAL_EDITOR !== 'collabora' && !vars.CHEST_LOCAL_COLLABORA_URL) return;
 const app = new URL(origin);
 if (app.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(app.hostname) || !app.port)
  throw new Error('Local Collabora needs a direct IPv4 loopback address. Run setup with --host 127.0.0.1 --port PORT.');

 const container = 'chest-editor-' + createHash('sha256').update(root).digest('hex').slice(0, 16);
 const port = vars.CHEST_LOCAL_COLLABORA_URL ? new URL(vars.CHEST_LOCAL_COLLABORA_URL).port : String(await freePort());
 const editor = 'http://127.0.0.1:' + port;
 const label = 'Starting the bundled Collabora editor (requires Docker Compose with host networking)';
 await store.step(label);
 // Save the port before starting Docker so a retry can reconcile the same service.
 // Settings are already safely created and this hook runs under the setup lock.
 if (vars.CHEST_LOCAL_COLLABORA_URL !== editor || vars.CHEST_LOCAL_COLLABORA_ORIGIN !== origin) {
  const file = join(root, '.dev.vars');
  const previous = (await readFile(file, 'utf8')).replace(/^CHEST_LOCAL_COLLABORA_(URL|ORIGIN)=.*\r?\n?/gm, '');
  await writePrivateFile(file, previous.replace(/\n*$/, '\n') + `CHEST_LOCAL_COLLABORA_URL=${editor}\nCHEST_LOCAL_COLLABORA_ORIGIN=${origin}\n`);
 }
 await context.run(label, 'docker', [
  'compose', '--project-name', container, '-f', 'services/collabora/compose.yaml',
  '-f', 'services/collabora/local.yaml', 'up', '--detach', 'collabora',
 ], { env: { ...process.env, CHEST_EDITOR_CONTAINER: container, CHEST_EDITOR_PORT: port, CHEST_ORIGIN: origin } });
 for (let attempt = 0; attempt < 40; attempt++) {
  try {
   const response = await fetch(editor + '/hosting/discovery', { redirect: 'manual', signal: AbortSignal.timeout(1500) });
   const discovery = await response.text();
   if (response.ok && discovery.includes('<wopi-discovery>') && discovery.includes(editor + '/browser/')) {
    await store.step(`Collabora is ready. Confirm CODE in Chest after signing in. To stop it, run docker stop ${container}.`);
    return;
   }
  } catch { /* The editor can take a moment to listen after Compose returns. */ }
  await setTimeout(500, undefined, { signal });
 }
 throw new Error('The bundled Collabora editor did not become ready. Check Docker host networking and run setup again.');
}
