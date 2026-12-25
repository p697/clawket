import type { Nodes, Root } from 'mdast';
import { describe, expect, it } from 'vitest';
import { drawFinished, drawLive, visible } from '../../tests/markdown/draw';
import { replies } from '../../tests/markdown/samples';
import { bare, blocks, completeLive, destinationOf, lines, parse, plain, prepare } from '.';
import { parsePrepared } from './tree';

function all(root: Root): Nodes[] {
  const nodes: Nodes[] = [root];
  for (let i = 0; i < nodes.length; i++) if ('children' in nodes[i]!) nodes.push(...(nodes[i] as Root).children);
  return nodes;
}

const attacks = [
  '<script>alert(1)</script>\n\n一 <iframe src="x"></iframe>\n\n<img src=x onerror="alert(1)">',
  '<b onclick="alert(1)" style="position:fixed" class="x" id="y">粗</b>',
  '<details open ontoggle=alert(1)><summary>更多</summary>里</details>',
  '<table background="https://evil.example/x"><tr><td style="background:url(//evil.example)">一</td></tr></table>',
  '<a href="javascript:alert(1)">点我</a> <svg onload=alert(1)> <style>*{display:none}</style>',
  '[一](javascript:alert(1)) [二](JaVaScRiPt:alert(1)) [三](&#106;avascript:alert(1)) [四](java%0ascript:alert(1)) [五](vbscript:x)',
  '[六](data:text/html,<script>alert(1)</script>) [七][r] <javascript:alert(1)>\n\n[r]: javascript:alert(1)',
  '[八](//evil.example/x) [九](\\\\evil.example\\x) [十](clawket://pair?code=1) [十一](#top) [十二](?a=b)',
  '![pic](https://evil.example/x.png) ![](http://evil.example/y.png) ![z][i] ![d](data:image/png;base64,AA)\n\n[i]: https://evil.example/z.png',
  '[![b](https://evil.example/b.png)](https://ok.example)',
  '<details>\n<summary>![s](https://evil.example/s.png)</summary>\n\n![t](https://evil.example/t.png)\n\n</details>',
  '<p><b>没有收尾 <i>也没有\n\n</p></b></details></td>',
];

describe('hostile text', () => {
  it('never becomes an element, an attribute or a request of its own', () => {
    let checked = 0;
    for (const md of [...attacks, ...replies]) {
      const cuts = attacks.includes(md) ? Array.from({ length: md.length }, (_, i) => i + 1) : [md.length];
      for (const html of [drawFinished(md), ...cuts.map((length) => drawLive(md.slice(0, length)))]) {
        const tags = [...html.matchAll(/<([a-z][a-z0-9]*)([^>]*)>/g)];
        for (const [tag, name, attributes] of tags) {
          expect(['script', 'iframe', 'svg', 'style', 'details', 'summary', 'span', 'font', 'div', 'object'], tag).not.toContain(name);
          for (const [, key, value] of attributes!.matchAll(/ ([a-z-]+)="([^"]*)"/gi)) {
            if (key === 'style') expect(value, tag).toMatch(/^text-align:(?:left|center|right)$/);
            else expect(['href', 'src', 'alt', 'title', 'class', 'type', 'checked', 'disabled', 'rel', 'as', 'id', 'start', 'aria-describedby',
              'aria-label', 'data-footnote-ref', 'data-footnote-backref', 'data-footnotes', 'dir'], tag).toContain(key!.toLowerCase());
            if (key === 'href') expect(value, tag).toMatch(/^(?:https?:\/\/|mailto:|[/.~]|#user-content-)/);
            if (key === 'src') expect(value, tag).toMatch(/^[/.]/);
            if (key === 'src' || key === 'href') expect(value, tag).not.toMatch(/^\/\//);
          }
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('holds no HTML and no remote picture in the tree', () => {
    let checked = 0;
    for (const md of [...attacks, ...replies]) {
      for (const node of [...all(parse(md)), ...all(parsePrepared(completeLive(md), { live: true }))]) {
        expect(node.type, md).not.toBe('html');
        if (node.type === 'image') expect(destinationOf(node.url)?.kind, md).toBe('file');
        if (node.type === 'link') expect(destinationOf(node.url), md).toBeDefined();
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  it('shows what it does not draw', () => {
    expect(visible(drawFinished(attacks[0]!))).toBe('<script>alert(1)</script>一<iframesrc="x"></iframe><imgsrc=xonerror="alert(1)">');
    expect(visible(drawFinished('<!-- 藏 -->'))).toBe('<!--藏-->');
    expect(visible(drawFinished('<p><b>没有收尾\n\n后'))).toBe('<p><b>没有收尾后');
  });

  it('answers any text quickly and without failing', () => {
    const many = (text: string, length = 10_000) => text.repeat(Math.ceil(length / text.length));
    const texts = [
      many('<b>'), many('</b>'), many('<b>x</b>'), many('<b>', 4_000) + 'x' + many('</b>', 4_000), many('<details>\n\n'), many('<details>\n\nx\n\n</details>\n\n'),
      `<table>${many('<tr><td>x</td></tr>')}</table>`, many('<table><tr><td>'), many('<pre>'), many('<ul><li>'), many('<'), many('<b '), '<b ' + many('a="'), many('<b ' + 'a= '.repeat(60) + 'x "'), '<b ' + 'a= '.repeat(60) + 'x "', '<b ' + 'a=b '.repeat(45) + '"', many('<code>'),
      many('<details>\n```\n'), '<div>\n' + many(' a\n'), '<div>' + Array.from({ length: 140 }, (_, i) => '\n' + ' '.repeat(140 - i) + 'a').join(''), many('<!--'), many('<![CDATA['), many('**'), many('*a '), many('a*'), many('**a ', 4_000) + many('b** ', 4_000), many('*_~~'), many('~~a '), many('`a '),
      many('['), many('[a]('), many('![a](/a '), '[a](' + '(bbbb'.repeat(500) + ' x', '[a](/' + ' b'.repeat(4_000) + '\n', many('[^a]'), many('[a]: b\n'), many('> ') + 'x', many('>') + 'x', many('1. ') + 'x', many('- '), many('|'),
      '|' + many('a|', 4_000) + '\n|' + many('-|', 4_000) + '\n' + many('|a\n', 4_000), many('```\n'), '```md\n' + many('```js\n'), many('$$\n'), many('$a_'), many('\\('),
      many('\\'), many('&'), many('](/a '), many('https://a'), many('www.'), many('a@'), many('/**'), many('*.'), many(' ') + 'x', many('\n') + 'x',
      Array.from({ length: 2000 }, () => '> **a').join('\n'), Array.from({ length: 100 }, (_, i) => ' '.repeat(i * 2) + '- a').join('\n'),
    ];
    const slowest = { ms: 0, text: '' };
    for (const text of texts) {
      const started = performance.now();
      drawFinished(text);
      drawLive(text);
      const prepared = prepare(text);
      expect(blocks(prepared).parts.join('')).toBe(prepared);
      lines(text);
      plain(text);
      bare(text);
      const ms = performance.now() - started;
      if (ms > slowest.ms) Object.assign(slowest, { ms, text: text.slice(0, 20) });
    }
    console.log(`${texts.length} hostile texts, all six readings of the slowest (${JSON.stringify(slowest.text)}) in ${Math.round(slowest.ms)} ms`);
    // Wide on purpose: the time without a bound was minutes.
    expect(slowest.ms, slowest.text).toBeLessThan(15_000);
  }, 120_000);
});

describe('HTML in a reply', () => {
  const draws = (md: string, html: string) => expect(drawFinished(md), md).toBe(html);

  it('turns the formatting tags into what they stand for', () => {
    draws('按 <kbd>K</kbd>，<b>粗</b>，<strong>粗</strong>，<i>斜</i>，<em>斜</em>，H<sub>2</sub>O，x<sup>2</sup>',
      '<p>按 <kbd>K</kbd>，<strong>粗</strong>，<strong>粗</strong>，<em>斜</em>，<em>斜</em>，H<sub>2</sub>O，x<sup>2</sup></p>');
    draws('一<br>二<br/>三', '<p>一<br/>\n二<br/>\n三</p>');
    draws('<code>a*b*c &lt;p&gt;</code>', '<p><code>a*b*c &lt;p&gt;</code></p>');
    draws('<details>\n<summary>更多</summary>\n\n**x。**后\n\n</details>', '<p><strong>更多</strong></p>\n<p><strong>x。</strong>后</p>');
    draws('<table><tr><th>a</th><th>b</th></tr><tr><td>1<br>2</td><td>**x**</td></tr></table>',
      '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1<br/>\n2</td><td><strong>x</strong></td></tr></tbody></table>');
    draws('<ul>\n<li>a</li>\n<li>b</li>\n</ul>', '<ul>\n<li>a</li>\n<li>b</li>\n</ul>');
  });

  it('keeps the indentation that means something between two tags', () => {
    const yaml = 'a:\n  b:\n    c: 1';
    expect(plain(`<details>\n<summary>More</summary>\n\`\`\`yaml\n${yaml}\n\`\`\`\n</details>`)).toBe(`More\n\n${yaml}`);
    expect(plain('<details>\n  <summary>More</summary>\n  ```py\n  if a:\n      b()\n  ```\n</details>')).toBe('More\n\nif a:\n    b()');
    expect(plain('<div>\n- one\n  - two\n</div>')).toBe('- one\n  - two');
    // The indentation of the tags themselves is no code and hides no list.
    expect(plain('<ul>\n    <li>Do this:\n        - one\n          - two\n    </li>\n</ul>')).toBe('- Do this:\n  - one\n    - two');
    draws('<table>\n    <tr>\n        <td>\n            a\n        </td>\n    </tr>\n</table>', drawFinished('<table><tr><td>a</td></tr></table>'));
  });

  it('reads no tag inside a code block between two tags', () => {
    const code = '<div>\n  <b>x</b>\n</div>\n<button>';
    expect(plain(`<details>\n<summary>More</summary>\n\`\`\`html\n${code}\n\`\`\`\n**after**\n</details>`)).toBe(`More\n\n${code}\n\nafter`);
    expect(plain('<details>\n~~~js\nconst a = "```<p>";\n~~~\n</details>')).toBe('const a = "```<p>";');
    // A fence without its end hides no tag, except while the end may still come.
    expect(plain('<details>\n```\nx\n</details>')).toBe('x');
    expect(visible(drawLive('<details>\n```html\n<div>\n  <b>x</b>'))).toBe('<div><b>x</b>');
  });

  it('shows everything else as it is written', () => {
    draws('List<String> 和 <名字>，用 <b> 标签', '<p>List&lt;String&gt; 和 &lt;名字&gt;，用 &lt;b&gt; 标签</p>');
    draws('if a <b and c> d', '<p>if a &lt;b and c&gt; d</p>');
    draws('</b>尾', '<p>&lt;/b&gt;尾</p>');
    draws('`<b>x</b>`', '<p><code>&lt;b&gt;x&lt;/b&gt;</code></p>');
    draws('```\n<b>x</b>\n```', '<pre><code>&lt;b&gt;x&lt;/b&gt;\n</code></pre>');
    draws('<a href="https://a.com">k</a>', '<p>&lt;a href=&quot;https://a.com&quot;&gt;k&lt;/a&gt;</p>');
    draws('<div>\n<button>x</button>\n</div>', '<pre><code class="language-html">&lt;div&gt;\n&lt;button&gt;x&lt;/button&gt;\n&lt;/div&gt;\n</code></pre>');
  });

  it('stops at a small depth and leaves the deeper tags as text', () => {
    const html = drawFinished('<b>'.repeat(20) + 'x' + '</b>'.repeat(20));
    expect(html.match(/<strong>/g)!.length).toBe(8);
    expect(html.match(/&lt;b&gt;/g)).toHaveLength(12);
    expect(html.match(/&lt;\/b&gt;/g)).toHaveLength(12);
  });
});

describe('destinationOf', () => {
  it('decides on every address in one place', () => {
    expect(destinationOf('https://a.com/b')).toEqual({ kind: 'web', url: 'https://a.com/b' });
    expect(destinationOf('mailto:a@example.com')).toMatchObject({ kind: 'mail' });
    expect(destinationOf('/tmp/My%20Shop/a.ts:12')).toEqual({ kind: 'file', path: '/tmp/My Shop/a.ts:12' });
    const refused = ['javascript:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)', 'JAVASCRIPT:x', 'data:text/html,x', 'vbscript:x', 'blob:x', 'clawket://pair', 'intent://x',
      '//evil.example', '/\\evil.example', '\\\\evil.example\\x', '\\x', '%2F%2Fevil.example', '#top', '?a=b', '', 'https:', 'http:/a', 'https://a.com/\u0000', 'mailto:', 'https://' + 'a'.repeat(3000)];
    for (const address of refused) expect(destinationOf(address), JSON.stringify(address)).toBeUndefined();
  });
});
