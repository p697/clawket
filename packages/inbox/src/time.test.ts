import { describe, expect, it } from 'vitest';
import { createTimes } from './time';

const NOW = new Date(2026, 10, 2, 15, 5).getTime(); // a Monday
const at = (days: number, hour = 15, minute = 5) => new Date(2026, 10, 2 + days, hour, minute).getTime();

/** Versions of ICU differ in thin spaces, the dot of an abbreviation and the digits of Arabic. */
const plain = (text: string) =>
  text
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/[.॰]/g, '')
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x660));
const timesIn = (language: string) => {
  const times = createTimes(language, () => NOW);
  return {
    when: (time: number) => plain(times.when(time)),
    dayName: (time: number) => plain(times.dayName(time)),
    until: (time: number) => plain(times.until(time)),
    clock: (time: number) => plain(times.clock(time)),
  };
};

describe.each([
  ['en', { minute: '1 min', yesterday: 'yesterday', six: 'Tue', date: 'Jun 5', year: 'Dec 2025', clock: '3:05 PM', next: 'tomorrow 3:05 PM' }],
  ['zh-Hans', { minute: '1 分钟', yesterday: '昨天', six: '周二', date: '6月5日', year: '2025年12月', clock: '15:05', next: '明天 15:05' }],
  ['ar', { minute: '1 د', yesterday: 'أمس', six: 'الثلاثاء', date: '5 يونيو', year: 'ديسمبر 2025', clock: '3:05 م', next: 'غدًا 3:05 م' }],
  ['hi', { minute: '1 मि', yesterday: 'कल', six: 'मंगल', date: '5 जून', year: 'दिस 2025', clock: '3:05 pm', next: 'कल 3:05 pm' }],
])('times in %s', (language, expected) => {
  const times = timesIn(language);

  it('are short in a row', () => {
    expect(times.when(NOW - 60_000)).toBe(expected.minute);
    expect(times.when(at(-1))).toBe(expected.yesterday);
    expect(times.when(at(-6))).toBe(expected.six);
    expect(times.when(new Date(2026, 5, 5).getTime())).toBe(expected.date);
    expect(times.when(new Date(2025, 11, 4).getTime())).toBe(expected.year);
  });

  it('use the clock of the language', () => {
    expect(times.clock(NOW)).toBe(expected.clock);
    expect(times.until(at(1))).toBe(expected.next);
  });
});

it('counts days by the calendar, not by hours', () => {
  const { when, dayName } = timesIn('en');
  expect(when(at(0, 0, 1))).toBe('12:01 AM');
  expect(when(at(-1, 23, 59))).toBe('yesterday');
  expect(dayName(at(0, 0, 1))).toBe('today');
  expect(dayName(at(-7))).toBe('Oct 26');
  // An hour after midnight, 59 minutes ago was yesterday.
  const late = createTimes('en', () => at(0, 0, 30));
  expect(plain(late.when(at(-1, 23, 45)))).toBe('45 min');
  expect(late.dayName(at(-1, 23, 45))).toBe('yesterday');
});

it('takes a time slightly ahead for now', () => {
  const { when, dayName } = timesIn('en');
  expect(when(NOW + 30_000)).toBe('now');
  expect(dayName(at(1, 0, 1))).toBe('today');
});

it('says when a limit starts over', () => {
  const { until } = timesIn('en');
  expect([at(0, 18), at(6), at(7), new Date(2027, 0, 4, 9).getTime()].map(until)).toEqual([
    'today 6:05 PM', 'Sun 3:05 PM', 'Nov 9 3:05 PM', 'Jan 4 9:00 AM',
  ]);
  expect(until(NOW - 1000)).toBe('today 3:04 PM');
});

it('says nothing about a row that never had a time', () => {
  expect(createTimes('en', () => NOW).when(0)).toBe('');
});
