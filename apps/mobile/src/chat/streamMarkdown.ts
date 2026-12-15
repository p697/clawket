import remend from 'remend';
import { nextFence } from '../utils/markdown-fence';

// Choose the reading layout as soon as a reply opens with a heading.
// Waiting for its second section shifts the words already on screen.
export function startsWithHeading(text: string): boolean {
  return /^(?:[ \t]*\r?\n)* {0,3}#{1,6}[ \t]+\S/.test(text);
}

// Close unfinished Markdown for display only. No cursor, escaped comparisons
// or synthetic link targets. A complete message always uses the original text.
const STREAMING_REMEND_OPTIONS = {
  bold: true,
  italic: true,
  boldItalic: true,
  strikethrough: true,
  links: true,
  linkMode: 'text-only' as const,
  images: true,
  inlineCode: true,
  katex: false,
  setextHeadings: true,
  comparisonOperators: false,
  singleTilde: false,
};

export function streamMarkdown(text: string, inProgress: boolean, next?: string): string {
  if (!inProgress || !text) return text;
  // Never complete examples inside a code block. A previous paragraph can no
  // longer acquire inline formatting from a later one, so leave it alone.
  const paragraph = text.lastIndexOf('\n\n');
  let start = paragraph < 0 ? 0 : paragraph + 2;
  if (text.includes('```') || text.includes('~~~')) {
    let fence = '';
    for (const match of text.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gm)) {
      const next = nextFence(fence, match[1], match[2]);
      if (fence && !next) start = Math.max(start, (match.index ?? 0) + match[0].length);
      fence = next;
    }
    if (fence || start === text.length) return text;
  }
  const tail = text.slice(start);
  const previous = text.slice(0, start);
  // A word boundary can leave a bare opener on screen for an entire network
  // pause. Hold that delimiter until it has a word, preserving literal code.
  const pending = /(?:^|[ \t\r\n])(\*{1,3}|_{1,3}|~~|`{1,2}|!?\[)$/.exec(tail);
  if (pending && (!next || !/\s/.test(next))) {
    const before = tail.slice(0, -pending[1].length);
    const repaired = remend(before, STREAMING_REMEND_OPTIONS);
    if (!repaired.slice(before.trimEnd().length).includes('`')) return previous + repaired;
  }
  // If the pacer stopped at a known link label, let remend show just its
  // text. Never expose the buffered URL or change a literal bracketed note.
  const link = next === '(' && /\[[^\[\]\n]+\]$/.test(tail);
  return previous + remend(link ? tail + '(' : tail, STREAMING_REMEND_OPTIONS);
}
