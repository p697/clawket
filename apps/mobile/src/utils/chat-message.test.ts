import { stableMessageId } from '@clawket/inbox';
import {
  cronSessionName,
  extractAssistantDisplayText,
  extractAssistantTextForSilentCheck,
  extractText,
  extractImageUris,
  extractImageRawData,
  extractFileAttachments,
  hasImageBlocks,
  extractIdempotencyKey,
  isAssistantSilentReplyMessage,
  parseMessageTimestamp,
  sessionLabel,
  relativeTime,
} from './chat-message';

describe('stableMessageId', () => {
  it('generates a stable id from role, timestamp, and text hash', () => {
    const id = stableMessageId('user', 1000, 'hello world');
    expect(id).toMatch(/^h_user_1000_[0-9a-f]+$/);
  });

  it('produces the same id for the same input', () => {
    const a = stableMessageId('user', 1000, 'hello world');
    const b = stableMessageId('user', 1000, 'hello world');
    expect(a).toBe(b);
  });

  it('produces different ids for different text', () => {
    const a = stableMessageId('user', 1000, 'hello world');
    const b = stableMessageId('user', 1000, 'hello world!');
    expect(a).not.toBe(b);
  });

  it('distinguishes long texts that share the same prefix', () => {
    const prefix = 'a'.repeat(100);
    const a = stableMessageId('assistant', 0, prefix + ' suffix A');
    const b = stableMessageId('assistant', 0, prefix + ' suffix B');
    expect(a).not.toBe(b);
  });

  it('produces different ids for different roles or timestamps', () => {
    const a = stableMessageId('user', 1000, 'text');
    const b = stableMessageId('assistant', 1000, 'text');
    const c = stableMessageId('user', 2000, 'text');
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('extractText', () => {
  it('returns string content directly', () => {
    expect(extractText('hello')).toBe('hello');
  });

  it('returns empty string for non-string/non-array', () => {
    expect(extractText(null)).toBe('');
    expect(extractText(undefined)).toBe('');
    expect(extractText(42)).toBe('');
  });

  it('extracts text from content blocks', () => {
    const blocks = [
      { type: 'text', text: 'hello ' },
      { type: 'text', text: 'world' },
    ];
    expect(extractText(blocks)).toBe('hello world');
  });

  it('includes thinking blocks', () => {
    const blocks = [
      { type: 'thinking', text: 'hmm ' },
      { type: 'text', text: 'answer' },
    ];
    expect(extractText(blocks)).toBe('hmm answer');
  });

  it('ignores non-text/thinking blocks', () => {
    const blocks = [
      { type: 'image', data: 'base64data' },
      { type: 'text', text: 'only this' },
    ];
    expect(extractText(blocks)).toBe('only this');
  });

  it('handles missing text property', () => {
    const blocks = [{ type: 'text' }];
    expect(extractText(blocks)).toBe('');
  });
});

describe('extractAssistantDisplayText', () => {
  it('ignores thinking blocks so restored assistant text matches live display', () => {
    const blocks = [
      { type: 'thinking', text: '\n\n' },
      { type: 'text', text: 'received' },
    ];
    expect(extractAssistantDisplayText(blocks)).toBe('received');
  });

  it('returns string content directly', () => {
    expect(extractAssistantDisplayText('hello')).toBe('hello');
  });

  it('leaves a Codex progress note that is only an app directive empty', () => {
    expect(extractAssistantDisplayText('::browser-complete{title="Verified desktop onboarding screen"}')).toBe('');
    expect(extractAssistantDisplayText([{ type: 'text', text: '完成\n\n::git-commit{cwd="/repo"}' }])).toBe('完成');
  });
});

describe('silent reply helpers', () => {
  it('uses assistant text field before content for silent checks', () => {
    expect(extractAssistantTextForSilentCheck({
      role: 'assistant',
      text: 'real reply',
      content: 'NO_REPLY',
    })).toBe('real reply');
  });

  it('filters assistant-only silent reply messages and keeps user messages', () => {
    expect(isAssistantSilentReplyMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'NO_REPLY' }],
    })).toBe(true);
    expect(isAssistantSilentReplyMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'NO_' }],
    })).toBe(true);
    expect(isAssistantSilentReplyMessage({
      role: 'assistant',
      text: 'real reply',
      content: 'NO_REPLY',
    })).toBe(false);
    expect(isAssistantSilentReplyMessage({
      role: 'user',
      content: [{ type: 'text', text: 'NO_REPLY' }],
    })).toBe(false);
  });
});

describe('extractImageUris', () => {
  it('returns undefined for non-array input', () => {
    expect(extractImageUris('string')).toBeUndefined();
    expect(extractImageUris(null)).toBeUndefined();
  });

  it('returns undefined when no image blocks', () => {
    expect(extractImageUris([{ type: 'text', text: 'hi' }])).toBeUndefined();
  });

  it('extracts data URI from image block with data field', () => {
    const blocks = [{ type: 'image', data: 'abc123', mimeType: 'image/png' }];
    const result = extractImageUris(blocks);
    expect(result).toEqual(['data:image/png;base64,abc123']);
  });

  it('extracts data URI from image block with source.data', () => {
    const blocks = [{ type: 'image', source: { data: 'xyz', media_type: 'image/webp' } }];
    const result = extractImageUris(blocks);
    expect(result).toEqual(['data:image/webp;base64,xyz']);
  });

  it('defaults mime type to image/jpeg', () => {
    const blocks = [{ type: 'image', data: 'abc' }];
    const result = extractImageUris(blocks);
    expect(result).toEqual(['data:image/jpeg;base64,abc']);
  });
});

describe('extractImageRawData', () => {
  it('returns undefined for non-array input', () => {
    expect(extractImageRawData('string')).toBeUndefined();
  });

  it('returns undefined when no image blocks', () => {
    expect(extractImageRawData([{ type: 'text' }])).toBeUndefined();
  });

  it('extracts raw data from image blocks', () => {
    const blocks = [{ type: 'image', data: 'abc', mimeType: 'image/png' }];
    const result = extractImageRawData(blocks);
    expect(result).toEqual([{ base64: 'abc', mimeType: 'image/png' }]);
  });
});

describe('extractFileAttachments', () => {
  it('extracts normalized display metadata without retaining file payload bytes', () => {
    expect(extractFileAttachments([
      { type: 'text', text: 'Review this' },
      {
        type: 'FILE',
        data: 'pdf-base64',
        mime_type: ' Application/PDF ',
        name: ' spec.pdf ',
        uri: ' file:///spec.pdf ',
      },
    ])).toEqual([{
      mimeType: 'application/pdf',
      fileName: 'spec.pdf',
      uri: 'file:///spec.pdf',
    }]);
  });

  it('returns undefined when there are no file blocks', () => {
    expect(extractFileAttachments('not-blocks')).toBeUndefined();
    expect(extractFileAttachments([{ type: 'image', data: 'pixels' }])).toBeUndefined();
  });
});

describe('hasImageBlocks', () => {
  it('returns false for non-array', () => {
    expect(hasImageBlocks('string')).toBe(false);
  });

  it('returns false when no image blocks', () => {
    expect(hasImageBlocks([{ type: 'text' }])).toBe(false);
  });

  it('returns true when image blocks exist', () => {
    expect(hasImageBlocks([{ type: 'image' }])).toBe(true);
  });
});

describe('extractIdempotencyKey', () => {
  it('returns undefined for non-object', () => {
    expect(extractIdempotencyKey(null)).toBeUndefined();
    expect(extractIdempotencyKey('string')).toBeUndefined();
  });

  it('returns the key when present', () => {
    expect(extractIdempotencyKey({ idempotencyKey: 'abc-123' })).toBe('abc-123');
  });

  it('returns undefined when key is not a string', () => {
    expect(extractIdempotencyKey({ idempotencyKey: 42 })).toBeUndefined();
  });
});

describe('parseMessageTimestamp', () => {
  it('returns 0 for non-object', () => {
    expect(parseMessageTimestamp(null)).toBe(0);
    expect(parseMessageTimestamp('string')).toBe(0);
  });

  it('returns numeric timestamp directly', () => {
    expect(parseMessageTimestamp({ timestamp: 1000 })).toBe(1000);
  });

  it('parses string timestamp', () => {
    const ts = '2024-01-15T10:00:00Z';
    const expected = Date.parse(ts);
    expect(parseMessageTimestamp({ timestamp: ts })).toBe(expected);
  });

  it('returns 0 for invalid string timestamp', () => {
    expect(parseMessageTimestamp({ timestamp: 'not-a-date' })).toBe(0);
  });

  it('returns 0 when no timestamp', () => {
    expect(parseMessageTimestamp({})).toBe(0);
  });

  it('returns 0 for non-finite number', () => {
    expect(parseMessageTimestamp({ timestamp: NaN })).toBe(0);
    expect(parseMessageTimestamp({ timestamp: Infinity })).toBe(0);
  });
});

describe('cronSessionName', () => {
  it('drops the Gateway kind prefix of every OpenClaw generation', () => {
    expect(cronSessionName('Automation: 日报守卫 07:30')).toBe('日报守卫 07:30');
    expect(cronSessionName('automation:Nightly')).toBe('Nightly');
    expect(cronSessionName('Cron: daily-task')).toBe('daily-task');
    expect(cronSessionName('[Cron] daily-task')).toBe('daily-task');
    expect(cronSessionName('  Automation：Morning digest  ')).toBe('Morning digest');
  });

  it('keeps a renamed title and reports nothing for an empty one', () => {
    expect(cronSessionName('Morning digest')).toBe('Morning digest');
    expect(cronSessionName('Automation plan: phase 2')).toBe('Automation plan: phase 2');
    expect(cronSessionName('Automation:')).toBe('');
    expect(cronSessionName(undefined)).toBe('');
    expect(cronSessionName(null)).toBe('');
  });
});

describe('sessionLabel', () => {
  it('returns the localized main session label when agent name is unavailable', () => {
    expect(sessionLabel({ key: 'agent:abc:main' } as any)).toBe('Main session');
  });

  it('prefixes the main session with the current agent name when available', () => {
    expect(sessionLabel({ key: 'agent:abc:main' } as any, { currentAgentName: 'Lucy' })).toBe('Lucy (Main session)');
  });

  it('rewrites the synthetic legacy main session label with the current agent name', () => {
    expect(sessionLabel(
      { key: 'agent:abc:main', label: 'Main Session' } as any,
      { currentAgentName: 'Lucy' },
    )).toBe('Lucy (Main session)');
  });

  it('rewrites the synthetic current main session label with the current agent name', () => {
    expect(sessionLabel(
      { key: 'agent:abc:main', label: 'Main session' } as any,
      { currentAgentName: 'Lucy' },
    )).toBe('Lucy (Main session)');
  });

  it('prefers an explicit renamed main session title', () => {
    expect(sessionLabel({ key: 'agent:abc:main', label: 'Daily planning' } as any)).toBe('Daily planning');
  });

  it('formats channel sessions', () => {
    const result = sessionLabel({
      key: 'agent:abc:telegram:group:mygroup',
      channel: 'telegram',
      kind: 'group',
      label: 'telegram/mygroup',
    } as any);
    expect(result).toBe('Telegram Group · mygroup');
  });

  it('prefers an explicit renamed channel session title', () => {
    const result = sessionLabel({ key: 'agent:abc:telegram', channel: 'telegram', label: 'Ops War Room' } as any);
    expect(result).toBe('Ops War Room');
  });

  it('formats direct sessions with a readable base label', () => {
    const result = sessionLabel({
      key: 'agent:abc:telegram:user-1',
      channel: 'telegram',
      kind: 'direct',
      derivedTitle: 'telegram:ou_1234567890',
    } as any);
    expect(result).toBe('Telegram DM');
  });

  it('formats group sessions with a readable base label when no detail is available', () => {
    const result = sessionLabel({
      key: 'agent:abc:discord:channel:123',
      channel: 'discord',
      kind: 'group',
    } as any);
    expect(result).toBe('Discord Channel');
  });

  it('uses derived titles as short detail when they remain readable', () => {
    const result = sessionLabel({
      key: 'agent:abc:telegram:group:ops-room',
      channel: 'telegram',
      kind: 'group',
      derivedTitle: 'telegram:g-ops-room',
    } as any);
    expect(result).toBe('Telegram Group · ops room');
  });

  it('formats subagent sessions', () => {
    const result = sessionLabel({ key: 'agent:abc:subagent:def12345678' } as any);
    expect(result).toBe('Subagent: def12345');
  });

  it('formats subagent sessions with label', () => {
    const result = sessionLabel({ key: 'agent:abc:subagent:def', label: 'research task' } as any);
    expect(result).toBe('research task');
  });

  it('formats cron sessions', () => {
    const result = sessionLabel({ key: 'agent:abc:cron:daily', label: '[Cron] daily-task' } as any);
    expect(result).toBe('Cron: daily-task');
  });

  it('prefers an explicit renamed cron session title', () => {
    const result = sessionLabel({ key: 'agent:abc:cron:daily', label: 'Morning digest' } as any);
    expect(result).toBe('Morning digest');
  });

  it('falls back to label, derivedTitle, title, displayName', () => {
    expect(sessionLabel({ key: 'other', label: 'My Label' } as any)).toBe('My Label');
    expect(sessionLabel({ key: 'other', derivedTitle: 'Derived' } as any)).toBe('Derived');
    expect(sessionLabel({ key: 'other', title: 'Title' } as any)).toBe('Title');
    expect(sessionLabel({ key: 'other', displayName: 'Display' } as any)).toBe('Display');
  });

  it('falls back to key parts', () => {
    expect(sessionLabel({ key: 'prefix:suffix' } as any)).toBe('suffix');
    expect(sessionLabel({ key: 'single' } as any)).toBe('single');
  });
});

describe('relativeTime', () => {
  it('returns empty string for null/undefined/0', () => {
    expect(relativeTime(null)).toBe('');
    expect(relativeTime(undefined)).toBe('');
    expect(relativeTime(0)).toBe('');
  });

  it('returns "now" for future timestamps', () => {
    expect(relativeTime(Date.now() + 60_000)).toBe('now');
  });

  it('returns "now" for very recent', () => {
    expect(relativeTime(Date.now() - 10_000)).toBe('now');
  });

  it('returns minutes', () => {
    expect(relativeTime(Date.now() - 5 * 60_000)).toBe('5m');
  });

  it('returns hours', () => {
    expect(relativeTime(Date.now() - 3 * 3_600_000)).toBe('3h');
  });

  it('returns "Yesterday" for 1 day ago', () => {
    expect(relativeTime(Date.now() - 86_400_000)).toBe('Yesterday');
  });

  it('returns days', () => {
    expect(relativeTime(Date.now() - 3 * 86_400_000)).toBe('3d');
  });

  it('returns weeks', () => {
    expect(relativeTime(Date.now() - 14 * 86_400_000)).toBe('2w');
  });

  it('returns months', () => {
    expect(relativeTime(Date.now() - 60 * 86_400_000)).toBe('2mo');
  });

  it('delegates compact labels to the provided translator', () => {
    const translate = jest.fn((key: string, count?: number) => (
      count === undefined ? `translated:${key}` : `translated:${key}:${count}`
    ));

    expect(relativeTime(Date.now() - 3 * 3_600_000, translate)).toBe(
      'translated:{{count}}h ago:3',
    );
    expect(translate).toHaveBeenCalledWith('{{count}}h ago', 3);
  });
});
