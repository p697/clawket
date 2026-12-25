import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BackendKind } from '@clawket/agent-protocol';
import { itemKey, type Access, type Params } from '@clawket/inbox';

import { MemorySendDisk, startOn } from '../chat/__fixtures__/memory-send-disk';
import { sendRecord } from '../chat/send-ledger';
import { flush, session } from '../connection/__fixtures__/live-connections';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import { ManualSessions } from '../services/manual-sessions';
import { fakeTime } from './__fixtures__/sources';
import { later, lost, MAIN, nonce, picture, refusing, REFUSED, T0, why, writing } from './__fixtures__/writing';
import { sourceIdOf } from './index';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

let disk: MemorySendDisk;
beforeEach(async () => {
  await AsyncStorage.clear();
  disk = new MemorySendDisk();
  startOn(disk);
  fakeTime();
  jest.setSystemTime(T0);
  runtimeSettingsStatus.clearConnection('alpha');
  await ManualSessions.removeConnection('alpha');
});
afterEach(() => jest.useRealTimers());

async function creating(backend: BackendKind = 'codex') {
  const world = await writing(backend, { isOpen: false });
  const { source } = world;
  const id = `${backend}:new-1`;
  return {
    ...world, id,
    create: (n: number, more: Partial<Params<'create'>> = {}) => source.ask('create', {
      agent: backend, text: `first ${n}`, nonce: nonce(n), ...(world.adapter.capabilities.projects || backend === 'pi' ? {} : { place: 'main' }), ...more,
    }),
    created: () => world.computer.changes.filter((change) => change.startsWith('create')),
    /** What waits in it, as the page sees it right after it has gone there. */
    queued: async (key = id) => {
      source.view(key, 'user');
      return (await source.ask('conv', { key })).queued.map(({ held, nonce: of, state, text }) => ({ of, text, state, held }));
    },
  };
}

describe('a new conversation', () => {
  it.each(['openclaw', 'hermes', 'pi', 'codex', 'claude-code', 'deepseek-harness'] as const)('of %s is there with its first message', async (backend) => {
    const { computer, create, created, done, id, queued, source } = await creating(backend);
    expect(await create(1)).toEqual({ key: id, to: 'sent' });
    expect(created()).toEqual(['create main {}']);
    expect(computer.prompts).toEqual([{ key: 'new-1', text: 'first 1', nonce: nonce(1), files: 0 }]);
    expect(await queued()).toEqual([]);
    expect(await source.ask('fate', { nonces: [nonce(1)] })).toEqual({ [nonce(1)]: { state: 'done', to: 'sent', key: id } });
    await done();
  });

  it('is made in the project, or as the copy, the user chose', async () => {
    const { adapter, computer, create, created, done } = await creating();
    adapter.emitSessions([
      session('alpha'), session('alpha', { key: 'native', kind: 'direct', title: 'From the desk', source: 'native', canContinue: false }),
      session('alpha', { key: 'own', kind: 'direct', title: 'Own', source: 'bridge' } as object),
    ]);
    await flush(200);
    await create(1, { place: 'project-a' });
    await create(2, { from: 'codex:native', place: 'project-a' });
    expect(created()).toEqual(['create main {"projectId":"project-a"}', 'create main {"fromSession":"native","title":"From the desk"}']);
    expect(await why(create(3, { from: 'codex:own' }))).toEqual({ say: 'error.unsupported' });
    expect(await why(create(4, { from: 'codex:nobody' }))).toEqual({ say: 'route.gone' });
    computer.next = [refusing('Project is unavailable; refresh the project list')];
    expect(await why(create(5, { place: 'gone' }))).toEqual({ say: 'error.projectGone' });
    expect(created()).toHaveLength(3);
    await done();
  });

  it('is not asked for when the message could not go', async () => {
    const { created, done, source } = await creating('hermes');
    for (const [params, reason] of [
      [{ text: ' ' }, 'error.empty'], [{ agent: 'codex' }, 'error.unsupported'], [{ place: 'nobody' }, 'error.unsupported'],
      [{ nonce: 'short' }, 'error.unsupported'], [{ from: `hermes:${MAIN}` }, 'error.unsupported'],
    ] as const) expect(await why(source.ask('create', { agent: 'hermes', place: 'main', text: 'first', nonce: nonce(1), ...params }))).toEqual({ say: reason });
    expect(created()).toEqual([]);
    await done();
    const local = await creating('local-model');
    expect(await why(local.create(1))).toEqual({ say: 'error.unsupported' });
    expect([local.created(), local.seen('alpha', 'hello')[0]!.host.can.create]).toEqual([[], undefined]);
    await local.done();
  });
});

describe('a computer that is not there', () => {
  it('is not asked for a conversation, and nobody waits for it', async () => {
    const { adapter, create, created, done, seen } = await creating();
    adapter.emitState('offline', 'gone');
    await flush(20_000);
    expect(seen('alpha', 'down')).toHaveLength(1);
    let refused: unknown;
    void why(create(1)).then((reason) => { refused = reason; });
    await flush(200);
    expect(refused).toEqual({ say: 'error.offline' });
    expect([created(), sendRecord('alpha', nonce(1))]).toEqual([[], undefined]);
    await done();
  });
});

describe('the same conversation', () => {
  it('is made once, however often the page asks', async () => {
    const { computer, create, created, done, id } = await creating();
    const slow = later<unknown>();
    computer.next = [slow.answer];
    const asked = [create(1), create(1)];
    await flush(300);
    expect(sendRecord('alpha', nonce(1))).toMatchObject({ state: 'started', session: '' });
    slow.resolve(computer.fresh());
    expect(await Promise.all(asked)).toEqual([{ key: id, to: 'sent' }, { key: id, to: 'sent' }]);
    // The answer was lost on the way to the page, or the page started again.
    expect(await create(1)).toEqual({ key: id, to: 'sent' });
    expect([created().length, computer.prompts.length]).toEqual([1, 1]);
    await done();
  });

  it('is not made again when the answer of the computer was lost', async () => {
    const { adapter, computer, create, created, done, source } = await creating();
    computer.next = [lost];
    const read = adapter.calls.listSessions;
    expect(await create(1)).toEqual({ to: 'unsure' });
    await flush(200);
    expect(adapter.calls.listSessions).toBe(read + 1);
    expect(await create(1)).toEqual({ to: 'unsure' });
    expect(await source.ask('fate', { nonces: [nonce(1)] })).toEqual({ [nonce(1)]: { state: 'done', to: 'unsure' } });
    expect([created().length, computer.prompts.length]).toEqual([1, 0]);
    // The user lets go of it, and it stays gone.
    await source.ask('forget', { nonce: nonce(1) });
    expect(await why(create(1))).toEqual({ say: 'error.handled' });
    expect(created()).toHaveLength(1);
    await done();
  });

  it('does not have Claude Code asked for its list afterwards', async () => {
    const { adapter, computer, create, done } = await creating('claude-code');
    computer.next = [lost, async () => computer.fresh()];
    adapter.contacts.splice(0);
    expect(await create(1)).toEqual({ to: 'unsure' });
    expect(await create(2)).toMatchObject({ to: 'sent' });
    await flush(300);
    expect(adapter.contacts).toEqual([]);
    await done();
  });

  it.each([['before there was one', false], ['once there was one', true]] as const)('is not made again after the app was closed %s', async (_, isMade) => {
    const first = await creating();
    const slow = later<unknown>();
    first.computer.next = isMade ? [async () => first.computer.fresh(), slow.answer] : [slow.answer];
    void first.create(1).catch(() => undefined);
    await flush(300);
    expect(first.computer.prompts).toHaveLength(isMade ? 1 : 0);
    const killed = disk.snapshot();
    await first.end();
    startOn(killed);
    const again = await creating();
    expect(await again.create(1)).toEqual(isMade ? { key: again.id, to: 'unsure' } : { to: 'unsure' });
    expect([again.created(), again.computer.prompts]).toEqual([[], []]);
  });

  it('may be asked for again after a refusal that made none', async () => {
    const { computer, create, created, done, id } = await creating();
    computer.next = [refusing('Project session limit reached')];
    expect(await why(create(1))).toEqual({ say: 'error.unsupported' });
    computer.changes.splice(0);
    expect(await create(1)).toEqual({ key: id, to: 'sent' });
    expect(created()).toHaveLength(1);
    await done();
  });
});

describe('a copy that a full Codex index refuses', () => {
  it('may be there all the same, so no second one is made', async () => {
    const { adapter, computer, create, created, done } = await creating();
    adapter.emitSessions([session('alpha'), session('alpha', { key: 'native', kind: 'direct', title: 'From the desk', source: 'native', canContinue: false })]);
    await flush(200);
    computer.next = [refusing('Project session limit reached')];
    expect(await create(1, { from: 'codex:native' })).toEqual({ to: 'unsure' });
    expect(await create(1, { from: 'codex:native' })).toEqual({ to: 'unsure' });
    expect(created()).toHaveLength(1);
    await done();
  });
});

describe('a first message that could not go', () => {
  it('is in its conversation with the reason, and goes when the user says so', async () => {
    const { computer, create, created, done, id, queued, source } = await creating('claude-code');
    computer.next = [async () => computer.fresh(), refusing(REFUSED)];
    expect(await create(1)).toEqual({ key: id, to: 'waiting' });
    expect(await queued()).toEqual([{ of: nonce(1), text: 'first 1', state: 'held', held: { say: 'error.folderAccess' } }]);
    expect(await create(1)).toEqual({ key: id, to: 'waiting' });
    expect([created().length, computer.prompts.length]).toEqual([1, 1]);
    await source.ask('release', { key: id, nonce: nonce(1) });
    await flush(300);
    expect(computer.prompts.map(({ key, nonce: of }) => [key, of])).toEqual([['new-1', nonce(1)], ['new-1', nonce(1)]]);
    expect(await queued()).toEqual([]);
    await done();
  });

  it('may have arrived when nobody can tell', async () => {
    const { computer, create, done, id, queued } = await creating();
    computer.next = [async () => computer.fresh(), lost];
    expect(await create(1)).toEqual({ key: id, to: 'unsure' });
    expect(await create(1)).toEqual({ key: id, to: 'unsure' });
    expect(await queued()).toEqual([]);
    expect(computer.prompts).toHaveLength(1);
    await done();
  });

  it('is gone when the user let go of it meanwhile', async () => {
    const { computer, create, done, queued, source } = await creating();
    const slow = later<unknown>();
    computer.next = [slow.answer];
    const refused = why(create(1));
    await flush(300);
    await source.ask('forget', { nonce: nonce(1) });
    slow.resolve(computer.fresh());
    expect(await refused).toEqual({ say: 'error.handled' });
    expect(computer.prompts).toEqual([]);
    expect(await queued()).toEqual([]);
    await done();
  });

  it('takes its files along', async () => {
    const { computer, create, done } = await creating();
    expect(await create(1, { files: [picture], text: '' })).toMatchObject({ to: 'sent' });
    expect(computer.prompts[0]).toMatchObject({ files: 1, nonce: nonce(1) });
    await done();
  });
});

describe('the settings chosen for a new conversation', () => {
  const MODELS = [{ id: 'swift', name: 'Swift', provider: 'maker' }, { id: 'deep', name: 'Deep', provider: 'maker', reasoningLevels: ['high'] }];
  const withModels = (world: Awaited<ReturnType<typeof creating>>, answer: () => Promise<void> = async () => undefined) => {
    const asked: string[] = [];
    let model = 'swift';
    const read = () => ({ currentModel: model, currentProvider: 'maker', currentBaseUrl: '', models: MODELS, permissions: { mode: 'ask', scope: 'session', available: true } });
    Object.assign(world.adapter, { management: { models: {
      list: async () => MODELS,
      getSelection: async (key?: string) => { asked.push(`read ${key ?? '-'}`); return read(); },
      setSelection: async (write: { model: string; scope: string; sessionKey?: string }) => {
        asked.push(`model ${write.model} ${write.scope} ${write.sessionKey ?? '-'}, ${world.computer.prompts.length} sent`);
        await answer();
        model = write.model;
        return read();
      },
      setThinkingLevel: async (key: string, level: string) => { asked.push(`level ${key} ${level}`); return read(); },
      listThinkingLevels: () => [],
    } } });
    return asked;
  };

  it('are there before the first message is', async () => {
    const world = await creating();
    const asked = withModels(world);
    expect(await world.create(1, { model: 'maker/deep', level: 'high' })).toEqual({ key: world.id, to: 'sent' });
    expect(asked).toEqual(['read new-1', 'model deep session new-1, 0 sent', 'level new-1 high']);
    await world.done();
  });

  it('are asked of Claude Code with the message, from the list the user opened', async () => {
    const world = await creating('claude-code');
    const asked = withModels(world);
    await world.source.ask('models', { agent: 'claude-code', open: true });
    expect(await world.create(1, { model: 'maker/deep' })).toEqual({ key: world.id, to: 'sent' });
    expect(asked).toEqual(['read -', 'model deep session new-1, 0 sent']);
    await world.done();
  });

  it('are not written again where one model answers every conversation', async () => {
    const world = await creating('hermes');
    const asked = withModels(world);
    expect(await world.create(1, { model: 'maker/swift' })).toEqual({ key: world.id, to: 'sent' });
    expect(asked).toEqual(['read -']);
    await world.done();
  });

  it.each([['refused', 'Something else', 'route.confirmSettings'], ['gone', '', 'error.modelGone']] as const)('hold the message when the model is %s', async (_, sentence, reason) => {
    const world = await creating();
    withModels(world, async () => { throw new Error(sentence); });
    expect(await world.create(1, { model: sentence ? 'maker/deep' : 'maker/none' })).toEqual({ key: world.id, to: 'waiting' });
    expect(world.computer.prompts).toEqual([]);
    expect(await world.queued()).toMatchObject([{ of: nonce(1), state: 'held', held: { say: reason } }]);
    await world.done();
  });
});

describe('an account that opens only some conversations', () => {
  const access = (...rules: Access['rules']): Access => ({ full: false, canAdd: false, rules });
  const id = sourceIdOf('alpha');

  it('opens the one it made as soon as the shell says so', async () => {
    const { computer, create, done, id: key, sources } = await creating();
    sources.surround({ access: access({ source: id, main: true, level: 'open' }) });
    const made = create(1);
    await flush(300);
    expect(computer.prompts).toEqual([]);
    sources.surround({ access: access({ source: id, main: true, level: 'open' }, { source: id, keys: [itemKey(id, key)], level: 'open' }) });
    expect(await made).toEqual({ key, to: 'sent' });
    await done();
  });

  it('keeps the message when it may not write there after all', async () => {
    const { computer, create, done, id: key, sources, source } = await creating();
    sources.surround({ access: access({ source: id, main: true, level: 'open' }) });
    const made = create(1);
    await flush(300);
    jest.advanceTimersByTime(6_000);
    expect(await made).toEqual({ key, to: 'waiting' });
    expect(computer.prompts).toEqual([]);
    expect(await source.ask('fate', { nonces: [nonce(1)] })).toEqual({ [nonce(1)]: { state: 'queued', key } });
    await done();
  });

  it('begins nothing with an assistant it may not write to', async () => {
    const { create, created, done, sources } = await creating('openclaw');
    sources.surround({ access: access({ source: id, level: 'preview' }) });
    expect(await why(create(1))).toEqual({ say: 'error.locked' });
    expect(created()).toEqual([]);
    await done();
  });
});
