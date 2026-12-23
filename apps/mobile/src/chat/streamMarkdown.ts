import remend from 'remend';
import { nextFence } from '../utils/markdown-fence';
import { closeStreamEmphasis } from './streamEmphasis';

// Choose the reading layout as soon as a reply opens with a heading.
// Waiting for its second section shifts the words already on screen.
export function startsWithHeading(text: string): boolean {
  return /^(?:[ \t]*\r?\n)* {0,3}#{1,6}[ \t]+\S/.test(text);
}

// Close unfinished Markdown for display only. No cursor, escaped comparisons
// or synthetic link targets. A complete message always uses the original text.
// Emphasis is closed by closeStreamEmphasis: remend looks for spaces around it,
// which Chinese does not write.
const STREAMING_REMEND_OPTIONS = {
  bold: false,
  italic: false,
  boldItalic: false,
  strikethrough: false,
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
  // A bare bullet, backtick or bracket can stay on screen for an entire network
  // pause. Hold it until it has a word.
  const tail = holdBareOpener(text.slice(start), next);
  const previous = text.slice(0, start);
  // If the pacer stopped at a known link label, let remend show just its
  // text. Never expose the buffered URL or change a literal bracketed note.
  const link = next === '(' && /\[[^\[\]\n]+\]$/.test(tail);
  return previous + closeStreamEmphasis(remend(link ? tail + '(' : tail, STREAMING_REMEND_OPTIONS), next);
}

function holdBareOpener(text: string, next?: string): string {
  const bullet = /(?:^|\n)([ \t]*[-+*][ \t]*)$/.exec(text);
  if (bullet) return text.slice(0, -bullet[1].length);
  if (next && /\s/.test(next)) return text;
  let code = '';
  let at = 0;
  for (const run of text.matchAll(/\\`|`+/g)) {
    if (run[0] === '\\`') continue;
    if (!code) [code, at] = [run[0], run.index];
    else if (run[0] === code) code = '';
  }
  if (code) return code.length < 3 && at + code.length === text.length ? text.slice(0, at) : text;
  return text.replace(/(^|\s)!?\[$/, '$1');
}
