import type { RecipientLabel } from './recipientLabels';
import type { Translate } from '@clawket/inbox';
import { formatPreviewLine } from '../utils/message-display';
import { splitGraphemes } from '../utils/text-width';
import { MAX_CHAT_QUERY_LENGTH } from './text-matches';

// Quotes stay editable until the sender explicitly submits. Backends see
// only the existing plain Markdown message, without client-only metadata.
export type MessageQuote = Readonly<{ text: string; attribution?: string }>;

export function quoteAttribution(t: Translate, chat: string) {
  return t('From {{chat}}', { ns: 'chat', chat });
}

export function quoteProjectLabel(t: Translate, project: string) {
  return t('Include project name “{{project}}”', { ns: 'chat', project });
}

export function quoteWithProject(attribution: string, include: boolean, project?: string) {
  return include && project ? attribution + ' · ' + project : attribution;
}

// Some session APIs fall back to the routing key when the user never named
// the conversation. That key must not become text in another Agent's prompt.
export function quoteSource(title: string | undefined, sessionKey: string, fallback: string, duplicate?: RecipientLabel) {
  const name = title?.trim();
  const safe = (name && name !== sessionKey && !/^(?:[a-z]:[\\/]|[\\/]|~\/)/i.test(name) ? name : fallback)
    .replace(/\s+/g, ' ').trim();
  if (!duplicate) return safe;
  // Callers group equal titles by product only. Never include a machine,
  // directory or local key just because the two products have the same name.
  const product = duplicate.text + (duplicate.ordinal ? ' #' + duplicate.ordinal : '');
  return safe === duplicate.text ? product : product + ' · ' + safe;
}

export function quoteProject(project?: { name?: string; id?: string }) {
  const name = project?.name?.replace(/\s+/g, ' ').trim();
  if (name && name !== project?.id && !/[\\/]/.test(name)) return name;
}

export function matchesRecipient(query: string, title: string, detail: string, preview = '') {
  const text = (title + ' ' + detail + ' ' + preview).toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(term => text.includes(term));
}

export function quoteBlock({ text, attribution }: MessageQuote): string {
  const body = text.replace(/\r\n?/g, '\n').trimEnd();
  if (!body) return '';
  const label = attribution?.replace(/\s+/g, ' ').trim();
  return (label ? label + '\n' : '') + '> ' + body.replaceAll('\n', '\n> ') + '\n\n';
}

export const QUOTE_PREVIEW_LINES = 2;

// A quote is editable text, never a link or a sender ID. Look up one line
// in the already displayed conversation. Try the literal selection first,
// then its plain rendering for quotes inserted from a Markdown reply.
export function quoteSearchTerms(quote: { source: string; reference: string }): string[] {
  if (quote.source) return [];
  const first = quote.reference.trimStart().split(/\r?\n/, 1)[0]?.trimEnd();
  if (!first) return [];
  let end = 0;
  // Include enough look-ahead to see a surrogate pair or a joined emoji
  // that straddles the limit without segmenting the full message.
  for (const cluster of splitGraphemes(first.slice(0, MAX_CHAT_QUERY_LENGTH + 8))) {
    if (end + cluster.length > MAX_CHAT_QUERY_LENGTH) break;
    end += cluster.length;
  }
  const literal = first.slice(0, end).trim();
  if (!literal) return [];
  const plain = formatPreviewLine(literal);
  return plain && plain !== literal ? [literal, plain] : [literal];
}

/** Presentation only. Require a leading, contiguous Markdown quotation and a
 * separately authored note. Leave lone prompts, comparisons and code alone.
 * A single line before the block is displayed verbatim, never trusted as an
 * identity. This works across languages without adding metadata to messages. */
export function quotedMessage(text: string) {
  const parsed = parseQuote(text);
  return parsed?.note.trim() ? parsed : undefined;
}

/** Phone rows render these as separate text nodes. Search the same visible
 * characters as the browser, never the hidden Markdown prefixes or CRs. */
export function visibleQuote(text: string) {
  const quote = quotedMessage(text);
  if (!quote) return;
  const before = quote.source ? quote.source + '\n' : '';
  const body = before + quote.reference + '\n';
  return { ...quote, referenceAt: before.length, noteAt: body.length, plain: body + quote.note };
}

/** Recreate the editor chip only for a known draft inserted by this client.
 * The comment may still be blank. Refuse to collapse noncanonical text. */
export function draftQuote(text: string) {
  const parsed = parseQuote(text);
  if (!parsed) return;
  const { source, reference } = parsed;
  const block = quoteBlock({ text: reference, attribution: source });
  if (!block || !text.startsWith(block)) return;
  return { block, text: source ? source + ' · ' + reference : reference };
}

function parseQuote(text: string) {
  const start = text.startsWith('> ') ? 0 : text.indexOf('\n') + 1;
  if (!text.startsWith('> ', start)) return;
  const source = start ? text.slice(0, start - 1).replace(/\r$/, '') : '';
  if (start && (!source.trim() || /^(?: {4}|\t| {0,3}(?:[`~]{3}|>))/.test(source))) return;
  const normalized = text.slice(start).replace(/\r\n/g, '\n');
  const end = normalized.indexOf('\n\n');
  if (end < 0) return;
  const note = normalized.slice(end + 2);
  const marked = normalized.slice(0, end).split('\n');
  if (!marked.every(line => line.startsWith('> ') || line === '>')) return;
  const reference = marked.map(line => line.slice(2)).join('\n');
  if (!reference.trim()) return;
  return { reference, note, source };
}
