import { extractHistoryAttachments } from './gateway-attachments';
import type { AdapterErrorCode, FinalMessage, SessionUpdate, Usage } from '@clawket/agent-protocol';

type GatewayFinalMessage = {
  role?: string;
  content?: string | Array<{ type: string; text?: string; artifactDisplayText?: string }>;
  provider?: string;
  model?: string;
};

export type GatewayAdapterEvent =
  | { type: 'chatRunStart'; payload: { runId: string; sessionKey?: string } }
  | { type: 'heartbeatActivity'; payload: { runId: string; sessionKey?: string } }
  | { type: 'heartbeatFinished'; payload: { runId: string; sessionKey: string; message?: GatewayFinalMessage } }
  | { type: 'chatDelta'; payload: { runId: string; sessionKey?: string; text: string } }
  | { type: 'chatCommentary'; payload: { runId: string; sessionKey?: string; itemId: string; text: string } }
  | {
      type: 'chatTool';
      payload: {
        runId: string;
        sessionKey?: string;
        toolCallId: string;
        name: string;
        phase: 'start' | 'update' | 'result';
        args?: unknown;
        output?: unknown;
        status: 'running' | 'success' | 'error';
      };
    }
  | {
      type: 'chatFinal';
      payload: {
        unappliedInput?: string;
        runId: string;
        sessionKey?: string;
        message?: GatewayFinalMessage;
        usage?: Usage;
      };
    }
  | { type: 'chatAborted'; payload: { runId: string; sessionKey?: string } }
  | { type: 'chatError'; payload: { runId: string; sessionKey?: string; message: string } }
  | { type: 'chatCompaction'; payload: { runId: string; sessionKey?: string; phase: 'start' | 'end' } }
  | {
      type: 'execApprovalRequested';
      payload: {
        id: string;
        request: { command: string; decisions?: ReadonlyArray<'allow-once' | 'allow-always' | 'deny'>; cwd?: string; host?: string; sessionKey?: string };
        expiresAtMs: number | null;
      };
    }
  | { type: 'execApprovalResolved'; payload: { id: string; decision: string } }
  | { type: 'pluginApprovalRequested'; payload: { record: unknown } }
  | { type: 'pluginApprovalResolved'; payload: { id: string; decision: string } }
  | { type: 'questionRequested'; payload: { record: unknown } }
  | { type: 'questionResolved'; payload: { id: string } }
  | {
      type: 'pairApprovalRequested';
      payload: {
        requestId: string;
        target: 'device' | 'node';
        displayName: string | null;
        platform: string | null;
        ts?: number;
      };
    }
  | {
      type: 'pairApprovalResolved';
      payload: {
        requestId: string;
        target: 'device' | 'node';
        decision: 'approved' | 'rejected';
        ts: number;
      };
    }
  | { type: 'pairingRequired'; payload: { requestId?: string } }
  | {
      type: 'pairingResolved';
      payload: { requestId?: string; decision: 'approved' | 'rejected' };
    }
  | { type: 'error'; payload: { code: string; message: string } };

export function mapGatewayAdapterEvent(
  event: GatewayAdapterEvent,
  fallbackSessionKey: string,
  now: () => number = Date.now,
): SessionUpdate[] {
  const sessionKey = 'sessionKey' in event.payload && event.payload.sessionKey
    ? event.payload.sessionKey
    : fallbackSessionKey;

  switch (event.type) {
    case 'chatRunStart':
      return [{ type: 'run_started', sessionKey, runId: event.payload.runId }];
    case 'chatDelta':
      return [{
        type: 'agent_message_chunk',
        sessionKey,
        runId: event.payload.runId,
        text: event.payload.text,
      }];
    case 'chatCommentary':
      return [{
        type: 'agent_commentary_chunk',
        sessionKey,
        runId: event.payload.runId,
        itemId: event.payload.itemId,
        text: event.payload.text,
      }];
    case 'chatTool':
      if (event.payload.phase === 'start') {
        return [{
          type: 'tool_call',
          sessionKey,
          runId: event.payload.runId,
          toolCallId: event.payload.toolCallId,
          title: event.payload.name,
          kind: event.payload.name,
          rawInput: event.payload.args,
        }];
      }
      return [{
        type: 'tool_call_update',
        sessionKey,
        runId: event.payload.runId,
        toolCallId: event.payload.toolCallId,
        status: event.payload.status,
        rawOutput: event.payload.output,
      }];
    case 'heartbeatActivity':
      return [];
    case 'heartbeatFinished':
      return event.payload.message
        ? [{ type: 'agent_message', sessionKey, messageId: event.payload.runId, message: mapFinalMessage(event.payload.message) }]
        : [];
    case 'chatFinal':
      return [{
        type: 'run_finished',
        sessionKey,
        runId: event.payload.runId,
        stopReason: 'end_turn',
        ...(event.payload.unappliedInput ? { unappliedInput: event.payload.unappliedInput } : {}),
        message: event.payload.message ? mapFinalMessage(event.payload.message) : undefined,
        usage: event.payload.usage,
      }];
    case 'chatAborted':
      return [{
        type: 'run_finished',
        sessionKey,
        runId: event.payload.runId,
        stopReason: 'cancelled',
      }];
    case 'chatError':
      return [
        {
          type: 'error',
          sessionKey,
          runId: event.payload.runId,
          code: 'server',
          message: event.payload.message,
        },
        {
          type: 'run_finished',
          sessionKey,
          runId: event.payload.runId,
          stopReason: 'error',
        },
      ];
    case 'chatCompaction':
      return [{ type: 'compaction', sessionKey, phase: event.payload.phase }];
    case 'execApprovalRequested':
      return [{
        type: 'approval_requested',
        sessionKey: event.payload.request.sessionKey,
        approval: {
          kind: 'exec',
          id: event.payload.id,
          command: event.payload.request.command,
          decisions: event.payload.request.decisions,
          cwd: event.payload.request.cwd,
          host: event.payload.request.host,
          expiresAtMs: event.payload.expiresAtMs,
        },
      }];
    case 'execApprovalResolved':
      return [{
        type: 'approval_resolved',
        approvalId: event.payload.id,
        decision: event.payload.decision,
        kind: 'exec',
      }];
    // Only an OpenClaw Gateway sends these, and which of them count depends on
    // the methods it advertises: `openclaw-asks.ts` maps them.
    case 'pluginApprovalRequested':
    case 'pluginApprovalResolved':
    case 'questionRequested':
    case 'questionResolved':
      return [];
    case 'pairApprovalRequested':
      return [{
        type: 'approval_requested',
        approval: {
          kind: 'pair',
          id: event.payload.requestId,
          target: event.payload.target,
          displayName: event.payload.displayName,
          platform: event.payload.platform,
          receivedAtMs: event.payload.ts ?? now(),
        },
      }];
    case 'pairApprovalResolved':
      return [{
        type: 'approval_resolved',
        approvalId: event.payload.requestId,
        decision: event.payload.decision,
        kind: 'pair',
        target: event.payload.target,
      }];
    case 'pairingRequired':
      return [{ type: 'pairing_required', requestId: event.payload.requestId }];
    case 'pairingResolved':
      return [{
        type: 'pairing_resolved',
        requestId: event.payload.requestId,
        decision: event.payload.decision,
      }];
    case 'error':
      return [{
        type: 'error',
        code: mapGatewayErrorCode(event.payload.code),
        message: event.payload.message,
      }];
  }
}

function mapFinalMessage(message: GatewayFinalMessage): FinalMessage {
  const attachments = extractHistoryAttachments(message.content);
  return {
    role: 'assistant',
    content: extractGatewayMessageText(message.content),
    ...(attachments.length ? { attachments } : {}),
    provider: message.provider,
    model: message.model,
  };
}

export function mapGatewayErrorCode(code: string): AdapterErrorCode {
  const normalized = code.trim().toLowerCase();
  if (normalized.includes('frame_too_large') || /^1009(?:\s|$)/u.test(normalized)) {
    return 'frame_too_large';
  }
  if (normalized.includes('rate') || /^4008(?:\s|$)/u.test(normalized)) return 'rate_limited';
  if (normalized.includes('pairing_expired') || normalized.includes('claim_expired')) return 'pairing_expired';
  if (normalized.includes('pairing')) return 'pairing_required';
  if (normalized.includes('auth') || normalized.includes('unauthorized')) return 'unauthorized';
  if (normalized.includes('timeout')) return 'timeout';
  if (
    normalized.startsWith('network')
    || normalized.startsWith('ws_')
    || normalized.includes('socket')
    || normalized.includes('dns')
  ) return 'network';
  if (normalized.includes('bridge')) return 'bridge_offline';
  if (normalized.includes('challenge')) return 'server';
  if (normalized.includes('gateway') || normalized.includes('unavailable')) return 'gateway_offline';
  if (normalized.includes('network')) return 'network';
  if (normalized.includes('unsupported')) return 'unsupported';
  return 'server';
}

export function extractGatewayMessageText(
  content?: string | Array<{ type: string; text?: string; artifactDisplayText?: string }>,
): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block.type === 'text')
    .map((block) => block.artifactDisplayText ?? block.text ?? '')
    .join('');
}
