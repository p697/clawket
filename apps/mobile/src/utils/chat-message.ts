import i18next from 'i18next';
import { normalizeAttachmentMimeType } from '@clawket/agent-protocol';
import type { UiFileAttachment, UiMessage } from '../types/chat';
import { SessionInfo } from '../types';
import { stripAppDirectives } from './app-directives';
import { formatMessageText, isSilentReplyPrefixText, isSilentReplyText } from './message-display';

export {
  SILENT_REPLY_TOKEN,
  formatMessageText,
  formatPreviewLine,
  isSilentReplyPrefixText,
  isSilentReplyText,
  readMalformedToolName,
  sanitizeDisplayText,
  sanitizeSilentPreviewText,
  stripGatewayPrefixes,
} from './message-display';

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

export { stripAppDirectives };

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
