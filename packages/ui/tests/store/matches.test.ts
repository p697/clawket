import { describe, expect, it } from 'vitest';
import { earlierMatches, localMatches } from '../../src/conversation/matches';
import { item, turn } from './bench';

describe('finding words in one conversation', () => {
  it('preserves the latest occurrence and original spelling, including across an emoji and dotted capital I', () => {
    const result = localMatches([
      turn('first', { me: { text: 'coffee' }, reply: [] }),
      turn('newest', { me: { text: 'no tea' }, reply: [{ id: 'r', text: 'İ 👩🏽‍💻 COFFEE. Coffee!' }] }),
    ], 'coffee');
    expect(result.map(({ id, reply, fromEnd, line }) => [id, reply, fromEnd, line.hit])).toEqual([
      ['newest', 'r', 0, 'Coffee'], ['newest', 'r', 1, 'COFFEE'], ['first', undefined, 0, 'coffee'],
    ]);
    expect(result[1].line.before).toContain('👩🏽‍💻');
  });

  it('does not duplicate a local occurrence, and ignores excerpts outside the open conversation', () => {
    const key = 'desk/codex:a';
    const row = item(key);
    const local = localMatches([turn('1', { me: { text: 'tea' } })], 'tea');
    const older = earlierMatches([
      { item: row, turn: '1', text: 'tea' },
      { item: row, turn: '0', text: 'tea from earlier' },
      { item: row, text: 'tea' },
      { item: item('desk/codex:b'), text: 'their tea' },
      { item: row, text: 'coffee' },
    ], key, 'tea', local);
    expect(older).toHaveLength(1);
    expect(older[0].id).toBe('0');
  });

  it('bounds a repeated match, escapes punctuation and keeps the outline newest first', () => {
    const many = [turn('one', { me: { text: '[.]'.repeat(8000) } }), turn('two', { me: { text: 'two' } })];
    expect(localMatches(many, '[.]')).toHaveLength(500);
    expect(localMatches(many, '').map(({ id }) => id)).toEqual(['two', 'one']);
  });
});
