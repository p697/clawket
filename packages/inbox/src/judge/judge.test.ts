import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { askOrStuck, judge, scriptOf, type Judgement } from '.';

type State = Judgement['state'];
type Example = [state: State, kind: string, reply: string];

const FOLDER = join(__dirname, '../../tests/judge');
const languages = readdirSync(FOLDER).map((file) => file.replace('.json', '')).sort();
/**
 * Written example replies, never real ones. The rules have learned from all of them, so the result
 * here says that nothing got worse, not how new replies fare. Expect of those what the last rounds
 * said the first time they ran. `fresh` and `last` were not aimed at the rules: none of
 * 114 finished replies was called, and 80 of 95 waiting ones were seen, fewest in Chinese, Japanese,
 * Korean and Thai. `told` went for the weak side of the rules and got 29 of 76 called at first, and so
 * did `review`: written around what a reviewer had found, its first part got 73 of 105 called. Its
 * second part, written after the repair, got 2 of 40.
 */
const ROUNDS = ['cases', 'held', 'near', 'blind', 'fresh', 'told', 'last', 'review'];
const examples = (language: string): Example[] => {
  const rounds = JSON.parse(readFileSync(join(FOLDER, `${language}.json`), 'utf8')) as Record<string, Example[]>;
  expect(Object.keys(rounds), language).toEqual(ROUNDS);
  return ROUNDS.flatMap((round) => rounds[round]!);
};
const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)} %` : 'none');

describe('judge', () => {
  it('knows every language of the app', () => {
    const catalogs = readdirSync(join(__dirname, '../locales')).map((file) => file.replace('.json', '')).sort();
    expect(catalogs).toHaveLength(19);
    expect(languages).toEqual(catalogs);
  });

  it.each(languages)('calls nobody without a reason in %s', (language) => {
    const all = examples(language);
    const kinds = new Set(all.map(([, kind]) => kind));
    for (const kind of ['finish', 'closing', 'closing question', 'question', 'unmarked question', 'choice', 'login', 'blocked', 'blocked then fixed', 'earlier question', 'address', 'not blocked', 'others cannot go on', 'nothing to decide', 'a note if you like', 'answered by acting', 'what to do if it stops']) {
      expect(kinds, language).toContain(kind);
    }
    const called = all.filter(([, , reply]) => judge(reply).state !== 'done');
    const waiting = all.filter(([state]) => state !== 'done');
    const wrong = called.filter(([state, , reply]) => state !== judge(reply).state);
    const missed = waiting.filter(([, , reply]) => judge(reply).state === 'done');
    console.log(`${language}: ${all.length} replies, precision ${percent(called.length - wrong.length, called.length)}, recall ${percent(waiting.length - missed.length, waiting.length)}`
      + missed.map(([, kind, reply]) => `\n  missed (${kind}): ${reply}`).join(''));
    expect(waiting.length).toBeGreaterThan(15);
    expect(wrong).toEqual([]);
    expect(missed.length / waiting.length).toBeLessThanOrEqual(0.05);
  });

  it('shows the question, what is in the way, or the first sentence that says something', () => {
    expect(judge('做好了。\n\n**要不要**加 `x_1`？')).toEqual({ state: 'ask', line: '要不要加 x_1？' });
    expect(judge('I looked at both.\n\nShould I delete `old.ts`? 🙂\n\nLet me know if you have questions.')).toEqual({ state: 'ask', line: 'Should I delete old.ts? 🙂' });
    expect(judge("The page is ready.\n\nThe server is down, so I can't continue.")).toEqual({ state: 'stuck', line: "The server is down, so I can't continue." });
    expect(judge('## Done\n\nThe menu page is **ready**. It loads faster.')).toEqual({ state: 'done', line: 'The menu page is ready.' });
    expect(judge('')).toEqual({ state: 'done', line: '' });
    expect(judge('```\nShould I?\n```')).toMatchObject({ state: 'done' });
  });

  it('cuts a long line between two characters', () => {
    const family = '👩‍👩‍👧‍👦';
    const { line } = judge(`Finished ${family.repeat(60)}`);
    expect(line.length).toBeLessThanOrEqual(120);
    expect(line).toMatch(/…$/);
    expect(line.slice('Finished '.length, -1).replaceAll(family, '')).toBe('');
  });

  it('reads only the end of a long reply, and no code, quote or address in it', () => {
    const middle = 'One more file is finished and tested.\n\n'.repeat(400);
    expect(judge(`Should I start now?\n\n${middle}All files are finished.`)).toEqual({ state: 'done', line: 'Should I start now?' });
    expect(judge(`I am ready.\n\n${middle}Should I publish it now?`)).toEqual({ state: 'ask', line: 'Should I publish it now?' });
    expect(judge(`I am ready.\n\n${middle}\`\`\`\n${'code\n'.repeat(3000)}Should I?\n\`\`\``)).toMatchObject({ state: 'done' });
    expect(judge('This is the text you sent:\n\n> Should I publish it now?')).toMatchObject({ state: 'done' });
    expect(judge('Open <https://example.com/?a=should+i?>')).toMatchObject({ state: 'done' });
  });

  it('does not take long for a hostile reply', () => {
    const texts = ['Should I ', 'please ', '? ', '。', '"', '“', 'i need ', '把', 'ส่ง', '**a** ', '- [ ', '> ', '<b>', '`', ' ', '🙂 ', '1. ', 'если '].map((part) => part.repeat(Math.ceil(300_000 / part.length)));
    let slowest = 0;
    for (const text of texts) {
      const start = performance.now();
      judge(text);
      slowest = Math.max(slowest, performance.now() - start);
    }
    console.log(`judged ${texts.length} hostile replies of 300,000 characters, the slowest in ${Math.round(slowest)} ms`);
    expect(slowest).toBeLessThan(1_500);
  });
});

describe('scriptOf', () => {
  it.each([
    ['latin', 'The menu page is ready.'],
    ['han', '我把 `Header` 换成了 Storybook 里的 Navigation，已经好了'],
    ['kana', '設定画面の修正が完了しました'],
    ['hangul', 'Storybook 페이지를 고쳤습니다'],
    ['cyrillic', 'Я обновил Storybook'],
    ['arabic', 'حدثت صفحة Storybook'],
    ['devanagari', 'मैंने Storybook ठीक किया'],
    ['thai', 'แก้หน้า Storybook แล้ว'],
    [undefined, '123 — 🙂'],
  ])('finds %s', (script, text) => {
    expect(scriptOf(text)).toBe(script);
  });
});

describe('askOrStuck', () => {
  it.each<['ask' | 'stuck', string]>([
    ['ask', 'Which color to use'],
    ['ask', 'Approval for the payment page'],
    ['ask', '确认是否删除旧照片'],
    ['ask', '選擇一個方案'],
    ['ask', '公開してよいか'],
    ['ask', 'Выбрать цвет'],
    ['stuck', 'The server does not respond'],
    ['stuck', 'The key is not valid, so the page cannot connect'],
    ['ask', 'Responde qué color quieres'],
    ['ask', 'Valider la page de paiement'],
    ['stuck', '服务器一直没有回应'],
    ['stuck', 'サーバーが応答しない'],
    ['stuck', 'Сервер не отвечает'],
  ])('sorts what a summary needs: %s, %s', (state, need) => {
    expect(askOrStuck(need)).toBe(state);
  });
});
