import type { Echo, Item } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { currentRow, hasPending, offers } from '../../src/home/actions';
import { KEY, computer, item, open, page, pass, useClock } from './bench';

useClock();
const target = item('codex:a', { may: ['archive', 'remove', 'reset'], removeKind: 'delete' });
const make = () => computer('desk', [target], { host: { can: { conv: true, list: true, archive: true, remove: true, reset: true } } });

describe('commands that change the list and history', () => {
  it('needs a device grant, a computer command, a row action and an explicit meaning for remove', async () => {
    const { store } = await open(make());
    const row = store.now().rows[0]!;
    for (const action of ['archive', 'reset', 'remove'] as const) {
      expect(offers(row, action)).toBe(true);
      expect(offers({ ...row, item: { ...row.item, may: [] } }, action)).toBe(false);
      expect(offers({ ...row, level: 'locked' }, action)).toBe(false);
      expect(offers({ ...row, me: { ...row.me!, write: false } }, action)).toBe(false);
      expect(offers({ ...row, host: { ...row.host, can: {} } }, action)).toBe(false);
    }
    const change = (patch: Partial<Item>) => ({ ...row, item: { ...row.item, ...patch } });
    expect(offers(change({ removeKind: undefined }), 'remove')).toBe(false);
    expect(offers(change({ removeKind: 'hide' }), 'remove')).toBe(true);
    expect(offers(change({ archived: true }), 'archive')).toBe(true);
    for (const action of ['remove', 'reset'] as const) {
      expect(offers(change({ archived: true }), action)).toBe(false);
      for (const state of ['run', 'ask', 'allow'] as const) expect(offers(change({ state }), action)).toBe(false);
    }
  });

  it('invalidates an open confirmation after an action, meaning or connection changes', async () => {
    const source = make();
    const { store } = await open(source);
    const row = store.now().rows[0]!;
    const epoch = store.now().sources[0]!.epoch;
    const allowed = () => currentRow(store.now(), row, 'remove', epoch);
    expect(allowed()?.key).toBe(KEY);
    source.tell({ t: 'item', item: { ...target, removeKind: 'hide' } });
    expect(allowed()).toBeUndefined();
    source.tell({ t: 'item', item: { ...target, may: [] } });
    expect(allowed()).toBeUndefined();
    source.fall();
    expect(allowed()).toBeUndefined();
    source.rise();
    await pass();
    expect(allowed()).toBeUndefined();
    expect(currentRow(store.now(), row, 'remove')?.key).toBe(KEY);
  });

  it('protects a draft on the 3.x copy while the new connection is taking over', async () => {
    const phone = computer('old', [item('codex:prior')], { kind: 'connection', host: { fp: 'upgrade' } });
    const link = computer('desk', [{ ...target, was: ['upgrade/prior'] }], { host: { replaces: [{ agent: 'codex', fp: 'upgrade' }] } });
    const { store } = await page([phone, link]);
    store.draft('old/codex:prior', { text: 'Keep until I return on this device' });
    const row = store.now().rows.find(({ key }) => key === KEY)!;
    expect(hasPending(store.now(), row)).toBe(true);
    await pass(5000);
    expect(hasPending(store.now(), row)).toBe(true);
  });

  it('stops at a local draft, a pending or uncertain send or a queue beyond the current screen', async () => {
    const { store } = await open(make());
    const state = store.now();
    const row = state.rows[0]!;
    expect(hasPending(state, row)).toBe(false);
    expect(hasPending(state, { ...row, item: { ...row.item, queued: 1 } })).toBe(true);
    expect(hasPending({ ...state, drafts: { [KEY]: { text: 'mine' } } }, row)).toBe(true);
    const echo: Echo = { key: KEY, nonce: 'a', at: Date.now(), state: 'sending', text: 'unfinished', pics: [] };
    const blocked = (more: Partial<Echo>) => hasPending({ ...state, echoes: { [KEY]: [{ ...echo, ...more }] } }, row);
    expect(blocked({})).toBe(true);
    expect(blocked({ state: 'unsure' })).toBe(true);
    expect(blocked({ state: 'failed' })).toBe(true);
    expect(blocked({ state: 'sent', to: 'waiting' })).toBe(true);
    expect(blocked({ state: 'sent', to: 'sent' })).toBe(false);
  });
});
