import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BackendKind } from '@clawket/agent-protocol';
import type { Access, Params } from '@clawket/inbox';

import { startOn } from '../chat/__fixtures__/memory-send-disk';
import { flush, session } from '../connection/__fixtures__/live-connections';
import { ChatCacheService } from '../services/chat-cache';
import { SessionPreferencesService } from '../services/session-preferences';
import { composerDraftStorage } from '../services/composer-drafts';
import { InboxMarks } from '../services/inbox-marks';
import { fakeTime } from './__fixtures__/sources';
import { BACKENDS, later, lost, MAIN, nonce, refusing, said, T0, why, writing } from './__fixtures__/writing';
import { sourceIdOf } from './index';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  startOn(null);
  fakeTime();
  jest.setSystemTime(T0);
});
afterEach(() => jest.useRealTimers());

const ALL = { rename: true, reset: true, delete: true, pin: true, archive: true };
const talk = (key: string, more: object = {}) => session('alpha', {
  key, kind: 'direct', title: `Talk ${key}`, updatedAt: T0 - 1_000, allowedActions: ALL, ...more,
});

/** Two conversations besides the main one, and what the page has of the list. */
async function managing(backend: BackendKind, sessions = [talk('one'), talk('two')]) {
  const world = await writing(backend, { isOpen: false });
  const { adapter, seen, source } = world;
  const show = async (...listed: typeof sessions) => {
    adapter.emitSessions([session('alpha'), ...listed]);
    await flush(200);
    jest.advanceTimersByTime(1_000);
    await flush(200);
  };
  await show(...sessions);
  const keyOf = (key: string) => `${world.key.slice(0, world.key.indexOf(':'))}:${key}`;
  const gone = () => seen('alpha', 'gone').map(({ key }) => key);
  const rows = async () => (await source.ask('list', { of: 'older' })).items;
  /** The row as the page has it. */
  const row = (key: string) => [
    ...seen('alpha', 'hello').flatMap(({ items }) => items),
    ...seen('alpha', 'items').flatMap(({ items }) => items),
    ...seen('alpha', 'item').map(({ item }) => item),
  ].findLast((item) => item.key === keyOf(key));
  const settle = async () => {
    jest.advanceTimersByTime(1_000);
    await flush(300);
  };
  return { ...world, gone, keyOf, row, rows, settle, show };
}

const texts = async (key: string) => (await ChatCacheService.getMessages('alpha', 'main', key)).map(({ text }) => text);
const save = (key: string) => ChatCacheService.saveMessages({ gatewayConfigId: 'alpha', agentId: 'main', sessionKey: key }, [{ id: `said-${key}`, role: 'user', text: `in ${key}`, timestampMs: T0 }]);
/** A free account that only looks into what is no main conversation. */
const PREVIEW: Access = { full: false, canAdd: false, rules: [
  { source: sourceIdOf('alpha'), main: true, level: 'open' }, { source: sourceIdOf('alpha'), level: 'preview' },
] };
const LOCKED: Access = { full: false, canAdd: false, rules: [{ source: sourceIdOf('alpha'), main: true, level: 'open' }] };

describe('what a conversation can have done to it', () => {
  it('is what its Agent can do and its row allows', async () => {
    const offered: string[] = [];
    for (const backend of BACKENDS) {
      const { done, row, seen } = await managing(backend, [
        talk('one'),
        talk('two', { allowedActions: { rename: false, reset: false, delete: false, pin: true } }),
        talk('busy', { hasActiveRun: true }),
        talk('agent:main:cron:job:run:1', { kind: 'cron' }),
        talk('held', { canContinue: false }),
      ]);
      const seat = seen('alpha', 'hello').at(-1)!.host.agents[0]!;
      const of = (key: string) => { const found = row(key); return found ? (found.may ?? seat.may).join(' ') : '-'; };
      offered.push([backend, of('one'), of('two'), of('busy'), of('agent:main:cron:job'), of('held'), of(MAIN)].join(' | '));
      await done();
    }
    expect(offered).toEqual([
      'openclaw | rename remove reset model | model | rename remove reset model |  | rename remove reset | reset model',
      'hermes | rename remove reset model | model | rename remove reset model |  | rename remove reset | reset model',
      'local-model | model | model | model |  |  | model',
      'pi | rename remove reset model | model | rename model |  | rename remove reset copy | rename reset model',
      'codex | rename archive remove reset model | model | rename model |  | rename archive remove reset copy | rename reset model',
      'claude-code | rename remove reset model | model | rename model |  | rename remove reset copy | rename reset model',
      'deepseek-harness | model | model | model |  |  | model',
    ]);
  });

  it('is refused when it is not offered, and nothing is sent', async () => {
    const { computer, done, keyOf, source } = await managing('openclaw', [
      talk('one', { allowedActions: { rename: false, reset: false, delete: false, pin: false } }), talk('agent:main:cron:job:run:1', { kind: 'cron' }),
    ]);
    const asked = (key: string) => Promise.all([
      why(source.ask('rename', { key, title: 'New' })), why(source.ask('remove', { key })), why(source.ask('reset', { key })),
      why(source.ask('archive', { key, on: true })), why(source.ask('mark', { key, what: 'pin', at: T0 })),
    ]).then((refusals) => refusals.map((refusal) => refusal?.say));
    const no = 'error.unsupported';
    expect(await asked(keyOf('one'))).toEqual(['error.renameUnsupported', no, no, no, no]);
    expect((await asked(keyOf('agent:main:cron:job'))).slice(0, 4)).toEqual(['error.renameUnsupported', no, no, no]);
    expect(await asked(keyOf('nobody'))).toEqual(Array(5).fill('route.gone'));
    expect(await asked('codex:one')).toEqual(Array(5).fill('route.gone'));
    expect(computer.changes).toEqual([]);
    await done();
  });

  it('is asked again when its turn comes', async () => {
    const { computer, done, keyOf, show, source } = await managing('codex');
    const first = later<undefined>();
    computer.next = [first.answer];
    const renaming = source.ask('reset', { key: keyOf('one') });
    const removing = why(source.ask('remove', { key: keyOf('two') }));
    await flush(200);
    // A task begins in it while the other change is on its way.
    await show(talk('one'), talk('two', { hasActiveRun: true }));
    first.resolve(undefined);
    await renaming;
    expect(await removing).toEqual({ say: 'error.unsupported' });
    expect(computer.changes).toEqual(['reset one']);
    await done();
  });

  it.each([['locked', LOCKED], ['only looked into', PREVIEW]] as const)('is nothing while it is %s', async (_, access) => {
    const { computer, done, keyOf, source, sources } = await managing('openclaw');
    sources.surround({ access });
    const key = keyOf('one');
    for (const refused of [
      source.ask('rename', { key, title: 'New' }), source.ask('remove', { key }), source.ask('reset', { key }), source.ask('mark', { key, what: 'put', at: T0 }),
    ]) expect(await why(refused)).toEqual({ say: 'error.locked' });
    expect(await why(source.ask('mark', { key, what: 'read', at: T0 }))).toEqual(access === PREVIEW ? null : { say: 'error.locked' });
    expect(computer.changes).toEqual([]);
    await done();
  });
});

describe('a new name', () => {
  it('goes to that conversation alone', async () => {
    const { adapter, computer, done, keyOf, source } = await managing('codex');
    const read = adapter.calls.listSessions;
    expect(await source.ask('rename', { key: keyOf('two'), title: '  A new name ' })).toEqual({});
    expect(computer.changes).toEqual(['rename two {"title":"A new name"}']);
    await flush(200);
    expect(adapter.calls.listSessions).toBe(read + 1);
    expect(await why(source.ask('rename', { key: keyOf('two'), title: ' ' }))).toEqual({ say: 'error.empty' });
    expect(await why(source.ask('rename', { key: keyOf('two'), title: 'x'.repeat(201) }))).toEqual({ say: 'error.tooLarge' });
    expect(computer.changes).toHaveLength(1);
    await done();
  });

  it('says why it was not given, and when nobody can tell', async () => {
    const { computer, done, keyOf, source } = await managing('openclaw');
    computer.next = [refusing('label already in use: Taken'), refusing('Native conversation titles are managed in Claude'), refusing('Something else'), lost];
    const refusals = [];
    for (let n = 0; n < 4; n += 1) refusals.push((await why(source.ask('rename', { key: keyOf('one'), title: 'Taken' })))?.say);
    expect(refusals).toEqual(['error.nameTaken', 'error.unsupported', 'error.uncertain', 'error.uncertain']);
    await done();
  });

  it('asks the Bridge of Claude Code for nothing else', async () => {
    const { adapter, done, keyOf, source } = await managing('claude-code');
    adapter.contacts.splice(0);
    await source.ask('rename', { key: keyOf('one'), title: 'New' });
    await source.ask('remove', { key: keyOf('two') });
    await flush(300);
    expect(adapter.contacts).toEqual([]);
    await done();
  });
});

describe('a removed conversation', () => {
  it('is gone at once, with all this phone had of it and nothing of any other', async () => {
    const { computer, done, gone, keyOf, settle, show, source } = await managing('openclaw');
    for (const key of ['one', 'two']) {
      await save(key);
      await composerDraftStorage.setComposerDraft('main', key, `draft of ${key}`, 'alpha');
      await source.ask('mark', { key: keyOf(key), what: 'pin', at: T0 });
      await source.ask('mark', { key: keyOf(key), what: 'put', at: T0 });
    }
    expect(await source.ask('remove', { key: keyOf('one') })).toEqual({});
    expect(computer.changes).toEqual(['delete one']);
    // The list of the computer still has it.
    await settle();
    expect(gone()).toEqual([keyOf('one')]);
    expect([await texts('one'), await texts('two')]).toEqual([[], ['in two']]);
    expect([await composerDraftStorage.getComposerDraft('main', 'one', 'alpha'), await composerDraftStorage.getComposerDraft('main', 'two', 'alpha')]).toEqual([null, 'draft of two']);
    expect(await SessionPreferencesService.getPinnedSessionKeys('alpha', 'main')).toEqual(['two']);
    expect(Object.keys(await InboxMarks.read('alpha'))).toEqual(['two']);
    expect(await why(source.ask('remove', { key: keyOf('one') }))).toEqual({ say: 'route.gone' });
    // Someone writes in the channel again: that is a new conversation.
    await show(talk('one', { updatedAt: T0 + 60_000 }), talk('two'));
    expect(await source.ask('rename', { key: keyOf('one'), title: 'Again' })).toEqual({});
    await done();
  });

  it('is still there when nobody can tell', async () => {
    const { computer, done, gone, keyOf, settle, source } = await managing('codex');
    await save('one');
    computer.next = [lost, refusing('Stop the task and wait for it to finish first')];
    expect(await why(source.ask('remove', { key: keyOf('one') }))).toEqual({ say: 'error.uncertain' });
    expect(await why(source.ask('remove', { key: keyOf('one') }))).toEqual({ say: 'error.other' });
    await settle();
    expect(gone()).toEqual([]);
    expect(await texts('one')).toEqual(['in one']);
    await done();
  });

  it('takes along what waited for it, and no late answer writes it down again', async () => {
    const { computer, done, keyOf, settle, source } = await managing('codex');
    const key = keyOf('one');
    computer.messages = [said('a', 'user', 'hello')];
    computer.gate = [];
    source.view(key, true);
    await flush(200);
    await source.ask('remove', { key });
    computer.gate.splice(0).forEach(({ release }) => release());
    source.view(key);
    await settle();
    expect(await texts('one')).toEqual([]);
    expect(computer.reads).toHaveLength(1);
    await done();
  });
});

describe('a conversation that is put away', () => {
  it.each([LOCKED, PREVIEW])('keeps restricted archives out of the list and rechecks on restore', async (access) => {
    const { computer, done, keyOf, source, sources } = await managing('codex', [talk('old', { archived: true })]);
    expect((await source.ask('list', { of: 'archived' })).items).toHaveLength(1);
    sources.surround({ access });
    expect((await source.ask('list', { of: 'archived' })).items).toEqual([]);
    expect(await why(source.ask('archive', { key: keyOf('old'), on: false }))).toEqual({ say: 'error.locked' });
    expect(computer.changes).toEqual([]);
    await done();
  });

  it('finds old archives with a stable cursor, without opening them or exposing another Agent', async () => {
    const many = Array.from({ length: 53 }, (_, i) => talk('away-' + i, { archived: true }));
    const { computer, done, keyOf, source } = await managing('codex', [
      ...many, talk('live'), talk('no', { archived: true, allowedActions: { ...ALL, archive: false } }),
      talk('busy', { archived: true, hasActiveRun: true }),
    ]);
    const first = await source.ask('list', { of: 'archived', agent: 'codex' });
    expect(first.items).toHaveLength(50);
    expect(first.cursor).toBeDefined();
    const last = await source.ask('list', { of: 'archived', cursor: first.cursor });
    expect(last.cursor).toBeUndefined();
    const all = [...first.items, ...last.items];
    expect(all.map(({ key }) => key).sort()).toEqual(many.map(({ key }) => keyOf(key)).sort());
    expect(all.every((item) => item.archived && item.may?.join(' ') === 'archive')).toBe(true);
    expect((await source.ask('list', { of: 'archived', agent: 'openclaw' })).items).toEqual([]);
    expect(computer.changes).toEqual([]);
    await done();
  });

  it('can be taken out again', async () => {
    const { computer, done, keyOf, row, show, source } = await managing('codex');
    const key = keyOf('one');
    expect(await source.ask('archive', { key, on: true })).toEqual({});
    await show(talk('one', { archived: true }), talk('two'));
    expect(row('one')).toMatchObject({ archived: true });
    expect((await source.ask('list', { of: 'archived' })).items).toMatchObject([{ key, archived: true }]);
    expect(await why(source.ask('rename', { key, title: 'New' }))).toEqual({ say: 'route.gone' });
    expect(await source.ask('archive', { key, on: false })).toEqual({});
    expect(await why(source.ask('archive', { key: keyOf('two'), on: false }))).toEqual({ say: 'route.gone' });
    expect(computer.changes).toEqual(['archive one true', 'archive one false']);
    await show(talk('one'), talk('two'));
    expect(row('one')?.archived).toBeUndefined();
    await done();
  });
});

describe('a conversation that begins anew', () => {
  it.each(['done', 'lost'])('holds what waited for it: %s', async (outcome) => {
    const { begins, computer, conv, done, ends, key, queue, send, source, list } = await writing('openclaw');
    await list({ allowedActions: ALL });
    computer.messages = [said('a', 'user', 'before')];
    await begins('run-1');
    await send(1);
    if (outcome === 'lost') computer.next = [lost];
    else computer.messages = [];
    const reset = source.ask('reset', { key });
    expect(await why(reset)).toEqual(outcome === 'lost' ? { say: 'error.uncertain' } : null);
    expect(computer.changes).toEqual([`reset ${MAIN}`]);
    await ends('run-1');
    expect(await queue()).toEqual([{ id: nonce(1), text: 'message 1', state: 'held' }]);
    expect(computer.prompts).toEqual([]);
    if (outcome === 'done') expect((await conv()).turns).toEqual([]);
    await done();
  });
});

describe('a conversation of Claude Code that begins anew', () => {
  it('is empty without asking for that', async () => {
    const { adapter, begins, computer, conv, done, ends, key, send, source, list, wait } = await writing('claude-code');
    await list({ allowedActions: ALL });
    computer.messages = [said('a', 'user', 'before')];
    await begins('run-1');
    await ends('run-1');
    await wait(5_000);
    expect((await conv()).turns).toHaveLength(1);
    const reads = computer.reads.length;
    adapter.contacts.splice(0);
    await source.ask('reset', { key });
    expect((await conv()).turns).toEqual([]);
    expect([adapter.contacts, computer.reads.length]).toEqual([[], reads]);
    computer.messages = [];
    expect(await send(1)).toEqual({ to: 'sent' });
    await done();
  });
});

describe('a mark', () => {
  const shown = (row: { unread: boolean; put?: true; pinned: boolean } | undefined) => [row?.unread, row?.put === true, row?.pinned];

  it('says what was seen, and never of something newer', async () => {
    const { done, keyOf, row, settle, show, source } = await managing('openclaw');
    const key = keyOf('one');
    await show(talk('one', { updatedAt: T0 + 5_000 }), talk('two'));
    expect(shown(row('one'))).toEqual([true, false, false]);
    // The page still showed the row as it was before.
    await source.ask('mark', { key, what: 'read', at: T0 - 1_000 });
    await settle();
    expect(shown(row('one'))).toEqual([true, false, false]);
    await source.ask('mark', { key, what: 'read', at: T0 + 9_000_000 });
    await settle();
    expect(shown(row('one'))).toEqual([false, false, false]);
    await show(talk('one', { updatedAt: T0 + 7_000 }), talk('two'));
    expect(shown(row('one'))).toEqual([true, false, false]);
    await done();
  });

  it.each(['openclaw', 'hermes'] as const)('honors a 3.x main-session pin on %s without rewriting it on read', async backend => {
    await SessionPreferencesService.setPinnedSession('alpha', 'main', 'two', true);
    await SessionPreferencesService.setPinnedSession('alpha', 'main', MAIN, true);
    const { done, keyOf, row, settle, source } = await managing(backend);
    await settle();
    expect(row(MAIN)?.pinned).toBe(true);
    expect(await SessionPreferencesService.getAgentPreferences('alpha', 'main')).toEqual({ agentPinned: false, pinnedSessionKeys: [MAIN, 'two'] });
    await source.ask('mark', { key: keyOf(MAIN), what: 'unpin', at: T0 });
    await settle();
    expect(row(MAIN)?.pinned).toBe(false);
    expect(await SessionPreferencesService.getAgentPreferences('alpha', 'main')).toEqual({ agentPinned: false, pinnedSessionKeys: ['two'] });
    await done();
  });

  it('puts a row away until something newer happens, and pins it', async () => {
    const { done, keyOf, row, settle, show, source } = await managing('openclaw');
    const key = keyOf('one');
    const mark = async (what: Params<'mark'>['what'], at = T0) => { await source.ask('mark', { key, what, at }); await settle(); };
    await mark('put');
    expect(shown(row('one'))).toEqual([false, true, false]);
    await mark('back');
    expect(shown(row('one'))).toEqual([false, false, false]);
    await mark('put');
    await show(talk('one', { updatedAt: T0 + 5_000 }), talk('two'));
    expect(shown(row('one'))).toEqual([true, false, false]);
    await Promise.all([mark('pin'), source.ask('mark', { key: keyOf('two'), what: 'pin', at: T0 }), source.ask('mark', { key: keyOf(MAIN), what: 'pin', at: T0 })]);
    await settle();
    expect([row('one')?.pinned, row('two')?.pinned, row(MAIN)?.pinned]).toEqual([true, true, true]);
    expect(await SessionPreferencesService.getAgentPreferences('alpha', 'main')).toEqual({ agentPinned: true, pinnedSessionKeys: ['two', 'one'] });
    await mark('unpin');
    expect([row('one')?.pinned, row('two')?.pinned]).toEqual([false, true]);
    await done();
  });

  it('needs no computer', async () => {
    const { adapter, computer, done, keyOf, settle, source } = await managing('openclaw');
    adapter.emitState('offline', 'gone');
    await settle();
    await source.ask('mark', { key: keyOf('one'), what: 'pin', at: T0 });
    expect(await SessionPreferencesService.getPinnedSessionKeys('alpha', 'main')).toEqual(['one']);
    expect(await why(source.ask('remove', { key: keyOf('one') }))).toEqual({ say: 'error.offline' });
    expect(computer.changes).toEqual([]);
    await done();
  });
});

describe('the projects', () => {
  const project = (id: string, available = true) => ({ id, name: `Project ${id}`, path: `/work/${id}`, available });

  it('are those there are, each with the time it was last used', async () => {
    const { adapter, computer, done, source } = await managing('codex', [talk('one', { project: project('a') }), talk('two', { project: project('a'), updatedAt: T0 })]);
    const answers = [async () => [project('a'), project('b'), project('c', false)], lost, refusing('Project browsing is unavailable')];
    Object.assign(adapter, { projects: { list: () => answers.shift()!() } });
    expect(await source.ask('projects', { agent: 'codex' })).toEqual([
      { id: 'a', name: 'Project a', path: '/work/a', at: T0 }, { id: 'b', name: 'Project b', path: '/work/b', at: 0 },
    ]);
    expect(await why(source.ask('projects', { agent: 'codex' }))).toEqual({ say: 'error.other' });
    expect(await why(source.ask('projects', { agent: 'codex' }))).toEqual({ say: 'error.other' });
    expect(await why(source.ask('projects', { agent: 'claude-code' }))).toEqual({ say: 'error.unsupported' });
    expect(computer.changes).toEqual([]);
    await done();
  });
});
