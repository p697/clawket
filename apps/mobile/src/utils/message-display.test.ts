import { formatPreviewLine, formatSearchSnippet, sanitizeDisplayText } from './message-display';

describe('the shared inbox preview', () => {
  it('keeps the visible words across blocks, lists, code and links', () => {
    expect(
      formatPreviewLine('## 周六的安排\r\n**9:00** [花店](https://example.test)\n- [ ] `order_id`'),
    ).toBe('周六的安排 9:00 花店 order_id');
    expect(formatPreviewLine('示例\n```ts\nconst a_b = 2 * 3;\n```')).toBe('示例 const a_b = 2 * 3;');
    expect(formatPreviewLine('alpha_2 + beta_3')).toBe('alpha_2 + beta_3');
    expect(formatPreviewLine('- Apple - Banana 3. Pear')).toBe('Apple Banana Pear');
  });

  it('removes control-only rows, cron envelopes, silent replies and private wrappers', () => {
    expect(formatPreviewLine('::browser-complete{title="hidden"}\n## 已完成\n::incomplete{')).toBe('已完成');
    expect(formatPreviewLine('~~~\n::browser-complete{title="example"}\n~~~')).toBe(
      '::browser-complete{title="example"}',
    );
    expect(formatPreviewLine('[cron:00112233-4455-6677-8899-aa1122334455 daily] **检查完毕**')).toBe(
      '检查完毕',
    );
    expect(formatPreviewLine('<think>internal</think><final>可见</final>')).toBe('可见');
    expect(formatPreviewLine('[system:private]\nNO_REPLY')).toBeUndefined();
    expect(formatPreviewLine('antml:invoke name="read">\npayload')).toBeUndefined();
    expect(formatPreviewLine('[link](https://example.test/private)')).toBe('link');
    expect(formatPreviewLine('看[这份说明](https://example.test/truncated')).toBe('看这份说明');
  });

  it('treats a leading control block as one unit even around code examples', () => {
    for (const code of ['`token`', '`</think>`', '\n```xml\n</think>\n```\n', '\n~~~\nsample\n~~~\n']) {
      const part = '<think>private ' + code + ' more private text';
      expect(formatPreviewLine(part)).toBeUndefined();
      expect(formatPreviewLine(part + '</think><final>只有 `answer`</final>')).toBe('只有 answer');
      expect(sanitizeDisplayText(part + '</think><final>只有 `answer`</final>')).toBe('只有 `answer`');
    }
    expect(formatPreviewLine('[system:control]\n<thinking>private</thinking>完成')).toBe('完成');
    expect(formatPreviewLine('```xml\n<think>example</think>\n```')).toBe('<think>example</think>');
    expect(sanitizeDisplayText('请看 `<think>` 示例')).toBe('请看 `<think>` 示例');
    expect(formatPreviewLine('<think><think>first</think>private</think>visible')).toBe('visible');
    expect(formatSearchSnippet('…private</think><final>answer</final>')).toBeUndefined();
    expect(formatSearchSnippet('参考 `</think>` 示例')).toBe('参考 </think> 示例');
    expect(formatSearchSnippet('<think>private</think><final>answer</final>')).toBe('answer');
    expect(formatSearchSnippet('How do I write </think>?', true)).toBe('How do I write </think>?');
  });
});
