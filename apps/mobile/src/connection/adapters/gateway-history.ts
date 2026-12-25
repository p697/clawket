import { extractHistoryAttachments } from './gateway-attachments';
import { readGatewayMessageAttribution } from './gateway-message-attribution';
import { canMatchMessageAuthors, restoreCachedAttribution } from '../../chat/messageAttribution';
import {
  isHeartbeatPrompt,
  readMalformedToolName,
  stripCliResumeContext,
  stripOpenClawInputContext,
  stripOpenClawMediaDirectives,
} from '@clawket/inbox';
import type { ChatMessage } from '@clawket/agent-protocol';
import { ChatCacheService, type CachedMessage } from '../../services/chat-cache';
import { stableMessageId } from '../../utils/chat-message';

/** What this app gives a message as its identity: 3.x screens a time and a random part, the 4.0 client its nonce. */
const SEND_IDENTITY = /^(?:\d{13}_[a-z0-9]{1,8}|[A-Za-z0-9_-]{16,64})$/;
/** OpenClaw persists the user row of a send under its identity with this ending. */
const USER_ROW = ':user';

function sendIdentityOfRow(key: string | undefined): string | undefined {
  const identity = key?.endsWith(USER_ROW) ? key.slice(0, -USER_ROW.length) : '';
  return SEND_IDENTITY.test(identity) ? identity : undefined;
}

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

export function mapGatewayHistoryMessage(
  sessionKey: string,
  value: unknown,
  index: number,
): ChatMessage | null {
  if (!isRecord(value)) return null;
  const role = normalizeRole(value.role);
  const timestampMs = normalizeTimestamp(value.timestampMs ?? value.timestamp ?? value.ts);
  const content = value.content;
  const rawKey = readNonEmptyString(value.idempotencyKey)
    ?? (isRecord(value.__openclaw) ? readNonEmptyString(value.__openclaw.idempotencyKey) : undefined);
  // Normalize only the shape of our send identities with explicit OpenClaw metadata;
  // any other external/Hermes identity remains opaque.
  const idempotencyKey = role === 'user' && isRecord(value.__openclaw)
    ? sendIdentityOfRow(rawKey) ?? rawKey : rawKey;
  const id = readNonEmptyString(value.id)
    || readNonEmptyString(value.messageId)
    || (isRecord(value.__openclaw) ? readNonEmptyString(value.__openclaw.id) : undefined)
    || `${sessionKey}:history:${timestampMs ?? 'unknown'}:${index}`;
  // OpenClaw projects its transcript reset and compaction boundaries as one-word
  // system rows ("Reset", "Compaction"); only that structured kind becomes a
  // known notice, and other system text stays verbatim.
  const boundaryNotice = role === 'system' ? readOpenClawBoundaryNotice(value.__openclaw) : undefined;
  const message: ChatMessage = {
    id,
    role,
    text: boundaryNotice ?? (role === 'user' && isRecord(value.__openclaw) && value.__openclaw.importedFrom === 'claude-cli'
      ? stripOpenClawInputContext(stripCliResumeContext(extractHistoryText(content))) : extractHistoryText(content)),
    ...(timestampMs !== undefined ? { timestampMs } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    ...(readNonEmptyString(value.provider) ? { provider: readNonEmptyString(value.provider) } : {}),
    ...(readNonEmptyString(value.model) ? { model: readNonEmptyString(value.model) } : {}),
  };
  const malformedTool = role === 'assistant' && isRecord(value.__openclaw)
    && value.__openclaw.importedFrom === 'claude-cli' ? readMalformedToolName(message.text) : undefined;
  if (malformedTool && message.text.trimEnd().endsWith('</function_results>')) {
    return { ...message, role: 'tool', text: '', tool: {
      name: malformedTool, callId: `unverified:${id}`, status: 'unknown', input: message.text,
    } };
  }
  const attribution = readGatewayMessageAttribution(sessionKey, value);
  if (attribution) message.attribution = attribution;
  const usage = normalizeUsage(value.usage);
  if (usage) message.usage = usage;
  const attachments = extractHistoryAttachments(content);
  if (attachments.length > 0) message.attachments = attachments;
  const tool = extractHistoryTool(value, content, role);
  if (tool) message.tool = tool;
  return message;
}

type PlacedHistoryRow = Readonly<{ value: unknown; index: number }>;

/**
 * OpenClaw sorts `chat.history` by message time, but writes a reset or
 * compaction boundary while handling the message that triggered it, after that
 * message's own (sender) time. Its transcript position still comes first
 * (recorded 2026-10-02: reset rawSeq 3843, the user's message 3844). Put a
 * boundary back before the rows that follow it in the same transcript, one
 * millisecond ahead of them so the time-ordered history merge agrees. Rows keep
 * their wire index for fallback IDs.
 */
function placeTranscriptBoundaries(values: unknown[]): PlacedHistoryRow[] {
  const rows: PlacedHistoryRow[] = values.map((value, index) => ({ value, index }));
  for (let current = 0; current < rows.length; current += 1) {
    const boundary = rows[current]!.value;
    if (!isRecord(boundary) || boundary.role !== 'system' || !readOpenClawBoundaryNotice(boundary.__openclaw)) continue;
    const position = readTranscriptPosition(boundary);
    if (!position) continue;
    let target = current;
    while (target > 0) {
      const earlier = readTranscriptPosition(rows[target - 1]!.value);
      if (!earlier || earlier.source !== position.source || earlier.rawSeq <= position.rawSeq) break;
      target -= 1;
    }
    if (target === current) continue;
    const following = rows[target]!.value;
    const followingTimestamp = normalizeTimestamp(isRecord(following) ? following.timestamp : undefined);
    const timestamp = followingTimestamp === undefined
      ? normalizeTimestamp(boundary.timestamp)
      : Math.min(normalizeTimestamp(boundary.timestamp) ?? Number.POSITIVE_INFINITY, followingTimestamp - 1);
    const [moved] = rows.splice(current, 1);
    rows.splice(target, 0, { index: moved!.index, value: timestamp === undefined ? boundary : { ...boundary, timestamp } });
  }
  return rows;
}

function readTranscriptPosition(value: unknown): Readonly<{ source: string; rawSeq: number }> | undefined {
  if (!isRecord(value) || !isRecord(value.__openclaw) || !isRecord(value.__openclaw.transcriptPosition)) return undefined;
  const { source, rawSeq } = value.__openclaw.transcriptPosition;
  return typeof source === 'string' && typeof rawSeq === 'number' && Number.isFinite(rawSeq) ? { source, rawSeq } : undefined;
}

/** The Agent's last row of a run. The Gateway counts the same two reasons as completed. */
function endsRun(value: unknown): boolean {
  if (!isRecord(value) || value.role !== 'assistant') return false;
  if (typeof value.stopReason === 'string') return value.stopReason === 'stop' || value.stopReason === 'length';
  return !Array.isArray(value.content)
    || !value.content.some(block => isRecord(block) && /^tool_?(?:call|use)$/i.test(String(block.type)));
}

/** CLI history may coalesce tool calls and results inside assistant/user content. */
export function mapGatewayHistoryMessages(sessionKey: string, values: unknown[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const names = new Map<string, string>();
  const read = ({ value, index }: PlacedHistoryRow): void => {
    if (!isRecord(value) || !Array.isArray(value.content)
        || (value.role !== 'assistant' && value.role !== 'user')) {
      const mapped = mapGatewayHistoryMessage(sessionKey, value, index);
      if (mapped) messages.push(mapped);
      return;
    }
    const typeOf = (block: unknown) => isRecord(block) ? String(block.type ?? '').toLowerCase().replace(/_/g, '') : '';
    const hasTools = value.content.some(block => ['toolcall', 'tooluse', 'toolresult'].includes(typeOf(block)));
    if (!hasTools) {
      const mapped = mapGatewayHistoryMessage(sessionKey, value, index);
      if (mapped) messages.push(mapped);
      return;
    }
    const base = mapGatewayHistoryMessage(sessionKey, { ...value, content: [] }, index)!;
    const plain = value.content.filter(block => !['toolcall', 'tooluse', 'toolresult'].includes(typeOf(block)));
    if (plain.length) {
      const mapped = mapGatewayHistoryMessage(sessionKey, { ...value, content: plain }, index);
      if (mapped) messages.push(mapped);
    }
    value.content.forEach((block, blockIndex) => {
      if (!isRecord(block)) return;
      const type = typeOf(block);
      const callId = readNonEmptyString(block.tool_use_id) ?? readNonEmptyString(block.toolCallId)
        ?? readNonEmptyString(block.tool_call_id) ?? readNonEmptyString(block.id);
      if (!callId) return;
      if (type === 'toolcall' || type === 'tooluse') {
        const name = readNonEmptyString(block.name) ?? readNonEmptyString(block.toolName) ?? 'tool';
        names.set(callId, name);
        const mapped = mapGatewayHistoryMessage(sessionKey, { ...value, role: 'assistant',
          id: `${base.id}:call:${blockIndex}`, content: [{ ...block, type: 'toolCall', id: callId, name }] }, index);
        if (mapped) messages.push(mapped);
      } else if (type === 'toolresult') {
        const mapped = mapGatewayHistoryMessage(sessionKey, { ...value, role: 'toolResult',
          id: `${base.id}:result:${blockIndex}`, toolCallId: callId,
          toolName: readNonEmptyString(block.name) ?? names.get(callId) ?? 'tool',
          content: block.content ?? block.output ?? block.result ?? '',
          isError: block.is_error === true || block.isError === true,
        }, index);
        if (mapped) messages.push(mapped);
      }
    });
  };
  let heartbeat: 'runs' | 'over' | undefined;
  for (const row of placeTranscriptBoundaries(values)) {
    const first = messages.length;
    read(row);
    // The Gateway leaves the prompt of a heartbeat out and marks the row after it. When the heartbeat left no
    // row of its own, that is the next prompt. Prompts of other work, such as a sub-agent that is done, it leaves
    // out without a mark, so what follows a finished heartbeat is told apart here.
    const opening = messages[first];
    if (opening?.role === 'user') heartbeat = isHeartbeatPrompt(opening.text) ? 'runs' : undefined;
    else if (opening && isRecord(row.value) && isRecord(row.value.__openclaw)
      && row.value.__openclaw.turnBoundary === true) {
      messages[first] = { ...opening, heartbeat: true };
      heartbeat = 'runs';
    } else if (opening && heartbeat === 'over') {
      messages[first] = { ...opening, heartbeat: false };
      heartbeat = undefined;
    }
    if (heartbeat && endsRun(row.value)) heartbeat = 'over';
  }
  return messages;
}

/** OpenClaw CLI imports can persist both tool-separated text and a final rollup. */
export function preserveOpenClawCliHistorySegments(
  sessionKey: string, values: unknown[], messages: ChatMessage[],
): ChatMessage[] {
  const redundantIds = new Set<string>();
  // A resumed CLI can echo the just-persisted mobile input into chat.history.
  // Require adjacent wire rows, our send identity, an exact resume envelope,
  // text-only content and a bounded forward timestamp; never dedupe by text alone.
  values.forEach((value, index) => {
    const previous = values[index - 1];
    if (!isRecord(value) || !isRecord(previous)) return;
    const meta = isRecord(value.__openclaw) ? value.__openclaw : {};
    const original = mapGatewayHistoryMessage(sessionKey, previous, index - 1);
    const echo = mapGatewayHistoryMessage(sessionKey, value, index);
    const textOnly = (content: unknown) => typeof content === 'string'
      || (Array.isArray(content) && content.every(block => isRecord(block) && block.type === 'text'));
    if (original?.role !== 'user' || echo?.role !== 'user'
      || !isRecord(previous.__openclaw) || previous.__openclaw.importedFrom
      || !original.idempotencyKey || !SEND_IDENTITY.test(original.idempotencyKey)
      || meta.importedFrom !== 'claude-cli' || !readNonEmptyString(meta.cliSessionId)
      || !(readNonEmptyString(value.id) || readNonEmptyString(meta.id))
      || echo.idempotencyKey || !textOnly(previous.content) || !textOnly(value.content)
      || original.timestampMs === undefined || echo.timestampMs === undefined
      || echo.timestampMs < original.timestampMs || echo.timestampMs - original.timestampMs > 60_000) return;
    const raw = extractHistoryText(value.content);
    const prompt = stripOpenClawInputContext(stripCliResumeContext(raw));
    if (prompt !== raw && prompt.trim() && prompt.trim() === original.text.trim()) {
      redundantIds.add(echo.id);
      redundantIds.add(stableMessageId('user', echo.timestampMs, raw));
    }
  });
  const finalMetadata = new Map<string, ChatMessage>();
  let userSendKey: string | undefined;
  let cliSessionId: string | undefined;
  let segments: ChatMessage[] = [];
  const normalized = (text: string) => text.replace(/\s+/g, ' ').trim();
  values.forEach((value, index) => {
    if (!isRecord(value)) return;
    const meta = isRecord(value.__openclaw) ? value.__openclaw : {};
    const message = mapGatewayHistoryMessage(sessionKey, value, index);
    if (!message) return;
    if (redundantIds.has(message.id)) return;
    if (value.role === 'user' && message.text.trim()) {
      userSendKey = readNonEmptyString(meta.idempotencyKey)?.replace(/:user$/, '');
      cliSessionId = undefined;
      segments = [];
      return;
    }
    if (value.role !== 'assistant') return;
    if (meta.importedFrom === 'claude-cli') {
      const source = readNonEmptyString(meta.cliSessionId);
      if (cliSessionId && cliSessionId !== source) segments = [];
      cliSessionId = source;
      if (message.role === 'assistant' && message.text.trim()) segments.push(message);
      return;
    }
    const textOnly = typeof value.content === 'string' || (Array.isArray(value.content)
      && value.content.every(block => isRecord(block) && block.type === 'text'));
    const managed = message.attachments?.length && message.attachments.every(a => a.artifactId);
    const deliveryOnly = managed && Array.isArray(value.content) && value.content.every(block => isRecord(block)
      && (block.type === 'text' || extractHistoryAttachments([block]).some(a => a.artifactId)));
    const comparable = (text: string) => normalized(managed ? stripOpenClawMediaDirectives(text) : text);
    if (userSendKey && cliSessionId && segments.length && (textOnly || deliveryOnly)
      && value.provider === 'claude-cli' && meta.idempotencyKey === `cli-assistant:${userSendKey}`
      && comparable(message.text) === comparable(segments.map(segment => segment.text).join('\n\n'))) {
      redundantIds.add(message.id);
      if (managed) {
        // Exact native run provenance retires the stripped, optimistic live final too.
        for (const cached of messages) if (cached.id === `final_${userSendKey}`
          && cached.role === 'assistant' && comparable(cached.text) === comparable(message.text)) redundantIds.add(cached.id);
      }
      finalMetadata.set(segments[segments.length - 1].id, message);
    }
    segments = [];
  });
  return messages.filter(message => !redundantIds.has(message.id)).map(message => {
    const final = finalMetadata.get(message.id);
    return final ? { ...message, usage: final.usage ?? message.usage,
      ...(final.attachments?.some(a => a.artifactId) ? {
        text: stripOpenClawMediaDirectives(message.text).trim(),
        attachments: final.attachments, idempotencyKey: final.idempotencyKey,
      } : {}),
    } : message;
  });
}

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

function extractHistoryText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(isRecord)
    .filter((block) => block.type === 'text' || block.type === 'content')
    .map((block) => typeof block.artifactDisplayText === 'string' ? block.artifactDisplayText : typeof block.text === 'string' ? block.text : '')
    .join('');
}


function extractHistoryTool(
  message: Record<string, unknown>,
  content: unknown,
  role: ChatMessage['role'],
): ChatMessage['tool'] | undefined {
  if (role === 'tool') {
    const hasError = message.isError === true || Boolean(message.error);
    const callId = readNonEmptyString(message.toolCallId)
      ?? readNonEmptyString(message.tool_call_id)
      ?? readNonEmptyString(message.id);
    const durationMs = readFiniteNumber(message.toolDurationMs);
    const startedAtMs = readFiniteNumber(message.toolStartedAt);
    const finishedAtMs = readFiniteNumber(message.toolFinishedAt);
    return {
      name: readNonEmptyString(message.toolName)
        ?? readNonEmptyString(message.name)
        ?? readNonEmptyString(message.tool)
        ?? 'tool',
      status: hasError ? 'error' : 'success',
      ...(callId ? { callId } : {}),
      ...(message.toolArgs !== undefined
        ? { input: message.toolArgs }
        : message.args !== undefined
          ? { input: message.args }
          : message.input !== undefined
            ? { input: message.input }
            : {}),
      ...(message.output !== undefined
        ? { output: message.output }
        : message.result !== undefined
          ? { output: message.result }
          : message.toolOutput !== undefined
            ? { output: message.toolOutput }
          : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(startedAtMs !== undefined ? { startedAtMs } : {}),
      ...(finishedAtMs !== undefined ? { finishedAtMs } : {}),
    };
  }
  if (role !== 'assistant' || !Array.isArray(content)) return undefined;
  const toolCall = content.find((block) => (
    isRecord(block) && String(block.type ?? '').toLowerCase() === 'toolcall'
  ));
  if (!isRecord(toolCall)) return undefined;
  const callId = readNonEmptyString(toolCall.toolCallId)
    ?? readNonEmptyString(toolCall.tool_call_id)
    ?? readNonEmptyString(toolCall.id);
  return {
    name: readNonEmptyString(toolCall.toolName)
      ?? readNonEmptyString(toolCall.name)
      ?? readNonEmptyString(toolCall.tool)
      ?? 'tool',
    status: 'running',
    ...(callId ? { callId } : {}),
    ...(toolCall.arguments !== undefined
      ? { input: toolCall.arguments }
      : toolCall.args !== undefined
        ? { input: toolCall.args }
        : toolCall.input !== undefined
          ? { input: toolCall.input }
        : {}),
  };
}

/** The fixed notice `localizeAgentSystemNotice` translates for an OpenClaw boundary. */
function readOpenClawBoundaryNotice(meta: unknown): string | undefined {
  if (!isRecord(meta)) return undefined;
  if (meta.kind === 'reset') return 'Session reset';
  if (meta.kind === 'compaction') return 'Context compacted';
  return undefined;
}

function normalizeRole(value: unknown): ChatMessage['role'] {
  if (value === 'user' || value === 'assistant' || value === 'system' || value === 'tool') return value;
  if (value === 'toolResult') return 'tool';
  return 'system';
}

function normalizeTimestamp(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value > 0 && value < 10_000_000_000 ? value * 1_000 : value;
}

function normalizeUsage(value: unknown): ChatMessage['usage'] | undefined {
  if (!isRecord(value)) return undefined;
  const usage = {
    input: readFiniteNumber(value.input),
    output: readFiniteNumber(value.output),
    cacheRead: readFiniteNumber(value.cacheRead),
    cacheWrite: readFiniteNumber(value.cacheWrite),
    total: readFiniteNumber(value.total),
    costUsd: readFiniteNumber(value.costUsd),
  };
  return Object.values(usage).some((entry) => entry !== undefined) ? usage : undefined;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
