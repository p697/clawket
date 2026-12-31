import type { Item, Seat, SourceEvent } from '@clawket/inbox';
import { describe, expect, it, vi } from 'vitest';
import { Shared, type State } from '../../src/store/state';
import { answers, computer, convOf, hostOf, item, KEY, NOON, page, pass, shell, useClock } from './bench';

useClock();
const rows = (...names: string[]) => names.map((name) => item(`codex:${name}`));
const mine = (key: string): Item => item(key, { mine: true, state: 'ask', title: 'Asks' });
const hello = (more: Partial<Extract<SourceEvent, { t: 'hello' }>> = {}): SourceEvent =>
  ({ t: 'hello', host: hostOf(), me: { id: 'here', owner: true, write: true }, items: [], asOf: NOON, ...more });

describe('an answer that was on its way', () => {
  it('about one conversation takes nothing back that was said of others', async () => {
    const desk = computer('desk', rows('a', 'b', 'c'));
    const { host, store } = await page([desk]);
    const answer = desk.hold();
    store.open(KEY);
    await pass();
    desk.tell({ t: 'items', items: rows('a', 'b', 'c'), asOf: NOON + 5 });
    desk.tell({ t: 'item', item: mine('codex:b') });
    desk.tell({ t: 'gone', key: 'codex:c', why: 'removed' });
    desk.tell({ t: 'item', item: item('codex:new') });
    const said = () => store.now().rows.map(({ key, item: { state } }) => [key, state]);
    const before = said();
    expect(before).toEqual([[KEY, 'idle'], ['desk/codex:b', 'ask'], ['desk/codex:new', 'idle']]);
    answer();
    await pass();
    expect(store.now().convs[KEY]!.turns.length).toBe(1);
    expect([said(), store.now().counts.mine]).toEqual([before, 1]);
    expect([host.of('badge').map(({ n }) => n), host.of('notices/clear')]).toEqual([[0, 1], []]);
  });

  it('leaves the list of a computer that has just started whole', async () => {
    const desk = { ...computer('desk', []), start: () => undefined };
    const { store } = await page([desk]);
    desk.tell({ t: 'up', way: 'here' });
    desk.tell(hello({ host: hostOf({ ready: false }) }));
    const answered: ((conv: unknown) => void)[] = [];
    answers(desk, 'conv', () => new Promise((done) => answered.push(done as never)));
    store.open('desk/claude-code:1');
    // More than 50 at once come as a window, and the few of the next Agent one by one.
    desk.tell({ t: 'items', items: Array.from({ length: 60 }, (_, index) => item(`codex:${index}`)), asOf: NOON + 1 });
    for (const name of ['1', '2', '3']) desk.tell({ t: 'item', item: item(`pi:${name}`) });
    desk.tell({ t: 'item', item: item('claude-code:1') });
    expect(store.now().rows.length).toBe(64);
    expect(answered.length).toBe(1);
    answered[0]!({ ...convOf(item('claude-code:1')), asOf: NOON + 2 });
    await pass();
    expect([store.now().rows.length, store.now().rows.filter(({ item: { agent } }) => agent === 'pi').length]).toEqual([64, 3]);
  });

  it('gives a row no older words than the last window did, and does not bring one back that this has left', async () => {
    for (const isListed of [true, false]) {
      const desk = computer('desk', rows('a', 'b'));
      const { store } = await page([desk]);
      const answer = desk.hold();
      store.open(KEY);
      await pass();
      desk.tell({ t: 'item', item: item('codex:a', { title: 'First' }) });
      desk.tell({ t: 'items', items: [...(isListed ? [item('codex:a', { title: 'Second' })] : []), item('codex:b')], asOf: NOON + 5 });
      answer();
      await pass();
      expect(store.now().convs[KEY]!.turns.length).toBe(1);
      expect(store.now().rows.map(({ item: { title } }) => title)).toEqual([...(isListed ? ['Second'] : []), 'codex:b']);
      store.stop();
    }
  });

  it('about rows is followed by all that was said of rows, and by nothing about conversations', async () => {
    const desk = computer('desk', rows('a', 'b'), { more: { 'codex:a': { queued: [{ nonce: 'q1', text: 'Waits', at: NOON, state: 'waiting' }] } } });
    const { store } = await page([desk]);
    store.open(KEY);
    await pass();
    let answer = (_: unknown): void => undefined;
    answers(desk, 'list', () => new Promise((done) => (answer = done as never)));
    answers(desk, 'unqueue', () => ({ text: 'Waits' }));
    const list = store.ask('desk', 'list', { of: 'children', key: KEY });
    await pass();
    desk.tell({ t: 'conv', conv: { ...desk.read('codex:a'), asOf: NOON + 1 } });
    desk.tell({ t: 'item', item: item('codex:b', { title: 'Now' }) });
    desk.tell({ t: 'gone', key: 'codex:child', why: 'removed' });
    await store.edit(KEY, 'q1');
    answer({ items: [item('codex:b', { title: 'Then' }), item('codex:child')], asOf: NOON + 1 });
    await list;
    expect(store.now().rows.map(({ item: { title } }) => title)).toEqual(['codex:a', 'Now']);
    // The user has taken it back meanwhile.
    expect(store.now().convs[KEY]!.queued).toEqual([]);
  });
});

describe('a source that breaks its promise', () => {
  it('has an Agent nobody can name, and everything else goes on', async () => {
    const [good, bad] = [computer('good', rows('a')), computer('bad', rows('b'))];
    const { store } = await page([good, bad]);
    const [codex, claude] = hostOf().agents;
    const drawn = vi.fn();
    store.watch(drawn);
    bad.tell(hello({ host: hostOf({ agents: [{ ...codex!, id: '' }, undefined as unknown as Seat, claude!] }), items: rows('b') }));
    expect(store.now().seats.map(({ id }) => id)).toEqual(['good/codex', 'good/claude-code', 'bad/claude-code']);
    good.tell({ t: 'item', item: mine('codex:a') });
    expect([drawn.mock.calls.length, store.now().counts.mine, store.now().rows.length]).toEqual([2, 1, 2]);
  });

  it('cannot be listened to, and the page has all others', async () => {
    const deaf = { ...computer('deaf', []), on: () => { throw new Error('One listener at a time'); } };
    const mute = { ...computer('mute', []), on: () => () => { throw new Error('No'); } };
    const { host, store } = await page([deaf, mute, computer('desk', rows('a'))]);
    expect(store.now().rows.map(({ key }) => key)).toEqual([KEY]);
    expect(host.of('log')).toEqual([{ t: 'log', code: 'source.link' }]);
    await pass(20_000);
    expect(store.now().sources.map(({ id, phase }) => [id, phase])).toEqual([['deaf', 'old'], ['mute', 'old'], ['desk', 'live']]);
    store.use([]);
    expect(store.now().sources).toEqual([]);
  });

  it('cannot stop the page from drawing, even if the list cannot be worked out once', () => {
    const relist = vi.fn((): Partial<State> => ({ ready: true }));
    const shared = new Shared({ ready: false } as State, relist);
    const drawn = vi.fn();
    shared.watch(drawn);
    relist.mockImplementationOnce(() => { throw new Error('No'); });
    expect(() => shared.listChanged()).toThrow('No');
    shared.change({ openKey: KEY });
    expect([drawn.mock.calls.length, shared.now().openKey, shared.now().ready]).toEqual([1, KEY, false]);
    shared.listChanged();
    expect([drawn.mock.calls.length, shared.now().ready]).toEqual([2, true]);
  });
});

describe('an Agent the shell shows itself', () => {
  const seats = hostOf().agents;
  const linked = { agents: [{ ...seats[0]!, id: 'openclaw' }, seats[0]!], replaces: [{ agent: 'openclaw', fp: 'paired' }] };

  it('is left out of its computer, and comes back when the shell no longer shows it', async () => {
    const desk = computer('desk', [mine('openclaw:main'), mine('codex:a')], { host: linked });
    const { host, store } = await page([desk], shell({ nested: true, native: ['paired'] }));
    expect(store.now().rows.map(({ key }) => key)).toEqual(['desk/codex:a']);
    expect(store.now().seats.map(({ id }) => id)).toEqual(['desk/codex']);
    expect(host.of('badge').at(-1)).toEqual({ t: 'badge', n: 1 });
    expect(host.of('link/state').at(-1)?.agents).toEqual(['codex']);
    store.saveNow();
    expect(host.of('keep/list').at(-1)?.list?.host.agents).toHaveLength(2);
    host.tell({ t: 'nested', on: false, native: [] });
    expect(store.now().rows).toHaveLength(2);
    expect(host.of('badge').at(-1)).toEqual({ t: 'badge', n: 2 });
  });

  it('of another pairing stays', async () => {
    const desk = computer('desk', [mine('openclaw:main')], { host: linked });
    const { store } = await page([desk], shell({ nested: true, native: ['another'] }));
    expect(store.now().rows).toHaveLength(1);
  });
});

describe('a page without a source', () => {
  it('leaves the badge alone while there is one to come', async () => {
    const waiting = shell({ sources: [{ id: 'desk', kind: 'local' }] });
    const { store } = await page([], waiting);
    expect(waiting.of('badge')).toEqual([]);
    store.use([computer('desk', [mine('codex:a')])]);
    await pass();
    expect(waiting.of('badge')).toEqual([{ t: 'badge', n: 1 }]);
    // Nothing is paired, so nothing can wait.
    expect((await page([])).host.of('badge')).toEqual([{ t: 'badge', n: 0 }]);
  });
});
