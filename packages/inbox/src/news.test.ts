import { describe, expect, it } from 'vitest';
import { kindOf, Watch } from './news';
import type { Item, State } from './types';

const T = Date.parse('2026-11-02T09:00:00Z');
const telegram = { id: 'telegram', name: 'Telegram' };

/** A row as a source derives it: jobs and channels are the user's turn only with a live request. */
const item = (key: string, state: State, at: number, more: Partial<Item> = {}): Item => ({
  key,
  agent: 'codex',
  title: `Title of ${key}`,
  place: { kind: 'none' },
  line: 'A line',
  at,
  pinned: false,
  unread: state !== 'run' && state !== 'idle',
  state,
  mine: ['ask', 'allow', 'stuck'].includes(state) && (!!more.ask || (!more.via && !more.job)),
  ...more,
});

const watching = (near = false) => {
  const watch = new Watch(near);
  return (rows: Item[], now = T, fresh?: (key: string) => boolean) =>
    watch.feed(rows, now, fresh).map(({ item: { key }, kind }) => `${kind} ${key}`);
};

describe('what is news', () => {
  it('is nothing that was there at the start', () => {
    const feed = watching();
    expect(feed([item('a', 'ask', T - 9e6), item('b', 'idle', T - 9e6), item('c', 'done', T)])).toEqual([]);
    // The history says only now how it ended. Its time has not moved.
    expect(feed([item('b', 'ask', T - 9e6)])).toEqual([]);
  });

  it('is a reply that has just ended, once', () => {
    const feed = watching();
    feed([item('c', 'run', T - 5000)]);
    expect(feed([item('c', 'ask', T)])).toEqual(['need c']);
    expect(feed([item('c', 'ask', T + 20_000, { line: 'Other words' })])).toEqual([]);
    expect(feed([item('c', 'run', T + 30_000)])).toEqual([]);
    expect(feed([item('c', 'done', T + 31_000)])).toEqual(['done c']);
    // Nobody saw it at work, but it has finished again.
    expect(feed([item('c', 'done', T + 200_000)])).toEqual(['done c']);
  });

  it('is a quick second reply, though nobody saw it at work, and never the first one settling', () => {
    const watch = new Watch();
    const feed = (row: Item, run: string) => watch.feed([row], T, undefined, () => run).map(({ kind }) => kind);
    feed(item('c', 'run', T), 'r1');
    expect(feed(item('c', 'done', T + 1000), 'r1')).toEqual(['done']);
    expect(feed(item('c', 'done', T + 4000), 'r1')).toEqual([]);
    expect(feed(item('c', 'done', T + 48_000), 'r2')).toEqual(['done']);
    expect(feed(item('c', 'done', T + 50_000), 'r2')).toEqual([]);
  });

  it('is a new conversation, never an old one that turns up', () => {
    const feed = watching();
    feed([]);
    expect(feed([item('old', 'ask', T - 5e6), item('new', 'ask', T + 40_000)])).toEqual(['need new']);
  });

  it('is not what the user stopped, or needs no reply', () => {
    const feed = watching();
    feed([item('i', 'run', T), item('p', 'run', T), item('s', 'stuck', T - 1)]);
    expect(feed([item('i', 'idle', T + 1), item('p', 'ask', T + 1, { put: true, mine: false }), item('s', 'stuck', T + 1)])).toEqual(['need s']);
    expect(kindOf(item('r', 'done', T, { unread: false }))).toBeUndefined();
  });

  it('waits until the newest reply was judged', () => {
    const feed = watching();
    feed([item('x', 'run', T)]);
    expect(feed([item('x', 'ask', T + 1)], T, () => false)).toEqual([]);
    expect(feed([item('x', 'ask', T + 1)], T, () => true)).toEqual(['need x']);
  });

  it('carries the request it is about, or the reply', () => {
    const watch = new Watch();
    watch.feed([item('a', 'run', T), item('b', 'run', T)], T);
    const news = watch.feed([item('a', 'allow', T, { ask: 'q1' }), item('b', 'done', T + 5)], T);
    expect(news.map(({ id }) => id)).toEqual(['q1', `done-${T + 5}`]);
  });

  it('is only what a page saw running itself', () => {
    const feed = watching(true);
    feed([item('a', 'run', T), item('b', 'idle', T)]);
    expect(feed([item('a', 'done', T + 1), item('b', 'done', T + 1), item('c', 'done', T + 1)])).toEqual(['done a']);
    expect(feed([item('b', 'allow', T + 1, { ask: 'q1' })])).toEqual(['need b']);
  });
});

describe('a conversation in a channel', () => {
  it('rings there by itself, and here only to stop for the user', () => {
    const feed = watching();
    feed([item('s', 'run', T, { via: telegram })]);
    expect(feed([item('s', 'done', T, { via: telegram })])).toEqual([]);
    expect(feed([item('s', 'stuck', T + 1, { via: telegram })])).toEqual([]);
    expect(feed([item('s', 'allow', T + 1, { via: telegram, ask: 'q1' })])).toEqual(['need s']);
    expect(feed([item('s', 'allow', T + 1, { via: telegram, ask: 'q1' })])).toEqual([]);
    expect(feed([item('s', 'allow', T + 1, { via: telegram, ask: 'q2' })])).toEqual(['need s']);
  });
});

describe('a scheduled run', () => {
  it('is news when it failed or asks, never when it is done', () => {
    const feed = watching();
    feed([item('j', 'run', T, { job: true })]);
    expect(feed([item('j', 'done', T + 1, { job: true })])).toEqual([]);
    feed([item('j', 'run', T + 60_000, { job: true })]);
    expect(feed([item('j', 'stuck', T + 61_000, { job: true })])).toEqual(['need j']);
    expect(feed([item('j', 'stuck', T + 62_000, { job: true })])).toEqual([]);
    feed([item('j', 'run', T + 120_000, { job: true })]);
    expect(feed([item('j', 'ask', T + 121_000, { job: true })])).toEqual([]);
    expect(feed([item('j', 'ask', T + 121_000, { job: true, ask: 'q1' })])).toEqual(['need j']);
  });

  it('that failed also counts where a channel shows its result, but not once it was put away', () => {
    expect(kindOf(item('j', 'stuck', T, { job: true, via: telegram }))).toBe('need');
    expect(kindOf(item('j', 'stuck', T, { job: true, put: true }))).toBeUndefined();
  });
});
