import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { dayHeading, speak, t, times } from '../src/i18n/t';

const catalog = (language: string) => ({
  language,
  phrases: JSON.parse(readFileSync(new URL(`../src/locales/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>,
});

it('counts in the plural of the language', () => {
  speak(catalog('en'));
  expect([t('home.yourTurn', { count: 1 }), t('home.yourTurn', { count: 4 })]).toEqual(['1 thing needs you', '4 things need you']);
});

it('speaks of time in the same language, with a capital where a line begins', () => {
  const now = Date.now();
  expect([dayHeading(now), times.dayName(now)]).toEqual(['Today', 'today']);
  speak(catalog('zh-Hans'));
  expect([dayHeading(now), times.when(now - 4 * 60_000)]).toEqual(['今天', '4\u00a0分钟']);
  speak(catalog('de'));
  expect(dayHeading(now)).toBe('Heute');
});
