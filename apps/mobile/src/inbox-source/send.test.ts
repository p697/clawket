import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SessionDescriptor } from '@clawket/agent-protocol';

import { MemorySendDisk, startOn } from '../chat/__fixtures__/memory-send-disk';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import { flush } from '../connection/__fixtures__/live-connections';
import { ChatCacheService } from '../services/chat-cache';
import { fakeTime } from './__fixtures__/sources';
import { later, lost, MAIN, nonce, picture, REFUSED, refusing, said, T0, why, writing } from './__fixtures__/writing';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

/** Another program has the conversation. */
const held = (more: Partial<SessionDescriptor> = {}): Partial<SessionDescriptor> => ({
  source: 'native', canContinue: false, continuationBlockedReason: 'in_use', continuationHolderApp: 'ChatGPT', ...more });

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

describe('through the queue of the official app', () => {
  it('goes as text only, and shows as accepted until the history has it', async () => {
    const { computer, conv, done, list, send, wait } = await writing('codex', { rows: held({ canQueue: true }) });
    expect(await why(send(1, 'look', { files: [picture] }))).toEqual({ say: 'error.textOnly', with: { app: 'ChatGPT' } });
    expect(computer.queued).toEqual([]);
    expect(await send(1, 'look')).toEqual({ to: 'official' });
    expect((await conv()).turns.map(({ me }) => me)).toEqual([{ text: 'look', at: T0, nonce: nonce(1), wait: 'official' }]);
    computer.messages = [said('u1', 'user', 'look')];
    await wait(1_000);
    await list(held({ canQueue: true, updatedAt: 30 }));
    await wait(20_000);
    const { me } = (await conv()).turns[0]!;
    expect(me).toMatchObject({ text: 'look', nonce: nonce(1) });
    expect(computer.queued).toEqual([nonce(1)]);
    expect(computer.prompts).toHaveLength(0);
    await done();
  });

  it('may not have arrived once nothing runs and it is not there', async () => {
    const { computer, conv, done, ends, begins, seen, send, wait } = await writing('codex', { rows: held({ canQueue: true }) });
    await send(1, 'look');
    await begins('theirs');
    await wait(15_000);
    await ends('theirs');
    await wait(5_000);
    expect((await conv()).turns).toEqual([]);
    expect((await conv()).unsure).toMatchObject([{ nonce: nonce(1), text: 'look' }]);
    expect(seen('alpha', 'sent')).toEqual([{ t: 'sent', key: expect.any(String), nonce: nonce(1), to: 'unsure' }]);
    expect([computer.queued.length, computer.prompts.length]).toEqual([1, 0]);
    await done();
  });

  it('says what a receipt says, and puts nothing in there twice', async () => {
    const { computer, done, queue, send, wait } = await writing('codex', { rows: held({ canQueue: true }) });
    computer.next = [
      async () => ({ status: 'rejected', reason: 'full' }),
      async () => ({ status: 'rejected', reason: 'not_open' }),
      async () => ({ status: 'unknown' }),
      lost,
    ];
    expect(await why(send(1))).toEqual({ say: 'error.queueFull' });
    expect(await why(send(1))).toEqual({ say: 'error.notAccepted', with: { app: 'ChatGPT' } });
    expect(await send(1)).toEqual({ to: 'unsure' });
    expect(await send(1)).toEqual({ to: 'unsure' });
    expect(await send(2)).toEqual({ to: 'unsure' });
    await wait(120_000);
    expect(computer.queued).toEqual([nonce(1), nonce(1), nonce(1), nonce(2)]);
    expect(computer.prompts).toHaveLength(0);
    expect(await queue()).toEqual([]);
    await done();
  });
});

describe('a conversation the ChatGPT app holds', () => {
  const agreed = { agree: 'quit' as const };

  it('is not touched without the agreement of the user', async () => {
    const { computer, done, send, wait } = await writing('codex', { rows: held() });
    expect(await why(send(1))).toEqual({ say: 'route.askFirst', with: { app: 'ChatGPT' } });
    expect(await why(send(1, 'x', { agree: 'release' }))).toEqual({ say: 'route.askFirst', with: { app: 'ChatGPT' } });
    await wait(60_000);
    expect([computer.quits.length, computer.prompts.length]).toEqual([0, 0]);
    await done();
  });

  it('is asked for once, and the message goes when the app is gone', async () => {
    const { computer, done, list, reports, send, wait } = await writing('codex', { rows: held() });
    const sending = send(1, 'go on', agreed);
    await flush(200);
    expect(await why(send(2, 'and', agreed))).toEqual({ say: 'error.sendingPrevious' });
    expect([computer.quits, computer.prompts]).toEqual([[MAIN], []]);
    await list({ source: 'native', canContinue: true });
    expect(await sending).toEqual({ to: 'sent' });
    await wait(60_000);
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1)]);
    expect(reports.named('nativeHolderRelease')).toEqual([{ backend: 'codex', result: 'released' }]);
    await done();
  });

  it.each([['busy', 'error.appBusy'], ['did_not_quit', 'error.appStayed'], ['not_quittable', 'error.appStayed'], ['failed', 'error.appStayed']])(
    'says so when it does not quit: %s', async (reason, say) => {
      const { computer, done, send, wait } = await writing('codex', { rows: held() });
      computer.next = [async () => ({ released: false, reason })];
      expect(await why(send(1, 'go on', agreed))).toEqual({ say, with: { app: 'ChatGPT' } });
      await wait(60_000);
      expect([computer.quits.length, computer.prompts.length]).toEqual([1, 0]);
      await done();
    });

  it('sends nothing when the computer goes on saying that it is held', async () => {
    const { computer, done, send, wait } = await writing('codex', { rows: held() });
    const refused = why(send(1, 'go on', agreed));
    await wait(11_000);
    expect(await refused).toEqual({ say: 'error.heldBy', with: { app: 'ChatGPT' } });
    expect([computer.quits.length, computer.prompts.length]).toEqual([1, 0]);
    await done();
  });

  it('is left alone while a task runs in it', async () => {
    const { computer, done, send } = await writing('codex', { rows: held({ hasActiveRun: true }) });
    expect(await send(1, 'go on', agreed)).toEqual({ to: 'waiting' });
    expect([computer.quits.length, computer.prompts.length]).toEqual([0, 0]);
    await done();
  });
});

describe('Claude Code', () => {
  it('never gets a message for a conversation its own app holds', async () => {
    const { computer, conv, done, send, wait } = await writing('claude-code', { rows: held({ continuationHolderApp: 'Claude' }) });
    expect((await conv()).route).toMatchObject({ how: 'no', copy: true });
    for (const agree of [undefined, 'quit', 'release'] as const) {
      expect(await why(send(1, 'x', agree ? { agree } : {}))).toEqual({ say: 'route.openIn', with: { app: 'Claude' } });
    }
    await wait(60_000);
    expect([computer.quits.length, computer.prompts.length]).toEqual([0, 0]);
    await done();
  });

  it('is contacted for a message exactly once, and read once after its turn', async () => {
    const { adapter, begins, computer, done, ends, send, wait } = await writing('claude-code');
    const [reads, contacts] = [computer.reads.length, adapter.contacts.length];
    await send(1);
    await wait(20_000);
    await begins('run-1');
    await wait(60_000);
    await ends('run-1');
    await wait(60_000);
    expect(computer.prompts).toHaveLength(1);
    expect(computer.reads.length - reads).toBe(1);
    expect(adapter.contacts.slice(contacts)).toEqual([]);
    await done();
  });
});

describe('the order', () => {
  it('goes behind what waits, but releases nothing that is held', async () => {
    const { begins, computer, done, ends, key, queue, send, source } = await writing('codex');
    await send(1);
    await begins('run-1');
    await send(2);
    await source.ask('stop', { key });
    await ends('run-1', { stopReason: 'cancelled' });
    expect(await send(3)).toEqual({ to: 'sent' });
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(1), nonce(3)]);
    expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held' }]);
    await done();
  });

  it('refuses the eleventh that would have to wait', async () => {
    const { begins, computer, done, queue, send } = await writing('hermes');
    await send(1);
    await begins('run-1');
    for (let n = 2; n <= 11; n += 1) expect(await send(n)).toEqual({ to: 'waiting' });
    expect(await why(send(12))).toEqual({ say: 'error.queueFull' });
    expect(await queue()).toHaveLength(10);
    expect(computer.prompts).toHaveLength(1);
    await done();
  });
});

describe('what the user takes back', () => {
  it('comes back as text, once', async () => {
    const { begins, computer, done, ends, key, queue, send, source, wait } = await writing('pi');
    await send(1);
    await begins('run-1');
    await send(2, 'not this');
    expect(await source.ask('unqueue', { key, nonce: nonce(2) })).toEqual({ text: 'not this' });
    expect(await why(source.ask('unqueue', { key, nonce: nonce(2) }))).toEqual({ say: 'error.handled' });
    expect(await why(source.ask('release', { key, nonce: nonce(2) }))).toEqual({ say: 'error.handled' });
    expect(await why(send(2, 'not this'))).toEqual({ say: 'error.handled' });
    await ends('run-1');
    await wait(60_000);
    expect(await queue()).toEqual([]);
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('does not come back once it is on its way, and its pictures stay with it', async () => {
    const { begins, computer, done, ends, key, queue, send, source } = await writing('pi');
    await send(1);
    await begins('run-1');
    await send(2, 'this one', { files: [picture] });
    expect(await why(source.ask('unqueue', { key, nonce: nonce(2) }))).toEqual({ say: 'error.unsupported' });
    const answer = later<{ runId: string }>();
    computer.next = [answer.answer];
    await ends('run-1');
    expect(await queue()).toEqual([{ id: nonce(2), text: 'this one', state: 'sending' }]);
    expect(await why(source.ask('unqueue', { key, nonce: nonce(2) }))).toEqual({ say: 'error.uncertain' });
    expect(await why(source.ask('release', { key, nonce: nonce(2) }))).toEqual({ say: 'error.uncertain' });
    answer.resolve({ runId: 'run-2' });
    await flush(200);
    expect(await why(source.ask('release', { key, nonce: nonce(2) }))).toEqual({ say: 'error.uncertain' });
    expect(computer.prompts.map(({ files, nonce: id }) => [id, files])).toEqual([[nonce(1), 0], [nonce(2), 1]]);
    await done();
  });

  it('never goes after it was let go of, not even one nobody has heard of', async () => {
    const { computer, done, send, source } = await writing('hermes');
    expect(await source.ask('forget', { nonce: nonce(7) })).toEqual({});
    expect(await source.ask('fate', { nonces: [nonce(7)] })).toEqual({ [nonce(7)]: { state: 'closed' } });
    expect(await why(send(7))).toEqual({ say: 'error.handled' });
    const answer = later<never>();
    computer.next = [answer.answer];
    const sending = why(send(1));
    await flush(200);
    await source.ask('forget', { nonce: nonce(1) });
    answer.reject(new Error(REFUSED));
    expect(await sending).toEqual({ say: 'error.handled' });
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('is not shown again when it may not have arrived, also not after a restart', async () => {
    await ChatCacheService.saveMessages({ gatewayConfigId: 'alpha', agentId: 'main', sessionKey: MAIN }, [
      { id: 'q', role: 'user', text: 'asked', timestampMs: T0 - 2_000 },
      { id: 'old', role: 'user', text: 'lost long ago', timestampMs: T0 - 1_000, idempotencyKey: nonce(8), sendUncertain: true },
    ]);
    const first = await writing('hermes');
    first.computer.next = [lost];
    await first.send(1);
    expect((await first.conv()).unsure.map(({ nonce: id }) => id)).toEqual([nonce(8), nonce(1)]);
    await first.source.ask('forget', { key: first.key, nonce: nonce(8) });
    await first.source.ask('forget', { nonce: nonce(1) });
    expect((await first.conv()).unsure).toEqual([]);
    await first.done();
    startOn(disk.snapshot());
    const second = await writing('hermes');
    expect((await second.conv()).unsure).toEqual([]);
    expect(await ChatCacheService.getTimelinePage('alpha', 'main', MAIN, { pageSize: 50 })).toMatchObject({ messages: [{ text: 'asked' }] });
    expect(second.computer.prompts).toHaveLength(0);
    await second.done();
  });
});

describe('what became of it', () => {
  it('is settled by its row in the history, and by nothing less', async () => {
    const { begins, computer, conv, done, ends, seen, send, source, wait } = await writing('openclaw');
    computer.next = [lost];
    await send(1);
    computer.messages = [said('u0', 'user', 'message 1')];
    await begins('x');
    await ends('x');
    await wait(3_000);
    expect((await conv()).unsure).toHaveLength(1);
    computer.messages = [said('u0', 'user', 'message 1'), said('u1', 'user', 'message 1', { idempotencyKey: `${nonce(1)}:user` })];
    await begins('y');
    await ends('y');
    await wait(3_000);
    expect((await conv()).unsure).toEqual([]);
    expect(seen('alpha', 'sent')).toMatchObject([{ nonce: nonce(1), to: 'sent' }]);
    expect(await source.ask('fate', { nonces: [nonce(1), nonce(2)] }))
      .toEqual({ [nonce(1)]: { state: 'done', to: 'sent', key: expect.any(String) }, [nonce(2)]: { state: 'unknown' } });
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('stays open when the computer only says that it has it', async () => {
    const { computer, conv, done, send, source } = await writing('codex');
    computer.next = [lost];
    await send(1);
    computer.recorded.add(nonce(1));
    expect(await source.ask('fate', { nonces: [nonce(1)] })).toMatchObject({ [nonce(1)]: { state: 'done', to: 'unsure' } });
    expect((await conv()).unsure).toMatchObject([{ nonce: nonce(1), received: true }]);
    expect(await send(1)).toEqual({ to: 'unsure', received: true });
    expect(computer.prompts).toHaveLength(1);
    await done();
  });
});

describe('what cannot go', () => {
  it('is refused before anything is written', async () => {
    const { computer, done, send, source } = await writing('claude-code');
    expect(await why(send(1, '  '))).toEqual({ say: 'error.empty' });
    expect(await why(send(1, 'x', { nonce: 'short' }))).toEqual({ say: 'error.unsupported' });
    expect(await why(send(1, 'x', { files: [{ name: 'a', mime: 'image/png', pic: 'handle' }] }))).toEqual({ say: 'error.unsupported' });
    expect(await why(source.ask('send', { key: 'claude-code/nowhere', text: 'x', nonce: nonce(1) }))).toEqual({ say: 'route.gone' });
    runtimeSettingsStatus.requirePermissions('alpha', MAIN);
    expect(await why(send(1))).toEqual({ say: 'route.confirmSettings' });
    runtimeSettingsStatus.clearConnection?.('alpha');
    expect(computer.prompts).toHaveLength(0);
    await done();
  });

  it('waits for the user when this phone cannot write down that it goes', async () => {
    const { begins, computer, done, ends, queue, send, wait } = await writing('hermes');
    await send(1);
    await begins('run-1');
    await send(2);
    disk.full = true;
    await ends('run-1');
    await wait(60_000);
    expect(await queue()).toEqual([{ id: nonce(2), text: 'message 2', state: 'held', held: { say: 'error.other' } }]);
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('needs its attachments', async () => {
    const before = await writing('hermes');
    before.computer.next = [refusing(REFUSED)];
    await before.send(1, 'see', { files: [picture] });
    const killed = disk.snapshot();
    await before.done();
    startOn(killed);
    const { computer, done, key, queue, source } = await writing('hermes');
    await source.ask('release', { key, nonce: nonce(1) });
    await flush(200);
    expect(await queue()).toEqual([{ id: nonce(1), text: 'see', state: 'held', held: { say: 'error.uploadGone' } }]);
    expect(computer.prompts).toHaveLength(0);
    await done();
  });
});

it('guides the run the user saw, never the one after it', async () => {
  const { adapter, begins, computer, conv, done, send } = await writing('hermes');
  await send(1);
  await begins('run-1');
  expect((await conv()).route).toMatchObject({ how: 'steer' });
  const guided = why(send(2, 'left', { as: 'steer' }));
  adapter.emitUpdate({ type: 'run_finished', sessionKey: MAIN, runId: 'run-1', stopReason: 'end_turn' });
  adapter.emitUpdate({ type: 'run_started', sessionKey: MAIN, runId: 'run-2' });
  expect(await guided).toEqual({ say: 'error.justFinished' });
  expect([computer.steers, computer.prompts.length]).toEqual([[], 1]);
  await done();
});
