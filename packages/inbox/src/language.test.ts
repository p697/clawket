import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { closestLanguage } from './language';

const ours = readdirSync(new URL('./locales', import.meta.url)).map((name) => name.replace('.json', ''));

describe('the language closest to what a device asks for', () => {
  it('finds every language of the catalogs by its own tag', () => {
    expect(ours.length).toBeGreaterThan(18);
    for (const code of ours) expect(closestLanguage(code, ours)).toBe(code);
  });

  // The regions are covered by the phone's own table, apps/mobile/src/i18n/language.test.ts.
  it.each([['zh-CN', 'zh-Hans'], ['zh-HK', 'zh-Hant'], ['es_MX', 'es-419'], ['pt-AO', 'pt-PT'], ['nl-NL', 'en'], ['', 'en'], [undefined, 'en']])(
    'takes %s to %s',
    (tag, expected) => expect(closestLanguage(tag, ours)).toBe(expected),
  );

  it('falls back to English when the closest one is not there', () => {
    expect(closestLanguage('zh-TW', ['en', 'zh-Hans'])).toBe('en');
  });
});
