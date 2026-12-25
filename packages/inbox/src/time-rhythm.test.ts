import { describe, expect, it } from 'vitest';
import { formatThreadTimestamp } from './time-rhythm';

const at = (day: number, hour = 12, minute = 0) => new Date(2026, 8, day, hour, minute).getTime();

describe('Thread local time labels', () => {
  it('uses today, yesterday, weekday, date and year as history ages', () => {
    const label = (time: number) => formatThreadTimestamp(time, 'zh-Hans', at(7), '昨天');
    expect(label(at(7, 8, 5))).toBe('08:05');
    expect(label(at(6, 8, 5))).toBe('昨天 08:05');
    expect(label(at(5, 8, 5))).toBe('星期六 08:05');
    expect(label(new Date(2026, 7, 30, 8, 5).getTime())).toBe('8月30日 08:05');
    expect(label(new Date(2025, 7, 30, 8, 5).getTime())).toBe('2025年8月30日 08:05');
    expect(label(at(8, 8, 5))).toBe('9月8日 08:05');
  });

  it('uses an explicit date if no translated yesterday label is supplied', () => {
    expect(formatThreadTimestamp(at(6), 'zh-Hans', at(7))).toBe('9月6日 12:00');
  });

  it.each([0, NaN, Infinity, -1, 1e20])('rejects invalid dates: %s', (time) => {
    expect(formatThreadTimestamp(time)).toBe('');
  });
});
