import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BackendKind, ManagementOperations, ModelSelectionState } from '@clawket/agent-protocol';

import { startOn } from '../chat/__fixtures__/memory-send-disk';
import { flush } from '../connection/__fixtures__/live-connections';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import { SessionPreferencesService } from '../services/session-preferences';
import { fakeTime } from './__fixtures__/sources';
import { later, lost, MAIN, nonce, refusing, T0, why, writing } from './__fixtures__/writing';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  startOn(null);
  fakeTime();
  jest.setSystemTime(T0);
  runtimeSettingsStatus.clearConnection('alpha');
});
afterEach(() => jest.useRealTimers());

const SWIFT = { id: 'swift', name: 'Swift', provider: 'maker', reasoningLevels: ['low', 'high'] as const };
const DEEP = { id: 'deep', name: 'Deep', provider: 'maker', reasoningLevels: ['none', 'max'] as const };
const ACCESS = { mode: 'ask', scope: 'session', available: true } as unknown as ModelSelectionState['permissions'];

/** A computer with two models that remembers what was chosen, and counts what it was asked. */
async function choosing(backend: BackendKind, state: Partial<ModelSelectionState> = {}) {
  const world = await writing(backend);
  const asked: string[] = [];
  /** Undefined: as usual. */
  const next: Array<(() => Promise<unknown>) | undefined> = [];
  let now = {
    currentModel: 'swift', currentProvider: 'maker', currentBaseUrl: '', models: [SWIFT, DEEP], thinkingLevel: 'low',
    ...(backend === 'codex' ? { permissions: ACCESS, fastMode: { enabled: false, available: true } } : {}), ...state,
  } as unknown as ModelSelectionState;
  const answer = async (what: string, change: Partial<ModelSelectionState> = {}) => {
    asked.push(what);
    const instead = next.shift();
    if (instead) return await instead() as ModelSelectionState;
    now = { ...now, ...change };
    return { ...now, ok: true, scope: 'session' };
  };
  const models = {
    list: async () => (await answer('list')).models,
    getSelection: (key) => answer(`read ${key ?? '-'}`),
    setSelection: ({ model, provider, scope, sessionKey }) => answer(`model ${[model, provider, scope, sessionKey ?? '-'].join(' ')}`, { currentModel: model }),
    listThinkingLevels: () => [],
    ...(world.adapter.capabilities.thinkingLevels ? { setThinkingLevel: (key: string, level: string) => answer(`level ${key} ${level}`, { thinkingLevel: level as never }) } : {}),
    setFastMode: (key, enabled) => answer(`fast ${key} ${enabled}`, { fastMode: { enabled, available: true } }),
  } as NonNullable<ManagementOperations['models']>;
  Object.assign(world.adapter, { management: { models } });
  world.adapter.contacts.splice(0);
  const { key, source } = world;
  return {
    ...world, asked, next,
    choose: (choice: object) => source.ask('model', { key, ...choice }),
    look: (more: object = { key }) => source.ask('models', { agent: backend, ...more }),
    route: async () => (await world.conv()).route,
  };
}

const UNCONFIRMED = { how: 'no', why: { say: 'route.confirmSettings' }, page: 'thread' };

describe('the models of an Agent', () => {
  it('are told with what the current one can do', async () => {
    const { asked, done, look } = await choosing('codex');
    expect(await look()).toEqual({
      models: [
        { id: 'maker/swift', name: 'Swift', provider: 'maker', speeds: [{ id: 'fast' }], levels: [{ id: 'low', label: { say: 'model.level.low' } }, { id: 'high', label: { say: 'model.level.high' } }] },
        { id: 'maker/deep', name: 'Deep', provider: 'maker', speeds: [], levels: [{ id: 'none', label: { say: 'model.level.off' } }, { id: 'max', label: { say: 'model.level.max' } }] },
      ],
      now: { model: 'maker/swift', level: 'low', speed: 'standard' },
    });
    expect(asked).toEqual([`read ${MAIN}`]);
    await done();
  });

  it('name one that the list does not offer any more', async () => {
    const { done, look } = await choosing('openclaw', { currentModel: 'old', currentProvider: 'other' });
    const { models, now } = await look();
    expect([models.map(({ id }) => id), now.model]).toEqual([['other/old', 'maker/swift', 'maker/deep'], 'other/old']);
    await done();
  });

  it('are read before there is a conversation, and not for another Agent', async () => {
    const { asked, done, look } = await choosing('openclaw');
    await look({});
    expect(asked).toEqual(['read -']);
    expect(await why(look({ agent: 'codex' }))).toEqual({ say: 'error.unsupported' });
    expect(await why(look({ key: 'openclaw:nobody' }))).toEqual({ say: 'route.gone' });
    expect(asked).toHaveLength(1);
    await done();
  });
});

describe('another model', () => {
  it.each([['openclaw', 'session', MAIN], ['pi', 'session', MAIN], ['hermes', 'global', '-'], ['local-model', 'global', '-']] as const)(
    'is chosen where %s keeps it: %s', async (backend, scope, session) => {
      const { asked, choose, done, look, reports } = await choosing(backend);
      await look();
      const { now } = await choose({ model: 'maker/deep' });
      expect(now.model).toBe('maker/deep');
      expect(asked.slice(scope === 'global' ? 2 : 1)).toEqual([`model deep maker ${scope} ${session}`]);
      expect(reports.named('chatModelSelected')).toHaveLength(1);
      expect(await SessionPreferencesService.getRecentModels('alpha')).toEqual(['maker/deep']);
      await done();
    });

  it('comes with the level it has, and a level it does not have is no reason to refuse it', async () => {
    const { asked, choose, done } = await choosing('codex');
    expect((await choose({ model: 'maker/deep', level: 'max', speed: 'standard' })).now).toEqual({ model: 'maker/deep', level: 'max', speed: 'standard' });
    await choose({ model: 'maker/swift', level: 'max', speed: 'fast' });
    expect(asked).toEqual([
      `read ${MAIN}`, `model deep maker session ${MAIN}`, `level ${MAIN} max`, `model swift maker session ${MAIN}`, `fast ${MAIN} true`,
    ]);
    asked.splice(0);
    expect(await why(choose({ level: 'max' }))).toEqual({ say: 'error.level' });
    expect(await why(choose({ level: null }))).toEqual({ say: 'error.unsupported' });
    expect(await why(choose({ model: 'maker/none' }))).toEqual({ say: 'error.modelGone' });
    expect(await why(choose({ speed: 'ultrafast' }))).toEqual({ say: 'error.unsupported' });
    expect(asked.filter((what) => !what.startsWith('read'))).toEqual([]);
    await done();
  });
});

describe('settings nobody can tell', () => {
  it.each(['codex', 'openclaw', 'hermes'] as const)('let no message go to %s until they have been read', async (backend) => {
    const { choose, computer, done, look, next, queue, route, send } = await choosing(backend);
    await look();
    // Where one model answers all, the current one is read first.
    next.push(...(backend === 'hermes' ? [undefined] : []), lost);
    expect(await why(choose({ model: 'maker/deep' }))).toEqual({ say: 'error.uncertain' });
    expect(await route()).toMatchObject(UNCONFIRMED);
    expect(await why(send(1))).toEqual({ say: 'route.confirmSettings' });
    expect(computer.prompts).toEqual([]);
    // Without an answer nothing is known better than before.
    next.push(lost);
    expect(await why(look())).toEqual({ say: 'error.other' });
    expect(await route()).toMatchObject(UNCONFIRMED);
    await look();
    expect(await route()).toMatchObject({ how: 'send' });
    expect(await send(2)).toEqual({ to: 'sent' });
    expect(await queue()).toEqual([]);
    await done();
  });

  it('stay so while the answer names no permissions, or says they have to be chosen again', async () => {
    const { choose, done, look, next, route } = await choosing('codex');
    await look();
    next.push(lost, async () => ({ currentModel: 'deep', currentProvider: 'maker', currentBaseUrl: '', models: [SWIFT, DEEP] }));
    await why(choose({ model: 'maker/deep' }));
    await look();
    expect(await route()).toMatchObject(UNCONFIRMED);
    next.push(async () => ({ currentModel: 'deep', currentProvider: 'maker', currentBaseUrl: '', models: [SWIFT], permissions: { ...ACCESS, requiresConfirmation: true } }));
    await look();
    expect(await route()).toMatchObject(UNCONFIRMED);
    await done();
  });

  it('are the ones from before when the computer refused, and a message meanwhile waits for its turn', async () => {
    const { choose, computer, done, look, next, route, send } = await choosing('codex');
    await look();
    const slow = later<never>();
    next.push(slow.answer);
    const changing = why(choose({ model: 'maker/deep' }));
    await flush(200);
    expect(await route()).toMatchObject({ how: 'send' });
    const sending = send(1);
    await flush(200);
    expect(computer.prompts).toEqual([]);
    slow.reject(new Error('Stop the task before changing its model'));
    expect(await changing).toEqual({ say: 'error.modelBusy' });
    expect(await sending).toEqual({ to: 'sent' });
    await done();
  });

  it('hold the message that waited for its turn when they stay unknown', async () => {
    const { choose, computer, done, look, next, send } = await choosing('codex');
    await look();
    const slow = later<never>();
    next.push(slow.answer);
    const changing = why(choose({ model: 'maker/deep' }));
    await flush(200);
    const sending = why(send(1));
    await flush(200);
    slow.reject(new Error('Request timed out'));
    expect(await changing).toEqual({ say: 'error.uncertain' });
    expect(await sending).toEqual({ say: 'route.confirmSettings' });
    expect(computer.prompts).toEqual([]);
    await done();
  });
});

describe('Claude Code', () => {
  it('is asked for its models only when the user opens them', async () => {
    const { adapter, asked, done, look } = await choosing('claude-code');
    expect(await look()).toEqual({ models: [], now: { speed: 'standard' } });
    expect(await look({})).toEqual({ models: [], now: { speed: 'standard' } });
    expect([asked, adapter.contacts]).toEqual([[], []]);
    const opened = await look({ key: `claude-code:${MAIN}`, open: true });
    expect(opened).toMatchObject({ models: [{ id: 'maker/swift', levels: [], speeds: [] }, { id: 'maker/deep' }], now: { model: 'maker/swift', speed: 'standard' } });
    expect(await look()).toEqual(opened);
    expect((await look({})).models).toEqual(opened.models);
    expect(asked).toEqual([`read ${MAIN}`]);
    await done();
  });

  it('gets another model right before the next message of the user, and not sooner', async () => {
    const { asked, choose, computer, done, look, send } = await choosing('claude-code');
    expect(await why(choose({ model: 'maker/deep' }))).toEqual({ say: 'error.modelGone' });
    await look({ key: `claude-code:${MAIN}`, open: true });
    asked.splice(0);
    expect((await choose({ model: 'maker/deep' })).now.model).toBe('maker/deep');
    await flush(500);
    expect(asked).toEqual([]);
    await send(1);
    expect([asked, computer.prompts.map(({ text }) => text)]).toEqual([[`model deep maker session ${MAIN}`], ['message 1']]);
    expect((await look()).now.model).toBe('maker/deep');
    await done();
  });

  it('gets no message with a model that was not set, and the choice stays', async () => {
    const { asked, choose, computer, done, look, next, send } = await choosing('claude-code');
    await look({ key: `claude-code:${MAIN}`, open: true });
    await choose({ model: 'maker/deep' });
    next.push(refusing('This model is not available'), lost);
    expect(await why(send(1))).toEqual({ say: 'error.modelGone' });
    expect(computer.prompts).toEqual([]);
    asked.splice(0);
    expect(await why(send(2))).toEqual({ say: 'error.modelGone' });
    expect(await send(3)).toEqual({ to: 'sent' });
    expect(asked).toEqual([`model deep maker session ${MAIN}`, `model deep maker session ${MAIN}`]);
    expect(computer.prompts.map(({ nonce: id }) => id)).toEqual([nonce(3)]);
    await done();
  });

  it('waits with it for the end of the turn in progress', async () => {
    const { asked, begins, choose, computer, done, ends, look, send } = await choosing('claude-code');
    await look({ key: `claude-code:${MAIN}`, open: true });
    asked.splice(0);
    await begins('run-9');
    await choose({ model: 'maker/deep' });
    expect(await send(1)).toEqual({ to: 'waiting' });
    expect(asked).toEqual([]);
    await ends('run-9');
    expect([asked, computer.prompts.length]).toEqual([[`model deep maker session ${MAIN}`], 1]);
    await done();
  });
});
