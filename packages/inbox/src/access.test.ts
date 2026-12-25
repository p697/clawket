import { describe, expect, it } from 'vitest';
import { levelOf, type Access } from './access';
import type { Item } from './types';

const row = (key: string, more: Partial<Item> = {}): Item => ({
  key,
  agent: key.slice(key.indexOf('/') + 1, key.indexOf(':')),
  title: 'A conversation',
  place: { kind: 'none' },
  at: 1,
  pinned: false,
  unread: false,
  state: 'idle',
  line: '',
  mine: false,
  ...more,
});
const person = (id: string): Item['place'] => ({ kind: 'person', id, name: id });

/** A free account whose one Agent is OpenClaw on this connection, and that made one conversation itself. */
const free: Access = {
  full: false,
  canAdd: false,
  rules: [
    { source: 'c1', agent: 'openclaw', person: 'main', main: true, level: 'open' },
    { source: 'c1', agent: 'openclaw', keys: ['c1/openclaw:made-here'], level: 'open' },
    { source: 'c1', agent: 'openclaw', person: 'main', level: 'preview' },
  ],
};

describe('levelOf', () => {
  it.each([
    ['the main conversation', row('c1/openclaw:main', { main: true, place: person('main') }), 'open'],
    ['one made in the app', row('c1/openclaw:made-here', { place: person('main') }), 'open'],
    ['another of the same assistant', row('c1/openclaw:slack', { place: person('main') }), 'preview'],
    ['another assistant', row('c1/openclaw:other', { main: true, place: person('other') }), 'locked'],
    [
      'a project with the id of the assistant',
      row('c1/openclaw:p', { place: { kind: 'project', id: 'main', name: 'main' } }),
      'locked',
    ],
    ['another Agent', row('c1/codex:x', { place: person('main') }), 'locked'],
    [
      'the same Agent on another computer',
      row('c2/openclaw:main', { main: true, place: person('main') }),
      'locked',
    ],
    ['a row without a source', row('openclaw:main', { main: true, place: person('main') }), 'locked'],
  ] as const)('%s', (_name, item, level) => {
    expect(levelOf(free, item)).toBe(level);
  });

  it('takes the first rule that fits', () => {
    const rules: Access['rules'] = [
      { source: 'c1', level: 'preview' },
      { source: 'c1', level: 'open' },
    ];
    expect(levelOf({ ...free, rules }, row('c1/codex:x'))).toBe('preview');
  });

  it('locks nothing with full access or while the subscription is not known', () => {
    const elsewhere = row('c9/codex:x');
    expect(levelOf({ full: true, canAdd: true, rules: [] }, elsewhere)).toBe('open');
    expect(levelOf({ ...free, loading: true }, elsewhere)).toBe('open');
    expect(levelOf({ full: false, canAdd: false, rules: [] }, elsewhere)).toBe('locked');
  });
});
