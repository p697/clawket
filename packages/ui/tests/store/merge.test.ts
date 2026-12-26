import type { Access, Item } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { computer, FULL, item, keptBy, NOON, page, pass, shell, useClock } from './bench';

useClock();
const keys = (rows: readonly { key: string }[]) => rows.map(({ key }) => key);
const FP = 'print';
const REPLACES = { replaces: [{ agent: 'codex', fp: FP }] };

describe('one list over several computers', () => {
  it('sorts by time, and equal times always the same way', async () => {
    const early = item('codex:a', { at: NOON - 5_000 });
    const same = { at: NOON - 1_000 };
    const { store } = await page([
      computer('desk', [early, item('codex:b', same)]),
      computer('attic', [item('codex:b', same), item('codex:a', same)]),
    ]);
    expect(keys(store.now().rows)).toEqual(['attic/codex:a', 'attic/codex:b', 'desk/codex:b', 'desk/codex:a']);
    expect(store.now().seats.map(({ id }) => id)).toEqual(['desk/codex', 'desk/claude-code', 'attic/codex', 'attic/claude-code']);
    expect(store.now().ready).toBe(true);
  });

  it('keeps the rows of a computer that goes away, and says after 20 s that they are old', async () => {
    const desk = computer('desk', [item('codex:run', { state: 'run' }), item('codex:ask', { state: 'ask', mine: true, need: 'Yes?', ask: 'q1' })]);
    const attic = computer('attic', [item('codex:other', { state: 'ask', mine: true })]);
    const { host, store } = await page([desk, attic]);
    expect(store.now().counts).toEqual({ mine: 2, working: 1 });
    desk.fall();
    await pass(19_000);
    expect(store.now().counts).toEqual({ mine: 2, working: 1 });
    expect(store.now().rows.filter(({ asOf }) => asOf !== undefined).length).toBe(2);
    await pass(1_000);
    const { counts, rows, ready, sources } = store.now();
    expect(counts).toEqual({ mine: 1, working: 0 });
    expect(sources.map(({ phase, why }) => [phase, why])).toEqual([['old', 'away'], ['live', undefined]]);
    expect(rows.filter(({ key }) => key.startsWith('desk/')).map(({ item: { ask, mine, need, state } }) => [state, mine, need, ask]))
      .toEqual([['idle', false, undefined, undefined], ['idle', false, undefined, undefined]]);
    expect(ready).toBe(true);
    // A badge goes down for what is known, and both were heard in this run.
    expect(host.of('badge').map(({ n }) => n)).toEqual([2, 1]);
    desk.rise();
    expect(store.now().counts).toEqual({ mine: 2, working: 1 });
  });

  it('shows title and time of a locked row, and counts and opens it nowhere', async () => {
    const rows = [item('codex:free', { state: 'ask', mine: true }), item('claude-code:shut', { state: 'ask', mine: true, unread: true, need: 'Secret', line: 'Saved preview' })];
    const access: Access = { full: false, canAdd: false, rules: [{ source: 'desk', agent: 'codex', level: 'open' }] };
    const desk = computer('desk', rows);
    const { host, store } = await page([desk], shell({ access: { ...access, loading: true } }));
    const preview = () => store.now().rows.find(({ key }) => key === 'desk/claude-code:shut')?.item.line;
    expect(preview()).toBe('');
    store.open('desk/claude-code:shut');
    await pass();
    expect([store.now().counts.mine, desk.asked]).toEqual([2, []]);
    host.tell({ t: 'access', access });
    await pass(5_000);
    const shut = store.now().rows.find(({ key }) => key === 'desk/claude-code:shut')!;
    expect(shut).toMatchObject({ level: 'locked', item: { title: 'claude-code:shut', at: NOON - 60_000, line: '', state: 'idle', mine: false, unread: false } });
    expect(JSON.stringify(shut.item)).not.toContain('Secret');
    expect([store.now().counts.mine, desk.asked]).toEqual([1, ['ahead codex:free']]);
    host.tell({ t: 'access', access: FULL });
    await pass();
    expect(preview()).toBe('Saved preview');
    expect(desk.asked).toContain('conv claude-code:shut');
  });

  it('leaves out what is put away and who works for another one, unless they need the user', async () => {
    const { store } = await page([computer('desk', [
      item('codex:a', { archived: true }), item('codex:b', { parent: 'codex:a' }), item('codex:c', { parent: 'codex:a', state: 'ask', mine: true }),
    ])]);
    expect(store.now().rows.map(({ item: { key, parent } }) => [key, parent])).toEqual([['desk/codex:c', 'desk/codex:a']]);
  });
});

describe('a linked computer and its 3.x connection', () => {
  const pair = (linked: Partial<Item> = {}, old: Partial<Item> = {}) => ({
    link: computer('desk', [item('codex:native', { was: [`${FP}/agent:main`], ...linked })], { host: REPLACES }),
    phone: computer('paired', [item('codex:agent:main', old), item('codex:only', {})], { kind: 'connection', host: { fp: FP } }),
  });

  it('shows a previously covered account again when its unmatched local draft arrives late', async () => {
    const { phone, link } = pair();
    const { host, store } = await page([link, phone]);
    await pass(5_000);
    expect(host.of('link/state').at(-1)?.covered).toEqual(['paired']);
    const key = 'paired/codex:only';
    host.tell({ t: 'draft', key, draft: { text: 'Old offline notes' } });
    await pass(1);
    expect(keys(store.now().rows)).toContain(key);
    expect(host.of('link/state').at(-1)?.covered).toEqual([]);
    expect(store.now().drafts[key]?.text).toBe('Old offline notes');
    expect(store.now().drafts['desk/codex:native']).toBeUndefined();
    host.tell({ t: 'draft', key });
    await pass(5_001);
    expect(host.of('link/state').at(-1)?.covered).toEqual(['paired']);
  });

  it.each([{ pinned: true }, { unread: true }, { state: 'run' as const }, { mine: true }])(
    'keeps an old row with local work until it has a verified counterpart', async (state) => {
      const { link, phone } = pair();
      const { host, store } = await page([link, phone]);
      phone.tell({ t: 'item', item: item('codex:only', state) });
      await pass(5_001);
      expect(keys(store.now().rows)).toContain('paired/codex:only');
      expect(host.of('link/state').at(-1)?.covered).toEqual([]);
    },
  );

  it('keeps the usable original until the linked copy grants the same access', async () => {
    const { link, phone } = pair();
    const access: Access = { full: false, canAdd: false, rules: [{ source: 'paired', level: 'open' }] };
    const { host, store } = await page([link, phone], shell({ access }));
    await pass(6_000);
    expect(keys(store.now().rows)).toContain('paired/codex:agent:main');
    expect(keys(store.now().rows)).not.toContain('desk/codex:native');
    expect(host.of('link/state').at(-1)?.covered).toEqual([]);
    host.tell({ t: 'access', access: FULL });
    await pass(1);
    expect(host.of('link/state').at(-1)?.covered).toEqual(['paired']);
    expect(keys(store.now().rows)).toEqual(['desk/codex:native']);
  });

  it('are one list after 5 s, and the connection is back 20 s after the link has gone', async () => {
    const { link, phone } = pair();
    const { host, store } = await page([link, phone]);
    // The same conversation from both stands there once from the start.
    expect(keys(store.now().rows)).toEqual(['desk/codex:native', 'paired/codex:only']);
    await pass(4_900);
    expect(store.now().sources.length).toBe(2);
    await pass(100);
    expect([keys(store.now().rows), store.now().sources.length, store.now().seats.length]).toEqual([['desk/codex:native'], 1, 2]);
    expect(host.of('link/state').at(-1)).toEqual({ t: 'link/state', id: 'desk', up: true, agents: ['codex', 'claude-code'], covered: ['paired'] });

    link.fall();
    expect(host.of('link/state').at(-1)).toMatchObject({ up: false, covered: [] });
    await pass(5_000);
    expect(keys(store.now().rows)).toEqual(['desk/codex:native']);
    link.rise();
    await pass(60_000);
    expect(keys(store.now().rows)).toEqual(['desk/codex:native']);

    link.fall();
    await pass(19_900);
    expect(keys(store.now().rows)).toEqual(['desk/codex:native']);
    await pass(100);
    expect(keys(store.now().rows)).toEqual(['paired/codex:agent:main', 'paired/codex:only']);
    await pass(10_000);
    link.rise();
    expect(store.now().sources.length).toBe(2);
    await pass(5_000);
    expect(keys(store.now().rows)).toEqual(['desk/codex:native']);
  });

  it('share marks and a draft once, and what was read over the link is read after it', async () => {
    const { link, phone } = pair({ unread: true, state: 'done' }, { pinned: true, unread: false, state: 'done' });
    const { host, store } = await page([link, phone], shell({ last: { drafts: { 'paired/codex:agent:main': { text: 'Half a thought' } } } }));
    await pass(5_000);
    expect(link.asked.filter((one) => one.startsWith('mark'))).toEqual(['mark codex:native', 'mark codex:native']);
    expect(link.read('codex:native').item).toMatchObject({ pinned: true, unread: false });
    expect(store.now().drafts['desk/codex:native']).toEqual({ text: 'Half a thought' });
    expect(host.of('keep/pref')).toEqual([{ t: 'keep/pref', name: 'covered/paired', value: 'desk' }]);

    phone.tell({ t: 'item', item: item('codex:agent:main', { unread: true, state: 'done' }) });
    link.fall();
    await pass(20_000);
    expect(phone.asked).toEqual(['mark codex:agent:main']);
    // Not again: a pin that was taken away on the computer stays away.
    const again = await page([pair({ pinned: false }, { pinned: true }).link, phone], shell({ prefs: { 'covered/paired': 'desk' } }));
    await pass(5_000);
    expect(again.store.now().rows[0]!.item.pinned).toBe(false);
  });

  it('hides nothing that is open, and leads to the computer afterwards', async () => {
    const { link, phone } = pair();
    const { store } = await page([link, phone]);
    store.open('paired/codex:agent:main');
    await pass(30_000);
    expect(keys(store.now().rows)).toContain('paired/codex:agent:main');
    expect(store.now().opened?.key).toBe('paired/codex:agent:main');
    store.close();
    await pass(5_000);
    expect(keys(store.now().rows)).toEqual(['desk/codex:native']);
    store.open('paired/codex:agent:main');
    expect(store.now().openKey).toBe('desk/codex:native');
  });

  it('are one list from the first moment of the next start', async () => {
    const first = pair();
    const { host, store } = await page([first.link, first.phone]);
    await pass(10_000);
    const last = keptBy(host);
    expect(Object.keys(last.lists!).sort()).toEqual(['desk', 'paired']);
    store.stop();
    const prefs = { 'covered/paired': host.of('keep/pref').at(-1)!.value! };
    for (const isComing of [true, false]) {
      const { link, phone } = pair();
      const next = await page([isComing ? link : { ...link, start: () => undefined }, phone], shell({ prefs, last }));
      expect(keys(next.store.now().rows)).toEqual(['desk/codex:native']);
      await pass(19_900);
      expect(keys(next.store.now().rows)).toEqual(['desk/codex:native']);
      await pass(100);
      expect(keys(next.store.now().rows)).toEqual(isComing ? ['desk/codex:native'] : ['paired/codex:agent:main', 'paired/codex:only']);
    }
  });

  it('also share a draft that was written while the link was away, and none a second time', async () => {
    const { link, phone } = pair();
    const { store } = await page([link, phone], shell({ prefs: { 'covered/paired': 'desk' }, last: { drafts: { 'paired/codex:agent:main': { text: 'Went over long ago' } } } }));
    await pass(5_000);
    expect(Object.keys(store.now().drafts)).toEqual(['paired/codex:agent:main']);
    link.fall();
    await pass(20_000);
    store.draft('paired/codex:agent:main', { text: 'Written meanwhile' });
    link.rise();
    await pass(5_000);
    expect(store.now().drafts['desk/codex:native']).toEqual({ text: 'Written meanwhile' });
    store.draft('desk/codex:native');
    link.fall();
    await pass(20_000);
    link.rise();
    await pass(5_000);
    expect(store.now().drafts['desk/codex:native']).toBeUndefined();
  });

  it('says which messages still wait at the computer that is away', async () => {
    const { link, phone } = pair({ queued: 2 });
    const { store } = await page([link, phone]);
    await pass(5_000);
    link.fall();
    await pass(20_000);
    expect(store.now().rows.find(({ key }) => key === 'paired/codex:agent:main')?.elsewhere).toBe(2);
  });
});
