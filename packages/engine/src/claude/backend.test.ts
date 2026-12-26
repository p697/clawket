import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { temporaryHome } from '../../test/home';
import { ClaudeCode } from './backend';

const fake = vi.hoisted(() => ({
  processes: [] as string[], queries: [] as Array<{ closed: boolean }>, texts: [] as string[],
  rows: [] as { sessionId: string; lastModified: number; cwd: string; summary: string }[],
  onRate: [] as ((info: object) => void)[],
  holders: [] as { sessionId: string; from: string; status: string }[],
}));

vi.mock('node:child_process', async original => ({
  ...await original<object>(),
  execFile: (_command: string, args: string[], _options: unknown, callback: (e: null, data: string) => void) => {
    fake.processes.push(args.join(' '));
    queueMicrotask(() => callback(null, args.includes('--version') ? '2.1.300' : args.includes('auth') ? '{"loggedIn":true}' : '[]'));
    return {};
  },
}));
vi.mock('@clawket/bridge-runtime/engine', async original => ({
  ...await original<object>(), claudeHolders: async () => ({ known: true, owners: fake.holders }), claudeDesk: async () => new Map(),
}));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  listSessions: async () => fake.rows,
  getSessionInfo: async (id: string) => fake.rows.find(row => row.sessionId === id),
  getSessionMessages: async () => [],
  forkSession: vi.fn(),
  query({ prompt }: { prompt: AsyncIterable<{ message: { content: { text: string }[] } }> }) {
    const process = { closed: false };
    fake.queries.push(process);
    let end = () => {};
    const closed = new Promise<void>(resolve => { end = resolve; });
    const event = new Promise<object>(resolve => { fake.onRate.push(resolve); });
    void (async () => { for await (const msg of prompt) fake.texts.push(msg.message.content[0].text); })();
    return {
      async *[Symbol.asyncIterator]() {
        const info = await Promise.race([event, closed]);
        if (info) yield { type: 'rate_limit_event', rate_limit_info: info };
        await closed;
      },
      initializationResult: async () => ({}),
      supportedModels: async () => [{ value: 'basic', displayName: 'Basic', description: '' }],
      getContextUsage: async () => ({ model: 'basic' }),
      getSettings: async () => ({ effective: {}, applied: { model: 'basic' } }),
      interrupt: async () => {},
      close: () => { process.closed = true; end(); },
    };
  },
}));

let backend: ClaudeCode;
let folder: string;
beforeEach(() => {
  folder = realpathSync.native(temporaryHome());
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(folder, 'config'));
  for (const records of Object.values(fake)) records.length = 0;
  backend = new ClaudeCode({ folder, project: folder, command: process.execPath, version: '0.7.0' });
});
afterEach(async () => {
  await backend.stop();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('uses files for an hour of refreshes and history, on reconnect and after an engine restart', async () => {
  const time = Date.now();
  const clock = vi.spyOn(Date, 'now');
  await backend.start(() => {});
  expect(backend.seat.state).toBe('ready');
  const { session } = await backend.create({ folder, nonce: 'create', choice: {} });
  for (let minute = 0; minute < 60; minute++) {
    clock.mockReturnValue(time + minute * 60_000);
    backend.look();
    const [row] = await backend.list();
    expect(row.session).toBe(session);
    await backend.page(session, { quiet: true });
    await backend.page(session, {});
    await backend.last(session);
    expect(await backend.models({ session }, false)).toMatchObject({ models: [] });
    expect(await backend.stand(session)).toEqual({});
    if (minute === 30) {
      await backend.stop();
      await backend.start(() => {});
    }
  }
  expect(fake.processes).toEqual([]);
  expect(fake.queries).toEqual([]);
  expect('quota' in backend).toBe(false);
});

it('checks the installed program and login only on check, and opens the list once without any prompt', async () => {
  await backend.start(() => {});
  await backend.check();
  expect(fake.processes).toEqual(['--version', 'auth status --json']);
  expect(backend.seat.state).toBe('ready');
  for (const open of [true, false, true]) {
    expect(await backend.models({ folder }, open)).toMatchObject({ models: [{ id: 'basic', speeds: [] }] });
  }
  expect(fake.queries).toEqual([{ closed: true }]);
  expect(fake.texts).toEqual([]);
});

it('sends one prompt only, never probes the speed, never retries from an uncertain receipt', async () => {
  await backend.start(() => {});
  const { session } = await backend.create({ folder, nonce: 'create', choice: {} });
  await expect(backend.choose(session, { speed: 'fast' })).rejects.toThrow();
  expect(fake.processes).toEqual([]);
  expect(fake.queries).toEqual([]);
  await backend.send(session, { nonce: 'nonce', text: 'hello', files: [] });
  await vi.waitFor(() => expect(fake.texts).toEqual(['hello']));
  await expect(backend.evidence('nonce', session)).rejects.toThrow();
  // A brand new conversation has no native transcript for anyone else to hold.
  expect(fake.processes).toEqual([]);
  expect(fake.queries).toHaveLength(1);
});

it('uses only rate-limit information carried by a reply and dates it', async () => {
  const quotas: unknown[] = [];
  await backend.start(event => { if (event.type === 'quota') quotas.push(event.quota); });
  const { session } = await backend.create({ folder, nonce: 'create', choice: {} });
  await backend.send(session, { nonce: 'nonce', text: 'hello', files: [] });
  expect(quotas).toEqual([]);
  fake.onRate[0]({ rateLimitType: 'five_hour', utilization: 0.25, resetsAt: 1_900_000_000 });
  await vi.waitFor(() => expect(quotas).toEqual([[{
    id: 'five_hour', label: { say: 'quota.hours', with: { count: 5 } }, asOf: expect.any(Number), left: 75, resets: 1_900_000_000_000,
  }]]));
  expect(fake.processes).toEqual([]);
  expect(fake.queries).toHaveLength(1);
});

it('checks ownership once for an existing native conversation immediately before the prompt', async () => {
  fake.rows.push({ sessionId: '29090b9a-64a7-416e-8014-d5e795f48a30', lastModified: Date.now(), cwd: folder, summary: 'Native' });
  await backend.start(() => {});
  const [row] = await backend.list();
  await backend.page(row.session, {});
  expect(fake.processes).toEqual([]);
  await backend.send(row.session, { text: 'hi', files: [], nonce: 'one' });
  await vi.waitFor(() => expect(fake.texts).toEqual(['hi']));
  expect(fake.processes).toEqual(['agents --json --all']);
  expect(fake.queries).toHaveLength(1);
});

it('never takes a native conversation away from Claude or from a terminal', async () => {
  const sessionId = '29090b9a-64a7-416e-8014-d5e795f48a30';
  fake.rows.push({ sessionId, lastModified: Date.now(), cwd: folder, summary: 'Desktop chat' });
  fake.holders.push({ sessionId, from: 'claude-desktop', status: 'idle' });
  await backend.start(() => {});
  const [row] = await backend.list();
  expect(row.holding).toEqual({ holder: { app: 'Claude' }, branches: true });
  fake.holders[0].from = 'cli';
  expect(await backend.stand(row.session)).toEqual({ holder: 'terminal', branches: true });
  expect('quit' in backend).toBe(false);
  expect(fake.processes).toEqual([]);
  expect(fake.queries).toEqual([]);
});
