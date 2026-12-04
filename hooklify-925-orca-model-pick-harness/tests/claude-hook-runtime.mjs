import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// --help performs no worker start even if the hook fails.
const calls = [
  "orca orchestration worker-start --help --model 'fixture-invalid'",
  'echo fixture-hook-allowed',
];
const model = 'claude-fixture';
const event = (response, type, fields = {}) => response.write(
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`,
);

let requests = 0;
const server = createServer(async (request, response) => {
  const path = request.url.split('?')[0];
  if (request.method === 'POST' && path === '/v1/messages/count_tokens') {
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":12}');
    return;
  }
  if (request.method !== 'POST' || path !== '/v1/messages') {
    response.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks));
  if (input.stream !== true) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'msg_fixture_validation', type: 'message', role: 'assistant', model,
      content: [{ type: 'text', text: 'fixture ready' }],
      stop_reason: 'end_turn', usage: { input_tokens: 12, output_tokens: 1 },
    }));
    return;
  }
  const isFixture = JSON.stringify(input.messages).includes('Run the fixture calls.');
  const index = isFixture ? requests++ : calls.length;
  const command = calls[index];
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  event(response, 'message_start', { message: {
    id: 'msg_fixture_' + index, type: 'message', role: 'assistant', model,
    content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1 },
  } });
  event(response, 'content_block_start', { index: 0, content_block: command
    ? { type: 'tool_use', id: 'toolu_fixture_' + index, name: 'Bash', input: {} }
    : { type: 'text', text: 'fixture complete' },
  });
  if (command) event(response, 'content_block_delta', { index: 0, delta: {
    type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'Run harmless echo fixture' }),
  } });
  event(response, 'content_block_stop', { index: 0 });
  event(response, 'message_delta', {
    delta: { stop_reason: command ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 4 },
  });
  event(response, 'message_stop');
  response.end();
});

const temp = realpathSync.native(tmpdir());
const root = mkdtempSync(join(temp, 'orca-preflight-fixture-'));
const skillDir = join(root, '.claude', 'skills', 'hooklify-925-orca-model-pick-harness');
try {
  mkdirSync(skillDir, { recursive: true });
  cpSync(new URL('../scripts', import.meta.url), join(skillDir, 'scripts'), { recursive: true });
  const entry = JSON.parse(readFileSync(new URL('../assets/pretooluse.json', import.meta.url)));
  writeFileSync(join(root, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [entry] } }));
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|COMSPEC|TEMP|TMP|USERPROFILE|HOME|APPDATA|LOCALAPPDATA|CLAUDE_CODE_GIT_BASH_PATH)$/i.test(key),
  ));
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: join(root, 'config'),
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    ANTHROPIC_API_KEY: 'fixture-only',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  });
  mkdirSync(env.CLAUDE_CONFIG_DIR);
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.argv[2] ?? 'claude', [
      '-p', 'Run the fixture calls.', '--model', model, '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'local',
      '--allowedTools', 'Bash', '--max-turns', '3',
    ], { cwd: root, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 25000 });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.on('error', reject).on('close', code => resolve({ code, stdout }));
  });
  assert.equal(output.code, 0, 'The disposable Claude Code fixture did not finish.');
  assert.ok(requests >= 3, 'The fixture tool calls did not both reach Claude Code.');
  const results = output.stdout.split(/\r?\n/).filter(line => line.startsWith('{')).map(JSON.parse)
    .flatMap(row => (row.type === 'user' ? row.message?.content ?? [] : []))
    .filter(item => item.type === 'tool_result');
  assert.ok(results.some(item =>
    item.is_error && JSON.stringify(item.content).includes('The destination route for this explicit override is unverifiable'),
  ), 'Claude Code did not enforce the preflight denial.');
  assert.ok(results.some(item => !item.is_error && JSON.stringify(item.content).includes('fixture-hook-allowed')),
    'The unrelated shell command did not run.');
  console.log('Claude Code applied the scoped hook denial and allowed the unrelated command.');
} finally {
  server.close();
  if (dirname(realpathSync.native(root)) === temp) rmSync(root, { recursive: true, force: true });
}
