import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn }));
import { startClaudeBackground } from './claude-code-lifecycle.js';
import { ensureClaudeSignedIn } from './claude-code-sign-in.js';
import { readCliVersion } from './metadata.js';

const environment = () => {
  vi.stubEnv('CLAUDECODE', '1'); vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'claude-desktop'); vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'outer');
  vi.stubEnv('CLAUDE_CONFIG_DIR', '/person/claude');
};
const started = (event: string, ...values: unknown[]) => () => {
  const child = Object.assign(new EventEmitter(), { disconnect: vi.fn(), unref: vi.fn(), kill: vi.fn() });
  queueMicrotask(() => child.emit(event, ...values));
  return child;
};
const inspected = () => {
  expect(spawn).toHaveBeenCalledTimes(1);
  const { env } = spawn.mock.calls[0][2] as { env: NodeJS.ProcessEnv };
  expect(env).toMatchObject({ CLAUDE_CONFIG_DIR: '/person/claude', CLAUDE_AGENT_SDK_CLIENT_APP: `clawket/${readCliVersion()}` });
  for (const marker of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID']) expect(env).not.toHaveProperty(marker);
};
afterEach(() => { vi.unstubAllEnvs(); spawn.mockReset(); });

it('starts the background runtime without the identity of a Claude session around the command', async () => {
  environment(); spawn.mockImplementation(started('message', { type: 'claude-code.ready' }));
  const directory = mkdtempSync(join(tmpdir(), 'clawket-claude-background-'));
  try { await startClaudeBackground(['run'], join(directory, 'claude-code.log'), undefined, process.execPath, '/clawket/index.js', true); }
  finally { rmSync(directory, { recursive: true, force: true }); }
  expect(spawn.mock.calls[0][1]).toEqual(['/clawket/index.js', 'claude-code', 'run', '--foreground']);
  inspected();
});

it('runs Claude’s own sign-in without that identity either', async () => {
  environment(); spawn.mockImplementation(started('exit', 0));
  const states = ['signed-out', 'signed-in'] as const; let asked = 0;
  await ensureClaudeSignedIn('claude', { interactive: true, progress: { update: vi.fn(), succeed: vi.fn(), fail: vi.fn(), stop: vi.fn() } as never },
    { installation: async () => ({ executable: '/fake/claude' }), signInState: async () => states[asked++], write: () => {} });
  expect(spawn.mock.calls[0].slice(0, 2)).toEqual(['/fake/claude', ['auth', 'login']]);
  inspected();
});
