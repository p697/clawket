// Shared by the phone, desktop, web and 4.0. Keep display and preview text independent
// of transport adapters, translations, UI frameworks and platform libraries.
import { stripAppDirectives } from './app-directives';

export const SILENT_REPLY_TOKEN = 'NO_REPLY';

export function isSilentReplyText(text: string | undefined, token: string = SILENT_REPLY_TOKEN): boolean {
  if (!text) return false;
  return new RegExp(`^\\s*${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`).test(text);
}

export function isSilentReplyPrefixText(text: string | undefined, token: string = SILENT_REPLY_TOKEN): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed !== trimmed.toUpperCase()) return false;

  const normalized = trimmed.toUpperCase();
  if (normalized.length < 2) return false;
  if (/[^A-Z_]/.test(normalized)) return false;

  const tokenUpper = token.toUpperCase();
  if (!tokenUpper.startsWith(normalized)) return false;
  if (normalized.includes('_')) return true;

  return tokenUpper === SILENT_REPLY_TOKEN && normalized === 'NO';
}

/** OpenClaw's own copy of a reply it delivered to a channel. The reply itself is in the transcript too. */
export function isAssistantDeliveryMirrorMessage(message: unknown): boolean {
  if (!message || typeof message !== 'object') return false;
  const entry = message as Record<string, unknown>;
  if (entry.role !== 'assistant') return false;
  return entry.provider === 'openclaw' && entry.model === 'delivery-mirror';
}

function stripWrappedFinalTag(text: string): string {
  let result = text;
  const hasOpeningWrapper = /^\s*<\s*final\b[^>]*>\s*(?:\r?\n)?/i.test(result);
  const hasClosingWrapperAtEnd = /(?:\r?\n)?\s*<\s*\/\s*final\s*>\s*$/i.test(result);
  const hasClosingWrapperAnywhere = /<\s*\/\s*final\s*>/i.test(result);

  // MiniMax may wrap the entire visible answer in a transport-only <final> envelope.
  // Strip only clear boundary wrappers so inline Markdown/code examples remain untouched.
  // If a closing tag exists but not at the end, treat it as normal content instead of guessing.
  if (hasOpeningWrapper && (hasClosingWrapperAtEnd || !hasClosingWrapperAnywhere)) {
    result = result.replace(/^\s*<\s*final\b[^>]*>\s*(?:\r?\n)?/i, '');
  }
  if (hasOpeningWrapper && hasClosingWrapperAtEnd) {
    result = result.replace(/(?:\r?\n)?\s*<\s*\/\s*final\s*>\s*$/i, '');
  }

  return result;
}

// Only a leading wrapper is a control. Treat its contents as a unit, including
// nested code examples. A dangling wrapper must stay hidden during streaming.
const REASONING_START = /^\s*<\s*(think|thinking|thought|reasoning|syncing)\b[^>]*>/i;
const CODE_OR_TAG = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|<\s*(\/?)\s*(think|thinking|thought|reasoning|syncing)\b[^>]*>/gi;

function stripModelControlTags(text: string): string {
  if (!/^\s*<\s*(?:think|thinking|thought|reasoning|syncing|final)\b/i.test(text)) return text;
  let body = text;
  while (body) {
    const open = REASONING_START.exec(body);
    if (!open) {
      const answer = stripWrappedFinalTag(body);
      if (answer === body) break;
      body = answer;
      continue;
    }
    const tag = open[1].toLowerCase();
    let depth = 0;
    let end = 0;
    for (const match of body.matchAll(CODE_OR_TAG)) {
      if (match[2]?.toLowerCase() !== tag) continue;
      depth += match[1] ? -1 : 1;
      if (depth === 0) {
        end = (match.index ?? 0) + match[0].length;
        break;
      }
    }
    if (!end) return '';
    body = body.slice(end).trimStart();
  }
  return body;
}

// A search excerpt may start in the middle of a hidden block. If the opening
// context is missing, don't present that fragment as the Agent's response.
export function formatSearchSnippet(text: string, userText = false): string | undefined {
  // A person's own words can contain literal Markdown or control examples.
  if (userText) return text;
  const body = sanitizeDisplayText(text).trim();
  for (const token of body.matchAll(CODE_OR_TAG)) {
    if (token[2]) return undefined;
  }
  return formatPreviewLine(body);
}

function stripBracketedSystemMessageBlocks(text: string): string {
  const stripped = text.replace(/(^|\r?\n)\[system:[\s\S]*?\](?=\r?\n|$)/gi, (_match, prefix: string) => prefix || '');
  return stripped
    .replace(/(\r?\n){3,}/g, '\n\n')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .replace(/(?:\r?\n[ \t]*)+$/, '');
}

type FormatMessageTextOptions = {
  stripWrappedFinalTag?: boolean;
  stripGatewayPrefixes?: boolean;
  stripBracketedSystemMessageBlocks?: boolean;
  trim?: boolean;
};

export function formatMessageText(text: string, options: FormatMessageTextOptions = {}): string {
  let result = text;

  if (options.stripGatewayPrefixes) {
    result = stripGatewayPrefixes(result);
  }
  if (options.stripBracketedSystemMessageBlocks) {
    result = stripBracketedSystemMessageBlocks(result);
  }
  if (options.stripWrappedFinalTag) {
    result = stripModelControlTags(result);
  }
  if (options.trim) {
    result = result.trim();
  }

  return result;
}

/** Malformed Claude XML emitted as prose is not evidence of tool execution. */
export function readMalformedToolName(text: string): string | undefined {
  return /^antml:invoke name="([^"\r\n]{1,100})"(?:>|\r?\n)/.exec(text)?.[1];
}

export function sanitizeDisplayText(text: string): string {
  if (readMalformedToolName(text)) {
    const end = text.indexOf('</function_results>');
    // Hold partial control text during streaming, preserving any answer after it.
    text = end < 0 ? '' : text.slice(end + '</function_results>'.length).trimStart();
  }
  return formatMessageText(stripAppDirectives(text), {
    stripWrappedFinalTag: true,
    stripBracketedSystemMessageBlocks: true,
  });
}

export function sanitizeSilentPreviewText(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  const trimmed = sanitizeDisplayText(text).trim();
  if (!trimmed) return undefined;
  if (isSilentReplyText(trimmed) || isSilentReplyPrefixText(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/**
 * OpenClaw prefixes a scheduled run's prompt with `[cron:<job id> <job name>]`. When that prompt is
 * the session's last message, the list preview opened with the job's UUID (simulator review
 * 2026-11-11); the row title already names the job. A preview cut off inside the envelope has
 * nothing left to show.
 */
const CRON_PROMPT_ENVELOPE = /^\[cron:[0-9a-f-]{8,64}(?:\s[^\]\n]*)?(?:\]\s*|$)/i;

export const stripCronEnvelope = (text: string): string => text.replace(CRON_PROMPT_ENVELOPE, '');

// A single plain line. Keep isolated * and _ in identifiers. Preserve examples
// inside fences when stripping app directives, then drop the fence lines.
export function formatPreviewLine(text: string | null | undefined): string | undefined {
  const visible = sanitizeSilentPreviewText(text);
  const clean = visible && stripCronEnvelope(visible);
  if (!clean) return undefined;
  // Some bridges flatten the text before sending it: a one-line preview that opens with a list
  // marker is a flattened list, so its inline " - " and " 2. " markers are list markers too.
  const flattenedList = !/\n/.test(clean) && /^\s*(?:[-*+]|\d{1,3}[.)])\s+\S/.test(clean);
  const line = (flattenedList ? clean.replace(/\s(?:[-*+]|\d{1,3}[.)])\s+(?=\S)/g, ' ') : clean).split(/\r?\n/)
    .map((row) => row
      .replace(/^ {0,3}(?:`{3,}|~{3,})[\w.+#-]*\s*$/, '')
      .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)/, '')
      .replace(/!?\[([^\[\]]*)\]\([^)]*(?:\)|$)/g, '$1')
      .replace(/\*\*|~~|`+/g, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line || undefined;
}

/**
 * Strip gateway-injected prefixes from user message text for display.
 *
 * The OpenClaw gateway prepends two types of context to user messages
 * before sending them to the AI agent. These should not be shown in UI:
 *
 * 1. System event lines: "System: [timestamp] Model switched to xxx.\n"
 *    Added by `prependSystemEvents` when there are queued system events.
 *
 * 2. Timestamp envelope: "[Sun 2026-03-01 23:52 GMT+8] "
 *    Added by `injectTimestamp` for date/time awareness.
 *
 * After stripping, "System: [ts] Model switched.\n\n[Sun ts] hello" → "hello".
 */
export function stripGatewayPrefixes(text: string): string {
  let s = text;

  // Strip leading "System: [...]..." lines (one or more, separated by newlines).
  // Pattern: lines starting with "System: " are system event injections.
  while (s.startsWith('System: ')) {
    const newlineIdx = s.indexOf('\n');
    if (newlineIdx < 0) {
      // Entire text is a single system line — strip it all.
      return '';
    }
    s = s.slice(newlineIdx + 1);
  }

  // Strip blank lines between system event block and the actual message.
  s = s.replace(/^\n+/, '');

  // Strip timestamp envelope: "[DOW YYYY-MM-DD HH:MM ...] "
  // Matches the format produced by gateway's injectTimestamp:
  //   [Sun 2026-03-01 23:52 GMT+8] actual message
  const envelopeMatch = s.match(/^\[.{0,6}\d{4}-\d{2}-\d{2} \d{2}:\d{2}[^\]]*\] /);
  if (envelopeMatch) {
    s = s.slice(envelopeMatch[0].length);
  }

  return s;
}
