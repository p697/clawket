import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWord, type Catalog, type Say } from './say';

const FOLDERS = [join(__dirname, 'locales'), join(__dirname, '../../ui/src/locales')];
const catalogs: Catalog[] = readdirSync(FOLDERS[0]!).map((file) => ({
  language: file.replace('.json', ''),
  phrases: Object.assign({}, ...FOLDERS.map((folder) => JSON.parse(readFileSync(join(folder, file), 'utf8')))),
}));
const wordIn = (language: string) => createWord([catalogs.find((catalog) => catalog.language === language)!]);

// `npm run check:ui-i18n` compares the catalogs with each other. This is what the reader gets.
describe('the shipped phrases', () => {
  it('are worded in every language with every value in its place', () => {
    let worded = 0;
    for (const { language, phrases } of catalogs) {
      const word = wordIn(language);
      const rules = new Intl.PluralRules(language);
      const numbers = new Intl.NumberFormat(language);
      for (const [key, phrase] of Object.entries(phrases)) {
        const [, code, form] = /^(.*?)(?:_([a-z]+))?$/.exec(key)!;
        const count = form ? [...Array(201).keys()].find((n) => rules.select(n) === form) : 7;
        if (count === undefined) continue; // Kept for fractions, such as the Russian `_other`.
        const names = [...phrase.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]!);
        const values = { ...Object.fromEntries(names.map((name) => [name, `<${name}>`])), count };
        const expected = phrase.replace(/\{\{(\w+)\}\}/g, (_, name) => (name === 'count' ? numbers.format(count) : `<${name}>`));
        // Arabic isolates every value; that is say.test.ts's subject.
        const text = word({ say: code!, with: values }).replace(/\u2068(<\w+>)\u2069/g, '$1');
        expect(text, `${language} ${key}`).toBe(expected);
        worded += 1;
      }
    }
    expect(catalogs).toHaveLength(19);
    expect(worded).toBeGreaterThan(15_000);
    console.log(`worded ${worded} phrases in ${catalogs.length} languages`);
  });

  const low = (limit: Say): Say => ({ say: 'limits.low', with: { agent: 'Codex', limit, left: 8 } });
  it.each<[string, Say, string]>([
    ['zh-Hans', low({ say: 'quota.week' }), 'Codex 本周只剩 8%'],
    ['zh-Hans', low({ say: 'quota.weekOf', with: { model: 'Opus' } }), 'Codex 本周 Opus 只剩 8%'],
    ['zh-Hans', low({ say: 'quota.hours', with: { count: 5 } }), 'Codex 5 小时只剩 8%'],
    ['zh-Hans', { say: 'models.nowLevel', with: { model: 'Opus', level: { say: 'model.level.high' } } }, '模型 Opus，思考高'],
    ['zh-Hans', { say: 'devices.used', with: { time: '昨天' } }, '昨天用过'],
    ['zh-Hans', { say: 'route.offline', with: { agent: 'Codex', why: { say: 'seat.signIn' } } }, 'Codex 还没登录'],
    ['zh-Hant', low({ say: 'quota.week' }), 'Codex 本週只剩 8%'],
    ['en', low({ say: 'quota.hours', with: { count: 5 } }), 'Codex · 5 hours: only 8% left'],
    ['ru', { say: 'notify.turnMany', with: { count: 3 } }, '3 дела ждут вас'],
    ['ar', { say: 'notify.turnMany', with: { count: 2 } }, 'أمران ينتظرانك'],
  ])('read naturally in %s: %#', (language, say, expected) => {
    expect(wordIn(language)(say)).toBe(expected);
  });
});
