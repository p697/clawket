import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BackendKind } from '@clawket/agent-protocol';
import { type FromHost, type Up } from '@clawket/inbox';

import { MemorySendDisk, startOn } from '../chat/__fixtures__/memory-send-disk';
import { flush } from '../connection/__fixtures__/live-connections';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import { accessOf } from '../inbox-source';
import { fakeTime } from '../inbox-source/__fixtures__/sources';
import { BACKENDS, later, nonce, T0, writing } from '../inbox-source/__fixtures__/writing';
import { ManualSessions } from '../services/manual-sessions';
import { SourceSession } from './source-session';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  startOn(new MemorySendDisk());
  fakeTime();
  jest.setSystemTime(T0);
  runtimeSettingsStatus.clearConnection('alpha');
  await ManualSessions.removeConnection('alpha');
});
afterEach(() => jest.useRealTimers());

async function phone(backend: BackendKind, delay = false, read?: () => Promise<string>) {
  const world = await writing(backend, { isOpen: false });
  world.source.stop();
  const events: FromHost[] = [];
  const page = new SourceSession((m) => events.push(m), read && ((id) => ({
    info: { id, name: 'sample.png', mime: 'image/png', size: 2 }, read,
  })));
  const base = { v: 1, run: 'run', source: world.source.id } as const;
  const start = () => page.receive({ ...base, t: 'start', on: true });
  const view = (opened?: true) => page.receive({ ...base, t: 'view', key: world.key, opened });
  const answers = () => events.filter((e) => e.t === 'answer');
  const msg: Extract<Up, { t: 'source' }> = {
    ...base, ask: '1', t: 'source', name: 'send', params: { key: world.key, text: 'hello', nonce: nonce(1) },
  };
  start();
  const ready = () => page.use(world.sources.all());
  if (!delay) ready();
  await flush(200);
  return { ...world, base, start, view, msg, ready, events, page, answers };
}

it.each(BACKENDS)('%s sends once across repeated taps and a reload of the page', async (agent) => {
  const { page, view, msg, start, events, answers, computer, done } = await phone(agent);
  expect(events.some((e) => e.t === 'source' && e.event.t === 'hello')).toBe(true);
  view(true);
  await flush(200);
  page.receive(msg);
  page.receive(msg);
  await flush(400);
  expect(answers()).toMatchObject([{ ok: true, r: { to: 'sent' } }]);
  page.reset();
  start();
  await flush(200);
  page.receive(msg);
  await flush(400);
  expect(answers()).toHaveLength(2);
  expect(computer.prompts).toMatchObject([{ nonce: nonce(1), text: 'hello' }]);
  page.reset();
  await done();
});

it.each(['openclaw', 'hermes'] as const)('%s allows a free account to send its first message as soon as it remembers the new conversation', async (agent) => {
  const { page, base, answers, sources, coordinator, computer, done } = await phone(agent);
  const access = (remember: boolean) => accessOf({
    loading: false, canAdd: false, roster: coordinator.getSnapshot().roster,
    entitlement: { isPro: false, freeConnectionId: 'alpha', graceUntil: null, now: T0 },
    manualSessions: remember ? [{ connectionId: 'alpha', agentId: 'main', key: 'new-1' }] : [],
  });
  sources.surround({ access: access(false) });
  page.receive({ ...base, t: 'source', name: 'create', ask: '1',
    params: { agent, place: 'main', nonce: nonce(1), text: 'hello' } });
  await flush(300);
  expect(computer.prompts).toEqual([]);
  expect(await AsyncStorage.getItem('clawket.manual-sessions.v1')).toContain('new-1');
  sources.surround({ access: access(true) });
  await flush(400);
  expect(answers()).toMatchObject([{ ok: true, r: { to: 'sent' } }]);
  expect(computer.prompts).toMatchObject([{ key: 'new-1', nonce: nonce(1) }]);
  page.reset();
  await done();
});

it('does not read Claude on restore, but remembers a tap before the connections are ready', async () => {
  const { page, view, ready, computer, done } = await phone('claude-code', true);
  view();
  ready();
  await flush(200);
  expect(computer.reads).toHaveLength(0);
  page.use([]);
  view(true);
  ready();
  await flush(200);
  expect(computer.reads).toHaveLength(1);
  page.reset();
  await done();
});

it.each(['drop', 'reset'])('keeps a late answer out of a reused ask number after %s', async (how) => {
  const { page, start, msg, answers, computer, done } = await phone('hermes');
  const late = later<{ runId: string }>();
  computer.next.push(late.answer);
  page.receive(msg);
  await flush(300);
  expect(computer.prompts).toHaveLength(1);
  if (how === 'drop') {
    expect(page.receive({ v: 1, run: 'run', t: 'drop', ask: '1' })).toBe(true);
  } else {
    page.reset();
    start();
  }
  page.receive({ ...msg, name: 'invite', params: {} });
  late.resolve({ runId: 'first' });
  await flush(400);
  expect(answers()).toMatchObject([{ ask: '1', ok: false, why: { say: 'error.unsupported' } }]);
  expect(computer.prompts).toHaveLength(1);
  page.reset();
  await done();
});

it('rejects a missing connection, malformed commands and implausible byte ranges', async () => {
  const { page, msg, base, answers, computer, done } = await phone('openclaw');
  page.receive({ ...msg, source: 'gone' });
  page.receive({ ...msg, ask: '2', params: null });
  page.receive({ ...base, ask: '3', t: 'bytes', ref: 'file', part: { at: -1, n: 5 } });
  await flush(50);
  expect(answers()).toMatchObject([
    { ok: false, why: { say: 'error.offline' } },
    { ok: false, why: { say: 'error.unsupported' } },
    { ok: false, why: { say: 'error.unsupported' } },
  ]);
  expect(computer.prompts).toEqual([]);
  page.reset();
  await done();
});

it.each([false, true])('reads a shell attachment only for its original page (reset %s)', async (reset) => {
  const ready = later<string>();
  const { page, msg, answers, computer, done } = await phone('pi', false, ready.answer);
  const files = [{ pic: 'a'.repeat(32), name: 'fake', mime: 'text/plain' }];
  page.receive({ ...msg, params: { ...(msg.params as object), files } });
  if (reset) page.reset();
  ready.resolve('aGk=');
  await flush(400);
  expect(computer.prompts.map((p) => p.files)).toEqual(reset ? [] : [1]);
  expect(answers()).toHaveLength(reset ? 0 : 1);
  page.reset();
  await done();
});
