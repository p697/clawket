import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import addressCases from '../../../tests/markdown/address-cases.json';
import emphasisCases from '../../../tests/markdown/emphasis-cases.json';
import { streamMarkdown } from '../../mobile/src/chat/streamMarkdown';
import { withoutAppDirectives } from '../src/directives';
import { Prose } from '../src/elements';
import { tablePage, tableWindow } from '../src/message-table';
import { PacedBubble } from '../src/stream';
import { readingClass } from '../src/timeline-rows';
import { previewText } from '../src/inbox';
import { withoutDirectiveRows } from '../src/transcript';
import type { HistoryMessage } from '../src/model';

const html = (text: string, match?: string) => renderToStaticMarkup(createElement(Prose, { text, match }));

it('keeps short first columns visible while allowing a long first column to scroll away', () => {
  expect(tableWindow(288, 288, 54, 0)).toMatchObject({ pinned: 0, next: false, previous: false });
  expect(tableWindow(288, 540, 54, 0)).toEqual({ pinned: 54, step: 199, next: true, previous: false });
  expect(tableWindow(288, 540, 54, 200)).toMatchObject({ next: true, previous: true });
  expect(tableWindow(288, 540, 54, 251.75)).toMatchObject({ next: false, previous: true });
  expect(tableWindow(288, 540, 144, 0)).toMatchObject({ pinned: 0, step: 245, next: true });
  expect(tableWindow(288, 290, 90, 1)).toMatchObject({ next: true, previous: true });
});

it('aligns pages with column starts without trapping a reader inside a wide cell', () => {
  const stops = [0, 54, 96, 170, 226, 302, 372, 420];
  expect(tablePage(stops, 0, 1, 199, 420)).toBe(170);
  expect(tablePage(stops, 170, -1, 199, 420)).toBe(0);
  expect(tablePage(stops, 226, 1, 199, 420)).toBe(420);
  expect(tablePage(stops, 420, -1, 199, 420)).toBe(226);
  expect(tablePage([0, 740], 0, 1, 199, 756)).toBe(199);
  expect(tablePage([0, 740], 520, -1, 199, 756)).toBe(321);
});

it('keeps a heading-led reply on the same reading column without inventing a long transcript', () => {
  const title = '## 周末出行';
  expect(readingClass(title)).toBe('reply structured');
  expect(readingClass(title + '\n\n带伞。\n\n## 回程')).toBe('reply structured');
  expect(readingClass('> ' + title)).toBe('reply');
  expect(readingClass(title + '\n' + '字'.repeat(560))).toBe('reply long');
});

// The reply that rendered as one run of pipes before GFM parsing.
const reply = [
  '已经准备好了。',
  '',
  '### 电脑端',
  '',
  '[打开 Clawket QA](/Users/example/Applications/Clawket%20QA.app)',
  '',
  '| Agent | 当前状态 |',
  '|---|:---:|',
  '| Codex | 已检测到 |',
  '| Hermes | 提示需要启动服务 |',
  '',
  '- [x] 已安装',
  '- [ ] ~~已打开~~',
].join('\n');

describe('Prose', () => {
  it('paints the first short reply without a timer, including after a replacement', () => {
    const text = '**收到';
    for (const current of [{ text: '', open: false }, { text: '旧答案', open: true }]) {
      const out = renderToStaticMarkup(createElement(PacedBubble, { text, live: true, seed: { current } }));
      expect(out).toContain('<strong>收到</strong>');
      expect(out).not.toContain('hidden');
      expect(out).not.toContain('旧答案');
    }
  });

  it('renders an incomplete live prefix without changing the saved seed or exposing a link target', () => {
    for (const [prefix, output] of [
      ['**9:00', '<strong>9:00</strong>'],
      ['请看 `order_id', '<code>order_id</code>'],
      ['看[说明](https://example.invalid/incomplete', '看说明'],
    ]) {
      const seed = { current: { open: true, text: prefix } };
      const out = renderToStaticMarkup(createElement(PacedBubble, { text: prefix, live: true, seed }));
      expect(out).toContain(output);
      expect(out).not.toContain('example.invalid');
      expect(seed.current.text).toBe(prefix);
    }
    expect(html('**9:00')).toContain('**9:00');
  });

  it('drains a settled answer from the live source prefix without replaying it from an empty bubble', () => {
    const seed = { current: { open: true, text: '时间是 **9:00' } };
    const text = '时间是 **9:00**，在花店见。';
    const out = renderToStaticMarkup(createElement(PacedBubble, { live: false, text, seed }));
    expect(out).toContain('时间是 <strong>9:00</strong>');
    expect(out).not.toContain('在花店见');
    expect(html(text)).toContain('在花店见');
  });

  it('renders GitHub-flavored tables, task lists and strikethrough', () => {
    const out = html(reply);
    expect(out).toContain('<div class="table"><table>');
    expect(out).not.toContain('tableBar');
    expect(out).toContain('<th>Agent</th>');
    expect(out).toContain('<td style="text-align:center">提示需要启动服务</td>');
    expect(out).not.toContain('| Agent |');
    expect(out).toContain('type="checkbox"');
    expect(out).toContain('<del>已打开</del>');
  });

  it('keeps links as text and never emits a navigable anchor', () => {
    const out = html(reply + '\n\nhttps://example.com/path');
    expect(out).toContain('<span>打开 Clawket QA</span>');
    expect(out).not.toContain('<a');
    expect(out).not.toContain('href=');
  });

  const plain = (text: string) =>
    html(text).replace(/<\/?(?:p|span)>/g, '').replace(/&quot;/g, '"').replace(/&#x27;/g, "'");

  it('renders emphasis beside Chinese punctuation like the phone', () => {
    expect(emphasisCases.length).toBeGreaterThanOrEqual(30);
    for (const [markdown, expected] of emphasisCases) expect(plain(markdown), markdown).toBe(expected);
  });

  it('ends a bare address where the phone does', () => {
    expect(addressCases.length).toBeGreaterThanOrEqual(15);
    for (const [markdown, addresses] of addressCases) {
      const found = [...html(markdown as string).matchAll(/<span>(.*?)<\/span>/g)].map(([, text]) => text!.replace(/&amp;/g, '&'));
      expect(found, markdown as string).toEqual(addresses);
    }
  });

  it('ends a bare address at Chinese punctuation and leaves labels and spaced addresses to GFM', () => {
    for (const [markdown, expected] of [
      ['看https://a.com/b。后面', '<p>看<span>https://a.com/b</span>。后面</p>'],
      ['看 https://a.com/b，**好。**后', '<p>看 <span>https://a.com/b</span>，<strong>好。</strong>后</p>'],
      ['见www.a.com/b；后面', '<p>见<span>www.a.com/b</span>；后面</p>'],
      ['https://a.com/_x_/y?q=中文 后面', '<p><span>https://a.com/_x_/y?q=中文</span> 后面</p>'],
      ['[https://a.com/b。说明](https://c.d/)，后', '<p><span>https://a.com/b。说明</span>，后</p>'],
    ]) expect(html(markdown), markdown).toBe(expected);
  });

  it('never shows an emphasis mark while a Chinese reply arrives', () => {
    const visible = (text: string) => plain(text).replace(/<[^>]+>/g, '').trimEnd();
    let checked = 0;
    for (const [text] of emphasisCases) {
      const full = visible(text);
      if (/[*_~]/.test(full)) continue;
      for (let end = 1; end < text.length; end++) {
        expect(full.startsWith(visible(streamMarkdown(text.slice(0, end), true, text[end]))), text.slice(0, end)).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it('marks search hits inside table cells and list items', () => {
    const out = html(reply, 'Hermes');
    expect(out).toContain('<mark>Hermes</mark>');
    expect(html('- 一项 Hermes', 'Hermes')).toContain('<li>一项 <mark>Hermes</mark></li>');
  });

  it('hides Codex app directives', () => {
    expect(html('::browser-complete{title="Verified"}\n\n完成')).toBe('<p>完成</p>');
  });
});

describe('withoutAppDirectives', () => {
  it('drops whole-line directives, including an unfinished streaming tail', () => {
    expect(withoutAppDirectives('::browser-complete{title="Verified desktop onboarding screen"}')).toBe('');
    expect(withoutAppDirectives('完成\n\n::git-commit{cwd="/repo"}\n')).toBe('完成');
    expect(withoutAppDirectives('完成\r\n::code-comment[note]{file="a.ts"}\r\n')).toBe('完成');
    expect(withoutAppDirectives('正在核对\n\n::browser-complete{title="Veri')).toBe('正在核对');
    expect(withoutAppDirectives('::')).toBe('');
  });

  it('keeps directive-like text in code fences, inline and mid-text', () => {
    const fenced = '```css\n::before{content:""}\n```';
    expect(withoutAppDirectives(fenced)).toBe(fenced);
    const tilde = '~~~~\n::a{}\n~~~\n::b{}\n~~~~';
    expect(withoutAppDirectives(tilde)).toBe(tilde);
    expect(withoutAppDirectives('use `::after{}` here')).toBe('use `::after{}` here');
    expect(withoutAppDirectives('std::vector{1}')).toBe('std::vector{1}');
    expect(withoutAppDirectives('::Note{x}\nmore')).toBe('::Note{x}\nmore');
  });
});

describe('withoutDirectiveRows', () => {
  const row = (id: string, role: HistoryMessage['role'], text: string): HistoryMessage => ({ id, role, text });

  it('removes directive-only progress notes and strips mixed replies', () => {
    const tools = row('t1', 'tool', '');
    const messages = [
      row('u', 'user', '::browser-complete{title="mine"}'),
      tools,
      row('c', 'assistant', '::browser-complete{title="Verified"}'),
      row('t2', 'tool', ''),
      row('a', 'assistant', '已经准备好了。\n\n::git-commit{cwd="/repo"}'),
    ];
    const out = withoutDirectiveRows(messages);
    expect(out.map((m) => m.id)).toEqual(['u', 't1', 't2', 'a']);
    expect(out[0].text).toBe('::browser-complete{title="mine"}');
    expect(out[1]).toBe(tools);
    expect(out[3].text).toBe('已经准备好了。');
  });

  it('returns the same array when nothing changes', () => {
    const messages = [row('a', 'assistant', 'std::vector{1}')];
    expect(withoutDirectiveRows(messages)).toBe(messages);
  });

  it('keeps control envelopes out of replies, previews and searches while preserving the user example', () => {
    const example = '<think>hidden `example` private</think><final>**answer**</final>';
    const out = withoutDirectiveRows([row('u', 'user', example), row('a', 'assistant', example)]);
    expect(out[0].text).toBe(example);
    expect(out[1].text).toBe('**answer**');
    expect(previewText(example)).toBe('answer');
    expect(previewText('<think>secret `example`')).toBe('');
  });

  it('keeps a directive-only row that carries an attachment', () => {
    const messages: HistoryMessage[] = [
      { ...row('a', 'assistant', '::browser-complete{}'), attachments: [{ type: 'image', mimeType: 'image/png', content: 'AA' }] },
    ];
    expect(withoutDirectiveRows(messages)[0].text).toBe('');
  });
});

it('previews the reply without directives', () => {
  expect(previewText('::browser-complete{title="x"}\n\n**已经**准备好了')).toBe('已经准备好了');
});
