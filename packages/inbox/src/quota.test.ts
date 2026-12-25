import { expect, it } from 'vitest';
import { accountKey, low, tight } from './quota';
import type { Quota, Seat } from './types';

const NOW = Date.parse('2026-11-02T09:00:00Z');
const quota = (id: string, left: number, more: Partial<Quota> = {}): Quota => ({ id, label: id, left, ...more });
const tightest = (list: Quota[] | undefined, state: Seat['state'] = 'ready') => tight({ state, quota: list }, NOW)?.id;

it('finds the tightest limit of the whole Agent', () => {
  expect(tightest([quota('week', 60), quota('hours', 40)])).toBe('hours');
  expect(tightest([quota('week', 40), quota('hours', 40)])).toBe('week');
  expect(tightest([quota('week', 60), quota('one', 3, { only: true })])).toBe('week');
});

it('says nothing without a limit to speak of', () => {
  expect(tightest(undefined)).toBeUndefined();
  expect(tightest([])).toBeUndefined();
  expect(tightest([quota('one', 3, { only: true })])).toBeUndefined();
  expect(tightest([quota('week', 3)], 'signed-out')).toBeUndefined();
});

it('drops a limit that has started over since the last reply', () => {
  const asOf = NOW - 6 * 3_600_000;
  expect(tightest([quota('hours', 2, { asOf, resets: NOW }), quota('week', 70, { asOf, resets: NOW + 1 })])).toBe('week');
});

it('is low below a fifth', () => {
  expect([0, 19, 20, 100].map((left) => low(quota('week', left)))).toEqual([true, true, false, false]);
});

it('knows one account on two computers, and takes the newest reply of an Agent that names none', () => {
  const seat = (id: string, more: Partial<Seat> = {}) => accountKey({ id, quota: [quota('week', 50)], ...more });
  expect(seat('codex', { account: 'a' })).toBe(seat('codex', { account: 'a' }));
  expect(seat('codex', { account: 'a' })).not.toBe(seat('codex', { account: 'b' }));
  expect(seat('codex', { account: 'a' })).not.toBe(seat('pi', { account: 'a' }));
  expect(seat('codex')).toBeUndefined();
  expect(seat('claude-code', { quota: [quota('week', 50, { asOf: NOW })] })).toBe('claude-code');
});
