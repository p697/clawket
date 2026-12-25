import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { claudeEnvironment } from './environment.js';
import { inspectClaudeInstallation, inspectClaudeSignIn } from './executable.js';
import { ClaudeOwners } from './owners.js';
import { ClaudeSession } from './session.js';

const MARKERS = { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_SESSION_ID: 'outer', CLAUDE_CODE_CHILD_SESSION: '1',
  CLAUDE_CODE_SESSION_ATTENDED: '1', CLAUDE_CODE_HOST_SESSION_ID: 'host', CLAUDE_CODE_MESSAGING_SOCKET: '/outer.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'outer-test-token',
  CLAUDE_CODE_EXECPATH: '/outer/claude', CLAUDE_PID: '42', CLAUDE_EFFORT: 'high', CLAUDE_AGENT_SDK_VERSION: '0.0.1' };
const HOST = { AI_AGENT: 'claude-code_agent', CLAUDE_CODE_USER_EMAIL: 'host@example.invalid', CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: '1', CLAUDE_CODE_SIMPLE: '0', MCP_CONNECTION_NONBLOCKING: 'true' };
const OWN = { PATH: '/bin', HOME: '/home/person', CLAUDE_CONFIG_DIR: '/home/person/claude', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'https://gateway.invalid',
  CLAUDE_CODE_OAUTH_TOKEN: 'test-login', HTTPS_PROXY: 'http://proxy.invalid', CLAUDE_CODE_ENABLE_TELEMETRY: '1', DISABLE_TELEMETRY: '1', CLAUDE_CODE_RESTRICTED: '1' };

it('drops a surrounding session and its host settings, keeps the user’s configuration, and names Clawket', () => {
  expect(claudeEnvironment('3.2.1', { ...OWN, ...HOST, ...MARKERS, CLAUDE_AGENT_SDK_CLIENT_APP: 'someone-else/1' }))
    .toEqual({ ...OWN, CLAUDE_AGENT_SDK_CLIENT_APP: 'clawket/3.2.1' });
});
it('treats ambiguous variables as the user’s own when no session surrounds Clawket', () => {
  const { CLAUDECODE: _session, CLAUDE_CODE_ENTRYPOINT: _entry, ...stray } = MARKERS;
  expect(claudeEnvironment(undefined, { ...OWN, ...HOST, ...stray })).toEqual({ ...OWN, ...HOST, CLAUDE_AGENT_SDK_CLIENT_APP: 'clawket' });
});
it('recognizes markers whatever case Windows kept', () => {
  expect(claudeEnvironment('1', { Path: 'C:\\bin', ClaudeCode: '1', Claude_Code_Session_Id: 'outer', ai_agent: 'x' }))
    .toEqual({ Path: 'C:\\bin', CLAUDE_AGENT_SDK_CLIENT_APP: 'clawket/1' });
});
it('never adds an entry point or a telemetry switch', () => {
  expect(Object.keys(claudeEnvironment('1', {}))).toEqual(['CLAUDE_AGENT_SDK_CLIENT_APP']);
});

/** A program in Claude Code's place that records which variables reached it and answers just enough to continue. */
const FAKE = `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2), env = process.env;
appendFileSync(new URL('starts.jsonl', import.meta.url), JSON.stringify({ kind: args.includes('--input-format') ? 'session' : args[0], names: Object.keys(env),
  client: env.CLAUDE_AGENT_SDK_CLIENT_APP, entry: env.CLAUDE_CODE_ENTRYPOINT, config: env.CLAUDE_CONFIG_DIR, proxy: env.HTTPS_PROXY }) + '\\n');
if (args[0] === '--version') console.log('2.1.300 (Claude Code)');
else if (args[0] === 'auth') console.log('{"loggedIn":true}');
else if (args[0] === 'agents') console.log('[]');
else createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'control_request') console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id,
    response: message.request.subtype === 'initialize' ? { commands: [], models: [{ value: 'sonnet', displayName: 'Sonnet', description: '' }], account: {} } : { model: 'claude-sonnet' } } }));
}).on('close', () => process.exit(0));
`;
let root: string;
beforeEach(() => { root = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-claude-environment-'))); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

it('reaches every program Clawket starts, including the SDK’s own session process', async () => {
  const executable = join(root, 'claude.mjs'); writeFileSync(executable, FAKE);
  for (const [name, value] of Object.entries({ ...MARKERS, ...HOST, CLAUDE_CONFIG_DIR: join(root, 'config'), HTTPS_PROXY: 'http://proxy.invalid' })) vi.stubEnv(name, value);
  await inspectClaudeInstallation(executable, {}, '9.9.9');
  expect(await inspectClaudeSignIn(executable, '9.9.9')).toBe('signed-in');
  expect(await new ClaudeOwners(executable, '9.9.9').snapshot()).toEqual({ known: true, owners: [] });
  const session = new ClaudeSession({ key: 'k', cwd: root, executable, clientVersion: '9.9.9' });
  try { expect((await session.models()).map(model => model.value)).toEqual(['sonnet']); } finally { await session.close(); }
  const starts = readFileSync(join(root, 'starts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(starts.map(start => start.kind)).toEqual(['--version', 'auth', 'agents', 'session']);
  for (const start of starts) {
    const inherited = [...Object.keys(MARKERS), ...Object.keys(HOST)].filter(name => start.names.includes(name));
    // The SDK states its own version and entry point for the process it starts; nothing of the outer session remains.
    expect(inherited).toEqual(start.kind === 'session' ? ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_VERSION'] : []);
    expect(start).toMatchObject({ client: 'clawket/9.9.9', config: join(root, 'config'), proxy: 'http://proxy.invalid' });
    expect(start.entry).toBe(start.kind === 'session' ? 'sdk-ts' : undefined);
  }
  console.log(`[environment] checked ${starts.length} kinds of start`);
});
