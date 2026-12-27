import { describe, expect, it } from 'vitest';
import { levelOf, type Access } from './access';
import { freeMember } from './agents';
import { scopedId } from './key';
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
const person = (source: string, id: string): Item['place'] => ({
  kind: 'person',
  id: scopedId(source, id),
  name: id,
});

/** A free account whose one Agent is OpenClaw on this connection, and that made one conversation itself. */
const free: Access = {
  full: false,
  canAdd: false,
  rules: [
    { source: 'c1', agent: 'openclaw', person: scopedId('c1', 'main'), main: true, level: 'open' },
    { source: 'c1', agent: 'openclaw', keys: ['c1/openclaw:made-here'], level: 'open' },
    { source: 'c1', agent: 'openclaw', person: scopedId('c1', 'main'), level: 'preview' },
  ],
};
const main = 'openclaw:agent:main:main';

it('offers only the sole or explicit default assistant and never guesses from order or name', () => {
  const one = { id: 'desk/one', name: 'Work' };
  const two = { id: 'desk/two', name: 'Work' };
  const marked = { ...two, main: true as const };
  expect(freeMember({})).toBeUndefined();
  expect(freeMember({ members: [one] })).toBe(one);
  expect(freeMember({ members: [one, two] })).toBeUndefined();
  expect(freeMember({ members: [one, marked] })).toBe(marked);
});

describe('levelOf', () => {
  it.each([
    ['the main conversation', row(`c1/${main}`, { main: true, place: person('c1', 'main') }), 'open'],
    ['one made in the app', row('c1/openclaw:made-here', { place: person('c1', 'main') }), 'open'],
    ['another of the same assistant', row('c1/openclaw:slack', { place: person('c1', 'main') }), 'preview'],
    ['another assistant', row('c1/openclaw:other', { main: true, place: person('c1', 'other') }), 'locked'],
    [
      'a project with the id of the assistant',
      row('c1/openclaw:p', { place: { kind: 'project', id: scopedId('c1', 'main'), name: 'main' } }),
      'locked',
    ],
    ['another Agent', row('c1/codex:x', { place: person('c1', 'main') }), 'locked'],
    [
      'the same Agent on another computer',
      row(`c2/${main}`, { main: true, place: person('c2', 'main') }),
      'locked',
    ],
    ['a row without a source', row(main, { main: true, place: person('c1', 'main') }), 'locked'],
  ] as const)('%s', (_name, item, level) => {
    expect(levelOf(free, item)).toBe(level);
  });

  it('knows an assistant only by its page id, in the rule and in the row', () => {
    const rule = (id: string): Access => ({
      ...free,
      rules: [{ source: 'c1', agent: 'openclaw', person: id, level: 'open' }],
    });
    const item = row(`c1/${main}`, { place: person('c1', 'main') });
    const bare = row(`c1/${main}`, { place: { kind: 'person', id: 'main', name: 'main' } });
    expect(levelOf(rule('c1/main'), item)).toBe('open');
    expect(levelOf(rule('main'), item)).toBe('locked');
    expect(levelOf(rule('c1/main'), bare)).toBe('locked');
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
