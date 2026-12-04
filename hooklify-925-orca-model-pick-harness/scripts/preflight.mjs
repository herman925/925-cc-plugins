import { readFileSync } from 'node:fs';
import {
  isSameRouteModel, modelId, requireEvidence, selectModel, Unverifiable,
  validateLaunch, verifyCatalog, workerRequest,
} from './policy.mjs';

const message = error => error instanceof Unverifiable
  ? error.message
  : 'The local model evidence could not be verified.';

async function readSession(cwd, hook) {
  const { observeSession } = await import('./orca-evidence.mjs');
  return observeSession(cwd, hook);
}

async function readCatalog(session) {
  const { observeCatalog } = await import('./orca-evidence.mjs');
  return observeCatalog(session);
}

async function runHook() {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    requireEvidence(
      input.hook_event_name === 'PreToolUse' && ['Bash', 'PowerShell'].includes(input.tool_name) &&
        typeof input.tool_input?.command === 'string',
      'The shell hook did not receive verifiable input.',
    );
    const request = workerRequest(input.tool_input.command);
    await validateLaunch(request, () => readSession(input.cwd, input), readCatalog);
    console.log('{}');
  } catch (error) {
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: message(error),
      },
    }));
  }
}

async function runCoordinator(mode, args) {
  try {
    const demand = args[0];
    const providers = args[1] === '--provider' && args.length === 3 ? args[2] : undefined;
    requireEvidence(
      (mode === 'doctor' && args.length === 0) ||
        (mode === 'discover' && modelId(demand) &&
          (args.length === 1 || (modelId(providers) && !providers.includes('--')))),
      'Usage is doctor or discover <exact-id-or-model> [--provider <configured-provider-prefix>].',
    );
    const session = await readSession(process.cwd());
    if (mode === 'discover' && providers === undefined && isSameRouteModel(session, demand)) {
      console.log(JSON.stringify({ id: demand, evidence: 'same-session-model-and-route' }));
      return;
    }
    const ids = verifyCatalog(await readCatalog(session));
    if (mode === 'doctor') console.log(JSON.stringify({ verified: true, selectableIds: ids.length }));
    else console.log(JSON.stringify({ id: selectModel(ids, demand, providers), evidence: 'scoped-model-catalog' }));
  } catch (error) {
    console.error(message(error));
    process.exitCode = 2;
  }
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'hook' && args.length === 0) await runHook();
else await runCoordinator(mode, args);
