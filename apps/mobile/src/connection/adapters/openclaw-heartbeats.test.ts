import type { SessionDescriptor } from '@clawket/agent-protocol';
import { connectOpenClaw, disconnectOpenClaw } from './__fixtures__/openclaw-gateway.fixture';

/*
 * OpenClaw 2026.10.2 counts a heartbeat as an active run in `sessions.list` and
 * `chat.history`. The list never names it, the history usually does.
 */
const KEY = 'agent:main:main';
const OTHER = 'agent:main:clawket:trip';
const HEARTBEAT = 'heartbeat-1';
const SAYS = { role: 'assistant', content: [{ type: 'text', text: 'The disk is almost full.' }] };

let now = 0;
beforeEach(() => {
  now = 1_800_000_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => { disconnectOpenClaw(); jest.restoreAllMocks(); });

const history = (run?: object) => ({
  sessionKey: KEY, sessionId: 'session', messages: [], hasMore: false,
  sessionInfo: { key: KEY, hasActiveRun: run !== undefined },
  ...(run && 'runId' in run ? { inFlightRun: { text: '', startedAt: 1, sessionAbortable: true, ...run } } : {}),
});
const list = (...active: string[]) => ({ sessions: [KEY, OTHER].map((key) => ({ key, kind: 'direct', updatedAt: 1, hasActiveRun: active.includes(key) })) });

async function connect(replies: Record<string, unknown>) {
  const connection = await connectOpenClaw([], replies);
  let rows: SessionDescriptor[] = [];
  connection.adapter.on('sessions', (sessions) => { rows = sessions; });
  const agent = (runId: string, stream: string, data: object, isHeartbeat = runId === HEARTBEAT) => (
    connection.event('agent', { runId, sessionKey: KEY, stream, data, ...(isHeartbeat ? { isHeartbeat } : {}) })
  );
  return {
    ...connection,
    /** The conversations whose rows show a run, as the home page last heard. */
    running: () => rows.filter(({ hasActiveRun }) => hasActiveRun).map(({ key }) => key),
    read: async () => {
      const [, { hasActiveRun, activeRun }] = await Promise.all([connection.adapter.listSessions(), connection.adapter.loadSession(KEY)]);
      return { hasActiveRun, runId: activeRun?.runId };
    },
    start: (runId = HEARTBEAT) => agent(runId, 'lifecycle', { phase: 'start' }),
    beat: () => agent(HEARTBEAT, 'thinking', { delta: '…' }),
    finish: (payload: object = { state: 'final' }, runId = HEARTBEAT) => {
      agent(runId, 'lifecycle', { phase: 'end' });
      connection.event('chat', { runId, sessionKey: KEY, ...payload });
    },
  };
}

const idle = { hasActiveRun: false, runId: undefined };
const finished = { type: 'run_finished', sessionKey: KEY, runId: HEARTBEAT, stopReason: 'end_turn', message: undefined };
const says = expect.objectContaining({ role: 'assistant', content: 'The disk is almost full.' });

it.each([
  ['named in the history', { runId: HEARTBEAT }],
  ['not named anywhere', {}],
])('is no run in the rows or the history while it runs, %s', async (_name, run) => {
  const { updates, running, read, start, finish } = await connect({ 'sessions.list': list(KEY), 'chat.history': history(run) });
  start();
  expect(await read()).toEqual(idle);
  expect(running()).toEqual([]);
  now += 60_000;
  expect(await read()).toEqual(idle);
  expect(running()).toEqual([]);
  finish();
  expect(updates).toEqual([]);
});

it('gives what it says to the conversation without ending a run', async () => {
  const { updates, start, finish } = await connect({ 'sessions.list': list() });
  start();
  finish({ state: 'final', message: SAYS });
  expect(updates).toEqual([{ type: 'agent_message', sessionKey: KEY, messageId: HEARTBEAT, message: says }]);
});

it.each([
  ['named in the history', { runId: HEARTBEAT }, HEARTBEAT],
  ['not named anywhere', {}, undefined],
])('is withdrawn as soon as it says what it is when the phone connected in the middle, %s', async (_name, run, runId) => {
  const { updates, running, read, beat, finish } = await connect({ 'sessions.list': list(KEY, OTHER), 'chat.history': history(run) });
  expect(await read()).toEqual({ hasActiveRun: true, runId });
  expect(running()).toEqual([KEY, OTHER]);
  beat();
  expect(updates).toEqual([finished]);
  expect(running()).toEqual([OTHER]);
  expect(await read()).toEqual(idle);
  expect(running()).toEqual([OTHER]);
  finish({ state: 'final', message: SAYS });
  expect(updates.slice(1)).toEqual([{ type: 'agent_message', sessionKey: KEY, messageId: HEARTBEAT, message: says }]);
});

it('withdraws a row the list alone showed as running, and ends no run for it', async () => {
  const { adapter, updates, running, beat } = await connect({ 'sessions.list': list(KEY) });
  await adapter.listSessions();
  expect(running()).toEqual([KEY]);
  beat();
  expect(running()).toEqual([]);
  expect(updates).toEqual([]);
});

it('ends a heartbeat already shown as a run together with what it says', async () => {
  const { updates, read, event } = await connect({ 'sessions.list': list(KEY), 'chat.history': history({ runId: HEARTBEAT }) });
  // Its text came through before anything told that it is a heartbeat.
  event('chat', { runId: HEARTBEAT, sessionKey: KEY, state: 'delta', message: SAYS });
  await read();
  event('agent', { runId: HEARTBEAT, sessionKey: KEY, stream: 'lifecycle', data: { phase: 'end' }, isHeartbeat: true });
  expect(updates.map(({ type }) => type)).toEqual(['agent_message_chunk', 'run_finished']);
  event('chat', { runId: HEARTBEAT, sessionKey: KEY, state: 'final', message: SAYS });
  expect(updates.at(-1)).toMatchObject({ type: 'agent_message', message: says });
});

it('does not come back with an answer that was on its way when it ended, and hides nothing afterwards', async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const { adapter, replies, running, read, start, finish } = await connect({
    'sessions.list': () => wait.then(() => list(KEY)), 'chat.history': () => wait.then(() => history({})),
  });
  start();
  now += 1_000;
  const late = read();
  now += 1_000;
  finish();
  now += 1_000;
  release();
  expect(await late).toEqual(idle);
  expect(running()).toEqual([]);

  replies['sessions.list'] = list(KEY);
  replies['chat.history'] = history({ runId: 'run-2' });
  expect(await adapter.loadSession(KEY)).toMatchObject({ hasActiveRun: true, activeRun: { runId: 'run-2' } });
  await adapter.listSessions();
  expect(running()).toEqual([KEY]);
});

it('leaves a run of the user alone that overlaps it', async () => {
  const { adapter, updates, running, read, start, beat, finish } = await connect({
    'sessions.list': list(KEY), 'chat.history': history({}), 'chat.send': { runId: 'run-1' },
  });
  start();
  await adapter.prompt(KEY, { text: 'Hello', idempotencyKey: 'run-1' });
  beat();
  finish({ state: 'aborted' });
  expect(await read()).toEqual({ hasActiveRun: true, runId: 'run-1' });
  expect(running()).toEqual([KEY]);
  start('run-1');
  finish({ state: 'final', message: SAYS }, 'run-1');
  expect(updates.map(({ type }) => type)).toEqual(['run_started', 'run_finished']);
});

it('is learned anew after a dropped connection', async () => {
  const { updates, read, start, beat, drop, reconnectWith } = await connect({ 'sessions.list': list(KEY), 'chat.history': history({ runId: HEARTBEAT }) });
  start();
  expect(await read()).toEqual(idle);
  drop();
  await reconnectWith([]);
  expect(await read()).toEqual({ hasActiveRun: true, runId: HEARTBEAT });
  beat();
  expect(updates).toEqual([finished]);
  expect(await read()).toEqual(idle);
});
