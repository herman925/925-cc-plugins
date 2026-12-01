// The coordinator selects from the catalog. The hook only checks an already selected ID.
export const catalogMaxAgeMs = 15 * 60_000;
const idPattern = /^[A-Za-z0-9](?:[A-Za-z0-9 ._:@/+\[\]-]{0,254}[A-Za-z0-9._:@/+\[\]-])?$/;
export const modelId = value => typeof value === 'string' && idPattern.test(value) && value !== 'default';

export class Unverifiable extends Error {}
export function requireEvidence(condition, message) {
  if (!condition) throw new Unverifiable(message);
}

const switches = new Set(['keep-open', 'json', 'full', 'help']);
const parameters = new Set([
  'environment', 'worktree', 'agent', 'model', 'effort', 'task', 'spec', 'spec-file',
  'task-title', 'deps', 'parent', 'item', 'run', 'timeout-ms', 'on', 'terminal',
  'from', 'for', 'retry-of', 'retry-request', 'name', 'repo', 'base-branch',
  'display-name', 'comment', 'setup', 'pairing-code',
]);
const localParameters = new Set([
  'environment', 'worktree', 'agent', 'model', 'effort', 'task', 'spec', 'spec-file',
  'task-title', 'deps', 'parent', 'item', 'run', 'timeout-ms',
]);
const workerStart = /(?:^|[;&|\r\n])\s*(?:(?:env|command|exec)\s+)?(?:"[^"\r\n]*orca(?:\.exe)?"|'[^'\r\n]*orca(?:\.exe)?'|(?:[^\s"';&|]*[\\/])?orca(?:\.exe)?)\s+['"]?orchestration['"]?\s+['"]?worker-start['"]?(?=\s|$|[;&|])/i;

// Accept single literal invocations in either Bash or PowerShell. Require
// shell punctuation such as brackets in a model ID to be quoted.
export function workerRequest(command) {
  if (!workerStart.test(command)) return null;
  const tokens = [];
  let rest = command.replace(/^[ \t]+|[ \t]+$/g, '');
  while (rest) {
    const token = /^(?:'([^'"\r\n]*)'|"([^"$`!\\\r\n]*)"|([A-Za-z0-9_./:@+,-]+))(?:[ \t]+|$)/.exec(rest);
    requireEvidence(token, 'Use one literal Orca worker-start command with separate flag values.');
    tokens.push({ value: token[1] ?? token[2] ?? token[3], quoted: token[3] === undefined });
    rest = rest.slice(token[0].length);
  }
  requireEvidence(
    tokens.length >= 3 &&
      /^(orca|orca\.exe)$/.test(tokens[0].value) &&
      tokens[1].value === 'orchestration' && tokens[2].value === 'worker-start',
    'Use the scoped Orca CLI directly for worker-start.',
  );
  const flags = new Map();
  for (let index = 3; index < tokens.length; index++) {
    const key = /^--([a-z-]+)$/.exec(tokens[index].value)?.[1];
    requireEvidence(key && !flags.has(key), 'Worker-start flags must be unique and explicit.');
    if (switches.has(key)) {
      flags.set(key, true);
      continue;
    }
    requireEvidence(parameters.has(key), 'Unrecognized worker-start flag.');
    const value = tokens[++index];
    requireEvidence(
      value && (value.quoted || !value.value.startsWith('--')),
      'Worker-start flag is missing its literal value.',
    );
    flags.set(key, value.value);
  }
  if (!flags.has('model')) return { model: undefined };
  const model = flags.get('model');
  requireEvidence(modelId(model), 'The explicit model must be a literal selectable ID.');
  requireEvidence(
    flags.get('environment') === 'local' && flags.get('worktree') === 'current' &&
      flags.get('agent') === 'claude' &&
      [...flags.keys()].every(key => localParameters.has(key) || ['keep-open', 'json', 'full'].includes(key)),
    'The destination route for this explicit override is unverifiable.',
  );
  return { model };
}

export function uniqueIds(ids) {
  requireEvidence(Array.isArray(ids) && ids.length > 0 && ids.every(modelId), 'Catalog IDs are incomplete.');
  const canonical = [...new Set(ids)].sort();
  requireEvidence(canonical.length === ids.length, 'Catalog IDs are ambiguous.');
  return canonical;
}

const sameIds = (left, right) => left.length === right.length && left.every((id, index) => id === right[index]);

export function checkOrcaSnapshot({ route, native, listing, matches, now = Date.now() }) {
  // On the pinned Orca build, coherent Claude views only publish a named
  // default for an exact, verified listing. The saved row corroborates the
  // facts. Orca can refresh the live clock without rewriting identical facts.
  requireEvidence(
    native?.origin === 'probe' && !native.unavailable && !native.listingInProgress &&
      native.listingNamesConfiguredModel === true && native.modelsDifferByWorkspace === true &&
      Number.isSafeInteger(native.fetchedAt) && native.fetchedAt <= now && now - native.fetchedAt <= catalogMaxAgeMs,
    'The scoped Orca catalog is absent, incomplete, unavailable, or stale.',
  );
  const ids = uniqueIds(native.models?.map(row => row.id));
  requireEvidence(
    matches === 1 && listing?.complete === true && listing.origin === native.origin &&
      Number.isSafeInteger(listing.at) && listing.at > 0 && listing.at <= native.fetchedAt &&
      sameIds(ids, uniqueIds(listing.models?.map(row => row.id))),
    'The Orca snapshot is incomplete, ambiguous, or disagrees with the live view.',
  );
  return { route, ids, at: native.fetchedAt, matches, complete: true };
}

export function verifyCatalog({ route, snapshot, picker, now = Date.now() }) {
  requireEvidence(
    route && snapshot?.route === route && picker?.route === route,
    'Catalog evidence is not bound to the selected destination.',
  );
  requireEvidence(
    snapshot.complete === true && snapshot.matches === 1 && picker.complete === true &&
      Number.isSafeInteger(snapshot.at) && snapshot.at <= now && now - snapshot.at <= catalogMaxAgeMs,
    'A recent, complete, uniquely matching Orca catalog is required.',
  );
  const nativeIds = uniqueIds(snapshot.ids);
  const pickerIds = uniqueIds(picker.ids);
  requireEvidence(
    sameIds(nativeIds, pickerIds) && uniqueIds(picker.configuredIds).every(id => nativeIds.includes(id)),
    'The system profile picker and Orca catalog disagree.',
  );
  return nativeIds;
}

export async function validateLaunch(request, readSession, readCatalog) {
  if (!request?.model) return;
  const session = await readSession();
  if (isSameRouteModel(session, request.model)) return;
  const ids = verifyCatalog(await readCatalog(session));
  requireEvidence(ids.includes(request.model), 'The requested ID is absent from the verified catalog.');
}

export function isSameRouteModel(session, id) {
  return Boolean(session.route && session.route === session.sourceRoute && session.effectiveModel === id);
}

export function selectModel(ids, requestedModel, provider) {
  const matches = ids.filter(id => {
    if (provider === undefined) return id === requestedModel;
    const separator = id.indexOf('--');
    return separator > 0 && id.slice(0, separator) === provider && id.slice(separator + 2) === requestedModel;
  });
  requireEvidence(matches.length === 1, 'Discovery found no unique exact match for the requested provider and model.');
  return matches[0];
}
