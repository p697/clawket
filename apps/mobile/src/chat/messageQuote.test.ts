import {
  draftQuote, matchesRecipient, quoteAttribution, quoteBlock, quotedMessage, quoteProject,
  quoteProjectLabel, quoteSearchTerms, quoteSource, quoteWithProject,
} from './messageQuote';

it('looks for quoted words without trusting a source or searching for the follow-up question', () => {
  const from = (reference: string, source = '') => quoteSearchTerms({ reference, source });
  expect(from('\\[Friday?] (a+b)')).toEqual(['\\[Friday?] (a+b)']);
  expect(from('   周六**九点**\r\n带好凭证。')).toEqual(['周六**九点**', '周六九点']);
  expect(from('next', 'From Studio')).toEqual([]);
  expect(from('\n  ')).toEqual([]);
  expect(from('门'.repeat(255) + '👩🏽‍🎨')).toEqual(['门'.repeat(255)]);
  expect(from('a'.repeat(254) + '👩🏽‍🎨')).toEqual(['a'.repeat(254)]);
  expect(from('a'.repeat(254) + '🌼text')).toEqual(['a'.repeat(254) + '🌼']);
});

it('uses the chat catalog for the source and leaves the project out until explicitly chosen', () => {
  const t = jest.fn((key: string) => key);
  quoteAttribution(t, 'Demo');
  expect(t).toHaveBeenCalledWith('From {{chat}}', { ns: 'chat', chat: 'Demo' });
  quoteProjectLabel(t, '市集');
  expect(t).toHaveBeenCalledWith('Include project name “{{project}}”', { ns: 'chat', project: '市集' });
  expect(quoteWithProject('引用自 Demo', false, '市集')).toBe('引用自 Demo');
  expect(quoteWithProject('引用自 Demo', true)).toBe('引用自 Demo');
  expect(quoteWithProject('引用自 Demo', true, '市集')).toBe('引用自 Demo · 市集');
});

it('never adds a fallback session route to forwarded text', () => {
  const key = 'agent:main:direct:private-channel';
  expect(quoteSource(' ' + key, key, 'Kite')).toBe('Kite');
  expect(quoteSource(' ', key, 'Kite')).toBe('Kite');
  expect(quoteSource('  两天\n  一夜 ', key, 'Kite')).toBe('两天 一夜');
  expect(quoteSource('/private/demo', key, 'Pi')).toBe('Pi');
  expect(quoteSource('C:\\private\\demo', key, 'Pi', { text: 'Pi', ordinal: 2 })).toBe('Pi #2');
  expect(quoteSource('计划', key, 'Pi', { text: 'Pi', ordinal: 2 })).toBe('Pi #2 · 计划');
});

it('only offers a display name when explicitly including a project', () => {
  expect(quoteProject({ name: ' 周末\n 市集 ', id: 'one' })).toBe('周末 市集');
  expect(quoteProject({ name: 'private-id', id: 'private-id' })).toBeUndefined();
  expect(quoteProject({ name: '/private/deck' })).toBeUndefined();
  expect(quoteProject({ name: 'C:\\work\\notes' })).toBeUndefined();
  expect(quoteProject()).toBeUndefined();
});

it('matches words across the visible destination title, project, Agent and machine', () => {
  expect(matchesRecipient('  Studio  旅行 Pi', '旅行计划', 'Pi · Studio · 电脑')).toBe(true);
  expect(matchesRecipient('旅行 朋友', '旅行计划', 'Pi · Studio · 电脑')).toBe(false);
});

it('quotes only the chosen text, including blank lines and code indentation', () => {
  const text = '九点在花店等我。\r\n\r\n    total = 3 * 5\n';
  expect(quoteBlock({ text })).toBe('> 九点在花店等我。\n> \n>     total = 3 * 5\n\n');
  expect(quoteBlock({ text: '' })).toBe('');
  expect(quoteBlock({ text: ' \r\n', attribution: 'title' })).toBe('');
});

it('keeps the source on one line and puts each selected line inside the quote', () => {
  expect(quoteBlock({ text: 'first\rline 2', attribution: '引用自 周末\n\t市集' }) + '改到十点？').toBe(
    '引用自 周末 市集\n> first\n> line 2\n\n改到十点？',
  );
});

it('separates the comment without rewriting a single line of the original message', () => {
  const reference = '九点出门\n\n    车次 12\n> earlier';
  const note = '十点行吗？\n\n还有第二个问题。';
  for (const source of ['', '来自「猫」', '引用自 计划', '「計画」より', 'From Schedule']) {
    const sent = quoteBlock({ text: reference, attribution: source }) + note;
    expect(quotedMessage(sent)).toEqual({ source, reference, note });
    expect(quotedMessage(sent.replace(/\n/g, '\r\n'))).toEqual({ source, reference, note });
    expect(quotedMessage(sent.replace('\n> \n', '\n>\n'))).toEqual({ source, reference, note });
  }
});

it('can recover an exact draft block with no note, without interpreting it as a sent quote', () => {
  const text = '明天下雨。\n\n    记得带伞。';
  const block = quoteBlock({ text, attribution: '引用自 旅行' });
  expect(quotedMessage(block)).toBeUndefined();
  expect(draftQuote(block)).toEqual({ text: '引用自 旅行 · ' + text, block });
  expect(draftQuote(block + '多晚？')).toEqual(draftQuote(block));
  expect(draftQuote(block.replace('> \n', '>\n'))).toBeUndefined();
  expect(draftQuote('> 不是引用')).toBeUndefined();
});

it('keeps comparisons, commands, embedded examples and quote-only prompts literal', () => {
  for (const text of [
    'one > two', '>100\n\nthreshold', '> terminal command', '> only\n> text\n\n', '> \n\nnext',
    'before\n\n> quote\n\ncomment', '> quote\ncontinuation\n\nnext',
    '~~~\n> example\n~~~\n\nnote', '~~~txt\n> example\n\nnote\n~~~', 'intro\ncontinued\n> quote\n\nnote',
  ]) expect(quotedMessage(text)).toBeUndefined();
});
