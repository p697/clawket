import { startsWithHeading, streamMarkdown } from './streamMarkdown';

it('keeps the first heading on the reading column as the response grows', () => {
  const text = '## 周六的安排\n\n九点到花店。\n\n## 出门前\n\n带伞。';
  for (let length = 4; length <= text.length; length++) expect(startsWithHeading(text.slice(0, length))).toBe(true);
  expect(startsWithHeading('\r\n  \n   ######\tA')).toBe(true);
  for (const value of ['#topic', '####### code', '> ## Quote', '    # example', '```md\n# test', 'intro\n# chapter'])
    expect(startsWithHeading(value)).toBe(false);
});

it('completes emphasis and inline code only on the live display', () => {
  expect(streamMarkdown('**9:00', true)).toBe('**9:00**');
  expect(streamMarkdown('请先看 `order_id', true)).toBe('请先看 `order_id`');
  expect(streamMarkdown('**9:00', false)).toBe('**9:00');
  expect(streamMarkdown('请先看 `order_id', false)).toBe('请先看 `order_id');
});

it('holds bare openers between words, including across a network pause', () => {
  for (const marker of ['*', '**', '***', '_', '__', '~~', '`', '``', '[', '![']) {
    const base = '**9:00** 出发。\n\n';
    expect(streamMarkdown(base + marker, true)).toBe(base);
    expect(streamMarkdown(base + marker, false)).toBe(base + marker);
  }
  expect(streamMarkdown('集合口令是 `', true, 'B').trim()).toBe('集合口令是');
  expect(streamMarkdown('**', true, '1')).toBe('');
  expect(streamMarkdown('看[预约单]', true, '(')).toBe('看预约单');
  expect(streamMarkdown('样例 [文字]', true, '。')).toBe('样例 [文字]');
  expect(streamMarkdown('价格 `cost *', true)).toBe('价格 `cost *`');
  expect(streamMarkdown('5 *', true, ' ')).toBe('5 *');
  expect(streamMarkdown('\\**', true)).toBe('\\**');
});

it('closes emphasis against Chinese text without a space beside it', () => {
  for (const [shown, next, display] of [
    ['用**', '“', '用'],
    ['用**“引', '号', '用**“引**'],
    ['**已经装好。*', '*', '**已经装好。**'],
    ['**已经装好。**商', '店', '**已经装好。**商'],
    ['先说*重点', '。', '先说*重点*'],
    ['先说*重点。*后', '面', '先说*重点。*后'],
    ['***全都。**', '*', '***全都。***'],
    ['在**粗体*里面', '。', '在**粗体*里面***'],
    ['这行~', '~', '这行'],
    ['这行~~删掉', '。', '这行~~删掉~~'],
    ['看[**', '文', '看'],
    ['请看**`code', '`', '请看**`code`**'],
    ['- **第一项\n- 第二', '项', '- **第一项\n- 第二'],
    ['| **好', '。', '| **好**'],
    ['结果 **2 *', ' ', '结果 **2**'],
    ['共5*3', '=', '共5*3'],
    ['中文__init', '_', '中文__init'],
    ['看 https://a.com/_x', '/', '看 https://a.com/_x'],
  ]) expect(streamMarkdown(shown, true, next)).toBe(display);
  expect(streamMarkdown('用**', true)).toBe('用');
  expect(streamMarkdown('用**', false)).toBe('用**');
});

it('keeps link text, comparisons and code examples stable while more words arrive', () => {
  expect(streamMarkdown('看[说明](https://example.invalid/unfinished', true)).toBe('看说明');
  for (const text of [
    'Scores:\n- > 25 wins\n- 20~25 ties',
    '~~~ts\nconst message = "**example";\n~~~',
    '订单号 `order_id` 和 **送货日期**。',
  ]) {
    expect(streamMarkdown(text, true)).toBe(text);
    expect(streamMarkdown(text, false)).toBe(text);
  }
});

it('preserves examples in unfinished or longer fences and only repairs the trailing paragraph', () => {
  const code = '~~~~ts\nconst a = "**raw";\n~~~\n![alt](unfinished';
  expect(streamMarkdown(code, true)).toBe(code);
  const base = code + '\n~~~~\n\n';
  expect(streamMarkdown(base + '**done', true)).toBe(base + '**done**');
  expect(streamMarkdown('```\n<x>\n**demo', true)).toBe('```\n<x>\n**demo');
  expect(streamMarkdown('Keep **this\n\nSee **that', true)).toBe('Keep **this\n\nSee **that**');
});
