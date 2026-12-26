import { literalMatches, matchExcerpt, MAX_CHAT_MATCHES, stepChatMatch, type MatchExcerpt } from '../../chat/text-matches';
import { isIncomingParticipant, messageSenderLabel } from '../../chat/messageAttribution';
import { quoteSearchTerms, visibleQuote } from '../../chat/messageQuote';
import { OUTLINE_MIN_MESSAGES, outlineEntries, outlinePreview as preview, readingReply, type OutlineEntry } from '@clawket/inbox';
import type { ThreadTimelineItem } from './model';

export { readingReply, replyHeadings, type OutlineEntry } from '@clawket/inbox';

function indexable(row: ThreadTimelineItem): row is Extract<ThreadTimelineItem, { type: 'message' }> {
  return row.type === 'message' && !row.message.approval && !row.message.delivery
    && !row.message.streaming && (row.message.role === 'assistant' || row.message.role === 'user')
    && /\S/.test(row.message.text);
}

export function hasChatOutline(rows: readonly ThreadTimelineItem[]): boolean {
  let messages = 0;
  for (const row of rows) {
    if (indexable(row) && (++messages >= OUTLINE_MIN_MESSAGES || (row.message.role === 'assistant' && readingReply(row.message.text)))) return true;
  }
  return false;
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
    for (const entry of outlineEntries(key, text, author, message.role === 'assistant')) entries.push(entry);
  }
  return entries;
}

export type OutlineResult = Readonly<{
  key: string;
  entry: OutlineEntry;
  at?: number;
}>;

// Browsing follows reading order. A query starts at the latest occurrence and
// keeps every hit addressable, even for repeated sentences in a single reply.
export function findOutline(entries: readonly OutlineEntry[], query: string) {
  const term = query.trim();
  const results: OutlineResult[] = [];
  if (!term) return { results: entries.map<OutlineResult>(entry => ({ key: entry.key, entry })), more: false };
  const find = literalMatches(term);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    const offsets = find.latest(entry.source, MAX_CHAT_MATCHES + 1 - results.length);
    for (const at of offsets.reverse()) {
      if (results.length === MAX_CHAT_MATCHES) return { results, more: true };
      results.push({ key: JSON.stringify([entry.key, at]), entry, at });
    }
    if (!offsets.length && entry.messageKey === entry.key && find.first(entry.author) >= 0) {
      if (results.length === MAX_CHAT_MATCHES) return { results, more: true };
      results.push({ key: entry.key, entry });
    }
  }
  return { results, more: false };
}

type QuoteAnchor = Readonly<{ messageKey: string; text: string; label: string }>;

export type OutlineSearch = Readonly<{
  key: string; term: string; index: number; count: number; more: boolean; quote?: QuoteAnchor;
}>;

export type OutlineDestination = Readonly<{
  messageKey: string;
  text: string;
  start: number;
  end: number;
  label: string;
  search?: OutlineSearch;
}>;

export function outlineExcerpt({ entry, at }: OutlineResult, term: string): (MatchExcerpt & { chapterBody: boolean }) | undefined {
  if (at === undefined) return;
  // The chapter title is already above its excerpt. Keep the context in the body.
  const body = entry.section ? entry.source.search(/[\r\n]/) : -1;
  const start = body >= 0 && at > body ? body + 1 : 0;
  return { ...matchExcerpt(entry.source.slice(start), at - start, term.length), chapterBody: start > 0 };
}

export function outlineDestination(result: OutlineResult, term: string, position?: Pick<OutlineSearch, 'index' | 'count' | 'more' | 'quote'>): OutlineDestination {
  const { entry, at } = result;
  const { offset, text, messageKey, section, source, title } = entry;
  const start = offset + (section ? section.length - source.length : 0) + (at ?? 0);
  const end = start + (at === undefined ? (section ? title.length : 0) : term.length);
  const excerpt = outlineExcerpt(result, term);
  const label = excerpt ? excerpt.before + excerpt.hit + excerpt.after : title;
  const search = term && position ? { key: result.key, term, ...position } : undefined;
  return { messageKey, text, start, end, label, search };
}

// Refresh only on an explicit step. Keep no transcript index behind the chat
// and never use an old array index after an earlier page or a new reply arrives.
export function stepOutline(entries: readonly OutlineEntry[], selected: OutlineSearch, direction: 1 | -1) {
  const { results, more } = findOutline(entries, selected.term);
  const from = results.findIndex(row => row.key === selected.key);
  if (from < 0) return;
  const index = stepChatMatch(from, direction, results.length);
  return outlineDestination(results[index], selected.term, { index, count: results.length, more, quote: selected.quote });
}

export function isOutlineTarget(row: ThreadTimelineItem, target: Pick<OutlineDestination, 'messageKey' | 'text'>): boolean {
  return row.key === target.messageKey && indexable(row) && row.message.text === target.text;
}

// A quoted phrase can recur in other citations. Search what people wrote,
// leaving the offset in the visible bubble for a match in a follow-up.
export function earlierMessages(rows: readonly ThreadTimelineItem[], quote: QuoteAnchor): OutlineEntry[] {
  const before = rows.findIndex(row => isOutlineTarget(row, quote));
  const entries: OutlineEntry[] = [];
  for (let i = 0; i < before; i++) {
    const row = rows[i];
    if (!indexable(row)) continue;
    const { text, role } = row.message;
    const cited = role === 'user' ? visibleQuote(text) : undefined;
    entries.push({
      key: row.key, messageKey: row.key, author: '', title: '', text,
      source: cited?.note ?? text, offset: cited?.noteAt ?? 0,
    });
  }
  return entries;
}

export function findEarlierQuote(
  rows: readonly ThreadTimelineItem[], id: string, text: string, missing: string,
): OutlineDestination | undefined {
  const cited = visibleQuote(text);
  if (!cited) return;
  const terms = quoteSearchTerms(cited);
  if (!terms.length) return;
  const quote = { messageKey: 'message:' + id, text, label: preview(cited.note) };
  if (!rows.some(row => indexable(row) && row.message.role === 'user' && isOutlineTarget(row, quote))) return;
  const entries = earlierMessages(rows, quote);
  for (const term of terms) {
    const { results, more } = findOutline(entries, term);
    if (results.length) return outlineDestination(results[0], term, { index: 0, count: results.length, more, quote });
  }
  return {
    ...quote, label: missing, start: 0, end: 0,
    search: { key: quote.messageKey, term: terms[0], index: 0, count: 0, more: false, quote },
  };
}
