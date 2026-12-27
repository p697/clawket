import type { ArtifactOperations, SessionFilesOperations } from './session-files';
import type { LinkUpgradeOperations } from './link-upgrade';
import type { BridgeUpdateOperations } from './bridge-update';
import type { Capabilities } from './capabilities';
import type {
  AgentDescriptor,
  AgentQuestion,
  ProjectDescriptor,
  ApprovalRequest,
  ChatMessage,
  ConnectionDescriptor,
  FinalMessage,
  PromptInput,
  SessionDescriptor,
  SessionActivity,
  SessionHistory,
  Usage,
} from './descriptors';
import type { AdapterErrorCode } from './errors';
import type { ManagementOperations } from './management';

export type ConnectionState =
  | 'idle'
  | 'connecting'
  | 'handshaking'
  | 'ready'
  | 'reconnecting'
  | 'offline'
  | 'error';

export type SessionUpdate =
  | { type: 'question_requested'; sessionKey: string; question: AgentQuestion }
  | { type: 'question_resolved'; sessionKey: string; questionId: string }
  | { type: 'history_reconciled'; sessionKey: string; history: SessionHistory }
  | { type: 'run_started'; sessionKey: string; runId: string;
      turnId?: string; inputMessageId?: string; inputMessageKey?: string }
  | { type: 'agent_message_chunk'; sessionKey: string; runId: string; text: string; textMode?: 'snapshot' | 'delta'; timestampMs?: number;
      turnId?: string; inputMessageId?: string; inputMessageKey?: string }
  | { type: 'agent_thought_chunk'; sessionKey: string; runId: string; text: string }
  /** A commentary paragraph streamed outside the reply text; `text` is that item's whole text so far. */
  | { type: 'agent_commentary_chunk'; sessionKey: string; runId: string; itemId: string; text: string }
  | {
      type: 'tool_call';
      sessionKey: string;
      runId: string;
      toolCallId: string;
      title: string;
      turnId?: string;
      inputMessageId?: string;
      inputMessageKey?: string;
      kind?: string;
      rawInput?: unknown;
      /** Omission retains the legacy live-start event; unknown does not prove execution. */
      status?: 'running' | 'success' | 'error' | 'unknown';
      /** Producer's native or observed call start (Unix ms); omission keeps receipt timing. */
      startedAtMs?: number;
    }
  | {
      type: 'tool_call_update';
      sessionKey: string;
      runId: string;
      toolCallId: string;
      status: 'running' | 'success' | 'error' | 'unknown';
      turnId?: string;
      inputMessageId?: string;
      inputMessageKey?: string;
      rawOutput?: unknown;
      /** Producer's call clocks (Unix ms) and native duration (ms); only settled calls carry completion. */
      startedAtMs?: number;
      finishedAtMs?: number;
      durationMs?: number;
    }
  | {
      type: 'run_finished';
      sessionKey: string;
      runId: string;
      stopReason: 'end_turn' | 'cancelled' | 'error' | 'max_tokens';
      unappliedInput?: string;
      message?: FinalMessage;
      /** Stable, history-backed system notice for a failed native turn. Never raw provider diagnostics. */
      terminalMessage?: Pick<ChatMessage, 'id' | 'text' | 'timestampMs'> & { role: 'system' };
      usage?: Usage;
    }
  /**
   * A whole message that no run on screen produced, such as what an OpenClaw heartbeat has to say.
   * It starts, ends and settles nothing. `messageId` tells it from other live messages.
   */
  | { type: 'agent_message'; sessionKey: string; messageId: string; message: FinalMessage }
  | { type: 'compaction'; sessionKey: string; phase: 'start' | 'end' }
  | { type: 'pairing_required'; requestId?: string }
  | { type: 'pairing_resolved'; requestId?: string; decision: 'approved' | 'rejected' }
  | { type: 'approval_requested'; sessionKey?: string;
      /** Whose approval it is, when the backend names no conversation. */
      agentId?: string; approval: ApprovalRequest }
  | {
      type: 'approval_resolved';
      approvalId: string;
      decision: string;
      kind?: ApprovalRequest['kind'];
      target?: 'device' | 'node';
    }
  | { type: 'session_activity_update'; activity: SessionActivity }
  | { type: 'session_info_update'; session: Partial<SessionDescriptor> & { key: string } }
  | {
      type: 'usage_update';
      sessionKey: string;
      contextUsed?: number;
      contextWindow?: number;
      costToday?: number;
    }
  | {
      type: 'system_event';
      sessionKey: string;
      kind: 'command_ack' | 'connection' | 'compaction_note' | 'info';
      text: string;
      timestampMs: number;
    }
  | {
      type: 'error';
      sessionKey?: string;
      runId?: string;
      code: AdapterErrorCode;
      message: string;
    };

export interface AgentAdapter {
  readonly connection: ConnectionDescriptor;
  readonly capabilities: Capabilities;
  readonly state: ConnectionState;
  connect(): Promise<void>;
  disconnect(): void;
  probe(timeoutMs?: number): Promise<boolean>;
  listAgents(): Promise<AgentDescriptor[]>;
  listSessions(agentId?: string): Promise<SessionDescriptor[]>;
  /** Optional negotiated, read-only activity for at most 32 visible sessions. */
  readSessionActivity?(keys: readonly string[]): Promise<SessionActivity[]>;
  loadSession(key: string, options?: { limit?: number; cursor?: string }): Promise<SessionHistory>;
  /** Optional synchronous local validation; never sends, probes or authorizes retry. */
  validatePrompt?(key: string, input: PromptInput): void;
  prompt(key: string, input: PromptInput): Promise<{ runId: string }>;
  /** Read-only receipt lookup. Recorded proves durable Bridge receipt, not native execution. */
  getPromptStatus?(key: string, idempotencyKey: string): Promise<PromptStatus>;
  /** Explicit text-only submission to the existing native conversation. Never a prompt fallback. */
  queuePrompt?(key: string, message: string, idempotencyKey: string): Promise<QueueReceipt>;
  /** Historical acceptance receipt only. An unknown outcome must not trigger a resend. */
  getQueueReceipt?(key: string, idempotencyKey: string): Promise<QueueReceipt>;
  cancel(key: string, runId?: string): Promise<void>;
  steer?(key: string, runId: string, text: string): Promise<void>;
  createSession?(agentId: string, options?: { title?: string; fromSession?: string; projectId?: string }): Promise<SessionDescriptor>;
  patchSession?(key: string, patch: { title?: string }): Promise<void>;
  resetSession?(key: string): Promise<void>;
  deleteSession?(key: string): Promise<void>;
  archiveSession?(key: string, archived: boolean): Promise<void>;
  listArchivedSessions?(agentId?: string): Promise<SessionDescriptor[]>;
  /** Asks the desktop app holding the conversation to quit normally; only after the user confirmed that consequence. */
  releaseSessionHolder?(key: string): Promise<SessionHolderRelease>;
  projects?: { list(): Promise<ProjectDescriptor[]> };
  questions?: {
    list(key: string): Promise<AgentQuestion[]>;
    /** Every question waiting on the connection, for backends that can say so in one read. */
    listPending?(): Promise<Array<{ sessionKey: string; question: AgentQuestion }>>;
    respond(key: string, id: string, answer: { value?: string; confirmed?: boolean; cancelled?: boolean; answers?: Record<string, string[]> }): Promise<void>;
  };
  management?: ManagementOperations;
  sessionFiles?: SessionFilesOperations;
  artifacts?: ArtifactOperations;
  /** Present only while the connected Bridge negotiated `bridgeRemoteUpdate`. */
  bridgeUpdate?: BridgeUpdateOperations;
  /** Present only on a ready Bridge after it advertised link upgrade. */
  linkUpgrade?: LinkUpgradeOperations;
  on(event: 'update', listener: (update: SessionUpdate) => void): () => void;
  on(event: 'state', listener: (state: ConnectionState, reason?: string) => void): () => void;
  on(event: 'sessions', listener: (sessions: SessionDescriptor[]) => void): () => void;
}

/** Native queue acknowledgement is independent of turn start, completion and current queue membership. */
export type QueueReceipt =
  | { status: 'queued' }
  | { status: 'unknown' }
  | { status: 'rejected'; reason: 'unsupported' | 'unavailable' | 'invalid' | 'conflict' | 'full' };

export type PromptStatus = { status: 'unknown' } | { status: 'recorded'; runId: string };
/**
 * Outcome of `releaseSessionHolder`. `busy`: the app is running a task;
 * `not_quittable`: something other than an app the backend may ask to quit holds
 * the conversation; `did_not_quit`: the app stayed or the outcome is unknown.
 */
export type SessionHolderRelease = { released: true } | { released: false; reason: 'busy' | 'not_quittable' | 'did_not_quit' };
