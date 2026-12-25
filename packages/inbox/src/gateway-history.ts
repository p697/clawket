import type { ChatMessage } from '@clawket/agent-protocol';
import { extractHistoryAttachments } from './gateway-attachments';
import { readGatewayMessageAttribution } from './message-attribution';
import { readMalformedToolName } from './message-display';
import { isHeartbeatPrompt, stripCliResumeContext, stripOpenClawInputContext } from './spoken';

/** What a client of ours gives a message as its identity: 3.x screens a time and a random part, 4.0 its nonce. */
const SEND_IDENTITY = /^(?:\d{13}_[a-z0-9]{1,8}|[A-Za-z0-9_-]{16,64})$/;
/** OpenClaw persists the user row of a send under its identity with this ending. */
const USER_ROW = ':user';

export const isSendIdentity = (key: string | undefined): key is string => key !== undefined && SEND_IDENTITY.test(key);

export function sendIdentityOfRow(key: string | undefined): string | undefined {
  const identity = key?.endsWith(USER_ROW) ? key.slice(0, -USER_ROW.length) : undefined;
  return isSendIdentity(identity) ? identity : undefined;
}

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
export function endsGatewayRun(value: unknown): boolean {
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
    if (heartbeat && endsGatewayRun(row.value)) heartbeat = 'over';
  }
  return messages;
}

/** The text blocks of a history row, joined. */
export function extractHistoryText(content: unknown): string {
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
