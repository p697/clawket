import type { AgentEventPayload, ChatEventPayload } from '../../types';
import { gatewayMessageText, isSilentReplyPrefixText, OpenClawReplies } from '@clawket/inbox';
import type { HeadlessReply } from './headless-replies';
import type { GatewayProtocolEvents } from './types';

type Emit = <K extends keyof GatewayProtocolEvents>(
  event: K,
  payload: GatewayProtocolEvents[K],
) => void;

export type RoutedEventResult = {
  pairingResolution?: GatewayProtocolEvents['pairingResolved'];
  terminalSessionChange?: boolean;
  /** Text was added to a reply whose beginning never reached this connection. */
  headlessReply?: HeadlessReply;
};

/** A heartbeat whose chat event never comes must not be remembered for ever. */
const MAX_HEARTBEAT_RUNS = 64;

/**
 * `heartbeatRuns` and `replies` belong to the connection. A heartbeat's own chat
 * event says nothing about being one, so its run ID is remembered from the agent
 * events that come before it.
 */
export function routeGatewayEvent(
  event: string,
  payload: unknown,
  emit: Emit,
  now: () => number,
  heartbeatRuns: Set<string> = new Set(),
  replies: OpenClawReplies = new OpenClawReplies(),
): RoutedEventResult {
  switch (event) {
    case 'chat':
      return routeChatEvent(payload as ChatEventPayload, emit, now, heartbeatRuns, replies);
    case 'agent':
      return routeAgentEvent(payload as AgentEventPayload, emit, now, heartbeatRuns, replies);
    case 'exec.approval.requested':
      if (isRecord(payload)) {
        emit('execApprovalRequested', payload as GatewayProtocolEvents['execApprovalRequested']);
      }
      return {};
    case 'exec.approval.resolved':
      if (isRecord(payload)) {
        emit('execApprovalResolved', payload as GatewayProtocolEvents['execApprovalResolved']);
      }
      return {};
    case 'plugin.approval.requested':
      emit('pluginApprovalRequested', { record: payload });
      return {};
    case 'plugin.approval.resolved': {
      const resolved = isRecord(payload) ? payload : {};
      const id = readString(resolved.id);
      if (id) emit('pluginApprovalResolved', { id, decision: readString(resolved.decision) ?? 'expired' });
      return {};
    }
    case 'question.requested':
      emit('questionRequested', { record: payload });
      return {};
    case 'question.resolved': {
      const id = isRecord(payload) ? readString(payload.id) : undefined;
      if (id) emit('questionResolved', { id });
      return {};
    }
    case 'device.pair.requested':
    case 'node.pair.requested': {
      const requested = isRecord(payload) ? payload : {};
      const requestId = readString(requested.requestId);
      if (!requestId) return {};
      emit('pairApprovalRequested', {
        requestId,
        target: event === 'node.pair.requested' ? 'node' : 'device',
        displayName: readString(requested.displayName) ?? null,
        platform: readString(requested.platform) ?? null,
        ts: readNumber(requested.ts) ?? now(),
      });
      return {};
    }
    case 'seq.gap': {
      const gap = isRecord(payload) ? payload : {};
      emit('seqGap', {
        sessionKey: readString(gap.sessionKey),
        fromSeq: readNumber(gap.fromSeq),
        toSeq: readNumber(gap.toSeq),
      });
      return {};
    }
    case 'sessions.changed': {
      const record = isRecord(payload) ? payload : {};
      const sessions = Array.isArray(payload)
        ? payload
        : Array.isArray(record.sessions)
          ? record.sessions
          : undefined;
      emit('sessionsChanged', sessions ? { sessions } : {});
      return {};
    }
    case 'device.pair.resolved': {
      const resolved = isRecord(payload) ? payload : {};
      const decision = resolved.decision === 'approved' ? 'approved' : 'rejected';
      const requestId = readString(resolved.requestId);
      const ts = readNumber(resolved.ts) ?? now();
      if (requestId) {
        emit('pairApprovalResolved', {
          requestId,
          target: 'device',
          decision,
          ts,
        });
      }
      const pairingResolution: GatewayProtocolEvents['pairingResolved'] = {
        requestId,
        deviceId: readString(resolved.deviceId),
        decision,
      };
      return { pairingResolution };
    }
    case 'node.pair.resolved': {
      const resolved = isRecord(payload) ? payload : {};
      const requestId = readString(resolved.requestId);
      if (!requestId) return {};
      emit('pairApprovalResolved', {
        requestId,
        target: 'node',
        decision: resolved.decision === 'approved' ? 'approved' : 'rejected',
        ts: readNumber(resolved.ts) ?? now(),
      });
      return {};
    }
    default:
      return {};
  }
}

function routeChatEvent(
  payload: ChatEventPayload,
  emit: Emit,
  now: () => number,
  heartbeatRuns: Set<string>,
  replies: OpenClawReplies,
): RoutedEventResult {
  if (!payload || typeof payload.runId !== 'string' || typeof payload.sessionKey !== 'string') {
    return {};
  }
  const { runId, sessionKey, message } = payload;
  if (heartbeatRuns.has(runId)) {
    if (payload.state === 'delta') return {};
    heartbeatRuns.delete(runId);
    // What it has to say reaches the conversation, but never as the end of a run.
    const says = payload.state !== 'aborted' && hasVisibleReply(message);
    emit('heartbeatFinished', { runId, sessionKey, ...(says ? { message } : {}) });
    emit('sessionsChanged', {});
    return { terminalSessionChange: true };
  }
  if (payload.state === 'delta') {
    const reply = replies.chat(payload);
    if (reply !== 'headless') showReply(reply, payload.replace === true, { runId, sessionKey }, emit);
    for (const tool of extractToolBlocks(message?.content)) {
      emit('chatTool', {
        runId,
        sessionKey,
        toolCallId: tool.toolCallId || `chat_${runId}_${tool.name}_${now()}`,
        name: tool.name,
        phase: 'result',
        output: tool.output,
        status: tool.status,
      });
    }
    return reply === 'headless' ? { headlessReply: { runId, sessionKey } } : {};
  }
  if (payload.state === 'final' || payload.state === 'aborted' || payload.state === 'error') replies.end(runId);
  if (payload.state === 'final') {
    const usage = isRecord(payload.usage)
      ? payload.usage as GatewayProtocolEvents['chatFinal']['usage']
      : undefined;
    emit('chatFinal', { runId, sessionKey, message, usage, ...(typeof payload.unappliedInput === 'string' && payload.unappliedInput.length <= 100_000 ? { unappliedInput: payload.unappliedInput } : {}) });
    emit('sessionsChanged', {});
    return { terminalSessionChange: true };
  }
  if (payload.state === 'aborted') {
    emit('chatAborted', { runId, sessionKey });
    emit('sessionsChanged', {});
    return { terminalSessionChange: true };
  }
  if (payload.state === 'error') {
    emit('chatError', {
      runId,
      sessionKey,
      message: payload.errorMessage ?? 'Stream error',
    });
    emit('sessionsChanged', {});
    return { terminalSessionChange: true };
  }
  return {};
}

function routeAgentEvent(
  payload: AgentEventPayload,
  emit: Emit,
  now: () => number,
  heartbeatRuns: Set<string>,
  replies: OpenClawReplies,
): RoutedEventResult {
  if (!payload) return {};
  const runId = readString(payload.runId);
  if (!runId) return {};
  const sessionKey = readString(payload.sessionKey);
  if (payload.isHeartbeat === true) {
    heartbeatRuns.add(runId);
    if (heartbeatRuns.size > MAX_HEARTBEAT_RUNS) heartbeatRuns.delete(heartbeatRuns.values().next().value!);
    emit('heartbeatActivity', { runId, sessionKey });
    return {};
  }
  if (payload.stream === 'compaction') {
    const phase = payload.data?.phase;
    if (phase === 'start' || phase === 'end') {
      emit('chatCompaction', { runId, sessionKey, phase });
    }
    return {};
  }
  // Background OpenClaw children broadcast agent events without a chat.send
  // subscription. Their lifecycle end may be the only terminal event we receive.
  // Main conversations still settle exclusively through authoritative chat finals.
  const isChild = sessionKey?.includes(':subagent:') === true;
  if (payload.stream === 'assistant' && isChild && sessionKey) {
    const reply = replies.agent({ runId, sessionKey, data: payload.data });
    if (reply !== 'headless') showReply(reply, payload.data?.replace === true, { runId, sessionKey }, emit);
    return {};
  }
  if (payload.stream === 'lifecycle') {
    const phase = payload.data?.phase;
    if (phase === 'start') emit('chatRunStart', { runId, sessionKey });
    if (!isChild || (phase !== 'end' && phase !== 'error')) return {};
    replies.end(runId);
    if (phase === 'error') {
      emit('chatError', { runId, sessionKey, message: readString(payload.data?.error) ?? 'Stream error' });
    } else if (payload.data?.aborted === true) {
      emit('chatAborted', { runId, sessionKey });
    } else {
      const reply = payload.data?.terminalReply;
      const text = reply?.disposition === 'visible' ? readString(reply.text) : undefined;
      emit('chatFinal', { runId, sessionKey, ...(text ? { message: { role: 'assistant', content: text } } : {}) });
    }
    emit('sessionsChanged', {});
    return { terminalSessionChange: true };
  }
  // The Gateway keeps commentary out of chat deltas; its preamble progress
  // events are the only live copy before the transcript records it.
  if (payload.stream === 'item') {
    const data: Record<string, unknown> = isRecord(payload.data) ? payload.data : {};
    const itemId = readString(data.itemId);
    const text = readString(data.progressText);
    if (sessionKey && itemId && text && data.kind === 'preamble' && (data.phase === 'update' || data.phase === 'end')
      && !isSilentReplyPrefixText(text)) emit('chatCommentary', { runId, sessionKey, itemId, text });
    return {};
  }
  if (payload.stream !== 'tool' || !payload.data) return {};
  const phase = payload.data.phase;
  if (phase !== 'start' && phase !== 'update' && phase !== 'result') return {};
  const hasError = Boolean(payload.data.isError || payload.data.error);
  emit('chatTool', {
    runId,
    sessionKey,
    toolCallId: payload.data.toolCallId ?? `agent_${runId}_${payload.data.name ?? 'tool'}_${now()}`,
    name: String(payload.data.name ?? 'tool'),
    phase,
    timestampMs: readNumber(payload.ts),
    args: phase === 'start' ? payload.data.args : undefined,
    output: phase === 'update'
      ? formatToolOutput(payload.data.partialResult)
      : phase === 'result'
        ? formatToolOutput(payload.data.result)
        : undefined,
    status: phase === 'result' ? (hasError ? 'error' : 'success') : 'running',
  });
  return {};
}

/** `cleared`: the Gateway took back what it had sent before. */
function showReply(
  reply: { text: string } | undefined,
  cleared: boolean,
  run: { runId: string; sessionKey: string },
  emit: Emit,
): void {
  if (reply && (reply.text || cleared) && !isSilentReplyPrefixText(reply.text)) emit('chatDelta', { ...run, text: reply.text });
}

/** Text the reader would see, or anything else than text, such as a picture. */
function hasVisibleReply(message: ChatEventPayload['message']): boolean {
  const text = gatewayMessageText(message);
  if (text) return !isSilentReplyPrefixText(text);
  return Array.isArray(message?.content) && message.content.some((block) => block.type !== 'text' && block.type !== 'thinking');
}

function extractToolBlocks(content: unknown): Array<{
  toolCallId: string;
  name: string;
  output?: string;
  status: 'success' | 'error';
}> {
  if (!Array.isArray(content)) return [];
  const blocks: Array<{
    toolCallId: string;
    name: string;
    output?: string;
    status: 'success' | 'error';
  }> = [];
  for (const value of content) {
    if (!isRecord(value)) continue;
    const type = String(value.type ?? '');
    if (!type.includes('tool') && !value.tool && !value.name && !value.function) continue;
    const fn = isRecord(value.function) ? value.function : {};
    blocks.push({
      toolCallId: readString(value.toolCallId) ?? readString(value.id) ?? '',
      name: readString(value.name ?? value.tool ?? fn.name) ?? 'tool',
      output: formatToolOutput(value.output ?? value.result ?? value.error ?? value),
      status: value.isError || value.failed || value.error ? 'error' : 'success',
    });
  }
  return blocks;
}

function formatToolOutput(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return truncate(value);
  try {
    if (isRecord(value) && typeof value.text === 'string') return truncate(value.text);
    return truncate(JSON.stringify(value, null, 2));
  } catch {
    return truncate(String(value));
  }
}

function truncate(value: string): string {
  return value.length > 120_000 ? `${value.slice(0, 120_000)}... [truncated]` : value;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
