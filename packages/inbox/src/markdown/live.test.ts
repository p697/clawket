import type { RootContent } from 'mdast';
import { describe, expect, it } from 'vitest';
import addressCases from '../../../../tests/markdown/address-cases.json';
import emphasisCases from '../../../../tests/markdown/emphasis-cases.json';
import { drawLive } from '../../tests/markdown/draw';
import { marks, replies } from '../../tests/markdown/samples';
import { type Blocks, blocks, completeLive, prepare } from '.';
import { wordsOf } from './html';
import { parsePrepared } from './tree';

const seen = (prepared: string, live = false) =>
  wordsOf(parsePrepared(prepared, { live, picture: 'Picture' }).children as RootContent[]).replace(/\s/g, '');

/** Whether `now` begins `end`. Brackets around a name appear only when no address follows them. */
function begins(now: string, end: string): boolean {
  let at = 0;
  for (const char of now) {
    while (end[at] !== char && (end[at] === '[' || end[at] === ']')) at++;
    if (!end.startsWith(char, at)) return false;
    at += char.length;
  }
  return true;
}

describe('a reply that is still being written', () => {
  it('shows at every character only the beginning of what it will be', () => {
    expect(replies).toHaveLength(200);
    // The second pair of this one opens and never closes. Until its end nobody can know.
    const emphasis = emphasisCases.map(([md]) => md!).filter((md) => md !== 'a**"b"**c');
    expect(emphasis).toHaveLength(emphasisCases.length - 1);
    const cases = [...replies, ...emphasis, ...addressCases.map(([md]) => md as string)];
    let cuts = 0;
    for (const md of cases) {
      const end = seen(prepare(md));
      let shown = 0;
      for (let length = 1; length <= md.length; length++) {
        const start = md.slice(0, length);
        const now = seen(completeLive(start), true);
        if (!begins(now, end)) expect.unreachable(`${JSON.stringify(start.slice(-60))} shows ${now.slice(-40)}`);
        // What was read does not go away again.
        if (now.length < shown - 1) expect.unreachable(`${JSON.stringify(start.slice(-60))} hides ${shown - now.length} characters`);
        shown = now.length;
        cuts++;
      }
      expect(shown, md).toBeGreaterThan(0);
    }
    expect(cuts).toBeGreaterThan(15_000);
  }, 60_000);

  it('closes what is open and hides what has no words yet', () => {
    for (const [md, expected] of [
      ['**9:00', '<p><strong>9:00</strong></p>'],
      ['请看 `order_id', '<p>请看 <code>order_id</code></p>'],
      ['看[说明](https://example.invalid/incomplete', '<p>看说明</p>'],
      ['看**[说明', '<p>看<strong>说明</strong></p>'],
      ['前 **粗 *斜', '<p>前 <strong>粗 <em>斜</em></strong></p>'],
      ['好了。\n\n- ', '<p>好了。</p>'],
      ['好了。\n\n| a | b |\n| - ', '<p>好了。</p>'],
      ['5 * 3 = 15', '<p>5 * 3 = 15</p>'],
      ['5*3', '<p>5*3</p>'],
      ['```js\nconst a = `**b', '<pre><code class="language-js">const a = `**b\n</code></pre>'],
      ['用 <b>粗', '<p>用 <strong>粗</strong></p>'],
      ['用 <kb', '<p>用</p>'],
      ['用 <details class="x', '<p>用</p>'],
      ['a <b and c', '<p>a &lt;b and c</p>'],
    ]) expect(drawLive(md!), md).toBe(expected);
  });

  it('never cuts a link open to an address that is not complete', () => {
    const md = '看[说明](https://example.com/a/long/path)后';
    let checked = 0;
    for (let length = 1; length < md.indexOf(')后'); length++, checked++) expect(drawLive(md.slice(0, length))).not.toContain('href');
    expect(checked).toBeGreaterThan(30);
  });

  it('keeps finished parts while text arrives', () => {
    let kept = 0;
    for (const md of marks) {
      let was: Blocks | undefined;
      for (let length = 7; length <= md.length; length += 7) {
        const text = completeLive(md.slice(0, length));
        const now = blocks(text, was);
        expect(now.parts.join('')).toBe(text);
        expect(now.parts).toEqual(blocks(text).parts);
        kept += now.parts.filter((part, index) => part === was?.parts[index]).length;
        was = now;
      }
    }
    expect(kept).toBeGreaterThan(300);
  });
});
