import {
  resolveCapabilities,
  unsentSlashCommand,
  type AgentQuestion,
  type ApprovalRequest,
  type ChatMessage,
  type SessionDescriptor,
} from '@clawket/agent-protocol';

export const MAX_MESSAGE_CHARS = 65_536;

export const names = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  pi: 'Pi',
  'deepseek-harness': 'DeepSeek Harness',
};
export type Backend = keyof typeof names;

/**
 * The `/command` this Agent would only read as a message. Desktop and web have
 * no model, thinking or speed control yet, so they refuse a setting as well.
 */
export const unsentCommand = (text: string, backend: Backend) =>
  unsentSlashCommand(text, backend, resolveCapabilities(backend));
export type Device = {
  id: string;
  backend: Backend;
  label: string;
  installed: boolean;
  connected: boolean;
  project?: string;
  issue?: string;
};
export const isGateway = (d: Device) => d.backend === 'openclaw' || d.backend === 'hermes';
export type Project = { id: string; name: string; available: boolean };
export type Thread = {
  id: string;
  key: string;
  title: string;
  preview: string;
  project?: Project;
  updated: number;
  direct?: 'main' | 'other';
  openClawName?: string;
  nativeMain?: boolean;
  canStartMain?: boolean;
  pinned?: boolean;
  previous?: number;
  selected?: boolean;
  active: boolean;
  attention?: SessionDescriptor['attention'];
  origin?: string;
  mode: 'queue' | 'send' | 'watch';
  reason?: string;
};
export type Agent = Device & {
  epoch?: number;
  reconnecting?: boolean;
  machine?: string;
  remoteGroup?: string;
  sessions: Thread[];
  projects: Project[];
  create: boolean;
  images: boolean;
};
export type WebPhone = {
  id: string;
  code: string;
  count: number;
  write: boolean;
  expires: number;
  online: boolean;
};
export type Grant = {
  webCode?: string;
  peer?: boolean;
  id: string;
  expires: number;
  code: string;
  computer?: boolean;
  thread?: string;
  additional?: string[];
  write?: boolean;
};
export type Workspace = {
  local: boolean;
  write: boolean;
  machine: string;
  url?: string;
  addresses?: string[];
  grants: Grant[];
  computer?: boolean;
  trusted?: {id:string; code:string; kind:"phone"|"computer"; write:boolean}[];
  webPhones?: WebPhone[];
  pairing?: { id: string; joined: boolean };
  agents: Agent[];
  version: number;
  connections?: number;
  autoConnect?: boolean;
  /** Owner only: automatic starts in progress, the current one first. */
  connecting?: string[];
  sidebar?: boolean;
  inbox?: import('./inbox').InboxPreferences;
  /** Owner only: whether the cat may show system notifications. */
  notify?: boolean;
  /** Owner only: a conversation the tray or a notification asked this window to open. */
  open?: { scope: string; n: number };
  remainingMs?: number;
};
export type Approval = Extract<ApprovalRequest, { kind: 'exec' }>;
export type HistoryMessage = ChatMessage & { boundary?: 'reset' | 'compaction'; temporaryId?: boolean };
export type History = {
  messages: HistoryMessage[];
  persistedCount?: number;
  approvals: Approval[];
  questions: AgentQuestion[];
  partial: boolean;
  run?: { runId: string; text: string; stoppable: boolean; thought?: string };
  cursor?: string;
  before?: string;
  transcript?: string;
};
export type HistoryMatches = {
  hits: Array<{ ref: string; text: string; mine: boolean; time: number }>;
  incomplete: boolean;
};
export type Receipt = { status: 'queued' | 'unknown' | 'accepted' | 'rejected' };
export type Host = {
  previous?(key: string, sessionId: string, before: string): Promise<string[] | undefined>;
  current?(id: string): Promise<Device>;
  inventory(): Promise<readonly Device[]>;
  start(id: string, project?: string): Promise<Device>;
  invite(id: string): Promise<{ qr: string; code?: string; expiresAt?: string }>;
  call(id: string, method: string, params: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
};
// All thread identities start with the JSON-encoded connection ID.
export const fromConnection = (scope: string, id?: string) =>
  !id || scope.startsWith('[' + JSON.stringify(id) + ',');
export const addressOf = (t: Pick<Thread, 'id' | 'key'>) => JSON.stringify([t.id, t.key]);
// Hermes can replace a native main with an independent Bridge chat at the same address.
// Never carry grants, cached history or drafts across that transition.
export const identity = (t: Pick<Thread, 'id' | 'key' | 'nativeMain'>) =>
  t.nativeMain ? JSON.stringify([t.id, t.key, 'native']) : addressOf(t);
