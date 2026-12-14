import i18next from 'i18next';
import { normalizeAttachmentMimeType } from '@clawket/agent-protocol';
import type { UiFileAttachment, UiMessage } from '../types/chat';
import { SessionInfo } from '../types';

export const SILENT_REPLY_TOKEN = 'NO_REPLY';

/**
 * Fast non-cryptographic string hash (djb2 variant).
 * Produces a short hex digest suitable for dedup IDs.
 */
function djb2Hash(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

export function stableMessageId(role: string, timestampMs: number, text: string): string {
  const textHash = djb2Hash(text);
  return `h_${role}_${timestampMs}_${textHash}`;
}

export function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((b: { type?: string }) => b.type === 'text' || b.type === 'thinking')
      .map((b: { text?: string }) => b.text ?? '')
      .join('');
  }
  return '';
}

// Codex Desktop writes whole-line app directives such as
// `::browser-complete{title="…"}` that only its own UI turns into cards.
// They are not prose: drop them outside code fences, including the unfinished
// last line of a streaming reply. Desktop keeps the same rule in
// apps/desktop/src/directives.ts.
const COMPLETE_APP_DIRECTIVE = /^ {0,3}::[a-z][a-z0-9-]*(?:\[[^\]\n]*\])?\{[^\n]*\}[ \t]*$/;
const UNFINISHED_APP_DIRECTIVE = /^ {0,3}::(?:[a-z][a-z0-9-]*(?:\[[^\]\n]*\]?)?(?:\{[^}\n]*)?)?$/;
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function stripAppDirectives(text: string): string {
  if (!text.includes('::')) return text;
  const lines = text.split('\n');
  const kept: string[] = [];
  let fence = '';
  let removed = false;
  lines.forEach((raw, index) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const mark = CODE_FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.trim().slice(mark.length).trim()) fence = '';
    } else if (mark) {
      fence = mark;
    } else if (COMPLETE_APP_DIRECTIVE.test(line) || (index === lines.length - 1 && UNFINISHED_APP_DIRECTIVE.test(line))) {
      removed = true;
      return;
    }
    kept.push(raw);
  });
  return removed ? kept.join('\n').replace(/^(?:[ \t]*\r?\n)+/, '').replace(/(?:\r?\n[ \t]*)+$/, '') : text;
}

/**
 * Extract assistant-visible text from history/final payloads.
 * Unlike extractText(), this intentionally ignores thinking blocks so
 * restored history matches the live chatFinal/WebView display contract.
 */
export function extractAssistantDisplayText(content: unknown): string {
  if (typeof content === 'string') return stripAppDirectives(content);
  if (Array.isArray(content)) {
    return stripAppDirectives(content
      .filter((b: { type?: string }) => b.type === 'text')
      .map((b: { text?: string }) => b.text ?? '')
      .join(''));
  }
  return '';
}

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

export function extractAssistantTextForSilentCheck(message: unknown): string | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const entry = message as Record<string, unknown>;
  if (entry.role !== 'assistant') return undefined;
  if (typeof entry.text === 'string') return entry.text;
  return extractAssistantDisplayText(entry.content);
}

export function isAssistantSilentReplyMessage(message: unknown): boolean {
  const text = extractAssistantTextForSilentCheck(message);
  return isSilentReplyText(text) || isSilentReplyPrefixText(text);
}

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

const REASONING_TAG_NAMES = ['think', 'thinking', 'thought', 'reasoning', 'syncing'] as const;
const LEADING_REASONING_BLOCK_RE = new RegExp(
  String.raw`^\s*<\s*(${REASONING_TAG_NAMES.join('|')})\b[^>]*>[\s\S]*?(?:<\s*\/\s*\1\s*>|$)\s*`,
  'i',
);
const PROTECTED_MARKDOWN_SEGMENT_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g;

function stripModelControlTags(text: string): string {
  if (!/[<](?:\/)?(?:think|thinking|thought|reasoning|syncing|final)\b/i.test(text)) {
    return text;
  }

  let result = '';
  let cursor = 0;
  for (const match of text.matchAll(PROTECTED_MARKDOWN_SEGMENT_RE)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      result += stripModelControlTagsFromPlainText(text.slice(cursor, start));
    }
    result += match[0];
    cursor = start + match[0].length;
  }

  if (cursor < text.length) {
    result += stripModelControlTagsFromPlainText(text.slice(cursor));
  }

  return result;
}

function stripModelControlTagsFromPlainText(text: string): string {
  let result = text;

  while (LEADING_REASONING_BLOCK_RE.test(result)) {
    result = result.replace(LEADING_REASONING_BLOCK_RE, '');
  }

  result = stripWrappedFinalTag(result);

  return result
    .replace(/^[ \t]+(?=\S)/, '')
    .replace(/(\r?\n){3,}/g, '\n\n');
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

type MessageVisibilityRule = {
  id: string;
  roles?: readonly UiMessage['role'][];
  matches: (input: { role: UiMessage['role']; text: string }) => boolean;
};

const HIDDEN_MESSAGE_RULES: readonly MessageVisibilityRule[] = [
  {
    id: 'user-openclaw-runtime-context-prefix',
    roles: ['user'],
    matches: ({ text }) => text.startsWith('OpenClaw runtime context'),
  },
] as const;

export function formatMessageText(text: string, options: FormatMessageTextOptions = {}): string {
  let result = text;

  if (options.stripGatewayPrefixes) {
    result = stripGatewayPrefixes(result);
  }
  if (options.stripWrappedFinalTag) {
    result = stripModelControlTags(result);
  }
  if (options.stripBracketedSystemMessageBlocks) {
    result = stripBracketedSystemMessageBlocks(result);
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

/** Exact CLI resume envelope only; preserve its actual user prompt. */
export function stripCliResumeContext(text: string): string {
  return text.replace(/^OpenClaw resumed this CLI session after prompt content changed\.\s+Follow the current turn's instructions; changed=[a-z-]+(?:,[a-z-]+)*\.\r?\n\r?\n/, '');
}

function compactDocumentContext(text: string): string {
  const prefix = '\n\n<clawket-document-context>\n';
  const suffix = '\n</clawket-document-context>';
  const start = text.lastIndexOf(prefix);
  if (start < 0 || !text.endsWith(suffix) || text.length - start > 400_000) return text;
  try {
    const files: unknown = JSON.parse(text.slice(start + prefix.length, -suffix.length));
    if (!Array.isArray(files) || !files.length || files.length > 6
      || files.some((file) => !file || typeof file.name !== 'string' || !file.name || file.name.length > 200 || typeof file.text !== 'string')) return text;
    return [text.slice(0, start), files.map((file) => `📎 ${file.name}`).join('\n')].filter(Boolean).join('\n\n');
  } catch { return text; }
}

export function sanitizeUserMessageText(text: string): string {
  text = compactDocumentContext(text);
  const concise = text.replace(/^Use the installed skill "([a-zA-Z0-9][a-zA-Z0-9._/-]{0,127})" for this request\. Read its instructions with skill_view before proceeding\.(?=\s|$)/, (_, name: string) => `$${name}`);
  return formatMessageText(stripCliResumeContext(concise), {
    stripGatewayPrefixes: true,
    stripBracketedSystemMessageBlocks: true,
  });
}

export function findHiddenMessageRule(
  input: { role: UiMessage['role']; text: string },
): string | null {
  const normalizedText = input.role === 'user'
    ? sanitizeUserMessageText(input.text)
    : input.text;

  for (const rule of HIDDEN_MESSAGE_RULES) {
    if (rule.roles && !rule.roles.includes(input.role)) continue;
    if (rule.matches({ role: input.role, text: normalizedText })) {
      return rule.id;
    }
  }

  return null;
}

export function shouldHideMessage(input: { role: UiMessage['role']; text: string }): boolean {
  return findHiddenMessageRule(input) !== null;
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
 * One quiet line for list previews (roster rows, session lists): Markdown block
 * markers, emphasis, code ticks and link syntax are dropped, lines joined and
 * whitespace collapsed. Hermes sends raw message text, so a list reply read as
 * "- Apple - Banana 1. Red" (device review 2026-09-27). Single `*` and `_` stay:
 * they are common in identifiers.
 */
/**
 * OpenClaw prefixes a scheduled run's prompt with `[cron:<job id> <job name>]`. When that prompt is
 * the session's last message, the list preview opened with the job's UUID (simulator review
 * 2026-11-11); the row title already names the job. A preview cut off inside the envelope has
 * nothing left to show.
 */
const CRON_PROMPT_ENVELOPE = /^\[cron:[0-9a-f-]{8,64}(?:\s[^\]\n]*)?(?:\]\s*|$)/i;

export function formatPreviewLine(text: string | null | undefined): string | undefined {
  const clean = sanitizeSilentPreviewText(text)?.replace(CRON_PROMPT_ENVELOPE, '');
  if (!clean) return undefined;
  // Some bridges flatten the text before sending it: a one-line preview that opens with a list
  // marker is a flattened list, so its inline " - " and " 2. " markers are list markers too.
  const flattenedList = !/\n/.test(clean) && /^\s*(?:[-*+]|\d{1,3}[.)])\s+\S/.test(clean);
  const line = (flattenedList ? clean.replace(/\s(?:[-*+]|\d{1,3}[.)])\s+(?=\S)/g, ' ') : clean).split(/\r?\n/)
    .map((row) => row
      .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|~~|`+/g, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line || undefined;
}

export function extractImageUris(content: unknown): string[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const uris: string[] = [];
  for (const block of content) {
    if (block.type !== 'image') continue;
    if (typeof block.uri === 'string' && block.uri.trim()) {
      uris.push(block.uri);
      continue;
    }
    const data = block.data ?? block.source?.data;
    const mimeType = block.mimeType ?? block.source?.media_type ?? 'image/jpeg';
    if (data && typeof data === 'string') {
      uris.push(`data:${mimeType};base64,${data}`);
    }
  }
  return uris.length > 0 ? uris : undefined;
}

export function extractImageRawData(content: unknown): Array<{ base64: string; mimeType: string }> | undefined {
  if (!Array.isArray(content)) return undefined;
  const results: Array<{ base64: string; mimeType: string }> = [];
  for (const block of content) {
    if (block.type !== 'image') continue;
    const data = block.data ?? block.source?.data;
    const mimeType = block.mimeType ?? block.source?.media_type ?? 'image/jpeg';
    if (data && typeof data === 'string') {
      results.push({ base64: data, mimeType });
    }
  }
  return results.length > 0 ? results : undefined;
}

/** Reads display-safe file metadata without retaining base64 payloads. */
export function extractFileAttachments(content: unknown): UiFileAttachment[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const files: UiFileAttachment[] = [];
  for (const value of content) {
    if (!value || typeof value !== 'object') continue;
    const block = value as Record<string, unknown>;
    if (String(block.type ?? '').toLowerCase() !== 'file') continue;
    const source = block.source && typeof block.source === 'object'
      ? block.source as Record<string, unknown>
      : undefined;
    const rawMimeType = block.mimeType ?? block.mime_type ?? source?.media_type;
    const rawFileName = block.name ?? block.fileName;
    const rawUri = block.uri;
    const fileName = typeof rawFileName === 'string' ? rawFileName.trim() : '';
    const uri = typeof rawUri === 'string' ? rawUri.trim() : '';
    files.push({
      mimeType: normalizeAttachmentMimeType(
        typeof rawMimeType === 'string' ? rawMimeType : undefined,
      ),
      ...(fileName ? { fileName } : {}),
      ...(uri ? { uri } : {}),
    });
  }
  return files.length > 0 ? files : undefined;
}

export function hasImageBlocks(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((b) => b.type === 'image');
}

export function extractIdempotencyKey(message: unknown): string | undefined {
  if (!message || typeof message !== 'object') return undefined;
  const m = message as Record<string, unknown>;
  return typeof m.idempotencyKey === 'string' ? m.idempotencyKey : undefined;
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

export function parseMessageTimestamp(message: unknown): number {
  if (!message || typeof message !== 'object') return 0;
  const m = message as Record<string, unknown>;
  const direct = m.timestamp;
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  if (typeof direct === 'string') {
    const parsed = Date.parse(direct);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

/**
 * Strip channel/platform prefixes and noise from a detail string.
 * E.g. "telegram/group_name" → "group_name"
 *      "Discord Thread #general" → "general"
 *      "Slack thread #random" → "random"
 *      "飞书：some group" → "some group"
 *      "[Cron] daily-task" → "daily-task"
 */
function cleanDetail(raw: string): string {
  let s = raw;
  // Strip leading "[Cron] " or "[cron] " prefix
  s = s.replace(/^\[cron\]\s*/i, '');
  // Strip leading 'Cron: ' or 'Subagent: ' prefix
  s = s.replace(/^(?:cron|subagent):\s*/i, '');
  // Strip "Discord Thread " / "Slack thread " (case-insensitive)
  s = s.replace(/^(?:discord|slack|telegram|feishu|whatsapp|signal|imessage|webchat|googlechat)\s*(?:thread)?\s*/i, '');
  // Strip channel prefix patterns: "telegram/", "discord:", "飞书：", "飞书:", etc.
  s = s.replace(/^(?:telegram|discord|slack|feishu|whatsapp|signal|imessage|webchat|googlechat|飞书)[:/：/]\s*/i, '');
  // Trim stray separators left behind by prefix stripping.
  s = s.replace(/^[\s/\\:|,·>]+/, '');
  // Strip common generated group prefixes.
  s = s.replace(/^(?:g|group|channel|thread|dm)[-:_/\s]+/i, '');
  // Strip leading # if it's followed by content
  s = s.replace(/^#\s*/, '');
  s = s.replace(/^[\s/\\:|,\-.·>]+/, '');
  s = s.replace(/_+/g, ' ');
  s = s.replace(/\s+/g, ' ');
  return s.trim();
}

const LEGACY_MAIN_SESSION_LABEL = 'Main Session';
function localizedMainSessionLabel(): string {
  return i18next.t('Main session', { ns: 'chat', defaultValue: 'Main session' }) || 'Main session';
}

function isSyntheticMainSessionLabel(label: string): boolean {
  return label === LEGACY_MAIN_SESSION_LABEL || label === 'Main session';
}

export function formatMainSessionLabel(agentName?: string | null): string {
  const mainSessionLabel = localizedMainSessionLabel();
  const trimmedAgentName = agentName?.trim();
  return trimmedAgentName ? `${trimmedAgentName} (${mainSessionLabel})` : mainSessionLabel;
}

/** Display name for a backend channel id (`telegram` → `Telegram`, `lark` → `Feishu`). */
export function formatChannelName(channel: string): string {
  const normalized = channel.trim().toLowerCase();
  if (normalized === 'feishu' || normalized === 'lark') return 'Feishu';
  if (normalized === 'whatsapp') return 'WhatsApp';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

type ChannelSessionKind = 'direct' | 'group' | 'channel' | 'thread' | 'unknown';

function inferChannelSessionKind(s: SessionInfo): ChannelSessionKind {
  const rawText = [s.label, s.derivedTitle, s.title, s.displayName].filter(Boolean).join(' ');
  if (/\bthread\b/i.test(rawText)) return 'thread';
  if (s.kind === 'direct') return 'direct';
  if (s.key.includes(':channel:')) return 'channel';
  if (s.kind === 'group' || s.key.includes(':group:')) return 'group';
  return 'unknown';
}

function formatChannelSessionBase(channel: string, kind: ChannelSessionKind): string {
  const channelName = formatChannelName(channel);
  if (kind === 'direct') return `${channelName} DM`;
  if (kind === 'thread') return `${channelName} Thread`;
  if (kind === 'channel') return `${channelName} Channel`;
  if (kind === 'group') return `${channelName} Group`;
  return channelName;
}

function detailLooksReadable(detail: string): boolean {
  if (!detail) return false;
  if (/^[0-9]{5,}$/u.test(detail)) return false;
  if (/^(?:ou|oc|om|chat|group|channel|thread|user|space|guild|server)[-_:/]?[a-z0-9._:-]{6,}$/iu.test(detail)) {
    return false;
  }
  if (/^[a-z0-9._:-]{12,}$/iu.test(detail) && !/[ _-]/.test(detail)) {
    return false;
  }
  const stripped = detail.replace(/\s+/g, '');
  const digits = (stripped.match(/\d/g) ?? []).length;
  if (stripped.length >= 8 && digits / stripped.length > 0.45) return false;
  return /[\p{L}\p{Script=Han}]/u.test(detail);
}

function trimReadableDetail(detail: string): string {
  const trimmed = detail.trim();
  if (!trimmed) return '';
  return trimmed.length > 14 ? `${trimmed.slice(0, 13).trimEnd()}…` : trimmed;
}

function resolveChannelSessionDetail(s: SessionInfo): string {
  const raw = s.derivedTitle || s.title || s.displayName || '';
  const detail = cleanDetail(raw).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!detailLooksReadable(detail)) return '';
  return trimReadableDetail(detail);
}

function formatGeneratedChannelSessionLabel(s: SessionInfo): string {
  const channelName = s.channel ? formatChannelName(s.channel) : '';
  const base = s.channel ? formatChannelSessionBase(s.channel, inferChannelSessionKind(s)) : '';
  const detail = resolveChannelSessionDetail(s);
  if (!base) return detail || channelName;
  if (!detail) return base;
  const normalizedBase = base.toLowerCase();
  if (detail.toLowerCase() === channelName.toLowerCase()) return base;
  if (detail.toLowerCase() === normalizedBase) return base;
  return `${base} · ${detail}`;
}

// OpenClaw labels isolated cron runs `Automation: <job>`; older Gateways wrote `Cron: <job>` or `[Cron] <job>`.
const CRON_SESSION_TITLE_PREFIX = /^(?:\[cron\]|(?:automation|cron)\s*[:：])\s*/iu;

/** Job name in a scheduled-run session title, without the Gateway's English kind prefix. */
export function cronSessionName(title: string | null | undefined): string {
  return title?.trim().replace(CRON_SESSION_TITLE_PREFIX, '').trim() ?? '';
}

export function sessionLabel(s: SessionInfo, options?: { currentAgentName?: string | null }): string {
  const explicitLabel = s.label?.trim();
  const isMainSession = /^agent:[^:]+:main$/.test(s.key);

  if (explicitLabel) {
    if (isMainSession && isSyntheticMainSessionLabel(explicitLabel)) {
      return formatMainSessionLabel(options?.currentAgentName);
    }

    if (s.channel) {
      const cleaned = cleanDetail(explicitLabel);
      const looksGenerated = cleaned.length > 0 && cleaned !== explicitLabel;
      const looksMachineGenerated = !detailLooksReadable(cleaned || explicitLabel);
      if (!looksGenerated && !looksMachineGenerated) {
        return explicitLabel;
      }
      return formatGeneratedChannelSessionLabel({ ...s, derivedTitle: cleaned || s.derivedTitle });
    }

    if (s.key.includes(':cron:')) {
      if (explicitLabel.startsWith('[Cron]')) {
        const cleaned = cleanDetail(explicitLabel);
        return cleaned ? `Cron: ${cleaned}` : 'Cron';
      }
      return explicitLabel;
    }

    return explicitLabel;
  }

  if (isMainSession) return formatMainSessionLabel(options?.currentAgentName);

  // Format channel-based sessions: "Telegram subject", "Discord subject", etc.
  if (s.channel) {
    return formatGeneratedChannelSessionLabel(s);
  }

  // Format subagent sessions: "Subagent: label"
  if (s.key.includes(':subagent:')) {
    const raw = s.derivedTitle || s.displayName || '';
    const detail = cleanDetail(raw);
    if (detail) return `Subagent: ${detail}`;
    const id = s.key.split(':subagent:')[1] ?? '';
    return `Subagent: ${id.slice(0, 8)}`;
  }

  // Format cron sessions
  if (s.key.includes(':cron:')) {
    const raw = s.derivedTitle || s.displayName || '';
    const detail = cleanDetail(raw);
    if (detail) return `Cron: ${detail}`;
  }

  if (s.derivedTitle) return s.derivedTitle;
  if (s.title) return s.title;
  if (s.displayName) return s.displayName;
  const parts = s.key.split(':');
  return parts.length > 1 ? parts.slice(1).join(':') : s.key;
}

export type RelativeTimeTranslationKey =
  | 'just now'
  | '{{count}}m ago'
  | '{{count}}h ago'
  | 'Yesterday'
  | '{{count}}d ago'
  | '{{count}}w ago'
  | '{{count}}mo ago';

export type RelativeTimeTranslator = (
  key: RelativeTimeTranslationKey,
  count?: number,
) => string;

/** Format a timestamp as relative time, optionally using localized compact labels. */
export function relativeTime(
  timestampMs: number | null | undefined,
  translate?: RelativeTimeTranslator,
): string {
  if (!timestampMs) return '';
  const diff = Date.now() - timestampMs;
  if (diff < 0) return translate?.('just now') ?? 'now';
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return translate?.('just now') ?? 'now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return translate?.('{{count}}m ago', minutes) ?? `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return translate?.('{{count}}h ago', hours) ?? `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return translate?.('Yesterday') ?? 'Yesterday';
  if (days < 7) return translate?.('{{count}}d ago', days) ?? `${days}d`;
  const weeks = Math.floor(days / 7);
  if (days < 30) return translate?.('{{count}}w ago', weeks) ?? `${weeks}w`;
  const months = Math.floor(days / 30);
  return translate?.('{{count}}mo ago', months) ?? `${months}mo`;
}
