import { isIncomingParticipant, messageSenderLabel } from '../../chat/messageAttribution';
import type { ThreadTimelineItem } from './model';

export type OutlineEntry = Readonly<{
  key: string;
  messageKey: string;
  title: string;
  author: string;
  section?: string;
  source: string;
  search: string;
}>;

function indexable(row: ThreadTimelineItem): row is Extract<ThreadTimelineItem, { type: 'message' }> {
  return row.type === 'message' && !row.message.approval && !row.message.delivery
    && !row.message.streaming && (row.message.role === 'assistant' || row.message.role === 'user')
    && /\S/.test(row.message.text);
}

// A multi-paragraph answer gets the full measure on a plain monochrome canvas.
// Bound the heading probe so a streaming transcript never scans its entire history.
export function readingReply(text: string): boolean {
  return text.length >= 360 || (text.length >= 80 && /^ {0,3}#{1,6}[\t ]+\S/m.test(text));
}

export function hasChatOutline(rows: readonly ThreadTimelineItem[]): boolean {
  let messages = 0;
  for (const row of rows) {
    if (indexable(row) && (++messages >= 8 || (row.message.role === 'assistant' && readingReply(row.message.text)))) return true;
  }
  return false;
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
    if (fence) {
      if (mark.startsWith(fence) && !rest.trim()) fence = '';
    } else if (mark[0] !== '#') {
      if (mark[0] !== '`' || !rest.includes('`')) fence = mark;
    } else {
      const title = rest.replace(/[\t ]+#+[\t ]*$/, '').trim();
      if (title) headings.push({ offset: match.index, title });
    }
  }
  return headings;
}

function preview(text: string): string {
  return text.slice(0, 200).trim().replace(/^#{1,6}\s+/, '').replace(/\s+/g, ' ');
}

// Built on demand from visible timeline rows, never from the unfiltered history.
// Key by the row's stable identity: an older page can arrive while the sheet is open.
export function chatOutline(rows: readonly ThreadTimelineItem[], agent: string, self: string): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  for (const row of rows) {
    if (!indexable(row)) continue;
    const { message, key } = row;
    const { text, attribution } = message;
    const author = message.role === 'assistant' ? agent
      : isIncomingParticipant(message) && attribution ? messageSenderLabel(attribution) : self;
    const headings = message.role === 'assistant' ? replyHeadings(text) : [];
    const intro = text.slice(0, headings[0]?.offset);
    const startsWithHeading = headings.length > 0 && !intro.trim();
    if (!startsWithHeading) {
      entries.push({
        key, messageKey: key, title: preview(intro) || preview(intro.trimStart()), author, source: intro,
        search: (author + ' ' + intro).toLowerCase(),
      });
    }
    headings.forEach(({ offset, title }, i) => {
      const section = text.slice(offset, headings[i + 1]?.offset);
      // A leading heading is also the opening. Keep one destination with the author's byline.
      const opening = startsWithHeading && i === 0;
      entries.push({
        key: opening ? key : JSON.stringify([key, offset]), messageKey: key, title: preview(title), author, section,
        source: section.replace(/^[^\r\n]*/, '').trimStart(),
        search: (opening ? author + ' ' + section : section).toLowerCase(),
      });
    });
  }
  return entries;
}

// The match might be well past a two-line title. Show where it was found,
// preserving the original case and only formatting the visible result rows.
export function outlineExcerpt(item: OutlineEntry, term: string): string | undefined {
  if (!term || item.title.toLowerCase().includes(term)) return;
  const index = item.source.toLowerCase().indexOf(term);
  if (index < 0) return;
  const start = Math.max(0, index - 16);
  const end = index + term.length + 48;
  return (start ? '…' : '') + item.source.slice(start, end).trim().replace(/\s+/g, ' ')
    + (end < item.source.length ? '…' : '');
}
