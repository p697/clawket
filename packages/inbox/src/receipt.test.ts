import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RECEIPT_CODES, spell, wordEvent, wordProgress, wordReceipt } from './receipt';
import { createWord, type Catalog } from './say';
import { receiptText, systemEventLabel, type Translate } from './turn-model';
import type { Receipt, SystemEvent } from './types';

const read = (path: string) => JSON.parse(readFileSync(join(__dirname, path), 'utf8')) as Record<string, string>;
const LANGUAGES = readdirSync(join(__dirname, 'locales')).map((file) => file.replace('.json', ''));
const catalogOf = (language: string): Catalog => ({ language, phrases: read(`locales/${language}.json`) });
const wordIn = (language: string) => createWord([catalogOf(language)]);
const say = (receipt: Receipt, language = 'en', time = true) => wordReceipt(receipt, wordIn(language), { time });

const LONG: Receipt = { ms: 160_000, did: [{ kind: 'edit', n: 3 }, { kind: 'command', n: 1 }], steps: 9, failed: 2 };
const MANY: Receipt = { ms: 41_000, did: [{ kind: 'read', n: 5 }], more: true, steps: 9, failed: 1 };
const EVENT: Receipt = { did: [], steps: 0, failed: 0, event: 'gateway-restart' };
const EARLIER: Receipt = { did: [{ kind: 'browser', n: 1 }], steps: 1, failed: 0, earlier: true };

it('has a code for every phrase, and a phrase for every code', () => {
  const english = catalogOf('en').phrases;
  for (const [text, code] of RECEIPT_CODES) expect(english[code], code).toBe(text);
  const others = Object.keys(english).filter((code) => code.startsWith('work.') && ![...RECEIPT_CODES.values()].includes(code));
  expect(others).toEqual([]);
  expect(RECEIPT_CODES.size).toBe(43);
});

it('uses a total while waiting, with elapsed time from the first full second', () => {
  expect(wordProgress(1, 999, wordIn('en'))).toBe('1 step');
  expect(wordProgress(2, 1_000, wordIn('en'))).toBe('2 steps · Elapsed 0:01');
  expect(wordProgress(3, 65_000, wordIn('zh-Hans'))).toBe('3 步 · 已用 1:05');
});

describe('a receipt', () => {
  it('reads like a sentence', () => {
    expect(say(LONG)).toEqual({ text: 'Worked 2 min 40 s · Edited 3 files, ran a command', failed: '2 steps failed' });
    expect(say(MANY)).toEqual({ text: 'Worked 41 s · Read 5 files, 9 steps in all', failed: '1 step failed' });
    expect(say(EVENT)).toEqual({ text: 'System event', failed: '' });
    expect(say(EARLIER)).toEqual({ text: 'Took a step in the browser · Earlier steps are in older messages', failed: '' });
    expect(say(LONG, 'zh-Hans')).toEqual({ text: '工作了 2 分 40 秒 · 改了 3 个文件，运行了 1 个命令', failed: '2 步出错' });
    expect(say(MANY, 'zh-Hans').text).toBe('工作了 41 秒 · 读了 5 个文件，共 9 步');
  });

  it('leaves the duration out on request', () => {
    expect(say(LONG, 'en', false)).toEqual({ text: 'Edited 3 files, ran a command', failed: '2 steps failed' });
  });

  it('is empty for a turn that only spoke', () => {
    expect(say({ did: [], steps: 0, failed: 0 })).toEqual({ text: '', failed: '' });
  });

  it('says the same as the 3.x clients in every language', () => {
    let compared = 0;
    for (const language of LANGUAGES) {
      const phone = read(`../../../apps/mobile/src/i18n/locales/${language}/chat.json`);
      const numbers = new Intl.NumberFormat(language);
      const t: Translate = (key, options = {}) =>
        phone[key]!.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
          const value = options[name];
          return typeof value === 'number' ? numbers.format(value) : String(value);
        });
      for (const receipt of [LONG, MANY, EVENT, EARLIER]) {
        const { text, failed } = say(receipt, language);
        // Arabic isolates every value it is given, see say.ts.
        expect({ text: text.replace(/[\u2068\u2069]/g, ''), failed }, language).toEqual(receiptText(receipt, t));
        compared += 1;
      }
      for (const event of ['gateway-restart', 'system'] satisfies SystemEvent[]) {
        expect(wordEvent(event, wordIn(language)), language).toBe(systemEventLabel(event, t));
        compared += 1;
      }
    }
    console.log(`compared ${compared} receipts and events in ${LANGUAGES.length} languages`);
    expect(compared).toBe(6 * 19);
  });
});

it('spells a span', () => {
  expect([900, 38_000, 160_000, 3_900_000].map((ms) => spell(ms, wordIn('en')))).toEqual(['0 s', '38 s', '2 min 40 s', '1 h 5 min']);
  expect(spell(3_900_000, wordIn('zh-Hans'))).toBe('1 小时 5 分');
});
