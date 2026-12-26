import type { MessageAttribution } from '@clawket/agent-protocol';
import type { Text } from './say';
import type { Via } from './types';

const CHANNEL_NAMES: Readonly<Record<string, string>> = {
  slack: 'Slack', telegram: 'Telegram', discord: 'Discord', linear: 'Linear',
  whatsapp: 'WhatsApp', signal: 'Signal', imessage: 'iMessage',
  googlechat: 'Google Chat', msteams: 'Microsoft Teams', feishu: 'Feishu',
  webchat: 'Web Chat', matrix: 'Matrix', mattermost: 'Mattermost',
};

export function messageChannelName(channel: string): string {
  return CHANNEL_NAMES[channel] ?? channel;
}

/** Channels whose name depends on the reader's language. */
const CHANNEL_PHRASES: Readonly<Record<string, Text>> = {
  feishu: { say: 'name.channel.feishu' },
  lark: { say: 'name.channel.feishu' },
  wechat: { say: 'name.channel.wechat' },
  weixin: { say: 'name.channel.wechat' },
};

const own = <T>(names: Readonly<Record<string, T>>, id: string): T | undefined => (Object.hasOwn(names, id) ? names[id] : undefined);

/** Where a conversation outside is held, for a row of the inbox. */
export function viaOf(channel: string | undefined): Via | undefined {
  const id = channel?.trim().toLowerCase().replace(/^openclaw-/, '');
  if (!id) return undefined;
  return { id, name: own(CHANNEL_PHRASES, id) ?? own(CHANNEL_NAMES, id) ?? id.charAt(0).toUpperCase() + id.slice(1) };
}

/** Only validated, credential-free public image URLs may leave the adapter. */
export function publicAvatarUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash
      || Array.from(url.searchParams.keys()).some(key => /token|secret|key|signature|credential|auth/i.test(key))
      || /^(?:localhost|127\.|0\.|\[|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(url.hostname)
      || url.hostname.endsWith('.local')) return undefined;
    return url.href;
  } catch { return undefined; }
}

function attributionText(value: unknown, max = 200): string | undefined {
  if (typeof value !== 'string' || value.length > max) return undefined;
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim() || undefined;
}

function attributionIdentifier(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 512
    && value.trim() === value && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)
    ? value : undefined;
}

export function normalizeMessageAttribution(value: unknown): MessageAttribution | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const channel = attributionText(raw.channel, 64);
  if (!channel || !/^[a-z][a-z0-9_-]*$/i.test(channel)) return undefined;
  const sender = raw.sender && typeof raw.sender === 'object' && !Array.isArray(raw.sender)
    ? raw.sender as Record<string, unknown> : {};
  const normalizedSender = {
    id: attributionIdentifier(sender.id), name: attributionText(sender.name),
    username: attributionText(sender.username), avatarUrl: publicAvatarUrl(sender.avatarUrl),
    kind: sender.kind === 'human' || sender.kind === 'bot' || sender.kind === 'unknown' ? sender.kind : undefined,
  } satisfies NonNullable<MessageAttribution['sender']>;
  return {
    channel: channel.toLowerCase(), accountId: attributionIdentifier(raw.accountId),
    conversationId: attributionIdentifier(raw.conversationId), threadId: attributionIdentifier(raw.threadId),
    messageId: attributionIdentifier(raw.messageId),
    ...(Object.values(normalizedSender).some(Boolean) ? { sender: normalizedSender } : {}),
  };
}

/** Source-only fallback for older channel transcripts and device caches. */
export function sessionChannelAttribution(key: string): MessageAttribution | undefined {
  const linearSession = /^(?:agent:[^:]+:)?linear:([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(key);
  if (linearSession) return normalizeMessageAttribution({ channel: 'linear', conversationId: linearSession[1] });
  const match = /^(?:agent:[^:]+:)?([a-z][a-z0-9_-]*):(channel|group|direct|dm|issue|comment):(.+)$/i.exec(key);
  if (!match || ['cron', 'subagent', 'hook'].includes(match[1].toLowerCase())) return undefined;
  const [conversationId, threadId] = match[3].split(':thread:');
  return normalizeMessageAttribution({ channel: match[1], conversationId, threadId });
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Native metadata wins; mentions and free-form body text never identify the author. */
export function readGatewayMessageAttribution(key: string, value: Record<string, unknown>): MessageAttribution | undefined {
  if (value.role !== 'user') return undefined;
  const explicit = normalizeMessageAttribution(value.attribution);
  if (explicit) return explicit;
  const meta = record(value.__openclaw);
  const identity = record(meta.senderIdentity);
  const transport = record(meta.transport);
  const channel = attributionText(transport.channel, 64) ?? attributionText(identity.pluginId, 64);
  const fallback = sessionChannelAttribution(key);
  const nativeSender = {
    id: meta.senderId, name: attributionText(meta.senderName) ?? attributionText(value.senderLabel),
    username: meta.senderUsername,
    avatarUrl: meta.senderAvatarUrl ?? meta.senderProfileAvatarUrl,
    kind: identity.senderKind,
  };
  // OpenClaw stamps direct UI prompts with its built-in profile. It identifies
  // no other participant and proves no local send. Channel owners can be peers.
  if (!channel && !fallback && !nativeSender.name && !nativeSender.username
      && meta.senderIsOwner === true && nativeSender.id === 'gateway-owner'
      && identity.type === 'profile' && identity.id === nativeSender.id
      && Array.isArray(transport.clients) && transport.clients.some(client => record(client).mode === 'ui')) return undefined;
  // A web/client send inside a Slack session is not a Slack participant.
  if (channel && ['webchat', 'cli', 'gateway', 'internal'].includes(channel.toLowerCase())) {
    if (!meta.senderId && !meta.senderName && !value.senderLabel) return undefined;
    return normalizeMessageAttribution({ channel: 'webchat', sender: nativeSender });
  }
  if (!channel && !fallback && !nativeSender.id && !nativeSender.name && !nativeSender.username) return undefined;
  return normalizeMessageAttribution({
    ...fallback, channel: channel ?? fallback?.channel ?? 'webchat',
    accountId: identity.accountId ?? transport.accountId,
    conversationId: transport.conversationRef ?? fallback?.conversationId,
    threadId: transport.threadId ?? fallback?.threadId,
    messageId: transport.messageId,
    sender: nativeSender,
  });
}
