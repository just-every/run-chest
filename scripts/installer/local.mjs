import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { deploy } from './deploy.mjs';
import { prepareLocalCollabora } from './collabora.mjs';
import { chestPortability } from '../portability/index.mjs';
import * as model from './ui/seed.mjs';

export { selectLocalState };
export async function brandingDefaults(root) {
 const branding = JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8'));
 return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor, APP_PURPOSE: branding.purpose ?? '' };
}
const lifecycle = operatorInstaller({
 database: 'foundation', features: model.features,
 async prepare({ root, input, store }) {
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined && input.APP_PURPOSE === undefined) return;
  const path = join(root, 'src/branding.json');
  const previous = await readFile(path, 'utf8');
  const branding = JSON.parse(previous);
  branding.name = input.APP_NAME ?? branding.name;
  branding.primaryColor = input.PRIMARY_COLOR ?? branding.primaryColor;
  if (input.APP_PURPOSE !== undefined) {
   const purpose = input.APP_PURPOSE.trim();
   if (purpose) branding.purpose = purpose;
   else delete branding.purpose;
  }
  const next = JSON.stringify(branding, null, 2) + '\n';
  if (next === previous) return;
  await store.step('Saving application branding');
  await writeFile(path, next);
 },
});
const saveSettings = lifecycle.hooks.secrets.afterWrite;
lifecycle.hooks.secrets.afterWrite = async context => {
 await saveSettings(context);
 await prepareLocalCollabora(context);
};
export const adapter = lifecycle;
export const { install } = lifecycle;
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: ['pnpm', ['run', 'verify:app']], deploy: deploy(lifecycle),
 portability: chestPortability(),
 mailOffSignIn: 'rer signin',
 publicPages: ['/', '/signin'],
 site: { entry: 'src/site/pages.tsx', output: 'dist/site', declaration: 'deploy-site.json', config: 'vite.site.config.ts' },
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'] },
 // Copied from the locked pdf.js package by scripts/build-review-viewer.mjs on every app build.
 generatedOutputs: ['public/chest-pdfjs.mjs', 'public/chest-pdfjs.LICENSE.txt'],
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY', 'CHEST_LOCAL_COLLABORA_URL', 'CHEST_LOCAL_COLLABORA_ORIGIN'],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, defaults: brandingDefaults },
});
