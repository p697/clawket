import { describe, expect, it } from 'vitest';
import { createWord, isSay, Refused, type Catalog, type Say } from './say';

const english: Catalog = {
  language: 'en',
  phrases: {
    'error.other': 'Something went wrong.',
    'error.offline': 'That computer is offline.',
    'error.appBusy': '{{app}} is busy.',
    'route.other': 'Cannot send now.',
    'route.askFirst': 'Ask {{app}} first: {{why}}',
    'notify.turnMany_one': '{{count}} conversation needs you',
    'notify.turnMany_other': '{{count}} conversations need you',
  },
};
const word = createWord([english]);

describe('phrases', () => {
  it('shows what an Agent or a person wrote as it is', () => {
    expect(word('error.offline {{app}}')).toBe('error.offline {{app}}');
    expect(word(undefined)).toBe('');
  });

  it('fills placeholders with names, numbers and phrases', () => {
    const why: Say = { say: 'error.appBusy', with: { app: 'ChatGPT' } };
    expect(word({ say: 'route.askFirst', with: { app: 'ChatGPT', why } })).toBe(
      'Ask ChatGPT first: ChatGPT is busy.',
    );
    expect(word({ say: 'notify.turnMany', with: { count: 1200 } })).toBe('1,200 conversations need you');
    expect(word({ say: 'notify.turnMany', with: { count: 1 } })).toBe('1 conversation needs you');
  });

  it('leaves a missing value out', () => {
    expect(word({ say: 'error.appBusy' })).toBe(' is busy.');
    expect(word({ say: 'error.appBusy', with: { app: null as unknown as string } })).toBe(' is busy.');
  });

  it.each([
    ['route.fromTheFuture', 'Cannot send now.'],
    ['future.thing', 'Something went wrong.'],
    ['constructor', 'Something went wrong.'],
    ['__proto__', 'Something went wrong.'],
    ['route.constructor', 'Cannot send now.'],
    ['', 'Something went wrong.'],
  ])('words the unknown code %j', (say, expected) => {
    expect(word({ say })).toBe(expected);
    expect(word({ say, with: { count: 2 } })).toBe(expected);
  });

  it('shows nothing for a value that is neither', () => {
    expect([null, 7, {}, { say: 7 }, []].map((value) => word(value as unknown as string))).toEqual(
      Array(5).fill(''),
    );
    expect([null, 'x', {}, { say: 7 }, { say: 'a.b' }].map(isSay)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it('uses English for a code the language lacks, and before the group', () => {
    const german: Catalog = {
      language: 'de',
      phrases: { 'error.other': 'Etwas ging schief.', 'route.other': 'Nein.' },
    };
    const inGerman = createWord([german, english]);
    expect(inGerman({ say: 'error.offline' })).toBe('That computer is offline.');
    expect(inGerman({ say: 'notify.turnMany', with: { count: 1 } })).toBe('1 conversation needs you');
    expect(inGerman({ say: 'route.fromTheFuture' })).toBe('Nein.');
  });

  it('stops nested phrases at depth 4', () => {
    const nested = createWord([
      { language: 'en', phrases: { 'note.in': '({{inner}})', 'error.other': '?' } },
    ]);
    let say: Say = { say: 'note.in' };
    for (let depth = 0; depth < 40; depth += 1) say = { say: 'note.in', with: { inner: say } };
    expect(nested(say)).toBe('((((()))))');
  });

  it('has no phrase at all without a catalog', () => {
    expect(createWord([])({ say: 'error.other' })).toBe('');
  });
});

describe('languages', () => {
  it('picks the plural form of Russian and Arabic', () => {
    const russian = createWord([
      {
        language: 'ru',
        phrases: {
          'note.n_one': '{{count}} ответ',
          'note.n_few': '{{count}} ответа',
          'note.n_many': '{{count}} ответов',
        },
      },
    ]);
    expect([1, 3, 5, 21].map((count) => russian({ say: 'note.n', with: { count } }))).toEqual([
      '1 ответ',
      '3 ответа',
      '5 ответов',
      '21 ответ',
    ]);

    const forms = ['zero', 'one', 'two', 'few', 'many', 'other'];
    const arabic = createWord([
      { language: 'ar', phrases: Object.fromEntries(forms.map((form) => [`note.n_${form}`, form])) },
    ]);
    expect([0, 1, 2, 3, 11, 100].map((count) => arabic({ say: 'note.n', with: { count } }))).toEqual(forms);
  });

  it('falls back to the general plural form', () => {
    const partial = createWord([
      { language: 'ru', phrases: { 'note.n_other': '{{count}}', 'error.other': '?' } },
    ]);
    expect(partial({ say: 'note.n', with: { count: 3 } })).toBe('3');
  });

  it('isolates names inside a right-to-left sentence, but not a whole sentence', () => {
    const arabic = createWord([{ language: 'ar', phrases: { 'error.appBusy': '{{app}} مشغول' } }]);
    expect(arabic({ say: 'error.appBusy', with: { app: 'ChatGPT' } })).toBe('\u2068ChatGPT\u2069 مشغول');
    expect(arabic('ChatGPT')).toBe('ChatGPT');
  });

  it.each([
    ['zh-Hans', '正在用 {{app}} 处理', '微信', '周末 市集'],
    ['zh-Hant', '正在用 {{app}} 處理', '訊息', '週末 市集'],
  ])('spaces %s beside Latin names only, and leaves the names alone', (language, appBusy, han, spaced) => {
    const chinese = createWord([
      { language, phrases: { 'error.appBusy': appBusy, 'note.two': '{{a}} {{b}}' } },
    ]);
    const [before, after] = appBusy.split(' {{app}} ');
    const busy = (app: string) => chinese({ say: 'error.appBusy', with: { app } });
    expect(busy('ChatGPT')).toBe(`${before} ChatGPT ${after}`);
    expect(busy(han)).toBe(`${before}${han}${after}`);
    expect(busy(`${han} Mac 版`)).toBe(`${before}${han} Mac 版${after}`);
    expect(busy(spaced)).toBe(`${before}${spaced}${after}`);
    expect(chinese({ say: 'note.two', with: { a: '甲', b: '乙' } })).toBe('甲乙');
    expect(chinese({ say: 'note.two', with: { a: '甲', b: 'B' } })).toBe('甲 B');
  });
});

it('a refusal carries its phrase', () => {
  const refused = new Refused({ say: 'error.offline' });
  expect(refused).toBeInstanceOf(Error);
  expect(refused).toMatchObject({ name: 'Refused', message: 'error.offline', why: { say: 'error.offline' } });
});
