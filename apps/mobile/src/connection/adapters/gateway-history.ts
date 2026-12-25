import { canMatchMessageAuthors, restoreCachedAttribution } from '../../chat/messageAttribution';
import { mapGatewayHistoryMessages, sendIdentityOfRow, stableMessageId, stripCliResumeContext } from '@clawket/inbox';
import type { ChatMessage } from '@clawket/agent-protocol';
import { ChatCacheService, type CachedMessage } from '../../services/chat-cache';

export type GatewayHistoryCache = {
  load(
    connectionId: string,
    agentId: string,
    sessionKey: string,
    limit: number,
  ): Promise<ChatMessage[]>;
};

// Cache-only provenance; never sent over the wire. Some older Gateways supply
// page-relative fallback IDs, so keep the original projected row ID as well.
type CachedHistoryMessage = ChatMessage & { cacheRowId?: string; sendUncertain?: boolean };

export const DEFAULT_GATEWAY_HISTORY_CACHE: GatewayHistoryCache = {
  async load(connectionId, agentId, sessionKey, limit) {
    const page = await ChatCacheService.getTimelinePage(connectionId, agentId, sessionKey, {
      pageSize: limit,
    });
    return page.messages.map(message => cachedMessageToChatMessage(restoreCachedAttribution(message, sessionKey)));
  },
};

export function normalizeToolCallAliases(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).slice(0, 512)
    .filter((entry): entry is [string, string] => entry[0].length > 0 && entry[0].length <= 256
      && typeof entry[1] === 'string' && entry[1].length > 0 && entry[1].length <= 256));
}

export function mergeGatewayHistory(
  remoteMessages: ChatMessage[],
  cachedMessages: ChatMessage[],
  options?: { openclawUserEchoes?: boolean; hermesToolAliases?: unknown; hermesUserPresentation?: boolean },
): ChatMessage[] {
  const comparableText = (message: ChatMessage) => options?.hermesUserPresentation && message.role === 'user'
    ? message.text.replace(/^Use the installed skill "([A-Za-z0-9][A-Za-z0-9._/-]{0,127})" for this request\. Read its instructions with skill_view before proceeding\.(?=\s|$)/, (_, name: string) => `$${name}`)
    : message.text;
  if (isRecord(options?.hermesToolAliases)) {
    const aliases = new Map(Object.entries(normalizeToolCallAliases(options.hermesToolAliases)));
    cachedMessages = cachedMessages.map(message => {
      const callId = message.tool?.callId && aliases.get(message.tool.callId);
      return callId && remoteMessages.some(remote => remote.tool?.callId === callId
        && remote.role === message.role && remote.tool.name === message.tool?.name)
        ? { ...message, tool: { ...message.tool!, callId } } : message;
    });
  }
  if (options?.openclawUserEchoes) {
    cachedMessages = cachedMessages.map((message) => {
      const identity = message.role === 'user' ? sendIdentityOfRow(message.idempotencyKey) : undefined;
      return identity ? { ...message, idempotencyKey: identity } : message;
    });
  }
  const unique = (messages: ChatMessage[]) => {
    const seen = new Set<string>();
    return messages.filter((message) => {
      if (seen.has(message.id)) return false;
      seen.add(message.id);
      return true;
    });
  };
  remoteMessages = unique(remoteMessages);
  cachedMessages = unique(cachedMessages);
  if (cachedMessages.length === 0) return remoteMessages;
  if (remoteMessages.length === 0) return cachedMessages;

  // A persisted echo can omit image bytes. Recover local attachments only by
  // exact send identity, never by caption/time (two sends may share both).
  remoteMessages = remoteMessages.map((remote) => {
    if (remote.role !== 'user' || !remote.idempotencyKey || remote.attachments?.length) return remote;
    const local = cachedMessages.find((cached) => cached.role === 'user'
      && cached.idempotencyKey === remote.idempotencyKey && cached.attachments?.length);
    return local ? { ...remote, attachments: local.attachments } : remote;
  });
  // Own-send provenance survives a canonical echo only through exact send identity.
  remoteMessages = remoteMessages.map(remote => {
    if (remote.role !== 'user' || !remote.idempotencyKey) return remote;
    const own = cachedMessages.find(cached => cached.role === 'user' && cached.sentLocally
      && cached.idempotencyKey === remote.idempotencyKey);
    return own ? { ...remote, sentLocally: true as const } : remote;
  });
  const remoteIds = new Set(remoteMessages.map((message) => message.id));
  const remoteIdempotencyKeys = new Set(
    remoteMessages
      .map((message) => message.idempotencyKey)
      .filter((value): value is string => Boolean(value)),
  );
  const remoteTimestamps = remoteMessages
    .map((message) => message.timestampMs)
    .filter((value): value is number => typeof value === 'number');
  const earliestRemoteTimestamp = remoteTimestamps.length > 0
    ? Math.min(...remoteTimestamps)
    : undefined;
  const precedingUsers = (messages: ChatMessage[]) => {
    let user: ChatMessage | undefined;
    return messages.map(message => {
      if (message.role === 'user') user = message;
      return user;
    });
  };
  const remoteUsers = precedingUsers(remoteMessages);
  const cachedUsers = precedingUsers(cachedMessages);
  const sameUserTurn = (cached: ChatMessage | undefined, remote: ChatMessage | undefined) => {
    // A truncated page can omit its user anchor. Keep the existing bounded
    // fallback there; known different turns must never acknowledge each other.
    if (!cached || !remote) return true;
    if (cached.idempotencyKey && remote.idempotencyKey) return cached.idempotencyKey === remote.idempotencyKey;
    if (cached.id === remote.id) return true;
    if (!canMatchMessageAuthors(cached, remote)) return false;
    if (comparableText(cached) !== comparableText(remote) || remote.timestampMs === undefined) return false;
    const rowId = (cached as CachedHistoryMessage).cacheRowId ?? cached.id;
    return rowId === stableMessageId('user', remote.timestampMs, remote.text)
      || (cached.timestampMs !== undefined && Math.abs(cached.timestampMs - remote.timestampMs) <= 2_000);
  };
  const matchedRemote = new Set<number>();
  // The server row that confirmed each dropped cache row, for anchoring below.
  const confirmedBy = new Map<number, ChatMessage>();
  const confirm = (cachedIndex: number, remote: ChatMessage | undefined) => {
    if (remote) confirmedBy.set(cachedIndex, remote);
    return false;
  };
  const optimisticCacheTail = cachedMessages.filter((message, cachedIndex) => {
    if (remoteIds.has(message.id)) return confirm(cachedIndex, remoteMessages.find(remote => remote.id === message.id));
    if (message.tool?.callId && remoteMessages.some((remote) => remote.tool?.callId === message.tool?.callId
      && remote.role === message.role)) {
      return confirm(cachedIndex, remoteMessages.find(remote => remote.tool?.callId === message.tool?.callId
        && remote.role === message.role));
    }
    if (message.idempotencyKey && remoteIdempotencyKeys.has(message.idempotencyKey)) {
      return confirm(cachedIndex, remoteMessages.find(remote => remote.idempotencyKey === message.idempotencyKey));
    }
    // Local optimistic IDs/timestamps differ from the Gateway's persisted IDs.
    // Match copies one-to-one so a repeated user message is never collapsed.
    const cacheRowId = (message as CachedHistoryMessage).cacheRowId ?? message.id;
    const optimisticUser = message.role === 'user' && /^usr_\d+/.test(cacheRowId);
    // A live final can already have been projected into an h_ row before it
    // reaches disk. Its retained source ID still identifies the optimistic
    // message; the display row ID alone loses that provenance on cold start.
    const optimisticAssistant = message.role === 'assistant'
      && [cacheRowId, message.id].some(id => /^(final_|abort_|stream_segment_)/.test(id));
    // Old cache-only finals were parsed again as history, baking the local
    // completion time into a fresh h_ ID. They have no authoritative source ID.
    const legacyProjectedAssistant = message.role === 'assistant'
      && message.id === cacheRowId && /^h_assistant_/.test(cacheRowId);
    const optimistic = optimisticUser || optimisticAssistant;
    const confirmedCopy = cacheRowId.startsWith('h_') || optimisticAssistant;
    // A stopped run keeps only what arrived before Stop; the transcript's interrupted
    // reply in the same user turn starts with it and began before the stop.
    const abortSnapshot = message.role === 'assistant' && message.text.trim().length > 0
      && [cacheRowId, message.id].some(id => id.startsWith('abort_'));
    const canonicalIndex = remoteMessages.findIndex((remote, index) => (
      (!optimistic || !matchedRemote.has(index))
      && (message.role !== 'assistant' || sameUserTurn(cachedUsers[cachedIndex], remoteUsers[index]))
      && (optimisticUser || confirmedCopy)
      && remote.role === message.role
      && canMatchMessageAuthors(message, remote)
      && !(remote.idempotencyKey && message.idempotencyKey && remote.idempotencyKey !== message.idempotencyKey)
      && (comparableText(remote) === comparableText(message)
        || (abortSnapshot && remote.text.trimStart().startsWith(message.text.trim())))
      && (remote.text.length > 0 || Boolean(remote.tool?.callId && remote.tool.callId === message.tool?.callId))
      && typeof remote.timestampMs === 'number'
      && typeof message.timestampMs === 'number'
      // Older caches kept the projected server ID but a live display timestamp.
      // Recover that exact identity without widening text-only time matching.
      && (cacheRowId === stableMessageId(remote.role, remote.timestampMs, remote.text)
        || Math.abs(remote.timestampMs - message.timestampMs) <= (optimistic ? 60_000 : 2_000)
        || (legacyProjectedAssistant && cachedUsers[cachedIndex] && remoteUsers[index]
          && Math.abs(remote.timestampMs - message.timestampMs) <= 60_000)
        || (abortSnapshot && cachedUsers[cachedIndex] && remoteUsers[index]
          && remote.timestampMs <= message.timestampMs))
      && (!message.tool || remote.tool?.callId === message.tool.callId)
      && (!message.attachments?.length || remote.attachments?.length === message.attachments.length)
    ));
    if (canonicalIndex >= 0) {
      if (optimistic) matchedRemote.add(canonicalIndex);
      return confirm(cachedIndex, remoteMessages[canonicalIndex]);
    }
    return earliestRemoteTimestamp === undefined
      || message.timestampMs === undefined
      || message.timestampMs >= earliestRemoteTimestamp;
  });

  // Untimed cached activity predates the authoritative snapshot. Appending it
  // after new replies made old tools look newest on every reconciliation.
  const untimed = optimisticCacheTail.filter((message) => message.timestampMs === undefined);
  const timed = optimisticCacheTail.filter((message) => message.timestampMs !== undefined);
  const merged = [...untimed, ...remoteMessages, ...timed]
    .map((message, index) => ({ message, index }))
    .sort((left, right) => {
      const leftTimestamp = left.message.timestampMs;
      const rightTimestamp = right.message.timestampMs;
      if (leftTimestamp === undefined && rightTimestamp === undefined) return left.index - right.index;
      if (leftTimestamp === undefined) return -1;
      if (rightTimestamp === undefined) return 1;
      return leftTimestamp - rightTimestamp || left.index - right.index;
    })
    .map(({ message }) => message);

  // A tool step the transcript never recorded (the provider ran it itself)
  // stays before the confirmed row that followed it on screen: that reply is
  // stamped with its response start, earlier than the step's own clock.
  const retained = new Set(optimisticCacheTail);
  const anchoredTools = new Map<ChatMessage, ChatMessage>();
  cachedMessages.forEach((message, cachedIndex) => {
    if (message.role !== 'tool' || !retained.has(message)) return;
    let next = cachedIndex + 1;
    while (cachedMessages[next]?.role === 'tool' && retained.has(cachedMessages[next]!)) next++;
    const anchor = confirmedBy.get(next);
    if (anchor) anchoredTools.set(message, anchor);
  });
  if (anchoredTools.size === 0) return merged;
  const ordered = merged.filter(message => !anchoredTools.has(message));
  for (const [tool, anchor] of anchoredTools) {
    const at = ordered.indexOf(anchor);
    ordered.splice(at < 0 ? ordered.length : at, 0, tool);
  }
  return ordered;
}

function cachedMessageToChatMessage(message: CachedMessage): CachedHistoryMessage {
  const timestampMs = message.timestampMs ?? message.toolFinishedAt ?? message.toolStartedAt;
  const attachments: NonNullable<ChatMessage['attachments']> = [
    ...(message.artifactAttachments ?? []),
    ...(message.imageUris ?? []).map((uri) => ({
      type: 'image' as const,
      mimeType: 'image/*',
      uri,
    })),
    ...(message.fileAttachments ?? []).map((file) => ({
      type: 'file' as const,
      mimeType: file.mimeType,
      ...(file.uri ? { uri: file.uri } : {}),
      ...(file.fileName ? { name: file.fileName } : {}),
    })),
  ];
  return {
    id: readNonEmptyString(message.historyMessageId) ?? message.id,
    cacheRowId: message.id,
    ...(message.sendUncertain ? { sendUncertain: true } : {}),
    role: message.role,
    ...(message.attribution ? { attribution: message.attribution } : {}),
    ...(message.sentLocally ? { sentLocally: true as const } : {}),
    text: message.role === 'user' ? stripCliResumeContext(message.text) : message.text,
    ...(timestampMs !== undefined ? { timestampMs } : {}),
    ...(message.idempotencyKey ? { idempotencyKey: message.idempotencyKey } : {}),
    ...(message.modelLabel ? { model: message.modelLabel } : {}),
    ...(message.usage
      ? {
          usage: {
            input: message.usage.inputTokens,
            output: message.usage.outputTokens,
            cacheRead: message.usage.cacheReadTokens,
            cacheWrite: message.usage.cacheWriteTokens,
            total: message.usage.totalTokens,
          },
        }
      : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(message.toolName
      ? {
          tool: {
            name: message.toolName,
            status: message.toolStatus ?? 'success',
            callId: message.id.replace(/^tool(?:call|result)_/, ''),
            summary: message.toolSummary,
            input: message.toolArgs,
            output: message.toolDetail,
            durationMs: message.toolDurationMs,
            startedAtMs: message.toolStartedAt,
            finishedAtMs: message.toolFinishedAt,
          },
        }
      : {}),
  };
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
