import { expect, it } from 'vitest';
import { timeLineBefore, type TimeCursor } from '../src/rhythm';

const min = 60000;
const base = Date.UTC(2026, 11, 15, 8);
const walk = (
  rows: Array<{ role: 'user' | 'assistant' | 'tool'; at?: number; day?: string; boundary?: 'reset' }>,
) => {
  const cursor: TimeCursor = { day: '', time: 0 };
  return rows.map((r) =>
    timeLineBefore(
      cursor,
      { role: r.role, timestampMs: r.at === undefined ? undefined : base + r.at, boundary: r.boundary },
      r.at === undefined ? '' : (r.day ?? '今天'),
    ),
  );
};

it('marks the first spoken row and three minutes of silence, as on mobile', () => {
  expect(
    walk([
      { role: 'user', at: 0 },
      { role: 'assistant', at: 2 * min },
      { role: 'user', at: 4 * min + 59000 },
      { role: 'assistant', at: 8 * min },
    ]),
  ).toEqual([true, false, false, true]);
});

it('never lets tool steps, boundaries or untimed rows start or restart the silence', () => {
  expect(
    walk([
      { role: 'user', at: 0 },
      { role: 'tool', at: 5 * min },
      { role: 'assistant', at: 1 * min },
      { role: 'assistant', boundary: 'reset', at: 9 * min },
      { role: 'assistant' },
      { role: 'assistant', at: 3 * min },
    ]),
  ).toEqual([true, false, false, false, false, false]);
});

it('marks a new day even on a tool step', () => {
  expect(
    walk([
      { role: 'user', at: 0, day: '昨天' },
      { role: 'tool', at: min, day: '今天' },
      { role: 'assistant', at: 2 * min, day: '今天' },
    ]),
  ).toEqual([true, true, false]);
});
