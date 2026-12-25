import type { ChatMessage, MessageAttribution } from '@clawket/agent-protocol';

export type MessageUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
};

export type ImageMeta = { uri: string; width: number; height: number };

export type ToolPresentation =
  | {
    kind: 'image-gallery';
    imageUris: string[];
    originalImageUris?: string[];
  };

/** Lightweight non-image attachment metadata safe for UI and local chat cache. */
export type UiFileAttachment = {
  mimeType: string;
  fileName?: string;
  uri?: string;
};

export type UiApprovalStatus = 'pending' | 'allowed' | 'denied' | 'expired';

export type UiApproval =
  | {
    /** Optional for compatibility with approval cards restored from the pre-3.0 cache. */
    kind?: 'exec' | 'plugin';
    id: string;
    resolving?: boolean;
    resolutionError?: boolean;
    /** What is reviewed: a command, a file change, or a plugin's whole request. */
    command: string;
    category?: 'command' | 'file' | 'network' | 'permissions';
    reason?: string;
    decisions?: ReadonlyArray<'allow-once' | 'allow-always' | 'deny'>;
    cwd?: string;
    host?: string;
    expiresAtMs: number | null;
    status: UiApprovalStatus;
  }
  | {
    kind: 'pair';
    id: string;
    target: 'device' | 'node';
    displayName: string | null;
    platform: string | null;
    receivedAtMs: number;
    status: UiApprovalStatus;
    resolving?: boolean;
    resolutionError?: boolean;
  };

export type UiMessage = {
  id: string;
  /** Original history identity, independent of local row identity/timestamp. */
  historyMessageId?: string;
  /** Local presentation identity; never used as a backend/message lookup ID. */
  renderKey?: string;
  /** Completed live rows retain their order until the same turn is reconciled. */
  presentationRunId?: string;
  /** Backend-authored execution group; distinct from the local presentation run ID. */
  turnId?: string;
  /** Agent output that opens a turn nobody prompted (`ChatMessage.startsTurn`). */
  startsTurn?: true;
  role: 'user' | 'assistant' | 'system' | 'tool';
  attribution?: MessageAttribution;
  sentLocally?: true;
  text: string;
  userSkill?: {
    id: string;
    name: string;
  };
  /** Local acknowledgement failed; server acceptance is unknown. */
  sendUncertain?: boolean;
  /** Bridge receipt only. Keep execution uncertainty until exact native history confirms it. */
  bridgeRecordedRunId?: string;
  idempotencyKey?: string;
  timestampMs?: number;
  /** A queued bubble keeps its creation time. Its work clock starts on dispatch. */
  localSubmittedAtMs?: number;
  streaming?: boolean;
  artifactAttachments?: NonNullable<ChatMessage['attachments']>;
  imageUris?: string[];
  imageMetas?: ImageMeta[];
  fileAttachments?: UiFileAttachment[];
  modelLabel?: string;
  usage?: MessageUsage;
  toolName?: string;
  toolStatus?: 'running' | 'success' | 'error' | 'unknown';
  /** Explicit adapter state; unknown is not the legacy missing-result hint. */
  toolStatusReported?: true;
  toolSummary?: string;
  toolArgs?: string;
  toolDetail?: string;
  toolDurationMs?: number;
  toolStartedAt?: number;
  toolFinishedAt?: number;
  toolPresentation?: ToolPresentation[];
  approval?: UiApproval;
  /** Local outbox state for a user message that has not been delivered yet. */
  delivery?: 'queued' | 'sending' | 'held';
};

export type PendingImage = {
  uri: string;
  base64: string;
  mimeType: string;
  /** Preview from memory when reopening a draft after the picker file may be gone. */
  restored?: boolean;
  fileName?: string;
  width?: number;
  height?: number;
};

export type PendingAttachment = {
  uri: string;
  base64: string;
  mimeType: string;
  fileName?: string;
  /** 'image' for photos, 'file' for documents */
  kind: 'image' | 'file';
};
