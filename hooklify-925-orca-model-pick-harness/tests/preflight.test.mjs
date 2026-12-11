import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  catalogMaxAgeMs, checkOrcaSnapshot, selectModel, validateLaunch, verifyCatalog, workerRequest,
} from '../scripts/policy.mjs';

const id = 'ccs-claude-qcode-cc--deepseek-v4.1-flash[1m]';
const stripped = 'ccs-claude-qcode-cc--deepseek-v4.1-flash';
const provider = 'ccs-claude-qcode-cc';
const same = 'fixture-provider--current model';
const route = 'local/workspace/claude/system/account/chat';
const now = 2_000_000;
const command = model => 'orca orchestration worker-start --environment local --worktree current ' +
  `--agent claude --task task_example --model '${model}' --json`;
const session = (overrides = {}) => async () => ({ route, sourceRoute: route, effectiveModel: same, ...overrides });
const evidence = () => ({
  route, now,
  snapshot: { route, ids: [same, id], at: now - 1000, complete: true, matches: 1 },
  picker: { route, ids: [id, same], configuredIds: [id], complete: true },
});
const noRead = async () => assert.fail('Evidence should have been skipped');

test('unrelated commands and no override skip all evidence', async () => {
  for (const value of [
    'git status',
    "echo 'orca orchestration worker-start --model example'",
    'orca orchestration worker-start --agent codex --task task_example',
  ]) {
    await validateLaunch(workerRequest(value), noRead, noRead);
  }
});

test('same exact model and proven same route skip the catalog', async () => {
  await validateLaunch(workerRequest(command(same)), session(), noRead);
});

test('same ID on another or unproven route requires a catalog', async () => {
  for (const sourceRoute of [null, 'local/workspace/claude/other/account/chat']) {
    let reads = 0;
    await validateLaunch(workerRequest(command(same)), session({ sourceRoute }), async () => {
      reads++;
      return evidence();
    });
    assert.equal(reads, 1);
  }
});

test('coordinator selects first and the hook independently validates the literal submitted ID', async () => {
  const selected = selectModel(verifyCatalog(evidence()), 'deepseek-v4.1-flash[1m]', provider);
  assert.equal(selected, id);
  const request = workerRequest(command(selected));
  assert.equal(request.model, id);
  const result = await validateLaunch(request, session(), async () => evidence());
  assert.equal(result, undefined);
  await assert.rejects(validateLaunch(workerRequest(command(stripped)), session(), async () => evidence()), {
    message: 'The requested ID is absent from the verified catalog.',
  });
  await assert.rejects(validateLaunch(request, session(), async () => ({
    ...evidence(), snapshot: null,
  })), /not bound/);
});

test('discovery requires an exact provider/model match', () => {
  const ids = verifyCatalog(evidence());
  assert.throws(() => selectModel(ids, 'deepseek-v4.1-flash[1m]', 'fixture-other'), /no unique exact match/);
  assert.throws(() => selectModel(ids, stripped), /no unique exact match/);
  assert.throws(() => selectModel([id, id], id), /no unique exact match/);
});

test('a verified Orca relist can refresh its timestamp without rewriting the stored facts', () => {
  const models = [{ id }, { id: same }];
  const native = {
    origin: 'probe', fetchedAt: now, listingNamesConfiguredModel: true, modelsDifferByWorkspace: true, models,
  };
  const listing = { origin: 'probe', at: now - catalogMaxAgeMs - 1, complete: true, models };
  const input = { route, native, listing, matches: 1, now };
  assert.equal(checkOrcaSnapshot(input).at, now);
  assert.throws(() => checkOrcaSnapshot({ ...input, native: { ...native, fetchedAt: listing.at } }), /stale/);
  assert.throws(() => checkOrcaSnapshot({
    ...input, native: { ...native, listingNamesConfiguredModel: false },
  }), /incomplete/);
  assert.throws(() => checkOrcaSnapshot({
    ...input, listing: { ...listing, models: [{ id: stripped }, { id: same }] },
  }), /disagrees/);
  assert.throws(() => checkOrcaSnapshot({ ...input, matches: 2 }), /ambiguous/);
});

for (const [name, mutate] of Object.entries({
  absent: sample => { sample.snapshot = null; },
  stale: sample => { sample.snapshot.at = now - catalogMaxAgeMs - 1; },
  future: sample => { sample.snapshot.at = now + 1; },
  incomplete: sample => { sample.snapshot.complete = false; },
  ambiguous: sample => { sample.snapshot.matches = 2; },
  duplicate: sample => { sample.snapshot.ids.push(id); },
  'agent mismatch': sample => { sample.snapshot.route = route.replace('/claude/', '/codex/'); },
  'profile mismatch': sample => { sample.snapshot.route = route.replace('/system/', '/managed/'); },
  'account mismatch': sample => { sample.picker.route = route.replace('/account/', '/other/'); },
  'host mismatch': sample => { sample.picker.route = route.replace('local/', 'ssh:fixture/'); },
  'configured ID mismatch': sample => { sample.picker.configuredIds = [stripped]; },
  'picker IDs mismatch': sample => { sample.picker.ids = [same]; },
  'picker incomplete': sample => { sample.picker.complete = false; },
})) {
  test(`denies ${name} evidence`, async () => {
    const sample = evidence();
    mutate(sample);
    await assert.rejects(validateLaunch(workerRequest(command(id)), session(), async () => sample));
  });
}

test('ambiguous shell syntax and unverified launch routes are denied', () => {
  const literal = command(id);
  for (const value of [
    literal.replace('--environment local', '--on fixture'),
    literal.replace('--worktree current', '--worktree new-child'),
    literal.replace('--agent claude', '--agent codex'),
    literal.replace('--task task_example', '--from fixture --task task_example'),
    literal.replace('--task task_example', '--pairing-code fixture --task task_example'),
    literal.replace('--task task_example', '--retry-of fixture --task task_example'),
    literal.replace(`'${id}'`, id),
    literal.replace(`'${id}'`, '$MODEL'),
    literal + ' --model alternate',
    literal + '; echo should-not-run',
    'echo should-not-run; ' + literal,
    'env ' + literal,
  ]) assert.throws(() => workerRequest(value));
});

test('the Claude hook handler emits only native allow/deny protocol', () => {
  const script = fileURLToPath(new URL('../scripts/preflight.mjs', import.meta.url));
  for (const tool of ['Bash', 'PowerShell']) {
    const run = command => spawnSync(process.execPath, [script, 'hook'], {
      encoding: 'utf8', env: {}, input: JSON.stringify({
        hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command },
      }),
    });
    const bypass = run('orca orchestration worker-start --agent claude --task task_example');
    assert.equal(bypass.status, 0);
    assert.deepEqual(JSON.parse(bypass.stdout), {});
    const denied = run(command(id));
    assert.equal(denied.status, 0);
    const result = JSON.parse(denied.stdout);
    assert.deepEqual(Object.keys(result), ['hookSpecificOutput']);
    assert.deepEqual(Object.keys(result.hookSpecificOutput), [
      'hookEventName', 'permissionDecision', 'permissionDecisionReason',
    ]);
    assert.equal(result.hookSpecificOutput.permissionDecision, 'deny');
    assert.doesNotMatch(JSON.stringify(result), /(?:deepseek|updatedInput)/);
  }
});
