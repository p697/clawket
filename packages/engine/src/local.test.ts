import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { SourceEvent } from '@clawket/inbox';
import { temporaryHome } from '../test/home';
import { attach } from './client';
import { startLocalEngine } from './local';
import { VERSION } from './version';

vi.mock('@clawket/bridge-runtime/engine', async original => ({
  ...await original<object>(),
  resolvePiExecutable: () => ({ command: process.execPath, prefix: [] }),
  PiRpc: class { constructor() { throw new Error('A read must not start Pi'); } },
}));

vi.mock('./platform', async original => ({
  ...await original<object>(), terminalPrograms: async () => [], computerName: async () => 'Test',
}));

afterEach(() => { vi.unstubAllEnvs(); });

it('serves a real local Agent catalog and project over loopback without a running vendor process or relay', async () => {
  vi.stubEnv('CLAWKET_ENGINE_PORT', '0');
  const user = realpathSync.native(temporaryHome());
  const home = join(user, 'engine');
  const project = join(user, 'work');
  const pi = join(user, 'pi');
  mkdirSync(join(pi, 'sessions'), { recursive: true });
  mkdirSync(project);
  writeFileSync(join(pi, 'sessions', 'test.jsonl'), [
    { type: 'session', id: 'abc', version: 3, cwd: project, timestamp: new Date().toISOString() },
    { id: 'u', type: 'message', parentId: null, message: { role: 'user', content: 'A question', timestamp: Date.now() } },
  ].map(m => JSON.stringify(m)).join('\n'));
  const engine = await startLocalEngine({
    home, by: 'terminal', version: '4.0.0', env: { PI_CODING_AGENT_DIR: pi }, user, agents: ['pi'],
    relay: { origin: 'http://127.0.0.1:1', as: { origin: 'https://relay.invalid' } },
    addresses: async () => [], proxy: async () => undefined,
  });
  expect(engine?.info.version).toBe(VERSION);
  const client = await attach(home);
  try {
    const events: SourceEvent[] = [];
    client!.on(e => events.push(e));
    client!.front(true);
    await vi.waitFor(() => expect(events.some(e => e.t === 'hello' && e.me.owner)).toBe(true), { timeout: 5000 });
    await vi.waitFor(async () => {
      expect(await client!.ask('projects', { agent: 'pi' })).toMatchObject([{ name: 'work' }]);
    }, { timeout: 5000 });
  } finally {
    client?.close();
    await engine?.stop();
  }
  expect(await attach(home)).toBeUndefined();
});
