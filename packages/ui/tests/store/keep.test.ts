import type { Draft, Echo } from '@clawket/inbox';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StoreContext, useCanWrite, useCounts, useItems, useRoute, useSeats, useSource, useSources } from '../../src/store/hooks';
import { computer, convOf, item, NOON, page, pass, shell, turn, useClock } from './bench';

useClock();
const KEY = 'desk/codex:a';

describe('what is kept', () => {
  it('goes to the shell at most every 700 ms for each name, and always the newest', async () => {
    const desk = computer('desk', [item('codex:a')]);
    const { host, store } = await page([desk]);
    store.open(KEY);
    await pass();
    for (let at = 1; at <= 100; at += 1) {
      desk.tell({ t: 'conv', conv: convOf(item('codex:a'), [turn(String(at))], { asOf: NOON + at }) });
      store.draft(KEY, { text: `Draft ${at}` });
      await pass(50);
    }
    host.sent.push({ t: 'opened' });
    await pass(5_000);
    const convs = host.of('keep/conv');
    const drafts = host.of('keep/draft');
    expect([convs.length <= 9, convs.at(-1)!.conv!.conv.turns[0]!.id]).toEqual([true, '100']);
    expect([drafts.length <= 18, drafts.at(-1)!.draft]).toEqual([true, { text: 'Draft 100' }]);
    // Nothing of a run, a request or a route is worth keeping.
    expect(convs.at(-1)!.conv!.conv).toMatchObject({ asks: [], queued: [], unsure: [], route: { how: 'no' } });
    expect(host.of('keep/list').length).toBeLessThanOrEqual(3);
    store.draft(KEY);
    expect(host.sent.at(-1)).toEqual({ t: 'keep/draft', key: KEY });
  });

  it('is written before the page may end', async () => {
    const { host, store } = await page([computer('desk', [item('codex:a')])]);
    store.draft('new', { text: 'Half' });
    expect(host.of('keep/draft')).toEqual([]);
    host.tell({ t: 'active', on: false });
    expect(host.of('keep/draft')).toEqual([{ t: 'keep/draft', key: 'new', draft: { text: 'Half' } }]);
  });

  it('is cut to what a message to the shell can carry', async () => {
    const turns = Array.from({ length: 40 }, (_, index) => turn(String(index), { reply: [{ id: 'r', text: 'x'.repeat(10_000) }] }));
    const desk = computer('desk', Array.from({ length: 100 }, (_, index) => item(`codex:${index}`, { at: NOON - index, pinned: index === 99 })), { more: { 'codex:1': { turns } } });
    const { host, store } = await page([desk]);
    store.open('desk/codex:1');
    await pass(10_000);
    const { conv } = host.of('keep/conv').at(-1)!;
    expect([conv!.cut, conv!.conv.turns.length]).toEqual([true, 12]);
    const { items } = host.of('keep/list').at(-1)!.list!;
    expect([items.length, items[0]!.key]).toEqual([60, 'desk/codex:99']);
    const thumb = `data:image/png;base64,${'A'.repeat(39_000)}`;
    host.tell({ t: 'draft', key: 'new', draft: { text: 'Many', pics: Array.from({ length: 20 }, (_, id) => ({ id: String(id), name: 'a', mime: 'image/png', size: 1, thumb })) } });
    desk.fall();
    void store.create({ agent: 'desk/codex', text: 'Many', pics: store.now().drafts.new!.pics });
    const [echo] = host.of('keep/outbox').at(-1)!.outbox as [Echo];
    expect([echo.pics.length, echo.pics[0]!.thumb]).toEqual([20, undefined]);
  });

  it('is nothing at all in a browser, where the page says that something would be lost', async () => {
    const { host, store } = await page([computer('desk', [item('codex:a')])], shell({ kind: 'web' }));
    store.open(KEY);
    expect(store.hasUnsent()).toBe(false);
    store.draft(KEY, { text: 'Only here' });
    store.prefs.set('new.agent', 'desk/codex');
    await pass(10_000);
    expect(store.hasUnsent()).toBe(true);
    await store.send(KEY, { text: 'Only here' });
    expect([store.hasUnsent(), store.now().drafts]).toEqual([false, {}]);
    expect(host.sent.filter(({ t }) => t.startsWith('keep/')).map(({ t }) => t)).toEqual(['keep/pref']);
  });
});

describe('drafts and choices', () => {
  it('follow another window, except where the user is writing here', async () => {
    const { host, store } = await page([]);
    const from = (key: string, draft?: Draft) => host.tell({ t: 'draft', key, ...(draft && { draft }) });
    from(KEY, { text: 'There' });
    expect(store.now().drafts).toEqual({ [KEY]: { text: 'There' } });
    store.draft(KEY, { text: 'Here' });
    from(KEY, { text: 'There again' });
    from('new', { text: 'Other' });
    expect(store.now().drafts).toEqual({ [KEY]: { text: 'Here' }, new: { text: 'Other' } });
    await pass(1_000);
    from(KEY);
    from('new', { text: '' });
    expect(store.now().drafts).toEqual({});
    host.tell({ t: 'pref', name: 'new.agent', value: 'desk/codex' });
    expect([store.prefs.get('new.agent'), store.now().prefs]).toEqual(['desk/codex', { 'new.agent': 'desk/codex' }]);
    store.prefs.set('new.agent');
    expect([store.prefs.get('new.agent'), host.of('keep/pref')]).toEqual([undefined, [{ t: 'keep/pref', name: 'new.agent' }]]);
  });
});

describe('what components read', () => {
  it('is one part each, of the source that is meant', async () => {
    const desk = computer('desk', [item('codex:a', { mine: true, state: 'ask' })]);
    const { store } = await page([desk, computer('attic', [item('codex:b')])]);
    store.open(KEY);
    await pass();
    const Probe = () => createElement('p', null, JSON.stringify([
      useItems().length, useCounts().mine, useSources().length, useSource(KEY)?.id, useSeats().length,
      useRoute(KEY)?.how, useCanWrite(KEY), useCanWrite('attic/codex:b'),
    ]));
    const draw = () => JSON.parse(/<p>(.*)<\/p>/.exec(renderToString(createElement(StoreContext, { value: store }, createElement(Probe))))![1]!.replaceAll('&quot;', '"')) as unknown[];
    expect(draw()).toEqual([2, 1, 2, 'desk', 4, 'send', true, false]);
    desk.fall();
    await pass(20_000);
    expect(draw()).toEqual([2, 0, 2, 'desk', 4, 'no', false, false]);
  });
});
