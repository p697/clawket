import type { Host, Item, Place, Quota, Seat, Text } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { awayOf, heardOf, waitedAt, whyNone } from '../../src/home/away';
import { agentsOf, firstOf, groupsOf, matches, onlyAssistants, sharedNames, type Tab } from '../../src/home/list';
import { projectsOf } from '../../src/home/projects';
import { accountsOf, leastOf } from '../../src/home/quotas';
import type { Store } from '../../src/store/store';
import { computer, hostOf, item, NOON, page, pass, shell, useClock } from '../store/bench';

useClock();
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const keys = (rows: readonly { key: string }[]) => rows.map(({ key }) => key);
const say = (text?: Text) => (typeof text === 'string' ? text : text?.say ?? '');
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const list = (store: Store, tab: Tab, more: Partial<Parameters<typeof groupsOf>[2]> = {}) =>
  groupsOf(store.now().rows, tab, { now: NOON, waited: new Set(), dayOf, ...more }).map(({ kind, rows }) => [kind, keys(rows)]);
const project = (id: string, name: string, repo?: string): Place => ({ kind: 'project', id, name, ...(repo && { repo }) });
const seat = (id: string, more: Partial<Seat> = {}): Seat => ({ ...hostOf().agents[0]!, id, name: id, ...more });
const quota = (left: number, more: Partial<Quota> = {}): Quota => ({ id: 'week', label: 'Week', left, ...more });
const at = (hours: number): number => NOON - hours * HOUR;

describe('the three lists', () => {
  const rows: Item[] = [
    item('codex:ask', { mine: true, state: 'ask', at: at(1) }),
    item('codex:kept', { mine: true, state: 'stuck', pinned: true, at: at(2) }),
    item('codex:run', { state: 'run', at: at(0.5) }),
    item('codex:new', { state: 'done', unread: true, at: at(30) }),
    item('codex:seen', { state: 'done', at: at(3) }),
    item('codex:stale', { state: 'done', at: at(25) }),
    item('codex:put', { state: 'done', put: true, unread: true, at: at(4) }),
    item('codex:job', { state: 'done', job: true, unread: true, at: at(5) }),
    item('codex:failed', { state: 'stuck', job: true, mine: true, at: at(6) }),
    item('openclaw:aide', { main: true, at: at(40) }),
    item('codex:pin', { pinned: true, at: at(50) }),
    item('codex:old', { at: at(60) }),
  ];

  it('puts what waits first, then what has been done, and never a schedule that went well', async () => {
    const { store } = await page([computer('desk', rows, { host: { since: at(48) } })]);
    expect(list(store, 'mine')).toEqual([
      ['mine', ['desk/codex:kept', 'desk/codex:ask', 'desk/codex:failed']],
      ['done', ['desk/codex:seen', 'desk/codex:new']],
    ]);
    expect(list(store, 'mine', { openKey: 'desk/codex:stale' })[1]).toEqual(['done', ['desk/codex:seen', 'desk/codex:stale', 'desk/codex:new']]);
    expect(list(store, 'working')).toEqual([['working', ['desk/codex:run']]]);
  });

  it('shows nothing from before the user began as done', async () => {
    const { store } = await page([computer('desk', rows, { host: { since: at(3.5) } })]);
    expect(list(store, 'mine')[1]).toEqual(['done', ['desk/codex:seen']]);
  });

  it('puts assistants on top like contacts, then what the user has pinned, then the days', async () => {
    const { store } = await page([computer('desk', rows)]);
    const [assistants, top, today, ...before] = list(store, 'all');
    expect(assistants).toEqual(['assistants', ['desk/openclaw:aide']]);
    expect(top).toEqual(['pinned', ['desk/codex:kept', 'desk/codex:pin']]);
    expect(today![1]).toEqual(['run', 'ask', 'seen', 'put', 'job', 'failed'].map((name) => `desk/codex:${name}`));
    expect(before.map(([kind]) => kind)).toEqual(['day', 'day']);
    const groups = groupsOf(store.now().rows, 'all', { now: NOON, waited: new Set(), dayOf });
    expect(firstOf(groups, 4).map(({ rows: some }) => some.length)).toEqual([1, 2, 1]);
    expect(firstOf(groups, 99)).toEqual(groups);
  });

  it('finds every word somewhere in a row', async () => {
    const { store } = await page([computer('desk', [item('codex:a', { title: 'The Menu', line: 'Prices are aligned', place: project('p', 'Cafe') })])]);
    const [row] = store.now().rows;
    expect(['menu', 'cafe PRICES', 'codex menu', ' aligned  the '].map((words) => matches(row!, words.trim(), say))).toEqual([true, true, true, true]);
    expect(matches(row!, 'menu birds', say)).toBe(false);
    expect(matches({ ...row!, level: 'locked' }, 'menu', say)).toBe(false);
  });
});

describe('who the page is for', () => {
  const seats = async (...ids: [id: string, state?: Seat['state']][]) => {
    const host: Partial<Host> = { agents: ids.map(([id, state = 'ready']) => seat(id, { state })) };
    return (await page([computer('desk', [], { host })])).store.now().seats;
  };
  it('knows people who only talk to assistants', async () => {
    expect(onlyAssistants(await seats(['openclaw'], ['hermes'], ['local-model'], ['codex', 'absent']))).toBe(true);
    expect(onlyAssistants(await seats(['openclaw'], ['codex']))).toBe(false);
    expect(onlyAssistants(await seats(['codex', 'signed-out']))).toBeUndefined();
    expect(onlyAssistants([])).toBeUndefined();
  });

  it('offers one entry for each product, and none where there is nothing to choose', async () => {
    const desk = computer('desk', [item('codex:a'), item('claude-code:a')]);
    const attic = computer('attic', [item('codex:b'), item('pi:b')], { host: { agents: [seat('pi'), seat('codex')] } });
    const { store } = await page([desk, attic]);
    expect(agentsOf(store.now().rows, store.now().seats)).toEqual(['codex', 'claude-code', 'pi']);
    expect(agentsOf(store.now().rows.filter(({ item: { agent } }) => agent === 'pi'), store.now().seats)).toEqual([]);
  });
});

describe('projects of several computers', () => {
  const at = (id: string, name: string, repo?: string, more: Partial<Item> = {}) => item(`codex:${id}`, { place: project(id, name, repo), ...more });
  const strip = (store: Store) => projectsOf(store.now().rows).map(({ computer: own, mine, name, places }) => [name, own, mine, places.size]);

  it('makes one of a repository, and tells two of the same name apart', async () => {
    const { store } = await page([
      computer('desk', [at('a', 'Cafe', 'r1', { mine: true }), at('b', 'Birds')]),
      computer('attic', [at('c', 'cafe-copy', 'r1', { mine: true }), at('d', 'Birds')], { host: { name: 'Attic' } }),
    ]);
    expect(strip(store)).toEqual([['cafe-copy', undefined, 2, 2], ['Birds', 'Attic', 0, 1], ['Birds', 'Studio', 0, 1]]);
    expect([...sharedNames(store.now().rows)]).toEqual(['Birds']);
  });

  it('leaves two folders of one repository apart', async () => {
    const { store } = await page([computer('desk', [at('a', 'Main', 'r1'), at('b', 'Branch', 'r1')])]);
    expect(strip(store).map(([name]) => name)).toEqual(['Main', 'Branch']);
  });

  it('leaves out what is old, scheduled or locked', async () => {
    const rows = [
      at('new', 'New'), at('old', 'Old', undefined, { at: NOON - 9 * DAY }), at('job', 'Job', undefined, { job: true }),
      item('pi:x', { place: project('x', 'Locked') }),
    ];
    const access = { full: false, canAdd: false, rules: [{ source: 'desk', agent: 'codex', level: 'open' as const }] };
    const { store } = await page([computer('desk', rows, { host: { since: NOON - 3 * DAY } })], shell({ access }));
    expect(store.now().rows).toHaveLength(4);
    expect(strip(store).map(([name]) => name)).toEqual(['New']);
  });
});

describe('what is left', () => {
  const accounts = async (...hosts: Seat[][]) => {
    const { store } = await page(hosts.map((agents, index) => computer(`c${index}`, [], { host: { name: `Computer ${index}`, agents } })));
    return { store, now: () => accountsOf(store.now().seats, NOON) };
  };
  it('shows one account once, and names the computer only where there are several', async () => {
    const { now } = await accounts(
      [seat('codex', { account: 'a', quota: [quota(40)] }), seat('pi', { quota: [quota(90)] })],
      [seat('codex', { account: 'a', quota: [quota(40)] }), seat('pi', { quota: [quota(15)] })],
    );
    expect(now().map(({ agent, computer: own, least }) => [agent, own, least?.left])).toEqual([
      ['codex', undefined, 40], ['pi', 'Computer 0', 90], ['pi', 'Computer 1', 15],
    ]);
    expect(leastOf(now(), 'pi')?.left).toBe(15);
    expect(leastOf(now(), 'hermes')).toBeUndefined();
  });

  it('takes the newest reply of an Agent that names no account', async () => {
    const reply = (left: number, asOf: number) => [seat('claude-code', { quota: [quota(left, { asOf })] })];
    const { now } = await accounts(reply(70, NOON - 9_000), reply(30, NOON - 1_000), reply(50, NOON - 5_000));
    expect(now().map(({ computer: own, least }) => [own, least?.left])).toEqual([[undefined, 30]]);
  });

  it('prefers a computer that is there, and says when the other was heard', async () => {
    const codex = (left: number) => [seat('codex', { account: 'a', quota: [quota(left)] })];
    const desk = computer('desk', [], { host: { agents: codex(40) } });
    const attic = computer('attic', [], { host: { agents: codex(35) } });
    const { store } = await page([desk, attic]);
    desk.fall();
    await pass(21_000);
    expect(accountsOf(store.now().seats, NOON).map(({ heard, least }) => [least?.left, heard])).toEqual([[35, undefined]]);
    attic.fall();
    await pass(21_000);
    const [last] = accountsOf(store.now().seats, NOON);
    expect(last!.heard).toBeGreaterThan(0);
  });
});

describe('computers that are away', () => {
  it('says why only when none is there, and remembers what waited', async () => {
    const desk = computer('desk', [item('codex:a', { mine: true, state: 'ask' }), item('codex:b')]);
    const attic = computer('attic', [item('codex:c', { mine: true, state: 'ask' })], { host: { name: 'Attic' } });
    const { store } = await page([desk, attic]);
    const none = (online = true) => whyNone(store.now().sources, online);
    attic.fall('away');
    expect(none()).toBeUndefined();
    expect(awayOf(store.now().sources).map(({ id }) => id)).toEqual(['attic']);
    expect(awayOf(store.now().sources).flatMap(waitedAt)).toEqual([]);
    await pass(21_000);
    expect(store.now().counts.mine).toBe(1);
    expect(awayOf(store.now().sources).flatMap(waitedAt)).toEqual(['attic/codex:c']);
    desk.fall('away');
    expect(none()).toEqual({ say: 'down.away' });
    expect(none(false)).toEqual({ say: 'down.net' });
    attic.rise();
    expect(none()).toBeUndefined();
    const waited = new Set(['desk/codex:a']);
    expect(list(store, 'mine', { waited })[0]).toEqual(['mine', ['attic/codex:c', 'desk/codex:a']]);
  });

  it('counts none as missing that the user has paused', async () => {
    const desk = computer('desk', []);
    const { store } = await page([desk]);
    desk.fall('paused');
    expect(awayOf(store.now().sources)).toEqual([]);
    expect(whyNone(store.now().sources, true)).toEqual({ say: 'down.paused' });
    expect(whyNone([], true)).toBeUndefined();
  });

  it('says from when it is, whatever the reason, and nothing where nobody has said anything', async () => {
    const desk = computer('desk', [item('codex:a')]);
    const attic = computer('attic', []);
    const { store } = await page([desk, attic]);
    await pass(5_000);
    desk.fall('unwatched');
    attic.fall('paused');
    expect(awayOf(store.now().sources)).toEqual([]);
    expect(heardOf(store.now().sources)).toBe(NOON);
    expect(heardOf(store.now().sources.filter(({ id }) => id === 'attic'))).toBeUndefined();
    expect(heardOf([])).toBeUndefined();
  });
});
