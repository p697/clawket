import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AgentAdapter, AgentQuestion, ApprovalRequest, BackendKind } from '@clawket/agent-protocol';
import type { Params } from '@clawket/inbox';

import { startOn } from '../chat/__fixtures__/memory-send-disk';
import { flush } from '../connection/__fixtures__/live-connections';
import { fakeTime } from './__fixtures__/sources';
import { later, lost, MAIN, nonce, refusing, RUN_OVER, T0, why, writing } from './__fixtures__/writing';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  startOn(null);
  fakeTime();
  jest.setSystemTime(T0);
});
afterEach(() => jest.useRealTimers());

/** What the Bridge answers to a stop when it knows of no such run. */
const GONE: Partial<Record<BackendKind, string>> = {
  'claude-code': 'Claude run is no longer active',
  'deepseek-harness': 'DeepSeek Harness is no longer working on this conversation',
};

describe('a stop', () => {
  it('reaches the run of a message whose answer is not in yet', async () => {
    const { computer, done, key, queue, send, source } = await writing('codex');
    const answer = later<{ runId: string }>();
    computer.next = [answer.answer];
    const sending = send(1);
    await flush(200);
    await send(2);
    const stopping = source.ask('stop', { key });
    await flush(200);
    expect(computer.stops).toEqual([]);
    expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held' }]);
    answer.resolve({ runId: 'late' });
    expect(await sending).toEqual({ to: 'sent' });
    expect(await stopping).toEqual({});
    expect(computer.stops).toEqual([{ key: MAIN, runId: 'late' }]);
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('says what became of it', async () => {
    const { begins, computer, done, ends, key, send, source } = await writing('codex');
    const stop = () => why(source.ask('stop', { key }));
    expect(await stop()).toEqual({ say: 'error.justFinished' });
    expect(computer.stops).toEqual([]);
    await send(1);
    await begins('run-1');
    computer.next = [refusing(RUN_OVER), refusing('This task is running in Codex on your computer. Stop it there.'), lost, async () => undefined];
    expect(await stop()).toEqual({ say: 'error.justFinished' });
    expect(await stop()).toEqual({ say: 'error.runsIn', with: { app: 'Codex' } });
    expect(await stop()).toEqual({ say: 'error.uncertain' });
    expect(await stop()).toBeNull();
    await ends('run-1', { stopReason: 'cancelled' });
    expect(await stop()).toEqual({ say: 'error.justFinished' });
    expect(computer.stops).toHaveLength(4);
    await done();
  });

  it('does not touch what runs in another app', async () => {
    const { computer, done, key, source } = await writing('claude-code', { rows: {
      source: 'native', canContinue: false, continuationBlockedReason: 'in_use', continuationHolderApp: 'Claude', hasActiveRun: true } });
    expect(await why(source.ask('stop', { key }))).toEqual({ say: 'error.runsIn', with: { app: 'Claude' } });
    expect(computer.stops).toEqual([]);
    await done();
  });

  it.each<BackendKind>(['hermes', 'claude-code'])('looks once more after five seconds: %s', async (backend) => {
    const { begins, computer, conv, done, key, send, source, wait } = await writing(backend);
    computer.activeRun = { runId: 'run-1', text: '' };
    await send(1);
    await begins('run-1');
    await wait(3_000);
    computer.activeRun = undefined;
    const reads = computer.reads.length;
    await source.ask('stop', { key });
    await wait(4_000);
    expect((await conv()).live?.runId).toBe('run-1');
    expect(computer.reads).toHaveLength(reads);
    await wait(3_000);
    // Every read may start the program of Claude, so there only the end of the run is waited for.
    if (backend === 'claude-code') {
      expect(computer.reads).toHaveLength(reads);
      expect((await conv()).live?.runId).toBe('run-1');
    } else {
      expect(computer.reads[reads]).toMatchObject({ limit: 12, inUse: true });
      // Its end was never told, and the conversation is free all the same.
      expect(await conv()).toMatchObject({ route: { how: 'send' } });
      expect((await conv()).live).toBeUndefined();
      expect(await send(2)).toEqual({ to: 'sent' });
      expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(2)]);
    }
    await done();
  });

  it.each<BackendKind>(['claude-code', 'deepseek-harness'])('that finds no run frees the conversation of it: %s', async (backend) => {
    const { begins, computer, conv, done, key, queue, send, source, wait } = await writing(backend);
    await send(1);
    await begins('run-1');
    await send(2);
    computer.activeRun = undefined;
    const reads = computer.reads.length;
    computer.next = [refusing(GONE[backend]!)];
    expect(await why(source.ask('stop', { key }))).toEqual({ say: 'error.justFinished' });
    expect((await conv()).route).toMatchObject({ how: 'send' });
    expect(await send(3)).toEqual({ to: 'sent' });
    await wait(60_000);
    // What waited is held by the stop, and Claude is read once for the end of a run.
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(3)]);
    expect((await queue()).map(({ id, state }) => [id, state])).toEqual([[nonce(2), 'held']]);
    if (backend === 'claude-code') expect(computer.reads.length - reads).toBe(1);
    await done();
  });

  it('that finds no run says nothing of another one', async () => {
    const { begins, computer, conv, done, key, send, source } = await writing('claude-code');
    await send(1);
    await begins('run-1');
    computer.next = [async () => {
      await begins('run-2');
      throw new Error(GONE['claude-code']);
    }];
    expect(await why(source.ask('stop', { key }))).toEqual({ say: 'error.justFinished' });
    expect(await conv()).toMatchObject({ live: { runId: 'run-2' }, route: { how: 'wait' } });
    expect(await send(2)).toEqual({ to: 'waiting' });
    expect(computer.prompts).toHaveLength(1);
    await done();
  });
});

describe('a run whose end got lost', () => {
  it.each<BackendKind>(['codex', 'openclaw', 'claude-code'])('is over once the history does not know it, and one waiting message goes: %s', async (backend) => {
    const { begins, computer, conv, done, ends, key, list, queue, send, source, wait } = await writing(backend);
    await send(1);
    await begins('run-1');
    expect(await send(2)).toEqual({ to: 'waiting' });
    expect(await send(3)).toEqual({ to: 'waiting' });
    await list({ hasActiveRun: false, updatedAt: 30 });
    await wait(10_000);
    expect((await conv()).route).not.toMatchObject({ how: 'send' });
    expect(computer.prompts).toHaveLength(1);
    computer.activeRun = undefined;
    if (backend === 'claude-code') {
      await wait(60_000);
      // Nobody asks about Claude by a clock. The user opens the conversation again.
      expect(computer.prompts).toHaveLength(1);
      source.view(undefined);
      source.view(key, 'user');
      await wait(1_000);
      expect((await conv()).route).toMatchObject({ how: 'send' });
      expect((await queue()).map(({ state }) => state)).toEqual(['held', 'held']);
      expect(computer.prompts).toHaveLength(1);
    } else {
      for (let n = 0; n < 20 && computer.prompts.length < 2; n += 1) await wait(1_000);
      await begins('run-2');
      await wait(60_000);
      expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(2)]);
      await ends('run-2');
      // The first run does not come back with the end of the second.
      expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(2), nonce(3)]);
    }
    await done();
  });

  it('goes on when it gives a sign after all', async () => {
    const { begins, computer, conv, done, ends, say, send, wait } = await writing('hermes');
    await send(1);
    await begins('run-1');
    computer.activeRun = undefined;
    await wait(20_000);
    expect((await conv()).route).toMatchObject({ how: 'send' });
    computer.activeRun = { runId: 'run-1', text: 'Still' };
    await say({ type: 'agent_message_chunk', sessionKey: MAIN, runId: 'run-1', text: 'Still' });
    expect((await conv()).live?.runId).toBe('run-1');
    expect(await send(2)).toEqual({ to: 'waiting' });
    await ends('run-1');
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(2)]);
    await done();
  });
});

type Response = Parameters<NonNullable<AgentAdapter['questions']>['respond']>[2];
const form: AgentQuestion = {
  id: 'q', kind: 'form', title: 'Plan', message: '', expiresAtMs: null,
  fields: [
    { id: 'one', title: 'Where', options: [{ label: 'Here' }, { label: 'There' }], allowCustom: true, multiSelect: false },
    { id: 'many', title: 'Which', options: [{ label: 'A' }, { label: 'B' }], allowCustom: false, multiSelect: true },
  ],
} as unknown as AgentQuestion;
const question = (kind: string, more: object = {}) => ({ id: 'q', kind, title: 'Say', message: '', expiresAtMs: null, ...more }) as unknown as AgentQuestion;
const approval = (more: object = {}) => ({
  id: 'x', kind: 'exec', command: 'ls', expiresAtMs: null, decisions: ['allow-once', 'deny'], ...more }) as unknown as ApprovalRequest;

async function asked(backend: BackendKind, given: { question?: AgentQuestion; approval?: ApprovalRequest }) {
  const world = await writing(backend);
  const answers: unknown[][] = [];
  const next: Array<() => Promise<void>> = [];
  const take = (what: string) => async (...args: unknown[]) => {
    answers.push([what, ...args]);
    await next.shift()?.();
  };
  Object.assign(world.adapter, {
    questions: { respond: take('respond') },
    management: { approvals: { resolveExec: take('exec'), resolvePlugin: take('plugin') } },
  });
  if (given.question) await world.say({ type: 'question_requested', sessionKey: MAIN, question: given.question });
  if (given.approval) await world.say({ type: 'approval_requested', sessionKey: MAIN, approval: given.approval });
  const answer = (n: number, more: Partial<Params<'answer'>>) => world.source.ask('answer', {
    key: world.key, id: given.question ? 'q' : 'x', nonce: nonce(n), ...more });
  return { ...world, answer, answers, next };
}

describe('an answer', () => {
  it.each<[string, AgentQuestion, Record<string, string[]>, Response]>([
    ['a choice', question('select', { options: ['a', 'b'] }), { value: ['b'] }, { value: 'b' }],
    ['yes', question('confirm'), { value: ['yes'] }, { confirmed: true }],
    ['no', question('confirm'), { value: ['no'] }, { confirmed: false }],
    ['words', question('input'), { value: ['hi'] }, { value: 'hi' }],
    ['a form', form, { one: ['Elsewhere'], many: ['A', 'B'] }, { answers: { one: ['Elsewhere'], many: ['A', 'B'] } }],
  ])('%s goes once, as the backend takes it', async (_, given, answers, response) => {
    const world = await asked('pi', { question: given });
    expect((await world.conv()).asks).toHaveLength(1);
    expect(await Promise.all([world.answer(1, { answers }), world.answer(1, { answers })])).toEqual([{}, {}]);
    expect(await world.answer(1, { answers })).toEqual({});
    expect(world.answers).toEqual([['respond', MAIN, 'q', response]]);
    expect((await world.conv()).asks).toEqual([]);
    expect(await why(world.answer(2, { answers }))).toEqual({ say: 'error.handled' });
    expect(world.answers).toHaveLength(1);
    await world.done();
  });

  it('can be to stop the task instead', async () => {
    const world = await asked('codex', { question: form });
    expect(await world.answer(1, { dismiss: true })).toEqual({});
    expect(world.answers).toEqual([['respond', MAIN, 'q', { cancelled: true }]]);
    await world.done();
  });

  it('that was not offered goes nowhere', async () => {
    const world = await asked('codex', { question: form });
    const wrong: Record<string, string[]>[] = [
      { one: ['Here'] }, { one: ['Here', 'There'], many: ['A'] }, { one: ['Here'], many: ['C'] }, { one: [' '], many: ['A'] }];
    for (const answers of wrong) {
      expect(await why(world.answer(1, { answers }))).toEqual({ say: 'error.unsupported' });
    }
    expect(await why(world.answer(1, {}))).toEqual({ say: 'error.empty' });
    expect(world.answers).toEqual([]);
    await world.done();
    const other = await asked('codex', { approval: approval() });
    expect(await why(other.answer(1, { pick: 'always' }))).toEqual({ say: 'error.unsupported' });
    expect(await why(other.answer(1, {}))).toEqual({ say: 'error.unsupported' });
    expect(other.answers).toEqual([]);
    await other.done();
  });

  it.each([['once', 'allow-once'], ['deny', 'deny']] as const)('to an approval: %s', async (pick, decision) => {
    for (const kind of ['exec', 'plugin'] as const) {
      const world = await asked('openclaw', { approval: approval({ kind, title: 'Tool' }) });
      expect(await world.answer(1, { pick })).toEqual({});
      expect(world.answers).toEqual([[kind, 'x', decision]]);
      expect(world.reports.named('approvalResolved')).toEqual([{ kind, decision }]);
      await world.done();
    }
  });

  it('comes too late: expired, answered elsewhere, or refused as such', async () => {
    const world = await asked('codex', { approval: approval({ expiresAtMs: T0 + 5_000 }) });
    await world.wait(6_000);
    expect(await why(world.answer(1, { pick: 'once' }))).toEqual({ say: 'error.handled' });
    expect(world.answers).toEqual([]);
    await world.say({ type: 'approval_requested', sessionKey: MAIN, approval: approval() });
    world.next.push(refusing('Approval is no longer pending'));
    expect(await why(world.answer(1, { pick: 'once' }))).toEqual({ say: 'error.handled' });
    expect((await world.conv()).asks).toEqual([]);
    expect(world.answers).toHaveLength(1);
    await world.done();
  });

  it('is not given a second time while the first is on its way, nor when nobody knows what became of it', async () => {
    const world = await asked('codex', { approval: approval() });
    const first = later<void>();
    world.next.push(first.answer);
    const given = why(world.answer(1, { pick: 'once' }));
    await flush(200);
    expect(await why(world.answer(2, { pick: 'deny' }))).toEqual({ say: 'error.sendingPrevious' });
    first.reject(new Error('Request timed out'));
    expect(await given).toEqual({ say: 'error.uncertain' });
    expect(await why(world.answer(1, { pick: 'once' }))).toEqual({ say: 'error.uncertain' });
    expect(world.answers).toHaveLength(1);
    expect(world.reports.named('approvalResolved')).toEqual([]);
    await world.done();
  });

  it('is refused at once while the connection is down, and may be given again', async () => {
    const world = await asked('codex', { approval: approval() });
    world.adapter.emitState('offline', 'gone');
    await world.wait(20_000);
    expect(await why(world.answer(1, { pick: 'once' }))).toEqual({ say: 'error.offline' });
    expect(world.answers).toEqual([]);
    await world.done();
  });
});
