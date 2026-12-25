import AsyncStorage from '@react-native-async-storage/async-storage';
import { resolveCapabilities, type BackendKind } from '@clawket/agent-protocol';

import { MemorySendDisk, startOn } from '../chat/__fixtures__/memory-send-disk';
import { flush } from '../connection/__fixtures__/live-connections';
import { fakeTime } from './__fixtures__/sources';
import { BACKENDS, later, lost, MAIN, nonce, pass, REFUSED, refusing, RUN_OVER, said, T0, why, writing } from './__fixtures__/writing';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const TWO_MINUTES = 120_000;
/** These keep the name of a message in their history. OpenClaw adds an ending to it. */
const nameIn = (backend: BackendKind, id: string) => (backend === 'openclaw' ? { idempotencyKey: `${id}:user` } : {});
const steers = (backend: BackendKind) => resolveCapabilities(backend).steer === true;

let disk: MemorySendDisk;
beforeEach(async () => {
  await AsyncStorage.clear();
  disk = new MemorySendDisk();
  startOn(disk);
  fakeTime();
  jest.setSystemTime(T0);
});
afterEach(() => {
  startOn(null);
  jest.useRealTimers();
});

describe.each(BACKENDS)('%s', (backend) => {
  it('gets a message once, and its row carries the nonce however late it arrives', async () => {
    const { computer, conv, done, ends, begins, reports, send } = await writing(backend);
    expect(await send(1, 'hello')).toEqual({ to: 'sent' });
    expect(computer.prompts).toEqual([{ key: MAIN, text: 'hello', nonce: nonce(1), files: 0 }]);
    await begins('run-1');
    await ends('run-1');
    await pass(3_000);
    expect((await conv()).turns).toEqual([]);
    computer.messages = [said('u1', 'user', 'hello', nameIn(backend, nonce(1))), said('a1', 'assistant', 'hi')];
    await begins('run-x');
    await ends('run-x');
    await pass(3_000);
    expect((await conv()).turns[0]!.me).toMatchObject({ text: 'hello', nonce: nonce(1) });
    expect(reports.named('chatSendTapped')).toHaveLength(1);
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('is told apart by nonce when the same text goes twice', async () => {
    const { begins, computer, conv, done, ends, send } = await writing(backend);
    await send(1, 'again');
    await begins('run-1');
    computer.messages = [said('u1', 'user', 'again', nameIn(backend, nonce(1))), said('a1', 'assistant', 'one')];
    await ends('run-1');
    await pass(3_000);
    await send(2, 'again');
    await begins('run-2');
    computer.messages = [...computer.messages, said('u2', 'user', 'again', nameIn(backend, nonce(2))), said('a2', 'assistant', 'two')];
    await ends('run-2');
    await pass(3_000);
    expect(computer.prompts.map(({ nonce: id, text }) => [id, text])).toEqual([[nonce(1), 'again'], [nonce(2), 'again']]);
    expect((await conv()).turns.map(({ me }) => me?.nonce)).toEqual([nonce(1), nonce(2)]);
    await done();
  });

  it('gets nothing while the connection is down, and the same nonce can go later', async () => {
    const { adapter, computer, done, send, source } = await writing(backend);
    const { prompt } = adapter;
    adapter.prompt = () => { throw Object.assign(new Error('Not ready'), { code: 'bridge_offline' }); };
    expect(await why(send(1))).not.toBeNull();
    expect(await source.ask('fate', { nonces: [nonce(1)] })).toEqual({ [nonce(1)]: { state: 'unknown' } });
    adapter.prompt = prompt;
    expect(computer.prompts).toHaveLength(0);
    expect(await send(1)).toEqual({ to: 'sent' });
    expect(computer.prompts).toHaveLength(1);
    adapter.emitState('offline', 'gone');
    await pass(20_000);
    expect(await why(send(2))).toEqual({ say: 'error.offline' });
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('refuses a message: it is held with the reason, and goes again only when the user says so', async () => {
    const { computer, done, queue, reports, send, source, key, wait } = await writing(backend);
    computer.next = [refusing(REFUSED)];
    expect(await send(1)).toEqual({ to: 'waiting' });
    expect(await queue()).toEqual([{ id: nonce(1), text: 'message 1', state: 'held', held: { say: 'error.folderAccess' } }]);
    await wait(TWO_MINUTES);
    expect(computer.prompts).toHaveLength(1);
    expect(reports.named('chatQueueHeld')).toEqual([{ reason: 'send_failed', queue_length: 1 }]);
    await source.ask('release', { key, nonce: nonce(1) });
    await flush(200);
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(1)]);
    expect(await queue()).toEqual([]);
    expect(await source.ask('fate', { nonces: [nonce(1)] })).toMatchObject({ [nonce(1)]: { state: 'done', to: 'sent' } });
    await done();
  });

  it('may have got a message whose answer is lost: nothing is sent again by itself', async () => {
    const { computer, conv, done, queue, send, source, wait } = await writing(backend);
    const answer = later<never>();
    computer.next = [answer.answer];
    const first = send(1);
    await flush(200);
    expect(await send(2)).toEqual({ to: 'waiting' });
    answer.reject(new Error('Request timed out'));
    expect(await first).toEqual({ to: 'unsure' });
    expect((await conv()).unsure).toEqual([{ nonce: nonce(1), text: 'message 1', at: T0 }]);
    expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held' }]);
    await wait(TWO_MINUTES);
    expect(await send(1)).toEqual({ to: 'unsure' });
    expect(await source.ask('fate', { nonces: [nonce(1)] })).toMatchObject({ [nonce(1)]: { state: 'done', to: 'unsure' } });
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('gets one message for a nonce that is used again', async () => {
    const { computer, done, send } = await writing(backend);
    const answer = later<{ runId: string }>();
    computer.next = [answer.answer];
    const both = Promise.all([send(1), send(1)]);
    await flush(200);
    expect(computer.prompts).toHaveLength(1);
    answer.resolve({ runId: 'r' });
    expect(await both).toEqual([{ to: 'sent' }, { to: 'sent' }]);
    expect(await send(1)).toEqual({ to: 'sent' });
    expect(await send(1, 'another text')).toEqual({ to: 'sent' });
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('gets nothing again after the app was killed while sending', async () => {
    const before = await writing(backend);
    before.computer.next = [() => new Promise(() => undefined)];
    void before.send(1);
    await flush(200);
    expect(await before.send(2)).toEqual({ to: 'waiting' });
    expect(before.computer.prompts).toHaveLength(1);
    const killed = disk.snapshot();
    await before.done();

    startOn(killed);
    const { computer, conv, done, queue, send, wait } = await writing(backend);
    await wait(TWO_MINUTES);
    expect((await conv()).unsure).toMatchObject([{ nonce: nonce(1), text: 'message 1' }]);
    expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held' }]);
    expect(await send(1)).toEqual({ to: 'unsure' });
    expect(await send(2)).toEqual({ to: 'waiting' });
    expect(computer.prompts).toHaveLength(0);
    await done();
  });

  it('gets what waits after the turn, one for each', async () => {
    const { begins, computer, done, ends, queue, reports, send, wait } = await writing(backend);
    await send(1);
    await begins('run-1');
    expect(await send(2)).toEqual({ to: 'waiting' });
    expect(await send(3)).toEqual({ to: 'waiting' });
    await wait(TWO_MINUTES);
    expect(computer.prompts).toHaveLength(1);
    await ends('run-1');
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(2)]);
    expect(await queue()).toEqual([{ id: nonce(3), text: 'message 3', state: 'waiting' }]);
    await begins('run-2');
    await ends('run-2');
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(2), nonce(3)]);
    await begins('run-3');
    await ends('run-3');
    await wait(TWO_MINUTES);
    expect(computer.prompts).toHaveLength(3);
    expect(reports.named('chatQueuedMessageDelivered')).toHaveLength(2);
    await done();
  });

  it('is stopped: what waits is held, and each goes only when it is released', async () => {
    const { begins, computer, done, ends, key, queue, send, source, wait } = await writing(backend);
    await send(1);
    await begins('run-1');
    await send(2);
    await send(3);
    expect(await source.ask('stop', { key })).toEqual({});
    expect(computer.stops).toEqual([{ key: MAIN, runId: 'run-1' }]);
    await ends('run-1', { stopReason: 'cancelled' });
    await wait(TWO_MINUTES);
    expect((await queue()).map(({ state }) => state)).toEqual(['held', 'held']);
    expect(computer.prompts).toHaveLength(1);
    await source.ask('release', { key, nonce: nonce(3) });
    await flush(200);
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(3)]);
    await begins('run-2');
    await ends('run-2');
    await wait(TWO_MINUTES);
    expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held' }]);
    expect(computer.prompts).toHaveLength(2);
    await done();
  });

  it('holds what waits when the reply failed', async () => {
    const { begins, computer, done, ends, queue, send, wait } = await writing(backend);
    await send(1);
    await begins('run-1');
    await send(2);
    await ends('run-1', { stopReason: 'error' });
    await wait(TWO_MINUTES);
    expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held' }]);
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('is never sent a guidance as a message', async () => {
    const { begins, computer, conv, done, ends, send, wait } = await writing(backend);
    await send(1);
    await begins('run-1');
    if (steers(backend)) {
      expect((await conv()).route).toMatchObject({ how: 'steer' });
      computer.next = [refusing(RUN_OVER)];
      expect(await why(send(2, 'left', { as: 'steer' }))).toEqual({ say: 'error.justFinished' });
      expect(await send(3, 'right', { as: 'steer' })).toEqual({ to: 'steered' });
      expect((await conv()).turns.at(-1)!.me).toMatchObject({ text: 'right', nonce: nonce(3), wait: 'steered' });
      computer.next = [lost];
      expect(await send(4, 'lost', { as: 'steer' })).toEqual({ to: 'unsure' });
    } else expect(await send(3, 'right', { as: 'steer' })).toEqual({ to: 'waiting' });
    await ends('run-1', { stopReason: 'cancelled' });
    expect(await why(send(5, 'late', { as: 'steer' }))).toEqual({ say: 'error.justFinished' });
    await wait(TWO_MINUTES);
    expect(computer.steers.map(({ text }) => text)).toEqual(steers(backend) ? ['left', 'right', 'lost'] : []);
    expect(computer.prompts).toHaveLength(1);
    await done();
  });
});
