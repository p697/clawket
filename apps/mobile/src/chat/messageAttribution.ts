import type { MessageAttribution } from '@clawket/agent-protocol';
import { messageChannelName, sessionChannelAttribution } from '@clawket/inbox';

type AttributedMessage = {
  role: string;
  attribution?: MessageAttribution;
  sentLocally?: true;
};

export function messageSenderLabel(attribution: MessageAttribution): string {
  const sender = attribution.sender;
  return sender?.name || sender?.username || sender?.id || messageChannelName(attribution.channel);
}

/** Legacy unattributed direct chats retain their presentation. Ownership is local evidence only. */
export function isIncomingParticipant(message: AttributedMessage): boolean {
  return message.role === 'user' && !!message.attribution && !message.sentLocally;
}

/** Connection scope is supplied by the caller; never share a directory across connections. */
export function messageParticipantKey(attribution: MessageAttribution): string {
  return JSON.stringify([attribution.channel, attribution.accountId ?? '',
    attribution.sender?.id ?? null, attribution.sender?.id ? null : messageSenderLabel(attribution)]);
}

/** Text/time similarity must never merge two people or turn an inbound post into our own send. */
export function canMatchMessageAuthors(a: AttributedMessage, b: AttributedMessage): boolean {
  if (a.role !== 'user' || b.role !== 'user') return true;
  if ((a.sentLocally && isIncomingParticipant(b)) || (b.sentLocally && isIncomingParticipant(a))) return false;
  if (!a.attribution || !b.attribution) return !a.attribution && !b.attribution;
  return !!a.attribution.sender?.id && !!b.attribution.sender?.id
    && messageParticipantKey(a.attribution) === messageParticipantKey(b.attribution);
}

/** Upgrade an old cache without claiming any unknown channel participant is the viewer. */
export function restoreCachedAttribution<T extends AttributedMessage & { id: string }>(message: T, sessionKey: string): T {
  if (message.role !== 'user' || message.attribution || message.sentLocally) return message;
  if (/^usr_\d/.test(message.id)) return { ...message, sentLocally: true };
  const attribution = sessionChannelAttribution(sessionKey);
  return attribution ? { ...message, attribution } : message;
}
