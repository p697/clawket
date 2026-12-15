import { splitGraphemes } from '../utils/text-width';

export const MAX_CHAT_MATCHES = 500;
export const MAX_CHAT_QUERY_LENGTH = 256;

// Keep offsets in the original UTF-16 string. Lowercasing a whole paragraph can
// change its length, invalidating a native reading position or a DOM Range.
export function literalMatches(query: string) {
  const term = query.trim();
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  return {
    first: (text: string) => term ? text.search(pattern) : -1,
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
export function matchExcerpt(text: string, offset: number, length: number): MatchExcerpt {
  const end = offset + length;
  const before = splitGraphemes(text.slice(Math.max(0, offset - 96), offset)).slice(-12).join('');
  const after = splitGraphemes(text.slice(end, end + 144)).slice(0, 42).join('');
  return {
    before: (offset > before.length ? '…' : '') + before.trimStart().replace(/\s+/g, ' '),
    hit: text.slice(offset, end),
    after: after.trimEnd().replace(/\s+/g, ' ') + (end + after.length < text.length ? '…' : ''),
  };
}
