import { describe, expect, it } from 'vitest';
import addressCases from '../../../../tests/markdown/address-cases.json';
import emphasisCases from '../../../../tests/markdown/emphasis-cases.json';
import { drawFinished, drawLive, visible } from '../../tests/markdown/draw';
import { marks, replies } from '../../tests/markdown/samples';
import { bare, blocks, lines, parse, plain, prepare } from '.';

const strong = (text: string) => `<strong>${text}</strong>`;
const link = (url: string) => `<a href="${url}">${url}</a>`;
const expectLine = (md: string, inside: string) => expect(drawFinished(md), md).toBe(`<p>${inside}</p>`);

describe('emphasis and addresses', () => {
  it('draws the shared emphasis cases like the phone', () => {
    expect(emphasisCases.length).toBeGreaterThanOrEqual(30);
    const text = (html: string) => html.replace(/<\/?(?:p|a)(?: [^>]*)?>/g, '').replace(/&quot;/g, '"');
    for (const [md, expected] of emphasisCases) expect(text(drawFinished(md!)), md).toBe(expected);
  });

  it('reduces the shared emphasis cases to one line without marks', () => {
    let checked = 0;
    for (const [md, expected] of emphasisCases) {
      const words = expected!.replace(/<[^>]+>/g, '');
      expect(bare(md!), md).toBe(words);
      expect(lines(md!), md).toEqual([words]);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(30);
  });

  it('ends a bare address where the phone does', () => {
    expect(addressCases.length).toBeGreaterThanOrEqual(15);
    const labels = (html: string) => [...html.matchAll(/<a [^>]*>(.*?)<\/a>/g)].map(([, label]) => label!.replace(/&amp;/g, '&'));
    for (const [md, addresses] of addressCases as [string, string[]][]) {
      expect(labels(drawFinished(md)), md).toEqual(addresses);
      expect(labels(drawLive(md)), md).toEqual(addresses);
      expect(bare(md), md).toBe(md.replace(/\*\*|`/g, ''));
    }
  });

  it('pairs marks beside punctuation, brackets, code, links and emoji', () => {
    expectLine('读**《书名》**很好', `读${strong('《书名》')}很好`);
    expectLine('前**(a)**后', `前${strong('(a)')}后`);
    expectLine('超过**100%**的', `超过${strong('100%')}的`);
    expectLine('**好🎉**后🎉**好。**后', `${strong('好🎉')}后🎉${strong('好。')}后`);
    expectLine('前***粗斜。***后', '前<em><strong>粗斜。</strong></em>后');
    expectLine('**粗*斜。*粗**后', strong('粗<em>斜。</em>粗') + '后');
    expectLine('~~**删粗。**~~后', `<del>${strong('删粗。')}</del>后`);
    expectLine('**一。**二**三。**四', `${strong('一。')}二${strong('三。')}四`);
    expectLine('看**`code`，好**后', `看${strong('<code>code</code>，好')}后`);
    expectLine('前**[文档](https://a.com)**后', `前${strong('<a href="https://a.com">文档</a>')}后`);
    expectLine('𠮷**“好”**𠮷', `𠮷${strong('“好”')}𠮷`);
  });

  it('leaves stars, underscores and tildes that are part of the text', () => {
    for (const text of ['src/**/*.ts 和 test/**/*.js', 'a/*.ts,*.js', '2*3*4', '5*3 分钟', '2 * 3 * 4', '2 ** 3 ** 4', 'f(**kw) and g(**kw)',
      '5~10 和 3~4', 'a_b_c', '变量__init__方法', '报告_终版_修订']) expectLine(text, text);
    expectLine('\\*不是\\*', '*不是*');
  });

  it('ends an address at Chinese punctuation', () => {
    expectLine('看https://a.com/b。后面', `看${link('https://a.com/b')}。后面`);
    expectLine('**https://a.com/x**。后', strong(link('https://a.com/x')) + '。后');
    expectLine('[看 https://a.com/b。后]', `[看 ${link('https://a.com/b')}。后]`);
    expectLine('https://a.com/A_(b)，后', `${link('https://a.com/A_(b)')}，后`);
    expectLine('https://a.com/a_b_c 后', link('https://a.com/a_b_c') + ' 后');
    expectLine('www.a.com。后', '<a href="http://www.a.com">www.a.com</a>。后');
    expectLine('[https://a.com](https://a.com)', link('https://a.com'));
    expectLine('`https://a.com。`', '<code>https://a.com。</code>');
  });
});

describe('what Agents write differently from Markdown', () => {
  it('opens a path on the computer that holds spaces', () => {
    expectLine('[a.ts](/Users/x/My Shop/a.ts:12) 后', '<a href="/Users/x/My%20Shop/a.ts:12">a.ts</a> 后');
    expectLine('[a](/x "标题")', '<a href="/x" title="标题">a</a>');
  });

  it('keeps line breaks, rules, headings and quotes', () => {
    expectLine('一\n二', '一<br/>\n二');
    expect(drawFinished('上\n---\n下')).toBe('<p>上</p>\n<hr/>\n<p>下</p>');
    expect(drawFinished('##标题')).toBe('<h2>标题</h2>');
    expectLine('#123 号', '#123 号');
    expect(drawFinished('> **一。**二\n> 三')).toBe(`<blockquote>\n<p>${strong('一。')}二<br/>\n三</p>\n</blockquote>`);
  });

  it('keeps code inside lists and tables', () => {
    const list = drawFinished('1. 一\n   - 里\n\n   ```js\n   x\n   ```\n\n   段\n2. **二。**后');
    expect(list).toMatch(/<ol>[^]*<ul>[^]*<pre><code class="language-js">x\n<\/code><\/pre>\s*<p>段<\/p>/);
    expect(list).toContain(strong('二。') + '后');
    expect(drawFinished('- [ ] 一\n- [x] 二').match(/checkbox/g)).toHaveLength(2);
    const table = drawFinished('说：\n| a | b |\n| - | - |\n| 1<br>2 | `x \\| y` **粗。**后 |');
    expect(table).toMatch(/^<p>说：<\/p>\n<table>/);
    expect(table).toContain('1<br/>\n2');
    expect(table).toContain('<code>x | y</code> ' + strong('粗。') + '后');
  });

  it('shows a Markdown example with the code inside it as one block', () => {
    expect(drawFinished('```js\na **b**')).toBe('<pre><code class="language-js">a **b**\n</code></pre>');
    expect(drawFinished('```md\n```js\nx\n```\n后\n```\n尾')).toBe('<pre><code class="language-md">```js\nx\n```\n后\n</code></pre>\n<p>尾</p>');
    expect(drawFinished('```md\n一\n```\n尾')).toBe('<pre><code class="language-md">一\n</code></pre>\n<p>尾</p>');
  });

  it('shows a formula as it is written and leaves prices alone', () => {
    expectLine('\\(E=mc^2\\) 和 $5 到 $6', '<code>E=mc^2</code> 和 $5 到 $6');
    expect(drawFinished('$$\na_1*b_1*c\n$$')).toBe('<pre><code class="language-math">a_1*b_1*c\n</code></pre>');
  });
});

describe('reductions', () => {
  it('names a sentence without marks', () => {
    expect(bare('**重点。**看 `a_b.ts`')).toBe('重点。看 a_b.ts');
    expect(bare('1. 修好 **/*.ts')).toBe('1. 修好 **/*.ts');
    expect(bare('**没写完…')).toBe('没写完…');
    expect(bare('# **a**\n- b')).toBe('# a - b');
    expect(bare('![](https://a.com/b.png)', '图片')).toBe('图片');
    // Asked twice, so that the second one comes from memory.
    expect(bare('**重点。**看 `a_b.ts`')).toBe('重点。看 a_b.ts');
  });

  it('lists the lines of a reply without code blocks', () => {
    expect(lines('# 好了\n- **一。**二\n\n```\nx\n```\n| a | b |\n| - | - |\n| 1 | 2 |')).toEqual(['好了', '一。二', 'a b', '1 2']);
  });

  it('copies clean text', () => {
    expect(plain('## 好了\n\n1. **一。**二\n   - 里\n2. [文档](https://a.com/b)\n\n- [x] 完\n\n| a | b |\n| - | - |\n| **1** | 2 |\n\n```js\na**b\n```'))
      .toBe('好了\n\n1. 一。二\n   - 里\n2. 文档（https://a.com/b）\n\n☑ 完\n\na\tb\n1\t2\n\na**b');
    expect(plain('See [docs](https://a.com/b) and https://a.com.')).toBe('See docs (https://a.com/b) and https://a.com.');
  });
});

describe('blocks', () => {
  it('draws a reply in parts as it draws the whole', () => {
    let checked = 0;
    for (const md of replies) {
      const text = prepare(md);
      const { parts } = blocks(text);
      expect(parts.join(''), md).toBe(text);
      expect(visible(parts.map((part) => drawFinished(part)).join('')), md).toBe(visible(drawFinished(text)));
      checked += parts.length;
    }
    expect(checked).toBeGreaterThan(400);
  });

  it('parses a very long reply in reasonable time', () => {
    const md = marks.join('\n\n').repeat(40);
    const started = performance.now();
    expect(parse(md).children.length).toBeGreaterThan(400);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
