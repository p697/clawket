import { describe, expect, it } from 'vitest';
import { nextCover, sameConversation, type Cover, type LinkHealth } from './replace';
import type { Host, Item, Seat } from './types';

const seat = (state: Seat['state'], id = 'codex'): Seat => ({
  id,
  name: id,
  note: '',
  state,
  place: 'project',
  takes: { images: true, files: true },
  may: [],
  models: 'each',
});
const FP = 'fp-codex';
const host = (state: Seat['state'] = 'ready') => ({
  agents: [seat('ready', 'openclaw'), seat(state)],
  replaces: [
    { agent: 'openclaw', fp: 'fp-openclaw' },
    { agent: 'codex', fp: FP },
  ],
});
const up = (since: number, state?: Seat['state']): LinkHealth[] => [
  { id: 'l1', up: since, host: host(state) },
];
const down: LinkHealth[] = [{ id: 'l1' }];
const old = { fp: FP, busy: false };
const s = 1000;

/** Plays a story and gives the seconds at which the 3.x source was hidden. */
function hiddenAt(
  story: (second: number) => { links: LinkHealth[]; busy?: boolean },
  seconds: number,
  start: Cover = {},
) {
  const hidden: number[] = [];
  let cover = start;
  for (let second = 0; second <= seconds; second += 1) {
    const { links, busy = false } = story(second);
    cover = nextCover(cover, { fp: FP, busy }, links, second * s);
    if (cover.by) hidden.push(second);
  }
  return hidden;
}
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

describe('hiding a 3.x source a link stands in for', () => {
  it('waits until the link has been up for 5 s, and says when to look again', () => {
    expect(nextCover({}, old, up(0), 4999)).toEqual({ again: 5 * s });
    expect(nextCover({}, old, up(0), 5 * s)).toEqual({ by: 'l1' });
  });

  it('survives a drop of less than 20 s', () => {
    expect(
      hiddenAt(
        (second) => ({ links: second >= 10 && second < 29 ? down : up(second < 10 ? 0 : 29 * s) }),
        40,
      ),
    ).toEqual(range(5, 40));
  });

  it('comes back after 20 s, and hides again 5 s after the link returned', () => {
    expect(
      hiddenAt(
        (second) => ({ links: second >= 10 && second < 40 ? down : up(second < 10 ? 0 : 40 * s) }),
        50,
      ),
    ).toEqual([...range(5, 29), ...range(45, 50)]);
  });

  it('counts an Agent that is not ready like a link that is down', () => {
    expect(hiddenAt((second) => ({ links: up(0, second < 10 ? 'ready' : 'offline') }), 40)).toEqual(
      range(5, 29),
    );
    expect(nextCover({}, old, up(0, 'signed-out'), 60 * s)).toEqual({});
  });

  it('says when to look again while the link is lost', () => {
    const lost = nextCover({ by: 'l1' }, old, down, 100 * s);
    expect(lost).toEqual({ by: 'l1', lost: 100 * s, again: 120 * s });
    expect(nextCover(lost, old, down, 119 * s)).toEqual(lost);
    expect(nextCover(lost, old, down, 120 * s)).toEqual({});
  });

  it('stays in the list while it has unsettled messages or an open conversation', () => {
    expect(hiddenAt((second) => ({ links: up(0), busy: second < 12 }), 15)).toEqual(range(12, 15));
    expect(nextCover({ by: 'l1' }, { fp: FP, busy: true }, up(0), 60 * s)).toEqual({});
  });

  it('is not hidden by a link that does not cover it', () => {
    const other: LinkHealth[] = [
      { id: 'l2', up: 0, host: { ...host(), replaces: [{ agent: 'openclaw', fp: 'x' }] } },
    ];
    expect(nextCover({}, old, other, 60 * s)).toEqual({});
    expect(nextCover({}, old, [{ id: 'l1', up: 0 }], 60 * s)).toEqual({});
    expect(nextCover({}, { busy: false }, up(0), 60 * s)).toEqual({});
    expect(nextCover({}, old, [], 60 * s)).toEqual({});
  });

  it('comes back at once when its link was removed', () => {
    expect(nextCover({ by: 'l1' }, old, [], 60 * s)).toEqual({});
  });
});

describe('several links that cover the same 3.x source', () => {
  const link = (id: string, since?: number): LinkHealth =>
    since === undefined ? { id } : { id, up: since * s, host: host() };
  /** `l1` stood in until second 100, when it went down. */
  const lost: Cover = { by: 'l1', lost: 100 * s };

  it.each([
    ['keeps the one that stands in', { by: 'l2' }, [link('l1', 0), link('l2', 0)], 60, { by: 'l2' }],
    [
      'keeps it when it has just returned and another has been up for longer',
      lost,
      [link('l2', 0), link('l1', 109)],
      110,
      { by: 'l1' },
    ],
    [
      'lets another that has been up for 5 s take over at once',
      { by: 'l1' },
      [link('l1'), link('l2', 95)],
      100,
      { by: 'l2' },
    ],
    [
      'looks again when another will have been up for 5 s',
      { by: 'l1' },
      [link('l1'), link('l2', 98)],
      100,
      { ...lost, again: 103 * s },
    ],
    [
      'looks again after 20 s when that comes before the other has been up for 5 s',
      lost,
      [link('l1'), link('l2', 117)],
      118,
      { ...lost, again: 120 * s },
    ],
    ['then waits for the other alone', lost, [link('l1'), link('l2', 117)], 120, { again: 122 * s }],
    [
      'looks again at the earlier of two that just came up, listed first',
      {},
      [link('l1', 1), link('l2', 3)],
      4,
      { again: 6 * s },
    ],
    [
      'looks again at the earlier of two that just came up, listed last',
      {},
      [link('l1', 3), link('l2', 1)],
      4,
      { again: 6 * s },
    ],
  ] satisfies [string, Cover, LinkHealth[], number, ReturnType<typeof nextCover>][])(
    '%s',
    (_name, before, links, second, after) => {
      expect(nextCover(before, old, links, second * s)).toEqual(after);
    },
  );
});

describe('one conversation on both sides', () => {
  const row = (key: string, agent: string, was?: string[]): Item => ({
    key,
    agent,
    title: '',
    place: { kind: 'none' },
    at: 1,
    pinned: false,
    unread: false,
    state: 'idle',
    line: '',
    mine: false,
    ...(was ? { was } : {}),
  });
  const before = (key: string, agent = 'codex', fp: string | undefined = FP) => ({
    host: { fp },
    item: row(key, agent),
  });
  const after = (
    key: string,
    agent = 'codex',
    was?: string[],
    replaces: Host['replaces'] = host().replaces,
  ) => ({
    host: { replaces },
    item: row(key, agent, was),
  });

  it.each([
    [
      'known under its 3.x session',
      before('c1/codex:native:a/b'),
      after('l1/codex:new', 'codex', [`${FP}/native:a/b`]),
      true,
    ],
    [
      'the same session on both sides',
      before('c1/openclaw:agent:main:main', 'openclaw', 'fp-openclaw'),
      after('l1/openclaw:agent:main:main', 'openclaw'),
      true,
    ],
    ['another session', before('c1/codex:a'), after('l1/codex:new', 'codex', [`${FP}/b`]), false],
    [
      'the session of another pairing',
      before('c1/codex:a'),
      after('l1/codex:new', 'codex', ['fp-other/a']),
      false,
    ],
    [
      'a computer that does not cover it',
      before('c1/codex:a'),
      after('l1/codex:a', 'codex', [`${FP}/a`], []),
      false,
    ],
    ['another Agent', before('c1/codex:a'), after('l1/pi:a', 'pi', [`${FP}/a`]), false],
    ['a pairing without a fingerprint', { ...before('c1/codex:a'), host: {} }, after('l1/codex:a'), false],
  ])('%s: %j', (_name, one, other, same) => {
    expect(sameConversation(one, other)).toBe(same);
  });
});
