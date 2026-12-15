import { expect, it } from 'vitest';
import { literalMatches } from '../../mobile/src/chat/text-matches';

const search = (text: string, query: string, limit: number) => literalMatches(query).latest(text, limit);

it('matches whole literal input without treating it as regex or markup', () => {
  expect(search('one... a(b) A(B) [.?] end', ' a(b) ', 10)).toEqual([7, 12]);
  expect(search('one... a(b) A(B) [.?] end', '[.?]', 10)).toEqual([17]);
  expect(search('xxaab', 'a+', 10)).toEqual([]);
  expect(search('A\nB', '   ', 10)).toEqual([]);
});

it('preserves text node offsets and bounds results to the latest non-overlapping occurrences', () => {
  expect(search('🌿花店、花店、花店', '花店', 10)).toEqual([2, 5, 8]);
  expect(search('🌿花店、花店、花店', '花店', 2)).toEqual([5, 8]);
  expect(search('aaaaaa', 'aa', 2)).toEqual([2, 4]);
  expect(search('a'.repeat(10000), 'a', 3)).toEqual([9997, 9998, 9999]);
  expect(search('abc', 'a', 0)).toEqual([]);
});

it('restarts at the beginning of each paragraph even after a capped run', () => {
  const find = literalMatches('ab');
  expect(find.latest('Ab AB ab', 1)).toEqual([6]);
  expect(find.latest('AB ab', 10)).toEqual([0, 3]);
});
