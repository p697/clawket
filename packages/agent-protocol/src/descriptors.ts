export type BackendKind = 'openclaw' | 'hermes' | 'local-model' | 'pi' | 'codex' | 'claude-code' | 'deepseek-harness';

export type TransportKind =
  | 'relay'
  | 'local'
  | 'tailscale'
  | 'cloudflare'
  | 'custom';

export type ServiceEnvironment = 'production' | 'preview';

/** Exact platform-neutral shape of the pre-3.0 OpenClaw bootstrap record. */
export interface OpenClawBootstrapConfig {
  token: string;
  strategy: 'mobile-setup' | 'legacy-bound';
  expiresAtMs?: number;
  access?: 'full' | 'limited' | 'node';
}

/** Exact platform-neutral shape of the pre-3.0 Relay configuration. */
export interface RelayGatewayConfig {
  serverUrl: string;
  gatewayId: string;
  clientToken?: string;
  displayName?: string;
  protocolVersion?: number;
  supportsBootstrap?: boolean;
}

/** Exact platform-neutral shape of the pre-3.0 Hermes configuration. */
export interface HermesGatewayConfig {
  bridgeUrl: string;
  displayName?: string;
}

/** Credential-bearing record. Only the connection registry may persist it. */
export interface ConnectionRecord {
  id: string;
  backendKind: BackendKind;
  transportKind: TransportKind;
  label: string;
  environment?: ServiceEnvironment;
  createdAt: number;
  url: string;
  auth?: { token?: string; password?: string };
  bootstrap?: OpenClawBootstrapConfig;
  relay?: RelayGatewayConfig;
  hermes?: HermesGatewayConfig;
  debugMode?: boolean;
}

/** Credential-free connection view that is safe for UI and protocol consumers. */
export interface ConnectionDescriptor {
  id: string;
  backendKind: BackendKind;
  transportKind: TransportKind;
  label: string;
  environment?: ServiceEnvironment;
  createdAt: number;
  bridgeOutdated?: boolean;
  isFreeSlot: boolean;
}

export interface AgentDescriptor {
  connectionId: string;
  agentId: string;
  name: string;
  emoji?: string;
  avatarUrl?: string;
  isMain: boolean;
  mainSessionKey: string;
  /** Sessions-first agents have no privileged main chat; mainSessionKey may be empty. */
  entryMode?: 'sessions';
}

export type SessionKind =
  | 'main'
  | 'channel'
  | 'direct'
  | 'group'
  | 'subagent'
  | 'cron'
  | 'other';

export interface SessionActions {
  archive?: boolean;
  rename: boolean;
  reset: boolean;
  delete: boolean;
  pin: boolean;
}

export interface ProjectDescriptor {
  id: string;
  name: string;
  path: string;
  available: boolean;
}

/** Fresh presentation evidence; unknown never establishes idle or writer ownership. */
export interface SessionActivity {
  key: string;
  state: 'running' | 'idle' | 'waiting' | 'unknown';
  attention?: 'input' | 'approval' | null;
}

export interface SessionDescriptor {
  archived?: boolean;
  project?: ProjectDescriptor;
  /** Exact native continuation is available; absent preserves legacy read-only semantics. */
  canContinue?: boolean;
  /** Only present while a held native session can accept explicit queued text. */
  canQueue?: boolean;
  /** Why original-session input is unavailable; not permission to fork or take over. */
  continuationBlockedReason?: 'in_use' | 'ownership_unknown' | 'project_unavailable';
  /**
   * Display name of the desktop app holding an `in_use` conversation, when the
   * backend can ask that app to quit (`sessionHolderRelease`). Never authorizes
   * a takeover by itself: only an explicit `releaseSessionHolder` request does.
   */
  continuationHolderApp?: string;
  connectionId: string;
  agentId: string;
  key: string;
  kind: SessionKind;
  title: string;
  channel?: string;
  /** Last backend write to the session record; may move on housekeeping (heartbeats, metadata patches). */
  updatedAt: number | null;
  /**
   * Last activity a person took part in: a user message or a run whose output
   * reaches the user. Adapters that can separate this from housekeeping must set
   * it (`null` when the session never had such activity); adapters that cannot
   * leave it undefined and consumers fall back to `updatedAt` via
   * `sessionActivityAt`.
   */
  lastActivityAt?: number | null;
  preview?: string;
  model?: string;
  modelProvider?: string;
  sessionId?: string;
  hasActiveRun: boolean;
  attention?: 'input' | 'approval' | 'error' | 'cron_failed' | null;
  /** Where the backend puts it. A new conversation or a copy can have one too, so this alone does not make a sub-agent. */
  parentSessionKey?: string;
  /** Work an Agent handed to another run, by the adapter's knowledge of its backend. Its parent may be unknown. */
  subAgent?: true;
  source?: 'bridge' | 'native';
  /**
   * The computer-side client where a native conversation began. Absent for conversations Clawket started,
   * and whenever the native record does not say; never inferred from paths or titles.
   */
  nativeOrigin?: NativeSessionOrigin;
  allowedActions: SessionActions;
}

export const NATIVE_SESSION_ORIGINS = ['desktop', 'cli', 'ide', 'openclaw'] as const;
export type NativeSessionOrigin = typeof NATIVE_SESSION_ORIGINS[number];

/** Session kinds a person takes part in; sub-agent and scheduled runs are background work. */
export const HUMAN_SESSION_KINDS: ReadonlySet<SessionKind> = new Set<SessionKind>([
  'main',
  'channel',
  'direct',
  'group',
  'other',
]);

/**
 * Timestamp that orders and unread-marks a session: `lastActivityAt` when the
 * adapter reports it, otherwise the backend `updatedAt`.
 */
export function sessionActivityAt(
  session: Pick<SessionDescriptor, 'updatedAt' | 'lastActivityAt'>,
): number | null {
  const value = session.lastActivityAt === undefined ? session.updatedAt : session.lastActivityAt;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export interface PromptAttachment {
  type: 'image' | 'file';
  mimeType: string;
  content: string;
  name?: string;
}

export interface PromptInput {
  text: string;
  attachments?: PromptAttachment[];
  skillId?: string;
  thinkingLevel?: string;
  idempotencyKey: string;
}

export interface Usage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  total?: number;
  costUsd?: number;
}

/** Display facts supplied by a channel adapter; never authorization or proof of self. */
export interface MessageAttribution {
  /** Channel/plugin identity, independent of backend and connection transport. */
  channel: string;
  accountId?: string;
  conversationId?: string;
  threadId?: string;
  messageId?: string;
  sender?: {
    id?: string;
    name?: string;
    username?: string;
    avatarUrl?: string;
    kind?: 'human' | 'bot' | 'unknown';
  };
}

/** Rendering-neutral subset of the existing mobile `UiMessage` model. */
export interface ChatMessage {
  /** Additive attachment-card projection; legacy text remains intact on the wire. */
  artifactDisplayText?: string;
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  /** Optional backend-authored execution group; never inferred from prose or clocks. */
  turnId?: string;
  /**
   * This Agent row opens a turn no visible prompt opened: background work, or another
   * conversation, woke the Agent after its previous reply had ended.
   */
  startsTurn?: true;
  /**
   * OpenClaw only. True: this Agent row begins what the Gateway ran on its own, such as a heartbeat. What it has to
   * say is a message of its own, never the end of the reply before it and never a turn of work. False: that run is
   * over, and work whose prompt the Gateway left out begins here.
   */
  heartbeat?: boolean;
  text: string;
  timestampMs?: number;
  idempotencyKey?: string;
  skill?: { id: string; name: string };
  attribution?: MessageAttribution;
  /** Local cache provenance only; adapters must not accept this flag from wire input. */
  sentLocally?: true;
  attachments?: Array<{
    type: 'image' | 'file';
    mimeType: string;
    content?: string;
    uri?: string;
    name?: string;
    artifactId?: string;
  }>;
  provider?: string;
  model?: string;
  usage?: Usage;
  tool?: {
    name: string;
    status: 'running' | 'success' | 'error' | 'unknown';
    /** Adapter-reported state, including unknown; do not infer a live start from it. */
    statusReported?: true;
    callId?: string;
    summary?: string;
    input?: unknown;
    output?: unknown;
    durationMs?: number;
    startedAtMs?: number;
    finishedAtMs?: number;
  };
}

export interface SessionHistory {
  /** Confirmed source IDs replaced by canonical tool call IDs in this snapshot. */
  toolCallAliases?: Readonly<Record<string, string>>;
  key: string;
  messages: ChatMessage[];
  /** Adapter-declared cursor semantics: an absent nextCursor is a complete page,
   * including the first empty page. Omission preserves legacy limit/local paging. */
  pagination?: 'cursor';
  nextCursor?: string;
  /** Messages may be missing, at the end or at the beginning, that cannot be read now. Only the 4.0 engine is told. */
  incomplete?: true;
  hasActiveRun: boolean;
  /** Backend recovery snapshot; absent on peers that do not expose live runs. */
  activeRun?: { runId: string; text: string; startedAtMs?: number; messageTimestampMs?: number; sessionAbortable?: boolean;
    turnId?: string; inputMessageId?: string; inputMessageKey?: string };
  sessionId?: string;
  thinkingLevel?: string;
}

export interface FinalMessage {
  artifactDisplayText?: string;
  role: 'assistant';
  content: string;
  /** Native final-reply clock in milliseconds; absent keeps receipt-time presentation. */
  timestampMs?: number;
  attachments?: ChatMessage['attachments'];
  provider?: string;
  model?: string;
}

/** `name` is the site's host or the app's name as the user knows it. */
export interface ApprovalSubject {
  kind: 'site' | 'app';
  name: string;
  icon?: string;
}

export type ApprovalRequest =
  | {
      kind: 'exec';
      id: string;
      command: string;
      category?: 'command' | 'file' | 'network' | 'permissions';
      reason?: string;
      decisions?: ReadonlyArray<'allow-once' | 'allow-always' | 'deny'>;
      cwd?: string;
      host?: string;
      /** What the permission is about, when that is a website or an app. Clients that do not know it show `command` and `reason`. */
      subject?: ApprovalSubject;
      /** Null when the backend does not publish a deadline; its response remains authoritative. */
      expiresAtMs: number | null;
    }
  | {
      kind: 'plugin';
      id: string;
      /** Null when the backend does not say which plugin asks. */
      pluginId: string | null;
      title: string;
      description?: string;
      /** The complete input under review; show it whole. */
      detail?: string;
      /** Absence offers all three, as for an execution approval. */
      decisions?: ReadonlyArray<'allow-once' | 'allow-always' | 'deny'>;
      expiresAtMs: number;
    }
  | {
      kind: 'pair';
      id: string;
      target: 'device' | 'node';
      displayName: string | null;
      platform: string | null;
      receivedAtMs: number;
    };

/** An approval the user has not answered yet, with the conversation that asks. */
export type PendingApproval = Readonly<{
  sessionKey: string;
  approval: Extract<ApprovalRequest, { kind: 'exec' | 'plugin' }>;
}>;

/** RPC extension questions are user interaction, not execution permission grants. */
export interface AgentQuestion {
  id: string;
  kind: 'select' | 'confirm' | 'input' | 'editor' | 'form';
  fields?: Array<{ id: string; title: string; header?: string; options: Array<{ label: string; description?: string }>; allowCustom: boolean; multiSelect?: boolean }>;
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  expiresAtMs: number | null;
}

/** A desktop app's display name as `continuationHolderApp` carries it: one short line. */
export function isSessionHolderAppName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 64 && !/[\r\n]/.test(value);
}
