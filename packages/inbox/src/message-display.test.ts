import { describe, expect, it } from 'vitest';
import {
  formatMessageText,
  formatPreviewLine,
  formatSearchSnippet,
  isAssistantDeliveryMirrorMessage,
  isSilentReplyPrefixText,
  isSilentReplyText,
  sanitizeDisplayText,
  sanitizeSilentPreviewText,
  stripGatewayPrefixes,
} from './message-display';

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

describe('app directives', () => {
  it('is applied to displayed assistant text and previews', () => {
    expect(sanitizeDisplayText('已经准备好了。\n\n::browser-complete{title="x"}')).toBe('已经准备好了。');
    expect(sanitizeSilentPreviewText('::browser-complete{title="x"}')).toBeUndefined();
  });
});

describe('silent replies', () => {
  it('matches exact NO_REPLY with surrounding whitespace', () => {
    expect(isSilentReplyText('NO_REPLY')).toBe(true);
    expect(isSilentReplyText('  NO_REPLY  ')).toBe(true);
    expect(isSilentReplyText('NO_REPLY later')).toBe(false);
  });

  it('matches streamed NO_REPLY lead fragments without suppressing normal text', () => {
    expect(isSilentReplyPrefixText('NO')).toBe(true);
    expect(isSilentReplyPrefixText('NO_')).toBe(true);
    expect(isSilentReplyPrefixText('NO_RE')).toBe(true);
    expect(isSilentReplyPrefixText('NO_REPLY')).toBe(true);
    expect(isSilentReplyPrefixText('NO ')).toBe(true);
    expect(isSilentReplyPrefixText('NO\n')).toBe(true);
    expect(isSilentReplyPrefixText('No')).toBe(false);
    expect(isSilentReplyPrefixText('NO_REPLY more')).toBe(false);
  });

  it('sanitizes silent preview text for exact and prefix-only values', () => {
    expect(sanitizeSilentPreviewText('NO')).toBeUndefined();
    expect(sanitizeSilentPreviewText('NO_')).toBeUndefined();
    expect(sanitizeSilentPreviewText('NO_REPLY')).toBeUndefined();
    expect(sanitizeSilentPreviewText('  hello  ')).toBe('hello');
  });

  it('strips assistant final tags from previews before trimming', () => {
    expect(sanitizeSilentPreviewText('<final>\nhello\n</final>')).toBe('hello');
  });

  it('detects assistant delivery-mirror transcript messages without matching normal replies', () => {
    expect(isAssistantDeliveryMirrorMessage({
      role: 'assistant',
      provider: 'openclaw',
      model: 'delivery-mirror',
      content: [{ type: 'text', text: 'mirrored reply' }],
    })).toBe(true);
    expect(isAssistantDeliveryMirrorMessage({
      role: 'assistant',
      provider: 'openai',
      model: 'gpt-5',
      content: [{ type: 'text', text: 'real reply' }],
    })).toBe(false);
    expect(isAssistantDeliveryMirrorMessage({
      role: 'user',
      provider: 'openclaw',
      model: 'delivery-mirror',
    })).toBe(false);
  });
});

describe('sanitizeDisplayText', () => {
  it('strips leaked reasoning blocks and keeps the final body', () => {
    const input = '<think>\nUpdate completed successfully.\n</think> <final> 搞定啦！';
    expect(sanitizeDisplayText(input)).toBe('搞定啦！');
  });

  it('strips reasoning-tag variants used by Gemini-style output', () => {
    const input = '<reasoning>hidden</reasoning>\n<syncing>also hidden</syncing>\n<final>\nvisible\n</final>';
    expect(sanitizeDisplayText(input)).toBe('visible');
  });

  it('strips final envelope tags around assistant output', () => {
    expect(sanitizeDisplayText('<final>\nhello world\n</final>')).toBe('hello world');
  });

  it('keeps inline final tags so markdown/code content is not rewritten', () => {
    expect(sanitizeDisplayText('before <final>middle</final> after')).toBe('before <final>middle</final> after');
  });

  it('keeps code fences containing final tags intact', () => {
    expect(sanitizeDisplayText('```xml\n<final>\nhello\n</final>\n```')).toBe('```xml\n<final>\nhello\n</final>\n```');
  });

  it('strips an opening final tag during streaming before the closing tag arrives', () => {
    expect(sanitizeDisplayText('<final>\npartial reply')).toBe('partial reply');
  });

  it('suppresses a leaked reasoning block during streaming before the closing tag arrives', () => {
    expect(sanitizeDisplayText('<think>\npartial hidden')).toBe('');
  });

  it('strips bracketed system message blocks from display text', () => {
    const input = '好嘞\n\n[System: The content may include mention tags.]\n[System: If user_id is "abc", that mention refers to you.]';
    expect(sanitizeDisplayText(input)).toBe('好嘞');
  });

  it('keeps reasoning tags inside fenced code blocks intact', () => {
    const input = '```xml\n<think>demo</think>\n<final>answer</final>\n```';
    expect(sanitizeDisplayText(input)).toBe(input);
  });

  it('keeps literal reasoning tags in normal prose', () => {
    const input = 'Use <think>demo</think> tags in docs.';
    expect(sanitizeDisplayText(input)).toBe(input);
  });

  it('keeps literal final tags in normal prose', () => {
    const input = 'Literal <final> marker should stay visible.';
    expect(sanitizeDisplayText(input)).toBe(input);
  });

  it('does not unwrap a final tag when it is not the outer envelope', () => {
    const input = '<final>hello</final> and more';
    expect(sanitizeDisplayText(input)).toBe(input);
  });
});

describe('formatMessageText', () => {
  it('applies multiple formatting transforms through one shared pipeline', () => {
    const input = 'System: [2026-03-01 23:51:03 GMT+8] Model switched.\n\n<final>\nhello\n[System: hidden]\n</final>';
    expect(formatMessageText(input, {
      stripGatewayPrefixes: true,
      stripWrappedFinalTag: true,
      stripBracketedSystemMessageBlocks: true,
      trim: true,
    })).toBe('hello');
  });
});

describe('stripGatewayPrefixes', () => {
  it('returns plain text unchanged', () => {
    expect(stripGatewayPrefixes('hello world')).toBe('hello world');
  });

  it('strips a single system event line and timestamp envelope', () => {
    const input = 'System: [2026-03-01 23:51:03 GMT+8] Model switched to 0011/claude-opus-4-6.\n\n[Sun 2026-03-01 23:52 GMT+8] hello';
    expect(stripGatewayPrefixes(input)).toBe('hello');
  });

  it('strips multiple system event lines', () => {
    const input = 'System: [2026-03-01 23:50:00 GMT+8] Node connected.\nSystem: [2026-03-01 23:51:03 GMT+8] Model switched.\n\n[Sun 2026-03-01 23:52 GMT+8] hello';
    expect(stripGatewayPrefixes(input)).toBe('hello');
  });

  it('strips timestamp envelope without system events', () => {
    const input = '[Sun 2026-03-01 23:52 GMT+8] hello';
    expect(stripGatewayPrefixes(input)).toBe('hello');
  });

  it('strips system events without timestamp envelope', () => {
    const input = 'System: [2026-03-01 23:51:03 GMT+8] Model switched.\n\nhello';
    expect(stripGatewayPrefixes(input)).toBe('hello');
  });

  it('handles system event as entire text', () => {
    expect(stripGatewayPrefixes('System: [2026-03-01 23:51:03 GMT+8] Model switched.')).toBe('');
  });

  it('does not strip non-system lines', () => {
    expect(stripGatewayPrefixes('SystemError: something failed')).toBe('SystemError: something failed');
  });

  it('preserves text starting with bracket but not a timestamp', () => {
    expect(stripGatewayPrefixes('[not a timestamp] hello')).toBe('[not a timestamp] hello');
  });

  it('handles empty string', () => {
    expect(stripGatewayPrefixes('')).toBe('');
  });
});

it('isolates malformed tool prose while preserving code examples and subsequent answer text', () => {
  const raw = 'antml:invoke name="Bash"\n<parameter name="command">echo test</parameter>\n</invoke>\n<function_results>unverified</function_results>';
  expect(sanitizeDisplayText(raw)).toBe('');
  expect(sanitizeDisplayText(raw + '\n\nActual answer')).toBe('Actual answer');
  expect(sanitizeDisplayText('```xml\n' + raw + '\n```')).toContain(raw);
  expect(sanitizeDisplayText('The invoke_name=bash parameter is a string')).toBe('The invoke_name=bash parameter is a string');
});

describe('formatPreviewLine', () => {
  it('drops the scheduled-run envelope so a preview never opens with a job id', () => {
    const id = '5421ea38-59f7-4fa5-a907-6fe37c57bd1a';
    expect(formatPreviewLine(`[cron:${id} release-duty-time-followup] Run today's follow-up.`)).toBe("Run today's follow-up.");
    expect(formatPreviewLine(`[cron:${id}] Run it.`)).toBe('Run it.');
    // The Gateway may cut the preview inside the envelope: nothing readable is left.
    expect(formatPreviewLine(`[cron:${id} a very long job na`)).toBeUndefined();
    expect(formatPreviewLine(`[cron:${id} job]`)).toBeUndefined();
    // Ordinary bracketed text and a later mention stay verbatim.
    expect(formatPreviewLine('[cron] is the tag we use')).toBe('[cron] is the tag we use');
    expect(formatPreviewLine(`See [cron:${id} job] above`)).toBe(`See [cron:${id} job] above`);
  });

  it('drops Markdown markers from raw message text and keeps one plain line', () => {
    expect(formatPreviewLine('- Apple\n- Banana\n- Mango\n\n1. Red\n2. Blue\n3. Green'))
      .toBe('Apple Banana Mango Red Blue Green');
    expect(formatPreviewLine('## Plan\n> quoted **bold** `code` ~~old~~ [docs](https://example.com) ![chart](a.png)'))
      .toBe('Plan quoted bold code old docs chart');
    expect(formatPreviewLine('- [x] shipped\n* [ ] pending')).toBe('shipped pending');
    // Hermes flattens the reply before sending its preview.
    expect(formatPreviewLine('- Apple - Banana - Mango 1. Red 2. Blue 3. Green')).toBe('Apple Banana Mango Red Blue Green');
  });

  it('keeps identifiers, inline dashes and numbers that are not list markers', () => {
    expect(formatPreviewLine('HERMES_QA_0927 is ready - version 2.1 at 10:30')).toBe('HERMES_QA_0927 is ready - version 2.1 at 10:30');
    expect(formatPreviewLine('   ')).toBeUndefined();
    expect(formatPreviewLine(undefined)).toBeUndefined();
  });
});
