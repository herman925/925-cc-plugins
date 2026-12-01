import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync, fstatSync, openSync, readSync, closeSync } from 'node:fs';
import { createConnection } from 'node:net';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';
import { checkOrcaSnapshot, modelId, requireEvidence, uniqueIds, Unverifiable } from './policy.mjs';

const supportedBuild = '1.4.284';
const maxBytes = 4 * 1024 * 1024;
const catalogCapability = 'agent-session.model-catalog.saved-only.v1';
const settingsSources = 'user,project,local';
const controlArgs = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
const isolatedSettings = '{"disableAllHooks":true}';
const sessionPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const providerEnvironment = /^(?:ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN$)/i;
const normalizeSession = id => id?.replace(/^orca_session_id:/, '');
const absolute = value => typeof value === 'string' && isAbsolute(value);
const sameFile = (left, right) => absolute(left) && absolute(right) && realpathSync.native(left) === realpathSync.native(right);
const publicFailure = text => new Unverifiable(text);
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function run(executable, args, { cwd, env = process.env, input = '', timeout = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let bytes = 0;
    const stop = () => {
      child.kill();
      reject(publicFailure('A local evidence read failed or timed out.'));
    };
    const timer = setTimeout(stop, timeout);
    child.stdin.on('error', stop);
    child.on('error', stop);
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) stop();
      else chunks.push(chunk);
    });
    child.on('close', status => {
      clearTimeout(timer);
      if (status === 0) resolve(Buffer.concat(chunks).toString('utf8'));
      else reject(publicFailure('The local evidence command did not complete.'));
    });
    child.stdin.end(input);
  });
}

function findApplication(name, cwd) {
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';');
  for (const entry of ['', ...(process.env.PATH ?? '').split(delimiter)]) {
    const directory = resolve(cwd, entry.replace(/^"(.*)"$/, '$1'));
    for (const extension of extensions.map(extension => extension.trim())) {
      const candidate = join(directory, name + extension);
      if (!statSync(candidate, { throwIfNoEntry: false })?.isFile()) continue;
      requireEvidence(extension.toLowerCase() === '.exe', 'The local executable uses an unverified launcher.');
      return realpathSync.native(candidate);
    }
  }
  throw publicFailure('The local executable could not be resolved.');
}

function readDatabase(root, name, read) {
  const file = join(root, name);
  requireEvidence(sameFile(dirname(realpathSync(file)), root), 'The Orca evidence file is outside its profile.');
  const db = new DatabaseSync(file, { readOnly: true, timeout: 250 });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function connectOrca(root) {
  const file = join(root, 'orca-runtime.json');
  requireEvidence(sameFile(dirname(realpathSync(file)), root) && statSync(file).size <= 65536, 'Orca runtime metadata is unverifiable.');
  const metadata = JSON.parse(readFileSync(file, 'utf8'));
  const pipes = (metadata.transports ?? [metadata.transport]).filter(
    entry => entry?.kind === 'named-pipe' && typeof entry.endpoint === 'string' && entry.endpoint.startsWith('\\\\.\\pipe\\'),
  );
  requireEvidence(pipes.length === 1 && metadata.authToken && metadata.runtimeId, 'The local Orca runtime is unavailable.');
  const { authToken, runtimeId } = metadata;
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const socket = createConnection(pipes[0].endpoint);
    const id = randomUUID();
    let buffer = '';
    const finish = (error, result) => {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(result);
    };
    const fail = () => finish(publicFailure('The local Orca runtime did not return verified evidence.'));
    const timer = setTimeout(fail, 4000);
    socket.setEncoding('utf8');
    socket.on('error', fail);
    socket.on('end', fail);
    socket.on('connect', () => socket.write(JSON.stringify({ id, authToken, method, params }) + '\n'));
    socket.on('data', chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > maxBytes) return fail();
      for (let newline; (newline = buffer.indexOf('\n')) !== -1;) {
        let response;
        try {
          response = JSON.parse(buffer.slice(0, newline));
        } catch {
          return fail();
        }
        buffer = buffer.slice(newline + 1);
        if (response?._keepalive === true) continue;
        if (response?.id !== id || response?._meta?.runtimeId !== runtimeId || response.ok !== true) return fail();
        return finish(null, response.result);
      }
    });
  });
  return { runtimeId, call };
}

function selectSystemProfile(result) {
  const selected = result?.activeAccountIdsByRuntime?.host;
  requireEvidence(
    selected !== undefined && selected === result.activeAccountId && absolute(result.systemDefaultHome) &&
      typeof result.systemDefaultEmail === 'string' && !!result.systemDefaultEmail,
    'The selected local Claude account or system profile is unverifiable.',
  );
  if (selected !== null) {
    const matches = result.accounts?.filter(entry => entry.id === selected);
    const account = matches?.[0];
    requireEvidence(
      matches?.length === 1 && account.managedAuthRuntime === 'host' && account.wslDistro === null &&
        account.runsOnSystemDefault === true && !account.needsSignIn &&
        account.email === result.systemDefaultEmail &&
        (account.organizationUuid ?? null) === (result.systemDefaultOrganizationUuid ?? null),
      'The selected account does not prove a system-profile launch.',
    );
  }
  return result.systemDefaultHome;
}

// Orca 1.4.284 scopes the saved Claude row by account home and resolved
// probe invocation. The native current-worktree read must bind to this key.
function expectedSnapshotKey(root, home, claude) {
  const account = fingerprint(['claude', 'CLAUDE_CONFIG_DIR', home, '']);
  const cwd = realpathSync(join(root, 'rate-limit-pty-cwd'));
  const args = [
    ...controlArgs, '--strict-mcp-config', '--settings', isolatedSettings, '--setting-sources', settingsSources,
  ];
  const invocation = { command: claude, prefixArgs: [], args, cwd, overlay: [] };
  return 'claude\0' + fingerprint([account, cwd, invocation]);
}

function nativeRecord(root, sessionId) {
  return readDatabase(root, 'agent-session-domain.db', db => {
    const row = db.prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?').get(sessionId);
    return row ? JSON.parse(row.record_json) : null;
  });
}

function readTranscriptModel(path, nativeId, toolUseId, since) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const tail = Buffer.alloc(length);
    const bytes = readSync(fd, tail, 0, length, size - length);
    if (bytes !== length) return null;
    const lines = tail.toString('utf8').split(/\r?\n/);
    if (size > length) lines.shift();
    for (const line of lines.reverse()) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row.type !== 'assistant' || row.sessionId !== nativeId || row.isSidechain === true) continue;
      const message = row.message;
      if (toolUseId && !message?.content?.some(item => item?.type === 'tool_use' && item.id === toolUseId)) continue;
      if (since !== undefined && !(Date.parse(row.timestamp) >= since)) return null;
      return modelId(message?.model) ? message.model : null;
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

function findTranscript(home, nativeId) {
  const projects = join(home, 'projects');
  const directories = readdirSync(projects, { withFileTypes: true });
  if (directories.length > 4096) return null;
  const paths = directories.filter(entry => entry.isDirectory())
    .map(entry => join(projects, entry.name, nativeId + '.jsonl'))
    .filter(path => statSync(path, { throwIfNoEntry: false })?.isFile());
  return paths.length === 1 ? paths[0] : null;
}

function source(root, sessionId, hook) {
  const record = nativeRecord(root, sessionId);
  requireEvidence(
    record?.sessionId === sessionId && record.lease?.claimStatus === 'live' &&
      record.location?.executionHostId === 'local' && record.location.wslDistro === null,
    'The initiating Orca session is not a verified local native session.',
  );
  const account = record.launchedAccount;
  const handle = record.providerHandleChain?.at(-1)?.handle;
  const nativeId = handle?.sessionId ?? handle?.nativeId;
  if (record.provider !== 'claude' || handle?.provider !== 'claude' || !sessionPattern.test(nativeId) ||
      !absolute(account?.accountHome?.path) || account.fence !== record.lease.runtimeFence) {
    return { record, effectiveModel: null };
  }
  let effectiveModel = null;
  try {
    // The hook can prove which assistant message issued the exact start.
    if (hook?.session_id === nativeId && typeof hook.tool_use_id === 'string' && absolute(hook.transcript_path)) {
      effectiveModel = readTranscriptModel(hook.transcript_path, nativeId, hook.tool_use_id);
    }
    // The coordinator can observe a model in the initiating session's open turn.
    if (!hook && record.lastTurn?.state === 'open' && Number.isSafeInteger(record.lastTurn.at)) {
      const path = findTranscript(account.accountHome.path, nativeId);
      if (path) effectiveModel = readTranscriptModel(path, nativeId, undefined, record.lastTurn.at);
    }
  } catch {
    // A missing transcript falls through to full validation.
  }
  return { record, effectiveModel, sourceHome: account.accountHome.path };
}

export async function observeSession(cwd, hook) {
  const root = process.env.ORCA_USER_DATA_PATH;
  const sessionId = normalizeSession(process.env.ORCA_AGENT_SESSION_ID);
  requireEvidence(
    process.platform === 'win32' && process.env.ORCA_STRUCTURED_SESSION === '1' &&
      absolute(root) && sessionPattern.test(sessionId) && absolute(cwd),
    'This host or initiating Orca session is outside the verified local route.',
  );
  const orca = findApplication('orca', cwd);
  requireEvidence(!process.env.ORCA_CLI_COMMAND || sameFile(orca, process.env.ORCA_CLI_COMMAND), 'The local Orca executables disagree.');
  const { runtimeId, call } = connectOrca(root);
  const { record, effectiveModel, sourceHome } = source(root, sessionId, hook);
  const observeDestination = async () => {
    const cli = async args => {
      const response = JSON.parse(await run(orca, [...args, '--json'], { cwd }));
      requireEvidence(response.ok === true && response._meta?.runtimeId === runtimeId, 'The Orca CLI selected another runtime.');
      return response.result;
    };
    const [status, account, workspace, config] = await Promise.all([
      call('status.get'),
      cli(['account', 'list', '--agent', 'claude']),
      cli(['worktree', 'current', '--environment', 'local']),
      call('settings.get'),
    ]);
    const settings = config?.settings;
    const worktree = workspace?.worktree;
    requireEvidence(
      status?.runtimeId === runtimeId && status?.appVersion === supportedBuild &&
        status?.capabilities?.includes(catalogCapability) &&
        worktree?.hostId === 'local' && worktree.id === record.location.workspaceId &&
        sameFile(worktree.path, cwd) && settings?.agentDefaultSurface === 'chat' &&
        settings.nativeChatProviders?.claude !== false && !settings.disabledTuiAgents?.includes('claude') &&
        !settings.agentCmdOverrides?.claude && !settings.agentDefaultEnv?.claude,
      'The current Orca host, worktree, or Claude launch configuration is unverifiable.',
    );
    const defaultArgs = settings.agentDefaultArgs?.claude?.trim() ?? '';
    requireEvidence(
      defaultArgs === '' || defaultArgs === '--dangerously-skip-permissions',
      'Custom Claude launch arguments can change the destination picker.',
    );
    const home = selectSystemProfile(account);
    const claude = findApplication('claude', cwd);
    // A different auth or CLI environment cannot borrow the system listing.
    requireEvidence(!Object.keys(process.env).some(key => providerEnvironment.test(key)),
      'The current shell has an unverified Claude provider environment.');
    return { home, claude, worktree: 'id:' + worktree.id, route: JSON.stringify([
      runtimeId, 'local', worktree.id, 'chat', 'claude', account.activeAccountId, home, claude, defaultArgs,
    ]) };
  };
  const destination = await observeDestination();
  return {
    ...destination, root, cwd, call, observeDestination, effectiveModel,
    sourceRoute: effectiveModel && sameFile(sourceHome, destination.home) ? destination.route : null,
  };
}

function readSnapshot(session, native) {
  const { route, root, home, claude } = session;
  const key = expectedSnapshotKey(root, home, claude);
  const rows = readDatabase(root, 'agent-model-catalog.db', db => {
    requireEvidence(
      db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value === '3',
      'The stored Orca catalog schema is unverified.',
    );
    return db.prepare('SELECT value FROM rows WHERE key = ? LIMIT 2').all(key);
  });
  const value = rows[0]?.value;
  requireEvidence(typeof value === 'string' && value.length <= maxBytes, 'The stored Claude snapshot is absent or malformed.');
  const json = value.startsWith('z1:')
    ? zstdDecompressSync(Buffer.from(value.slice(3), 'base64'), { maxOutputLength: maxBytes }).toString('utf8')
    : value;
  const entry = JSON.parse(json);
  requireEvidence(entry.agent === 'claude' && key === 'claude\0' + entry.fingerprint,
    'The stored Claude snapshot identity is unverifiable.');
  return checkOrcaSnapshot({ route, native, listing: entry.discovered, matches: rows.length });
}

function probeIds(raw) {
  requireEvidence(Array.isArray(raw) && raw.length > 0, 'The system profile did not return a picker.');
  const values = raw.map(row => row?.value);
  requireEvidence(
    values.every(value => value === 'default' || modelId(value)) && new Set(values).size === values.length,
    'The system profile picker contains incomplete or ambiguous values.',
  );
  return [...new Set(raw.filter(row => row.disabled !== true).flatMap(row => {
    requireEvidence(row.resolvedModel == null || modelId(row.resolvedModel), 'The picker reported a malformed resolved ID.');
    return [row.value, row.resolvedModel].filter(modelId);
  }))];
}

async function readSystemPicker(session) {
  const requestIds = ['list_models', 'get_settings', 'initialize'];
  const input = requestIds.map(subtype => JSON.stringify({
    type: 'control_request', request_id: subtype, request: { subtype },
  })).join('\n') + '\n';
  const { home, claude, route } = session;
  const env = { ...process.env, CLAUDE_CONFIG_DIR: home };
  delete env.CLAUDECODE;
  const output = await run(claude, [
    ...controlArgs, '--strict-mcp-config', '--no-session-persistence',
    '--setting-sources', settingsSources, '--settings', isolatedSettings,
  ], { cwd: session.cwd, env, input, timeout: 7500 });
  const replies = new Map();
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    const row = JSON.parse(line);
    const result = row.response;
    requireEvidence(
      row.type === 'control_response' && requestIds.includes(result?.request_id) &&
        result.subtype === 'success' && !replies.has(result.request_id),
      'The system profile picker returned unexpected or incomplete control evidence.',
    );
    replies.set(result.request_id, result.response);
  }
  const ids = probeIds(replies.get('list_models')?.models);
  const initialIds = probeIds(replies.get('initialize')?.models);
  const settings = replies.get('get_settings');
  const userSettings = settings?.sources?.filter(row => row?.source === 'userSettings');
  const options = userSettings?.[0]?.settings?.modelPicker?.options;
  const providerOverride = settings?.sources?.some(row =>
    row.source !== 'userSettings' && Object.keys(row.settings?.env ?? {}).some(key => providerEnvironment.test(key)),
  );
  requireEvidence(
    replies.size === requestIds.length && settings?.applied && !providerOverride &&
      JSON.stringify(ids.sort()) === JSON.stringify(initialIds.sort()) &&
      userSettings?.length === 1 && Array.isArray(options) && options.length > 0 &&
      JSON.stringify(uniqueIds(options.map(row => row.model))) ===
        JSON.stringify(uniqueIds(settings.effective?.modelPicker?.options?.map(row => row.model))),
    'The current system profile modelPicker is incomplete or ambiguous.',
  );
  return { route, ids, configuredIds: options.map(row => row.model), complete: true };
}

export async function observeCatalog(session) {
  const read = () => session.call('agentSession.modelCatalog', {
    agent: 'claude', worktree: session.worktree, savedOnly: true,
  });
  const snapshot = readSnapshot(session, await read());
  const picker = await readSystemPicker(session);
  const [after, destination] = await Promise.all([read(), session.observeDestination()]);
  const current = readSnapshot(session, after);
  requireEvidence(
    destination.route === session.route && JSON.stringify(current) === JSON.stringify(snapshot),
    'The local account, route, or catalog changed during validation.',
  );
  return { route: session.route, snapshot, picker };
}
