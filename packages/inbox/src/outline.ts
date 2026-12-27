import { nextFence } from './markdown-fence';
import { visibleQuote } from './quote';

export const OUTLINE_MIN_MESSAGES = 8;

export type OutlineEntry = Readonly<{
  key: string;
  messageKey: string;
  title: string;
  author: string;
  section?: string;
  source: string;
  text: string;
  offset: number;
}>;

// A multi-paragraph answer gets the full measure on a plain monochrome canvas.
// Bound the heading probe so a streaming transcript never scans its entire history.
export function readingReply(text: string): boolean {
  return text.length >= 360 || (text.length >= 80 && /^ {0,3}#{1,6}[\t ]+\S/m.test(text));
}

type Heading = { offset: number; title: string };

// ATX headings only. Never rewrite or split the native Markdown in the timeline.
// Skip fenced blocks, indented code and block quotes. Backtick and tilde closers
// need the same character and at least as many marks as the opening fence.
export function replyHeadings(text: string): Heading[] {
  const headings: Heading[] = [];
  let fence = '';
  const candidates = /^ {0,3}(`{3,}|~{3,}|#{1,6}(?=[\t ]))(.*)$/gm;
  for (let match = candidates.exec(text); match; match = candidates.exec(text)) {
    const [, mark, rest] = match;
    if (mark[0] !== '#') {
      fence = nextFence(fence, mark, rest);
    } else if (!fence) {
      const title = rest.replace(/[\t ]+#+[\t ]*$/, '').trim();
      if (title) headings.push({ offset: match.index, title });
    }
  }
  return headings;
}

export function outlinePreview(text: string): string {
  return text.slice(0, 200).trim().replace(/^#{1,6}\s+/, '').replace(/\s+/g, ' ');
}


/** One visible, settled message. The opening section and the author's byline share one destination. */
export function outlineEntries(key: string, text: string, author: string, assistant: boolean): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  const headings = assistant ? replyHeadings(text) : [];
  const intro = !assistant ? visibleQuote(text)?.plain ?? text : text.slice(0, headings[0]?.offset);
  const startsWithHeading = headings.length > 0 && !intro.trim();
  if (!startsWithHeading) {
    entries.push({
      key, messageKey: key, title: outlinePreview(intro) || outlinePreview(intro.trimStart()), author, source: intro,
      text, offset: 0,
    });
  }
  headings.forEach(({ offset, title }, i) => {
    const section = text.slice(offset, headings[i + 1]?.offset);
    // A leading heading is also the opening. Keep one destination with the author's byline.
    const opening = startsWithHeading && i === 0;
    entries.push({
      key: opening ? key : JSON.stringify([key, offset]), messageKey: key, title: outlinePreview(title), author, section,
      text, offset, source: section.replace(/^ {0,3}#{1,6}[\t ]+/, ''),
    });
  });
  return entries;
}
