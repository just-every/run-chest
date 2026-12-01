import { access, readdir, readFile } from 'node:fs/promises';
import { verificationPlan } from './verify-app.mjs';
import { literalPaths, shellWords, workflowScripts } from './edition-authoring/workflow-scripts.mjs';

const root = new URL('../', import.meta.url);
const workflowDirectory = new URL('.github/workflows/', root);
const fleetCap = 200;
const workflows = (await readdir(workflowDirectory)).filter(name => /\.ya?ml$/.test(name));
const workflowCommands = await Promise.all(workflows.map(async name => {
  const source = await readFile(new URL(name, workflowDirectory), 'utf8');
  return workflowScripts(source).scripts;
}));
const { push, nightly } = await verificationPlan();
const shardCommands = [...push, ...nightly].flatMap(shard => shard.commands);
const { scripts } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const tests = new Set();
const scannedScripts = new Set();

function countTests(command) {
  for (const path of literalPaths(command)) {
    if (/^tests\/.+\.(?:[cm]?js|tsx?)$/.test(path)) tests.add(path);
  }
  const words = shellWords(command).map(word => word.dynamic ? null : word.value);
  for (const [index, word] of words.entries()) {
    if (word !== 'pnpm') continue;
    const name = words[index + (words[index + 1] === 'run' ? 2 : 1)];
    if (!name?.startsWith('test:') || scannedScripts.has(name)) continue;
    if (!Object.hasOwn(scripts, name)) throw Error(`Unknown CI test script: ${name}`);
    scannedScripts.add(name);
    countTests(scripts[name]);
  }
}

for (const command of [...shardCommands, ...workflowCommands.flat()]) countTests(command);
await Promise.all([...tests].map(path => access(new URL(path, root))));
const { count, cap } = JSON.parse(await readFile(new URL('test-budget.json', root), 'utf8'));
console.log(`CI test entry points: ${tests.size} (recorded ${count}, cap ${cap})`);
if (cap !== fleetCap || tests.size > cap) throw Error(`CI test budget has a fixed cap of ${fleetCap}`);
if (tests.size !== count) {
  throw Error(`Update test-budget.json with the measured count of ${tests.size}`);
}
