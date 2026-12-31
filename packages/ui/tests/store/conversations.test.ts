import { type Conv, type Item, Refused, type SourceEvent } from '@clawket/inbox';
import { describe, expect, it, vi } from 'vitest';
import { answers, computer, convOf, FULL, hostOf, item, keptBy, NOON, page, pass, shell, turn, useClock } from './bench';

useClock();
const [KEY, OTHER] = ['desk/codex:a', 'desk/codex:b'];
const two = () => [item('codex:a'), item('codex:b')];
const hello = (items: Item[], more: Partial<Extract<SourceEvent, { t: 'hello' }>> = {}): SourceEvent =>
  ({ t: 'hello', host: hostOf(), me: { id: 'here', owner: true, write: true }, items, asOf: NOON, ...more });

describe('what a source says', () => {
  it('is taken in any order, also about rows nobody has heard of', async () => {
    const desk = computer('desk', two());
    const { host, store } = await page([desk]);
    desk.tell({ t: 'live', key: 'codex:new', live: { runId: 'r', text: 'x', startedAt: 0, steps: 0, said: [] } });
    desk.tell({ t: 'gone', key: 'codex:never', why: 'removed' });
    desk.tell({ t: 'item', item: item('codex:new', { at: NOON }) });
    expect(store.now().rows.map(({ key }) => key)).toEqual(['desk/codex:new', KEY, OTHER]);
    // No key can be made of these two. They are left out, and everything else goes on.
    desk.tell({ t: 'item', item: item('codex:c', { key: 'nonsense' }) });
    desk.tell({ t: 'items', items: [item('codex:a'), item('codex:c', { key: '' })], asOf: NOON + 1 });
    desk.tell({ t: 'from-the-future' } as unknown as SourceEvent);
    expect(store.now().rows.map(({ key }) => key)).toEqual([KEY]);
    expect(host.of('log').length).toBe(1);
  });

  it('counts only within one connection, where nothing older replaces something newer', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    desk.tell({ t: 'items', items: [item('codex:a', { title: 'Now' })], asOf: NOON + 10 });
    desk.tell({ t: 'items', items: two(), asOf: NOON + 5 });
    expect(store.now().rows.map(({ item: { title } }) => title)).toEqual(['Now']);
    // The computer restarted, and its clock begins earlier.
    desk.fall();
    desk.tell({ t: 'up', way: 'far' });
    desk.tell(hello([item('codex:b', { title: 'Later' })], { asOf: 5 }));
    expect(store.now().rows.map(({ item: { title } }) => title)).toEqual(['Later']);
  });

  it('is asked of every source at the same time, and a slow, a broken or an old one holds up nobody', async () => {
    const desk = computer('desk', [item('codex:a', { mine: true, state: 'ask' })]);
    const broken = { ...computer('broken', []), start: () => { throw new Error('No'); }, view: () => { throw new Error('No'); } };
    const silent = { ...computer('silent', []), start: () => undefined };
    const { host, store } = await page([broken, silent, desk]);
    expect(store.now().rows.map(({ key }) => key)).toEqual([KEY]);
    expect(store.now().ready).toBe(false);
    store.open(KEY);
    await pass();
    expect(store.now().convs[KEY]?.turns.length).toBe(1);
    await pass(20_000);
    expect(store.now().ready).toBe(true);
    expect(store.now().sources.map(({ id, phase }) => [id, phase])).toEqual([['broken', 'old'], ['silent', 'old'], ['desk', 'live']]);
    expect(host.of('log')).toEqual([{ t: 'log', code: 'source.link' }]);
    // Nobody knows what those two have, so the badge does not claim a number that may be too low.
    expect(host.of('badge')).toEqual([]);
  });

  it('keeps older rows that were asked for, and rows from before while an engine is still reading', async () => {
    const desk = computer('desk', two());
    desk.ask = (async () => ({ items: [item('codex:old', { at: 1 }), item('codex:a', { title: 'Stale' })], asOf: NOON - 1 })) as unknown as typeof desk.ask;
    const { store } = await page([desk]);
    await store.ask('desk', 'list', { of: 'older' });
    const titles = () => store.now().rows.map(({ item: { title } }) => title);
    expect(titles()).toEqual(['codex:a', 'codex:b', 'codex:old']);
    desk.tell({ t: 'items', items: [item('codex:a')], asOf: NOON + 1 });
    expect(titles()).toEqual(['codex:a', 'codex:old']);
    desk.fall();
    desk.tell({ t: 'up', way: 'here' });
    desk.tell(hello([item('codex:b')], { host: hostOf({ ready: false }) }));
    expect(titles()).toEqual(['codex:a', 'codex:b', 'codex:old']);
    desk.tell({ t: 'host', host: hostOf() });
    expect(titles()).toEqual(['codex:b']);
  });

  it('applies again what came while an answer was on its way', async () => {
    const desk = computer('desk', two(), { more: { 'codex:a': { turns: [turn('1', { reply: [] })], live: { runId: 'r', text: 'Wri', startedAt: 0, steps: 0, said: [] } } } });
    const { store } = await page([desk]);
    const answer = desk.hold();
    store.open(KEY);
    await pass();
    const done = item('codex:a', { state: 'done', line: 'All done', at: NOON });
    desk.tell({ t: 'live', key: 'codex:a' });
    desk.tell({ t: 'item', item: done });
    desk.tell({ t: 'item', item: item('codex:b', { title: 'Renamed' }) });
    expect(store.now().convs[KEY]).toBeUndefined();
    answer();
    await pass();
    const { convs, rows } = store.now();
    expect([convs[KEY]!.live?.text, convs[KEY]!.ended, convs[KEY]!.item.line]).toEqual(['Wri', true, 'All done']);
    expect(rows.map(({ item: { state, title } }) => [title, state])).toEqual([['codex:a', 'done'], ['Renamed', 'idle']]);
    await pass(3_000);
    expect(store.now().convs[KEY]!.live).toBeUndefined();
  });

  it('forgets on a new connection what it said on the last one', async () => {
    const desk = computer('desk', [item('codex:a', { state: 'run' })]);
    const { store } = await page([desk]);
    const answer = desk.hold();
    store.open(KEY);
    await pass();
    desk.tell({ t: 'live', key: 'codex:a', live: { runId: 'r', text: 'Old words', startedAt: 0, steps: 0, said: [] } });
    desk.fall();
    desk.rise();
    answer();
    await pass();
    expect(store.now().convs[KEY]?.live).toBeUndefined();
    expect(desk.asked).toEqual(['conv codex:a', 'conv codex:a']);
  });

  it('takes no answer from before a gap, and an answer that never comes blocks nothing', async () => {
    const desk = computer('desk', two());
    const { ask } = desk;
    const waiting: ((conv: Conv) => void)[] = [];
    desk.ask = (async (name: string, params: never) => (name === 'conv' ? new Promise((done) => waiting.push(done as never)) : ask(name as never, params))) as typeof ask;
    const { store } = await page([desk]);
    store.open(KEY);
    await pass();
    desk.tell({ t: 'down', why: 'net' });
    desk.rise();
    await pass();
    expect(waiting.length).toBe(2);
    waiting[0]!(convOf(item('codex:a'), [turn('late')], { asOf: NOON + 9 }));
    await pass();
    expect(store.now().convs[KEY]).toBeUndefined();
    waiting[1]!(convOf(item('codex:a'), [turn('now')], { asOf: NOON }));
    await pass();
    expect(store.now().convs[KEY]!.turns.map(({ id }) => id)).toEqual(['now']);
    // The same computer over a new connection, while the old one still owes an answer.
    desk.tell({ t: 'touch', key: 'codex:a' });
    store.use([computer('desk', two())]);
    await pass();
    expect(store.now().convs[KEY]!.turns.map(({ id }) => id)).toEqual(['codex:a/1']);
  });

  it('waits for nobody who does not come back by itself', async () => {
    const paused = { ...computer('paused', two(), { kind: 'connection' }), start: () => undefined };
    const { store } = await page([paused]);
    paused.tell({ t: 'down', why: 'starting' });
    expect(store.now().ready).toBe(false);
    paused.tell({ t: 'down', why: 'paused' });
    expect([store.now().ready, store.now().sources[0]!.phase]).toEqual([true, 'old']);
  });

  it('clears who asks for more with a new connection', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk, computer('attic', [])]);
    const ask = { t: 'pair', id: 'p1', device: 'd', name: 'Tablet', scope: 'all' } as const;
    desk.tell(ask);
    desk.tell(ask);
    expect(store.now().pairs).toEqual([{ id: 'p1', device: 'd', name: 'Tablet', scope: 'all', source: 'desk' }]);
    desk.fall();
    desk.rise();
    expect(store.now().pairs).toEqual([]);
  });
});

describe('a conversation', () => {
  it('is read on opening, and again when it changed, after a new connection and never twice at once', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    store.open(KEY);
    await pass();
    expect([store.now().openKey, store.now().opened?.key, desk.viewed]).toEqual([KEY, KEY, 'codex:a']);
    desk.tell({ t: 'touch', key: 'codex:b' });
    desk.tell({ t: 'touch', key: 'codex:a' });
    desk.tell({ t: 'touch', key: 'codex:a' });
    await pass();
    expect(desk.asked).toEqual(['conv codex:a', 'conv codex:a', 'conv codex:a']);
    desk.fall();
    expect(store.now().convs[KEY]).toMatchObject({ old: true, route: { how: 'send' } });
    await pass(20_000);
    expect(store.now().convs[KEY]).toMatchObject({ old: true, route: { how: 'no', why: { say: 'error.offline' } } });
    desk.rise();
    await pass();
    expect(store.now().convs[KEY]!.old).toBeUndefined();
    expect(desk.asked.length).toBe(4);
    store.close();
    expect(desk.viewed).toBeUndefined();
  });

  it('does not ask for a refresh queued before a switch, a lock or a new connection', async () => {
    for (const change of ['switch', 'lock', 'reconnect'] as const) {
      const desk = computer('desk', two(), { kind: 'connection' });
      const { host, store } = await page([desk]);
      const answer = desk.hold();
      store.open(KEY);
      await pass();
      desk.tell({ t: 'touch', key: 'codex:a' });
      if (change === 'switch') store.open(OTHER);
      if (change === 'lock') host.tell({ t: 'access', access: { full: false, canAdd: false, rules: [] } });
      if (change === 'reconnect') {
        desk.tell({ t: 'down', why: 'net' });
        const latest = desk.hold();
        desk.rise();
        await pass();
        latest();
        await pass();
      }
      desk.asked.length = 0;
      answer();
      await pass();
      expect(desk.asked, change).toEqual([]);
      expect(desk.viewed, change).toBe(change === 'switch' ? 'codex:b' : 'codex:a');
    }
  });

  it('ignores a failed read from the previous connection while the new one is still loading', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    desk.hold();
    store.open(KEY);
    await pass();
    desk.fall();
    const second = desk.hold();
    desk.rise();
    await pass();
    expect(store.now().errors[KEY]).toBeUndefined();
    second();
    await pass();
    expect(store.now().convs[KEY]?.turns).toHaveLength(1);
  });

  it('keeps the words of a run that was cut off, and what waits, and claims nothing about them', async () => {
    const live = { runId: 'r', text: 'Half a sen', startedAt: 0, steps: 0, said: [], doing: { say: 'doing.read' } };
    const queued = [{ nonce: 'q', text: 'Next', at: NOON, state: 'waiting' as const }];
    const desk = computer('desk', two(), { more: { 'codex:a': { turns: [turn('1', { reply: [] })], live, queued } } });
    const { store } = await page([desk]);
    store.open(KEY);
    await pass();
    desk.fall();
    expect(store.now().convs[KEY]!.ended).toBeUndefined();
    await pass(20_000);
    expect(store.now().convs[KEY]).toMatchObject({ ended: true, live: { text: 'Half a sen' }, queued, asks: [] });
    expect(store.now().convs[KEY]!.live!.doing).toBeUndefined();
    desk.rise();
    desk.tell({ t: 'conv', conv: convOf(item('codex:a'), [turn('1')], { asOf: NOON + 60_000 }) });
    expect(store.now().convs[KEY]).toMatchObject({ queued: [] });
    expect(store.now().convs[KEY]!.live).toBeUndefined();
    // Gone before anyone read it: the page has nothing to stay for.
    store.open('desk/codex:c');
    desk.tell({ t: 'gone', key: 'codex:c', why: 'removed' });
    expect(store.now().openKey).toBeUndefined();
  });

  it('is read on a 3.x connection only after the user has opened it', async () => {
    const paired = computer('paired', two(), { kind: 'connection' });
    const rows = [item('codex:b', { mine: true, unread: true, state: 'done' })];
    const { store } = await page([paired], shell({ last: { ui: { key: 'paired/codex:a' }, conv: { key: 'paired/codex:a', at: 0, conv: convOf(item('paired/codex:a')) } } }));
    expect(store.now().openKey).toBe('paired/codex:a');
    expect(store.now().convs['paired/codex:a']).toMatchObject({ old: true });
    paired.tell({ t: 'items', items: rows, asOf: NOON + 1 });
    paired.fall();
    await pass(30_000);
    store.open('paired/codex:b', 'page');
    paired.rise();
    await pass(30_000);
    expect([paired.asked, paired.viewed, paired.opened]).toEqual([[], 'codex:b', []]);

    // Opened while it is away: it is read as soon as it can be, and only once. Only the user's tap may connect it.
    paired.fall();
    store.open('paired/codex:a');
    await pass(1_000);
    expect(paired.asked).toEqual([]);
    paired.rise();
    await pass(30_000);
    paired.fall();
    paired.rise();
    await pass(30_000);
    expect([paired.asked, paired.opened]).toEqual([['conv codex:a'], ['codex:a']]);
  });

  it('that changed is read again on a 3.x connection only where the user has opened it', async () => {
    const paired = computer('paired', two(), { kind: 'connection' });
    const { store } = await page([paired], shell({ last: { ui: { key: 'paired/codex:a' } } }));
    const change = async () => {
      paired.tell({ t: 'touch', key: 'codex:a' });
      paired.lose('answers');
      const stopping = store.act('paired', 'stop', { key: 'paired/codex:a' });
      await pass();
      paired.fall();
      paired.rise();
      await stopping;
      await pass(1_000);
    };
    expect(store.now().openKey).toBe('paired/codex:a');
    await change();
    expect(paired.asked).toEqual(['stop codex:a']);
    store.open('paired/codex:a');
    await pass();
    // The page draws it again, with two panes for example. That takes nothing back.
    store.open('paired/codex:a', 'page');
    expect(paired.opened).toEqual(['codex:a']);
    paired.asked.length = 0;
    paired.tell({ t: 'touch', key: 'codex:a' });
    paired.tell({ t: 'touch', key: 'codex:b' });
    await pass();
    expect(paired.asked).toEqual(['conv codex:a']);
  });

  it('that is locked is not read, whatever happens in it', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk], shell({ access: { full: false, canAdd: false, rules: [] } }));
    store.open(KEY);
    desk.tell({ t: 'touch', key: 'codex:a' });
    await pass(1_000);
    expect(desk.asked).toEqual([]);
  });

  it('keeps its older turns, and takes a page of them only where it belongs', async () => {
    const pages: Record<string, { turns: ReturnType<typeof turn>[]; cursor?: string }> = {
      '': { turns: [turn('5'), turn('6')], cursor: 'c1' }, c1: { turns: [turn('3'), turn('4'), turn('5')], cursor: 'c2' }, c2: { turns: [turn('1'), turn('2')] },
    };
    const desk = computer('desk', two());
    let asOf = NOON;
    desk.ask = (async (_: string, { cursor = '', key }: { cursor?: string; key: string }) => ({ ...convOf(item(key), pages[cursor]!.turns, { cursor: pages[cursor]!.cursor, asOf: ++asOf }) })) as unknown as typeof desk.ask;
    const { store } = await page([desk]);
    const ids = () => store.now().convs[KEY]!.turns.map(({ id }) => id).join('');
    store.open(KEY);
    await pass();
    const [first] = store.now().convs[KEY]!.turns;
    await Promise.all([store.older(KEY), store.older(KEY)]);
    expect([ids(), store.now().convs[KEY]!.cursor]).toEqual(['3456', 'c2']);
    pages['']!.turns.push(turn('7'));
    desk.tell({ t: 'touch', key: 'codex:a' });
    await pass();
    expect([ids(), store.now().convs[KEY]!.cursor]).toEqual(['34567', 'c2']);
    expect(store.now().convs[KEY]!.turns[2]).toBe(first);
    await store.older(KEY);
    await store.older(KEY);
    expect([ids(), store.now().convs[KEY]!.cursor]).toEqual(['1234567', undefined]);
    // Not one turn in common: what is shown from now on begins with the new page.
    pages[''] = { turns: [turn('20')], cursor: 'c9' };
    desk.tell({ t: 'touch', key: 'codex:a' });
    await pass();
    expect([ids(), store.now().convs[KEY]!.cursor]).toEqual(['20', 'c9']);
  });

  it('releases a pending page at a gap, even if the old source never answers', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    let pages = 0;
    answers(desk, 'conv', ({ cursor, key }) => {
      if (!cursor) return convOf(item(key), [turn('2')], { cursor: 'c1' });
      if (++pages === 1) return new Promise<Conv>(() => {});
      return convOf(item(key), [turn('1')]);
    });
    store.open(KEY);
    await pass();
    const done = vi.fn();
    void store.older(KEY).then(done);
    await pass();
    desk.fall();
    desk.rise();
    await pass();
    expect(done).toHaveBeenCalledOnce();
    await store.older(KEY);
    expect(store.now().convs[KEY]?.turns.map(({ id }) => id)).toEqual(['1', '2']);
  });

  it('stops following overlapping pages when the reader has moved elsewhere', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    const pages: string[] = [];
    answers(desk, 'conv', ({ cursor, key }) => {
      if (cursor) pages.push(cursor);
      return convOf(item(key), [turn('2')], { cursor: cursor ? 'c2' : 'c1' });
    });
    store.open(KEY);
    await pass();
    const pending = store.older(KEY);
    store.open(OTHER);
    await pending;
    expect(pages).toEqual(['c1']);
    expect(store.now().convs[KEY]?.cursor).toBe('c1');
  });

  it('reports a paging error only to the conversation that asked', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    answers(desk, 'conv', ({ cursor, key }) => {
      if (cursor) throw new Refused({ say: 'error.noAnswer' });
      return convOf(item(key), [turn('2')], { cursor: 'c1' });
    });
    store.open(KEY);
    await pass();
    await expect(store.older(KEY)).rejects.toMatchObject({ why: { say: 'error.noAnswer' } });
    const pending = store.older(KEY);
    store.open(OTHER);
    await expect(pending).resolves.toBeUndefined();
  });

  it('ignores a snapshot that is older than what is shown', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    store.open(KEY);
    await pass();
    desk.tell({ t: 'conv', conv: convOf(item('codex:a'), [turn('new')], { asOf: NOON + 2 }) });
    desk.tell({ t: 'conv', conv: convOf(item('codex:a'), [turn('old')], { asOf: NOON + 1 }) });
    expect(store.now().convs[KEY]!.turns.map(({ id }) => id)).toEqual(['new']);
  });

  it('stays readable after it was removed, and is let go when the user leaves it', async () => {
    const desk = computer('desk', two());
    const { host, store } = await page([desk]);
    store.open(KEY);
    await pass();
    desk.tell({ t: 'gone', key: 'codex:a', why: 'scope' });
    const { convs, opened, rows } = store.now();
    expect(rows.map(({ key }) => key)).toEqual([OTHER]);
    expect([opened?.key, convs[KEY]!.gone, convs[KEY]!.route]).toEqual([KEY, 'scope', { how: 'no', why: { say: 'route.gone' } }]);
    expect(host.of('keep/conv').at(-1)).toEqual({ t: 'keep/conv', key: KEY });
    store.close();
    expect(store.now().convs[KEY]).toBeUndefined();
  });

  it('closes when a complete list no longer has it, unless something the user wrote is in it', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    const without = (more?: true) => desk.tell(hello([item('codex:b')], { ...(more && { more }) }));
    for (const [more, draft, openKey] of [[true, undefined, KEY], [undefined, 'Not sent', KEY], [undefined, undefined, undefined]] as const) {
      desk.rise();
      store.open(KEY);
      await pass();
      store.draft(KEY, draft === undefined ? undefined : { text: draft });
      without(more);
      expect(store.now().openKey, JSON.stringify([more, draft])).toBe(openKey);
      expect(store.now().convs[KEY]?.gone, JSON.stringify([more, draft])).toBe(draft && 'removed');
    }
    expect(store.now().drafts).toEqual({});
  });

  it('says why it could not be read, and a page that has nothing to show closes', async () => {
    const desk = computer('desk', two());
    const { store } = await page([desk]);
    const { ask } = desk;
    desk.ask = (() => Promise.reject(new Refused({ say: 'error.noAnswer' }))) as typeof desk.ask;
    store.open(KEY);
    await pass();
    expect([store.now().openKey, store.now().errors[KEY]]).toEqual([KEY, { say: 'error.noAnswer' }]);
    store.open('desk/codex:nowhere');
    await pass();
    expect([store.now().openKey, store.now().toast]).toEqual([undefined, { say: 'error.noAnswer' }]);
    desk.ask = ask;
    store.open(KEY);
    await pass();
    expect(store.now().errors[KEY]).toBeUndefined();
  });

  it('is one of 60 in memory at most, and the one on screen is never let go', async () => {
    const rows = Array.from({ length: 200 }, (_, index) => item(`codex:${index}`));
    const { host, store } = await page([computer('desk', rows)]);
    for (const { key } of rows) {
      store.open(`desk/${key}`);
      await pass(1);
    }
    const kept = Object.keys(store.now().convs);
    expect([kept.length, kept.includes('desk/codex:199'), kept.includes('desk/codex:140'), kept.includes('desk/codex:139')]).toEqual([60, true, true, false]);
    host.tell({ t: 'trim' });
    expect(Object.keys(store.now().convs)).toEqual(['desk/codex:199']);
  });

  it('is read ahead one after the other, and never on a 3.x connection', async () => {
    const news = [1, 2, 3].map((at) => item(`codex:${at}`, { at: NOON + at, unread: true, state: 'done' }));
    const [desk, paired] = [computer('desk', news), computer('paired', news, { kind: 'connection' })];
    const { store } = await page([desk, paired]);
    await pass(1_100);
    expect(desk.asked).toEqual([]);
    const answer = desk.hold();
    await pass(10_000);
    expect(desk.asked).toEqual(['ahead codex:3']);
    answer();
    await pass(10_000);
    expect(desk.asked).toEqual(['ahead codex:3', 'ahead codex:2', 'ahead codex:1']);
    expect(paired.asked).toEqual([]);
    expect(Object.keys(store.now().convs).length).toBe(3);
    desk.tell({ t: 'item', item: { ...news[0]!, at: NOON + 9 } });
    await pass(10_000);
    expect(desk.asked.slice(3)).toEqual(['ahead codex:1']);
  });

  it('that was let go for want of memory is read ahead again only after something happened in it', async () => {
    const news = Array.from({ length: 12 }, (_, at) => item(`codex:${at}`, { at: NOON + at, unread: true, state: 'done' }));
    const desk = computer('desk', [...news, item('codex:quiet')]);
    const { host, store } = await page([desk]);
    await pass(10_000);
    expect([desk.asked.length, Object.keys(store.now().convs).length]).toEqual([12, 12]);
    host.tell({ t: 'trim' });
    desk.tell({ t: 'item', item: item('codex:quiet', { title: 'Renamed' }) });
    await pass(10_000);
    expect([desk.asked.length, Object.keys(store.now().convs).length]).toEqual([12, 1]);
    desk.tell({ t: 'item', item: { ...news[3]!, at: NOON + 99 } });
    await pass(10_000);
    expect(desk.asked.slice(12)).toEqual(['ahead codex:3']);
    // Gone, and what was kept of it as well, though it is not in memory.
    desk.tell({ t: 'gone', key: 'codex:4', why: 'scope' });
    expect(host.of('keep/conv').at(-1)).toEqual({ t: 'keep/conv', key: 'desk/codex:4' });
    // Paired anew it is another list, and nothing of it has been read.
    store.use([]);
    const again = computer('desk', news);
    store.use([again]);
    await pass(10_000);
    expect(again.asked.length).toBe(12);
  });

  it('comes back with the next start before its source has said a word', async () => {
    const desk = computer('desk', two());
    const first = await page([desk]);
    first.store.open(KEY);
    await pass(5_000);
    const last = keptBy(first.host);
    first.store.stop();
    expect(last.lists!.desk!.items.length).toBe(2);
    const silent = { ...computer('desk', two()), start: () => undefined };
    const { store } = await page([silent], shell({ last }));
    const { convs, opened, rows } = store.now();
    expect([rows.length, rows[0]!.asOf, opened?.key, convs[KEY]!.turns.length, convs[KEY]!.old]).toEqual([2, NOON, KEY, 1, true]);
  });
});

describe('what the shell says', () => {
  it('opens what a notification leads to, as if the user had tapped it, also before its source is there', async () => {
    const paired = computer('paired', two(), { kind: 'connection' });
    const host = shell({ open: { do: 'conv', key: 'paired/codex:a', draft: 'From outside' }, last: { drafts: { 'paired/codex:a': { text: 'Mine' } } } });
    const { store } = await page([], host);
    expect([store.now().openKey, host.of('opened').length]).toEqual([undefined, 0]);
    store.use([paired]);
    await pass();
    expect([store.now().openKey, host.of('opened').length, paired.asked]).toEqual(['paired/codex:a', 1, ['conv codex:a']]);
    expect(store.now().drafts['paired/codex:a']).toEqual({ text: 'From outside\n\nMine' });
    host.tell({ t: 'open', open: { do: 'home' } });
    expect([store.now().openKey, host.of('opened').length]).toEqual([undefined, 2]);
  });

  it('starts with what a notification leads to, never with the conversation of the last time', async () => {
    const desk = computer('desk', two());
    const host = shell({ open: { do: 'conv', key: 'desk/codex:b' }, last: { ui: { key: KEY } } });
    const { store } = await page([desk], host);
    await pass();
    expect([store.now().openKey, host.of('opened').length]).toEqual(['desk/codex:b', 1]);
    expect(desk.asked).toEqual(['conv codex:b']);
  });

  it('persists the latest edit before a switch of interface or removal and restores only on its original key', async () => {
    const old = computer('desk', two(), { kind: 'connection' });
    const { store, host } = await page([old]);
    const draft = { text: 'One last edit', pics: [{ id: 'p', name: 'Menu.png', mime: 'image/png', size: 518 }] };
    store.draft(KEY, draft);
    expect(host.of('keep/draft')).toEqual([]);
    store.saveNow();
    const last = keptBy(host);
    expect(last.drafts?.[KEY]).toEqual(draft);
    const { store: next } = await page([computer('other', two())], shell({ last }));
    expect(next.now().drafts['other/codex:a']).toBeUndefined();
    next.use([computer('desk', two(), { kind: 'connection' })]);
    await pass();
    expect(next.now().drafts[KEY]).toEqual(draft);
  });

  it('hands a notification and draft to the original phone thread when its connection lacks conversations', async () => {
    const old = computer('paired', two(), { kind: 'connection', host: { can: {} } });
    const key = 'paired/codex:a';
    const host = shell({ open: { do: 'conv', key, draft: 'From outside' }, last: { drafts: { [key]: { text: 'Mine' } } } });
    const { store } = await page([], host);
    store.use([old]);
    expect(host.of('opened')).toEqual([]);
    await pass();
    expect(host.of('page')).toEqual([{ t: 'page', page: { name: 'thread', key } }]);
    expect(host.of('opened')).toHaveLength(1);
    expect(host.of('keep/draft').at(-1)).toMatchObject({ key, draft: { text: 'From outside\n\nMine' } });
    expect(store.now().openKey).toBeUndefined();
    expect(old.asked).toEqual([]);
  });

  it('takes away notifications that are over', async () => {
    const desk = computer('desk', [item('codex:a', { mine: true, state: 'ask' }), item('codex:b', { unread: true, state: 'done' })]);
    const { host, store } = await page([desk]);
    desk.fall();
    await pass(20_000);
    expect(host.of('notices/clear')).toEqual([]);
    desk.rise();
    await store.mark(OTHER, 'read');
    expect(host.of('notices/clear')).toEqual([{ t: 'notices/clear', keys: [OTHER] }]);
  });

  it('reminds a source of the conversation on screen, and stops that in the background', async () => {
    const desk = computer('desk', two());
    const view = vi.spyOn(desk, 'view');
    const front = vi.spyOn(desk, 'front');
    const { host, store } = await page([desk]);
    store.open(KEY);
    await pass(16_000);
    expect(view.mock.calls).toEqual([['codex:a', true], ['codex:a', false], ['codex:a', false]]);
    host.tell({ t: 'active', on: false });
    await pass(60_000);
    expect(view.mock.calls.length).toBe(3);
    host.tell({ t: 'active', on: true });
    expect([view.mock.calls.length, front.mock.calls]).toEqual([4, [[true], [false], [true]]]);
  });

  it('tells a source at once that what the user has opened was bought, and only once', async () => {
    const paired = computer('paired', two(), { kind: 'connection' });
    const { host, store } = await page([paired], shell({ access: { full: false, canAdd: false, rules: [] } }));
    const view = vi.spyOn(paired, 'view');
    store.open('paired/codex:a');
    await pass();
    expect(view).not.toHaveBeenCalled();
    host.tell({ t: 'access', access: FULL });
    expect(view.mock.calls).toEqual([['codex:a', true]]);
    host.tell({ t: 'access', access: FULL });
    expect(paired.opened).toEqual(['codex:a']);
  });

  it('counts no time in the background as a lost connection', async () => {
    const desk = computer('desk', [item('codex:a', { state: 'run' })]);
    const { host, store } = await page([desk]);
    desk.fall();
    await pass(1_000);
    host.tell({ t: 'active', on: false });
    vi.setSystemTime(NOON + 600_000);
    host.tell({ t: 'active', on: true });
    expect([store.now().sources[0]!.phase, store.now().counts.working]).toEqual(['starting', 1]);
    await pass(20_000);
    expect([store.now().sources[0]!.phase, store.now().counts.working]).toEqual(['old', 0]);
  });
});

describe('a mark', () => {
  it('shows at once, goes back when it is refused, and dismisses nothing newer', async () => {
    const desk = computer('desk', [item('codex:a', { mine: true, state: 'ask' }), item('codex:b')]);
    const { store } = await page([desk]);
    const answer = desk.hold();
    const put = store.mark(KEY, 'put');
    expect(store.now().counts.mine).toBe(0);
    desk.tell({ t: 'item', item: item('codex:a', { mine: true, state: 'ask', at: NOON }) });
    expect(store.now().counts.mine).toBe(1);
    answer();
    await put;
    const { ask } = desk;
    desk.ask = (() => Promise.reject(new Refused({ say: 'error.offline' }))) as typeof desk.ask;
    const pin = store.mark(OTHER, 'pin');
    expect(store.now().rows.find(({ key }) => key === OTHER)!.item.pinned).toBe(true);
    await pin;
    expect([store.now().rows.find(({ key }) => key === OTHER)!.item.pinned, store.now().toast]).toEqual([false, { say: 'error.offline' }]);
    desk.ask = ask;
  });
});
