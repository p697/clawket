import { formatSearchSnippet } from './message-display';

// A user-perceived character: a base with its marks and variation or skin-tone modifiers,
// joined emoji sequences, or a flag. Hermes has no Intl.Segmenter, so every platform uses this.
const CLUSTER = /\p{Regional_Indicator}{2}|\P{M}(?:[\p{M}︎️]|\p{Emoji_Modifier})*(?:‍\P{M}(?:[\p{M}︎️]|\p{Emoji_Modifier})*)*|\p{M}+/gu;

export function splitGraphemes(text: string): string[] {
  return text.match(CLUSTER) ?? [];
}

export const MAX_CHAT_MATCHES = 500;
export const MAX_CHAT_QUERY_LENGTH = 256;

// Results start with the newest occurrence, so Up goes to an older one.
export function stepChatMatch(index: number, direction: 1 | -1, count: number) {
  return count > 0 ? (index + direction + count) % count : -1;
}

export function chatMatchPosition(index: number, count: number, more: boolean) {
  return (index + 1) + ' / ' + count + (more ? '+' : '');
}

// Keep offsets in the original UTF-16 string. Lowercasing a whole paragraph can
// change its length, invalidating a native reading position or a DOM Range.
export function literalMatches(query: string) {
  const term = query.trim();
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const first = (text: string) => term ? text.search(pattern) : -1;
  return {
    first,
    /** A compact result keeps a short lead intact and moves a distant hit into view. */
    preview(line: string | undefined): MatchExcerpt | undefined {
      if (!line) return;
      const index = first(line);
      if (index < 0) return;
      return matchExcerpt(line, index, term.length, index > 9 ? 6 : 12);
    },
    latest(text: string, limit: number): number[] {
      if (!term || limit < 1) return [];
      // A long code block can contain thousands of copies of a single symbol.
      const offsets: number[] = [];
      let count = 0;
      for (const match of text.matchAll(pattern)) offsets[count++ % limit] = match.index!;
      return count <= limit ? offsets : offsets.slice(count % limit).concat(offsets.slice(0, count % limit));
    },
  };
}

export type MatchExcerpt = Readonly<{ before: string; hit: string; after: string }>;

// Segment only a bounded context, even when a result is deep inside a large reply.
export function matchExcerpt(text: string, offset: number, length: number, lead = 12): MatchExcerpt {
  const end = offset + length;
  const before = splitGraphemes(text.slice(Math.max(0, offset - 96), offset)).slice(-lead).join('');
  const after = splitGraphemes(text.slice(end, end + 144)).slice(0, 42).join('');
  return {
    before: (offset > before.length ? '…' : '') + before.trimStart().replace(/\s+/g, ' '),
    hit: text.slice(offset, end),
    after: after.trimEnd().replace(/\s+/g, ' ') + (end + after.length < text.length ? '…' : ''),
  };
}

/**
 * The line of a message that was found. The cache can match a tool's summary even when the row also has body text.
 * Navigation uses the message id, so the result only needs the matching line.
 */
export function matchedLine(
  find: ReturnType<typeof literalMatches>,
  message: Readonly<{ role: string; text: string; toolName?: string; toolSummary?: string }>,
): { text: string; match?: MatchExcerpt } {
  let text = '';
  for (const [index, field] of [message.text, message.toolSummary, message.toolName].entries()) {
    const line = field && formatSearchSnippet(field, index === 0 && message.role === 'user');
    if (!line) continue;
    text ||= line;
    const match = find.preview(line);
    if (match) return { text: match.before + match.hit + match.after, match };
  }
  return { text };
}
