import AsyncStorage from '@react-native-async-storage/async-storage';

import { startOn } from '../chat/__fixtures__/memory-send-disk';
import { claimConversation } from '../chat/conversation-owner';
import { enqueueMessage, getMessageQueueStore, messageQueueScopeKey } from '../chat/messageQueue';
import { flush, session } from '../connection/__fixtures__/live-connections';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import { innerKey } from '@clawket/inbox';
import { fakeTime, setUp } from './__fixtures__/sources';
import { Computer, later, MAIN, nonce, REFUSED, refusing, said, T0, why, writing } from './__fixtures__/writing';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const MINUTE = 60_000;
const SCOPE = messageQueueScopeKey('alpha', MAIN);
const names = ({ prompts }: Computer) => prompts.map(({ nonce: id }) => id);

beforeEach(async () => {
  await AsyncStorage.clear();
  startOn(null);
  fakeTime();
  jest.setSystemTime(T0);
});
afterEach(() => jest.useRealTimers());

/** One message is answered, and `more` wait for it. */
async function busy(backend: Parameters<typeof writing>[0], more: number, options?: Parameters<typeof writing>[1]) {
  const world = await writing(backend, options);
  await world.send(1);
  await world.begins('run-1');
  for (let n = 2; n < 2 + more; n += 1) await world.send(n);
  return world;
}

describe('what waits', () => {
  it('goes also when nobody looks at the conversation, and while the app is in the background', async () => {
    const { computer, done, ends, source } = await busy('codex', 1, { isOpen: false });
    source.front(false);
    await ends('run-1');
    expect(names(computer)).toEqual([nonce(1), nonce(2)]);
    await done();
  });

  it('leaves an answer nobody has seen unread', async () => {
    for (const waits of [false, true]) {
      const { begins, computer, done, ends, list, send, seen, wait } = await writing('codex', { isOpen: false });
      await send(1);
      await begins('run-1');
      if (waits) await send(2);
      await wait(5_000);
      await list({ hasActiveRun: false, updatedAt: Date.now() });
      await ends('run-1', { message: { role: 'assistant', content: 'the answer' } });
      await wait(5_000);
      expect(names(computer)).toHaveLength(waits ? 2 : 1);
      expect(seen('alpha', 'item').at(-1)!.item).toMatchObject({ unread: true });
      // Whoever writes there has read it.
      if (waits) {
        await begins('run-2');
        await ends('run-2');
      }
      await send(3);
      await wait(1_000);
      expect(names(computer).at(-1)).toBe(nonce(3));
      expect(seen('alpha', 'item').at(-1)!.item).toMatchObject({ unread: false });
      await done();
      startOn(null);
      jest.setSystemTime(T0);
    }
  });

  it('goes to an own model only after the reply its list knows of, and is held when that is busy', async () => {
    const { adapter, computer, done, ends, list, queue, wait } = await busy('local-model', 2);
    adapter.emitState('reconnecting', 'network');
    adapter.emitState('ready');
    await list({ hasActiveRun: true, updatedAt: null });
    await wait(MINUTE);
    expect(names(computer)).toEqual([nonce(1)]);
    computer.next = [refusing('Model is busy')];
    await ends('run-1');
    await list({ hasActiveRun: false, updatedAt: null });
    await wait(MINUTE);
    expect(names(computer)).toEqual([nonce(1), nonce(2)]);
    expect(await queue()).toEqual([
      { id: nonce(2), text: 'message 2', state: 'held', held: { say: 'error.busy', with: { agent: 'alpha' } } },
      { id: nonce(3), text: 'message 3', state: 'held' },
    ]);
    await done();
  });

  it('does not go twice when its turn ends twice, or before the answer to the first is in', async () => {
    const { begins, computer, done, ends, send, wait } = await writing('codex');
    const answer = later<{ runId: string }>();
    computer.next = [answer.answer];
    const first = send(1);
    await flush(200);
    await send(2);
    await send(3);
    await begins('first');
    await ends('first');
    await ends('first');
    expect(names(computer)).toEqual([nonce(1)]);
    answer.resolve({ runId: 'first' });
    expect(await first).toEqual({ to: 'sent' });
    await flush(200);
    expect(names(computer)).toEqual([nonce(1), nonce(2)]);
    await wait(20_000);
    expect(names(computer)).toHaveLength(2);
    await done();
  });

  it('goes after half a minute when nothing was heard of the run before it, but never to Claude', async () => {
    for (const backend of ['pi', 'claude-code'] as const) {
      const { computer, done, queue, send, wait } = await writing(backend);
      await send(1);
      await send(2);
      await wait(29_000);
      expect(names(computer)).toHaveLength(1);
      await wait(5 * MINUTE);
      expect(names(computer)).toHaveLength(backend === 'pi' ? 2 : 1);
      if (backend === 'claude-code') expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held' }]);
      await done();
      startOn(null);
      jest.setSystemTime(T0);
    }
  });

  it('is held for Claude when only a list says that the turn is over', async () => {
    for (const backend of ['hermes', 'claude-code'] as const) {
      const { computer, done, list, queue, send, wait } = await writing(backend, { rows: { hasActiveRun: true } });
      expect(await send(1)).toEqual({ to: 'waiting' });
      await list({ hasActiveRun: false, updatedAt: 30 });
      await wait(MINUTE);
      expect(names(computer)).toEqual(backend === 'hermes' ? [nonce(1)] : []);
      expect(await queue()).toEqual(backend === 'hermes' ? [] : [{ id: nonce(1), text: 'message 1', state: 'held' }]);
      await done();
      startOn(null);
    }
  });

  it('is held for Claude when a list tells of another run after the good end it goes by', async () => {
    for (const backend of ['hermes', 'claude-code'] as const) {
      const { begins, computer, done, ends, list, queue, send, wait } = await writing(backend);
      await send(1);
      await begins('run-1');
      await ends('run-1');
      await wait(5_000);
      await list({ hasActiveRun: true, updatedAt: 30 });
      expect(await send(2)).toEqual({ to: 'waiting' });
      await list({ hasActiveRun: false, updatedAt: 31 });
      await wait(MINUTE);
      expect(names(computer)).toEqual(backend === 'hermes' ? [nonce(1), nonce(2)] : [nonce(1)]);
      expect(await queue()).toEqual(backend === 'hermes' ? [] : [{ id: nonce(2), text: 'message 2', state: 'held' }]);
      await done();
      startOn(null);
    }
  });

  it('goes to Claude also when the run ended before the answer to its message was in', async () => {
    const { begins, computer, done, ends, send } = await writing('claude-code');
    const answer = later<{ runId: string }>();
    computer.next = [answer.answer];
    const first = send(1);
    await flush(200);
    await send(2);
    await begins('first');
    await ends('first');
    answer.resolve({ runId: 'first' });
    await first;
    await flush(200);
    expect(names(computer)).toEqual([nonce(1), nonce(2)]);
    await done();
  });

  it('goes to Claude when the turn it waited for is heard to end over a new socket', async () => {
    const { adapter, computer, done, ends, list, wait } = await busy('claude-code', 1);
    await list({ hasActiveRun: true, updatedAt: 30 });
    adapter.emitState('reconnecting', 'network');
    adapter.emitState('ready');
    await wait(5_000);
    expect(names(computer)).toHaveLength(1);
    await list({ hasActiveRun: true, updatedAt: 31 });
    await ends('run-1');
    await list({ hasActiveRun: false, updatedAt: 32 });
    await wait(5_000);
    expect(names(computer)).toEqual([nonce(1), nonce(2)]);
    await done();
  });

  it('is held with the reason when the way is closed, and the row of the conversation says so', async () => {
    const { computer, done, ends, list, queue, seen, wait } = await busy('codex', 2);
    runtimeSettingsStatus.requirePermissions('alpha', MAIN);
    await list({ hasActiveRun: true, updatedAt: 30 });
    // The user may still confirm them before the turn is over.
    expect((await queue()).map(({ state }) => state)).toEqual(['waiting', 'waiting']);
    await ends('run-1');
    await wait(MINUTE);
    runtimeSettingsStatus.clearConnection('alpha');
    expect((await queue()).map(({ held }) => held)).toEqual([{ say: 'route.confirmSettings' }, { say: 'route.confirmSettings' }]);
    expect(seen('alpha', 'item').at(-1)!.item).toMatchObject({
      state: 'stuck', line: { say: 'stop.queueFailed', with: { why: { say: 'route.confirmSettings' } } } });
    expect(names(computer)).toHaveLength(1);
    await done();
  });

  it('is held when the official app has taken the conversation, and quits nothing', async () => {
    const { computer, done, ends, list, queue, wait } = await busy('codex', 1);
    await list({ source: 'native', canContinue: false, continuationBlockedReason: 'in_use', continuationHolderApp: 'ChatGPT' });
    await ends('run-1');
    await wait(MINUTE);
    expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held', held: { say: 'route.askFirst', with: { app: 'ChatGPT' } } }]);
    expect([names(computer).length, computer.quits.length]).toEqual([1, 0]);
    await done();
  });

  it('is held behind one the computer refuses', async () => {
    const { computer, done, ends, queue, wait } = await busy('deepseek-harness', 2);
    computer.next = [refusing(REFUSED)];
    await ends('run-1');
    await wait(MINUTE);
    expect(await queue()).toEqual([
      { id: nonce(2), text: 'message 2', state: 'held', held: { say: 'error.folderAccess' } },
      { id: nonce(3), text: 'message 3', state: 'held' },
    ]);
    expect(names(computer)).toEqual([nonce(1), nonce(2)]);
    await done();
  });

  it('is given back as one held message that says which guidance it replaces', async () => {
    const { computer, conv, done, ends, send, wait } = await busy('hermes', 1);
    await send(8, 'left', { as: 'steer' });
    await send(9, 'right', { as: 'steer' });
    await ends('run-1', { unappliedInput: 'left\nright' });
    const [back, next] = (await conv()).queued;
    expect(back).toMatchObject({
      text: 'left\nright', state: 'held', held: { say: 'note.givenBack', with: { agent: 'Hermes' } }, replaces: [nonce(8), nonce(9)] });
    expect(back!.nonce).toMatch(/^[A-Za-z0-9_-]{14,64}$/);
    // The one that waited goes on.
    expect(next).toBeUndefined();
    expect((await conv()).turns).toEqual([]);
    await wait(MINUTE);
    expect(names(computer)).toEqual([nonce(1), nonce(2)]);
    expect(computer.steers).toHaveLength(2);
    await done();
  });
});

describe('a native Thread of the same conversation', () => {
  it('is the only one that sends while it is there', async () => {
    const { computer, done, queue, reports, send, wait } = await writing('codex');
    const thread = claimConversation(SCOPE, 'thread');
    expect(await send(1)).toEqual({ to: 'waiting' });
    await wait(MINUTE);
    expect(names(computer)).toEqual([]);
    expect(await queue()).toEqual([{ id: nonce(1), text: 'message 1', state: 'waiting' }]);
    thread.release();
    await flush(200);
    expect(names(computer)).toEqual([nonce(1)]);
    expect(reports.named('chatMessageQueued')).toHaveLength(1);
    await done();
  });

  it('gets the whole queue held when one message of it is, and gives it back message by message', async () => {
    const { computer, done, ends, key, queue, send, source, wait } = await busy('codex', 1);
    await source.ask('stop', { key });
    await ends('run-1', { stopReason: 'cancelled' });
    const thread = claimConversation(SCOPE, 'thread');
    expect(await send(3)).toEqual({ to: 'waiting' });
    expect(getMessageQueueStore().read(SCOPE).held).toBe(true);
    thread.release();
    await wait(MINUTE);
    expect((await queue()).map(({ state }) => state)).toEqual(['held', 'held']);
    expect(names(computer)).toHaveLength(1);
    await done();
  });

  it('leaves behind what it kept itself, and that goes under its own name', async () => {
    const { computer, done, key, queue, source } = await writing('openclaw');
    getMessageQueueStore().update(SCOPE, (state) => enqueueMessage(state, { id: 'usr_1800000000000_qabc', text: 'typed there', images: [], createdAt: T0 }));
    await flush(200);
    expect(names(computer)).toEqual(['usr_1800000000000_qabc']);
    expect(await queue()).toEqual([]);
    expect(await why(source.ask('release', { key, nonce: 'usr_1800000000000_qabc' }))).toEqual({ say: 'error.uncertain' });
    await done();
  });
});

it('a waiting message of a watched connection goes out over its own computer', async () => {
  const computers = { alpha: new Computer(), beta: new Computer() };
  const world = await setUp({ ids: ['alpha', 'beta'], backends: { alpha: 'codex', beta: 'hermes' } });
  const attach = (id: 'alpha' | 'beta') => world.adaptersOf(id).forEach((adapter) => (
    computers[id].attach(adapter, (one) => world.coordinator.getAdapter(id) === one)));
  attach('alpha');
  await flush(400);
  attach('beta');
  await world.open('alpha', 'beta');
  const [beta] = world.adaptersOf('beta');
  beta!.emitSessions([session('beta', { hasActiveRun: true })]);
  await flush(200);
  const key = innerKey('hermes', MAIN);
  world.source('alpha').view(innerKey('codex', MAIN), 'user');
  expect(await world.source('beta').ask('send', { key, text: 'later', nonce: nonce(1) })).toEqual({ to: 'waiting' });
  beta!.emitSessions([session('beta', { hasActiveRun: false, updatedAt: 30 })]);
  for (let n = 0; n < 40; n += 1) {
    jest.advanceTimersByTime(500);
    await flush(100);
  }
  expect(names(computers.beta)).toEqual([nonce(1)]);
  expect(names(computers.alpha)).toEqual([]);
  expect([...computers.alpha.misplaced, ...computers.beta.misplaced]).toEqual([]);
  expect(world.coordinator.getSnapshot().activeConnectionId).toBe('alpha');
  await world.end();
});

/** Beta has answered message 1. Message 2 stands in the line of the broker, because a native page keeps alpha in use. */
async function inLine(backend: 'claude-code' | 'hermes') {
  const computers = { alpha: new Computer(), beta: new Computer() };
  const world = await setUp({ ids: ['alpha', 'beta'], backends: { alpha: 'codex', beta: backend } });
  for (const id of ['alpha', 'beta'] as const) {
    world.adaptersOf(id).forEach((adapter) => computers[id].attach(adapter, (one) => world.coordinator.getAdapter(id) === one));
    await flush(400);
  }
  await world.open('alpha', 'beta');
  const [beta] = world.adaptersOf('beta');
  const source = world.source('beta');
  const wait = async (seconds: number) => {
    for (let n = 0; n < seconds; n += 1) {
      jest.advanceTimersByTime(1_000);
      await flush(60);
    }
  };
  const ask = async (n: number) => {
    const sent = source.ask('send', { key: innerKey(backend, MAIN), text: `message ${n}`, nonce: nonce(n) });
    await wait(1);
    return sent;
  };
  expect(await ask(1)).toEqual({ to: 'sent' });
  beta!.emitUpdate({ type: 'run_started', sessionKey: MAIN, runId: 'run-1' });
  expect(await ask(2)).toEqual({ to: 'waiting' });
  const unpin = world.sources.broker.pin('alpha');
  await wait(5);
  beta!.emitUpdate({ type: 'run_finished', sessionKey: MAIN, runId: 'run-1', stopReason: 'end_turn' });
  await wait(60);
  expect(names(computers.beta)).toEqual([nonce(1)]);
  return {
    beta: beta!, computer: computers.beta, source, wait,
    lose: () => {
      beta!.emitState('reconnecting', 'network');
      beta!.emitState('ready');
    },
    open: async () => {
      unpin();
      await wait(60);
    },
    held: () => getMessageQueueStore().read(messageQueueScopeKey('beta', MAIN)).items.map(({ held }) => held),
    done: async () => {
      expect([...computers.alpha.misplaced, ...computers.beta.misplaced]).toEqual([]);
      expect(names(computers.alpha)).toEqual([]);
      await world.end();
    },
  };
}

describe('a message that waits in the line of the broker', () => {
  it('goes to Claude when nothing has happened since the turn it waited for', async () => {
    const { computer, done, open } = await inLine('claude-code');
    await open();
    expect(names(computer)).toEqual([nonce(1), nonce(2)]);
    await done();
  });

  it.each(['front', 'back'] as const)('is held for Claude when its connection was lost meanwhile, with the app in the %s', async (where) => {
    for (const backend of ['hermes', 'claude-code'] as const) {
      const { computer, done, held, lose, open, source, wait } = await inLine(backend);
      if (where === 'back') source.front(false);
      lose();
      await wait(5);
      await open();
      source.front(true);
      await wait(60);
      expect(names(computer)).toEqual(backend === 'hermes' ? [nonce(1), nonce(2)] : [nonce(1)]);
      expect(held()).toEqual(backend === 'hermes' ? [] : [true]);
      await done();
      startOn(null);
    }
  });

  it.each(['front', 'back'] as const)('is held for Claude when a list told of another run meanwhile, with the app in the %s', async (where) => {
    const { beta, computer, done, held, open, source, wait } = await inLine('claude-code');
    if (where === 'back') source.front(false);
    beta.emitSessions([session('beta', { hasActiveRun: true, updatedAt: 40 })]);
    await wait(1);
    beta.emitSessions([session('beta', { hasActiveRun: false, updatedAt: 41 })]);
    await wait(1);
    await open();
    source.front(true);
    await wait(5);
    expect(names(computer)).toEqual([nonce(1)]);
    expect(held()).toEqual([true]);
    await done();
  });
});

it('a message of the past is not taken for a new row', async () => {
  const { begins, computer, conv, done, ends, send, wait } = await writing('codex');
  computer.messages = [said('u0', 'user', 'old'), said('a0', 'assistant', 'answer')];
  await begins('x');
  await ends('x');
  await wait(3_000);
  await send(1, 'old');
  await begins('run-1');
  computer.messages = [...computer.messages, said('u1', 'user', 'old'), said('a1', 'assistant', 'again')];
  await ends('run-1');
  await wait(3_000);
  expect((await conv()).turns.map(({ me }) => me?.nonce)).toEqual([undefined, nonce(1)]);
  await done();
});
