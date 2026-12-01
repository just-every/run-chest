import { access, readdir, readFile } from 'node:fs/promises';
import { verificationPlan } from './verify-app.mjs';
import { literalPaths, workflowScripts } from './edition-authoring/workflow-scripts.mjs';

const root = new URL('../', import.meta.url);
const workflowDirectory = new URL('.github/workflows/', root);
const workflows = (await readdir(workflowDirectory)).filter(name => /\.ya?ml$/.test(name));
const workflowCommands = await Promise.all(workflows.map(async name => {
  const source = await readFile(new URL(name, workflowDirectory), 'utf8');
  return workflowScripts(source).scripts;
}));
const { push, nightly } = await verificationPlan();
const shardCommands = [...push, ...nightly].flatMap(shard => shard.commands);
const commands = [...shardCommands, ...workflowCommands.flat()];
const tests = commands.flatMap(command => literalPaths(command)
  .filter(path => /^tests\/.+\.(?:[cm]?js|tsx?)$/.test(path)));
await Promise.all(tests.map(path => access(new URL(path, root))));

const { count, cap } = JSON.parse(await readFile(new URL('test-budget.json', root), 'utf8'));
console.log(`CI test entry points: ${tests.length} (recorded ${count}, cap ${cap})`);
if (!Number.isSafeInteger(cap) || cap < 1 || tests.length > cap) {
  throw Error('CI test budget exceeded or invalid');
}
if (tests.length !== count) {
  throw Error(`Update test-budget.json with the measured count of ${tests.length}`);
}
