import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BackendKind } from '@clawket/agent-protocol';
import { Refused, type Item } from '@clawket/inbox';

import { flush, session } from '../connection/__fixtures__/live-connections';
import { InboxMarks } from '../services/inbox-marks';
import { fakeTime, MAIN, setUp, type Of } from './__fixtures__/sources';
import { sourceIdOf } from './index';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const pass = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await flush();
};

const main = (items: readonly Item[]) => items.find((item) => item.main)!;

beforeEach(async () => {
  await AsyncStorage.clear();
  fakeTime();
});
afterEach(() => jest.useRealTimers());

describe('the sources of the saved connections', () => {
  it('come and go with the registry, under a name that gives nothing away', async () => {
    const { coordinator, end, sources } = await setUp({ ids: ['alpha', 'beta'] });
    const changed = jest.fn();
    sources.subscribe(changed);
    expect(sources.all().map(({ id }) => id)).toEqual([sourceIdOf('alpha'), sourceIdOf('beta')]);
    expect(sourceIdOf('alpha')).toMatch(/^c[0-9a-f]{16}$/);
    await InboxMarks.put('beta', MAIN, 20);
    await coordinator.removeConnection('beta');
    await flush();
    expect(sources.all().map(({ id }) => id)).toEqual([sourceIdOf('alpha')]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await InboxMarks.read('beta')).toEqual({});
    await end();
  });

  it('greet with current rows, whether a connection is in use or only watched', async () => {
    const { end, open, seen, told } = await setUp({ backends: { beta: 'hermes' } });
    await open('alpha', 'beta');
    for (const [id, agent] of [['alpha', 'openclaw'], ['beta', 'hermes']] as const) {
      expect(told(id).filter((event) => event !== 'down starting')).toEqual(['up', 'hello']);
      const [hello] = seen(id, 'hello');
      expect(hello).toMatchObject({
        me: { id: sourceIdOf(id), owner: false, write: true },
        host: { name: id, ready: true, onboarded: true, devices: [], can: { list: true }, agents: [{ id: agent, state: 'ready', place: 'person' }] },
      });
      expect(hello!.host.fp).toMatch(/^[\w-]{22}$/);
      expect(main(hello!.items)).toMatchObject({ key: `${agent}:${MAIN}`, line: `${id} preview`, title: `${id} agent` });
    }
    expect(JSON.stringify(seen('alpha', 'hello'))).not.toContain('gct_');
    await end();
  });

  it('draw what is saved when a computer does not answer, and hold nobody else back', async () => {
    const { coordinator, end, open, prepare, seen, source, told } = await setUp({ ids: ['alpha', 'beta', 'gamma'], watchable: ['alpha'] });
    const savedAt = Date.now();
    await pass(120_000);
    prepare.set('beta', (adapter) => { adapter.connectHangs = true; });
    const broken = jest.fn(() => { throw new Error('a page that broke'); });
    source('gamma').on(broken);
    source('gamma').start();
    await open('alpha', 'beta');
    coordinator.setWatchableConnections(['alpha', 'beta', 'gamma']);
    await flush();
    expect(told('alpha')).toEqual(['up', 'hello']);
    // Not allowed at first, then opening without an end.
    expect(told('beta')).toEqual(['hello', 'down unwatched', 'down starting']);
    expect(seen('beta', 'hello')[0]!.asOf).toBe(savedAt);
    await pass(20_000);
    expect(told('beta')).toContain('down away');
    expect(seen('beta', 'hello')[0]!.items.map(({ line, mine, state, unread }) => [line, state, mine, unread]))
      .toEqual([['beta preview', 'idle', false, false]]);
    expect(broken.mock.calls.length).toBeGreaterThan(1);
    await end();
  });

  it('say something also for a connection that has never been reached', async () => {
    const { end, open, seen, told } = await setUp({ ids: ['alpha', 'beta'], reached: ['alpha'], watchable: ['alpha'] });
    await open('beta');
    await pass(20_000);
    expect(told('beta').filter((event) => event !== 'down starting').slice(0, 2)).toEqual(['hello', 'down unwatched']);
    expect(seen('beta', 'hello')[0]).toMatchObject({ items: [], host: { name: 'beta', ready: false } });
    await end();
  });

  it('never show a paused connection as running or waiting for the user', async () => {
    const { adaptersOf, coordinator, end, forget, open, seen, told } = await setUp();
    adaptersOf('alpha')[0]!.emitSessions([session('alpha', { attention: 'approval', hasActiveRun: true, updatedAt: 99 })]);
    await open('alpha');
    expect(main(seen('alpha', 'hello')[0]!.items)).toMatchObject({ state: 'allow' });
    forget();
    await coordinator.pauseConnection('alpha');
    await flush();
    await pass(1_000);
    expect(told('alpha')[0]).toBe('down paused');
    const rows = [...seen('alpha', 'item').map(({ item }) => item), ...seen('alpha', 'items').flatMap(({ items }) => items)];
    expect(main(rows)).toMatchObject({ state: 'idle', mine: false });
    await end();
  });

  it('keep the rows of a connection that is only taken into use', async () => {
    const { coordinator, end, forget, open, told } = await setUp();
    await open('alpha', 'beta');
    forget();
    await coordinator.takeIntoUse('beta', 'swap');
    await flush(200);
    expect(coordinator.getSnapshot().activeConnectionId).toBe('beta');
    expect([...told('alpha'), ...told('beta')].filter((event) => event !== 'item' && event !== 'host')).toEqual([]);
    await end();
  });
});

describe('the list of a source', () => {
  const rows = (count: number, patch: (index: number) => object = () => ({})) => Array.from({ length: count }, (_, index) => (
    session('alpha', { key: `talk-${index}`, kind: 'direct', title: `Talk ${index}`, updatedAt: 1_000 + index, ...patch(index) })
  ));

  it('goes out at most four times a second, the first and the last change always', async () => {
    const { adaptersOf, end, forget, open, seen } = await setUp({ ids: ['alpha'] });
    await open('alpha');
    await pass(1_000);
    forget();
    const adapter = adaptersOf('alpha')[0]!;
    for (let index = 0; index < 10; index += 1) {
      adapter.emitSessions([session('alpha', { title: 'x', updatedAt: 100 + index })]);
      await flush();
    }
    expect(seen('alpha', 'item').map(({ item }) => item.at)).toEqual([100]);
    await pass(250);
    expect(seen('alpha', 'item').map(({ item }) => item.at)).toEqual([100, 109]);
    forget();
    adapter.emitSessions([session('alpha', { title: 'x', updatedAt: 109 })]);
    await pass(1_000);
    expect(seen('alpha', 'item')).toEqual([]);
    await end();
  });

  it('sends one new window when much changed, and says what was removed or put away', async () => {
    const { adaptersOf, end, forget, open, seen } = await setUp({ ids: ['alpha'] });
    const adapter = adaptersOf('alpha')[0]!;
    adapter.emitSessions(rows(60));
    await open('alpha');
    await pass(1_000);
    forget();
    adapter.emitSessions(rows(60, () => ({ preview: 'new' })));
    await pass(1_000);
    expect(seen('alpha', 'items')).toHaveLength(1);
    expect(seen('alpha', 'item')).toEqual([]);
    forget();
    adapter.emitSessions(rows(60, (index) => ({ preview: 'new', archived: index === 3 })).filter((_, index) => index !== 5));
    await pass(1_000);
    expect(seen('alpha', 'gone')).toEqual([{ t: 'gone', key: 'openclaw:talk-5', why: 'removed' }]);
    expect(seen('alpha', 'item').map(({ item }) => [item.key, item.archived])).toEqual([['openclaw:talk-3', true]]);
    await end();
  });

  it('is a window of 500 rows, and pages the rest', async () => {
    const { adaptersOf, end, open, seen, source } = await setUp({ ids: ['alpha'] });
    adaptersOf('alpha')[0]!.emitSessions(rows(620));
    await open('alpha');
    const hello = seen('alpha', 'hello').at(-1)!;
    // The standing conversation is always there, also as the oldest.
    expect([hello.items.length, hello.more, hello.items.at(-1)!.main]).toEqual([501, true, true]);
    const keys = new Set(hello.items.map(({ key }) => key));
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await source('alpha').ask('list', { of: 'older', cursor });
      page.items.forEach(({ key }) => keys.add(key));
      cursor = page.cursor;
      pages += 1;
    } while (cursor);
    expect([keys.size, pages]).toEqual([621, 3]);
    await end();
  });

  describe('of 200, which is all that a backend tells,', () => {
    const helper = (index: number) => ({ key: `agent:main:subagent:${index}`, kind: 'subagent' as const });
    const jobRun = (index: number) => ({ key: `agent:main:cron:job:run:${index}`, kind: 'cron' as const });
    /** Newest first, as a backend lists them. `rest`: what the first 150 are. */
    const full = (rest: (index: number) => object) => rows(200, (index) => (index < 50 ? {} : rest(index))).reverse();
    const next = (patch: object) => session('alpha', { key: 'new', kind: 'direct', updatedAt: 9_000, ...patch });

    it.each([
      ['conversations', () => ({}), {}],
      ['mostly sub-agents', helper, helper(999)],
      ['mostly runs of one schedule', jobRun, jobRun(999)],
      ['mostly archived ones', () => ({ archived: true }), { archived: true }],
    ])('%s, keeps a conversation that fell off its end', async (_, rest, added) => {
      const { adaptersOf, end, forget, open, seen } = await setUp({ ids: ['alpha'] });
      const adapter = adaptersOf('alpha')[0]!;
      adapter.emitSessions(full(rest));
      await open('alpha');
      await pass(1_000);
      expect(seen('alpha', 'hello').at(-1)!.items.map(({ key }) => key)).toContain('openclaw:talk-0');
      forget();
      adapter.emitSessions([next(added), ...full(rest).slice(0, -1)]);
      await pass(1_000);
      expect(seen('alpha', 'gone')).toEqual([]);
      // One in the middle is missing for another reason.
      adapter.emitSessions([next(added), ...full(rest).filter(({ key }) => key !== 'talk-20')]);
      await pass(1_000);
      expect(seen('alpha', 'gone')).toEqual([{ t: 'gone', key: 'openclaw:talk-20', why: 'removed' }]);
      await end();
    });

    it('keeps one that is newer than a pinned one, or was only written to by a heartbeat', async () => {
      const { adaptersOf, end, forget, open, seen } = await setUp({ ids: ['alpha'] });
      const adapter = adaptersOf('alpha')[0]!;
      const pinned = session('alpha', { key: 'pinned', kind: 'direct', updatedAt: 5 });
      const listed = [pinned, ...full(() => ({})).slice(0, -1)];
      // Written to after `talk-1`, though nobody has said anything since long.
      const quiet = { ...listed.at(-2)!, lastActivityAt: 7 };
      adapter.emitSessions([...listed.slice(0, -2), quiet, listed.at(-1)!]);
      await open('alpha');
      await pass(1_000);
      forget();
      adapter.emitSessions([pinned, next({}), ...listed.slice(1, -2), quiet]);
      await pass(1_000);
      expect(seen('alpha', 'item').map(({ item }) => item.key)).toEqual(['openclaw:new']);
      expect(seen('alpha', 'gone')).toEqual([]);
      await end();
    });
  });

  it('stays still in the background and starts over on return', async () => {
    const { adaptersOf, end, forget, open, seen, source, told } = await setUp({ ids: ['alpha'] });
    await open('alpha');
    forget();
    source('alpha').front(false);
    adaptersOf('alpha')[0]!.emitSessions([session('alpha', { updatedAt: 500 })]);
    await pass(5_000);
    expect(told('alpha')).toEqual([]);
    source('alpha').front(true);
    expect(told('alpha')).toEqual(['up', 'hello']);
    expect(main(seen('alpha', 'hello')[0]!.items).at).toBe(500);
    await end();
  });

  it('refuses what it cannot do, and offers none of it', async () => {
    const { end, open, seen, source } = await setUp({ ids: ['alpha'] });
    await open('alpha');
    for (const asked of [
      source('alpha').ask('skills', { agent: 'openclaw' }),
      source('alpha').ask('list', { of: 'archived' }),
    ]) {
      const error = await asked.then(() => null, (reason: unknown) => reason);
      expect((error as Refused).why).toEqual({ say: 'error.unsupported' });
    }
    const { can } = seen('alpha', 'hello')[0]!.host;
    expect(Object.keys(can).sort()).toEqual(['create', 'find', 'list', 'models', 'remove', 'reset']);
    expect(seen('alpha', 'hello')[0]!.host).toMatchObject({ agents: [{ may: ['rename', 'remove', 'reset', 'model'] }] });
    await end();
  });
});

describe('the sources and the computers', () => {
  const backends: Record<string, BackendKind> = {
    alpha: 'claude-code', beta: 'claude-code', gamma: 'codex', delta: 'openclaw', epsilon: 'hermes', zeta: 'pi',
  };

  it('ask nothing more of any computer in an hour on the home page than 3.x does', async () => {
    const hour = async (withSources: boolean) => {
      const { created, end, open, sources } = await setUp({ ids: Object.keys(backends), backends, rosterRefreshIntervalMs: 30_000 });
      if (withSources) await open(...Object.keys(backends));
      for (let minute = 0; minute < 60; minute += 1) {
        for (const source of sources.all()) if (withSources) source.sync();
        await pass(60_000);
      }
      const contacts = created.map((adapter) => [adapter.connection.id, ...adapter.contacts]);
      await end();
      return contacts;
    };
    const before = await hour(false);
    expect(before.flat().filter((contact) => contact === 'listSessions').length).toBeGreaterThan(10);
    expect(await hour(true)).toEqual(before);
  });
});
