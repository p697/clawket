import type { BackendKind, PromptAttachment } from './descriptors';

export interface Capabilities {
  /** Complete profile management v1; negotiated independently of session controls. */
  profileManagement?: boolean;
  projects?: boolean;
  agentQuestions?: boolean;
  sessionBranch?: boolean;
  chat: boolean;
  /** Read-only lookup of durable Bridge receipt; requires positive runtime negotiation. */
  promptStatus?: boolean;
  abort: boolean;
  /** Exact active-run guidance; missing means unsupported. */
  steer?: boolean;
  history: boolean;
  /** Supports image attachments. Use `fileAttachments` for non-image files. */
  attachments: boolean;
  /** Refines `attachments` to permit non-image files. Absent means unsupported. */
  fileAttachments?: boolean;
  /** Bounded text, PDF and common Office documents; distinct from arbitrary files. */
  documentAttachments?: boolean;
  sessions: boolean;
  sessionCreate: boolean;
  sessionRename: boolean;
  sessionReset: boolean;
  sessionDelete: boolean;
  /** Native reversible archive, with a separate archived-session listing. */
  sessionArchive?: boolean;
  /**
   * Asking the desktop app that holds a conversation to quit, so the phone can
   * continue it (`releaseSessionHolder`); requires positive runtime negotiation.
   */
  sessionHolderRelease?: boolean;
  /** Explicit text submission to a native queue. Requires runtime negotiation plus canQueue. */
  sessionQueue?: boolean;
  /** Native session-scoped execution permissions, independently of config diagnostics. */
  sessionPermissions?: boolean;
  agents: boolean;
  agentEdit: boolean;
  agentCreate: boolean;
  models: boolean;
  /** Refines `models.setSelection` to permit `scope: 'session'`; it is not a separate operation. */
  modelPerSession: boolean;
  /**
   * Refines `models` with Gateway config editing: catalog defaults, allowlist,
   * adding / deleting models and cost overrides. Absent means unsupported.
   */
  modelManage?: boolean;
  modelHealth?: boolean;
  /** Native session speed setting; requires positive runtime negotiation. */
  fastMode?: boolean;
  thinkingLevels: boolean;
  /**
   * Backend interprets the full `/command` catalog, so the App may offer it as
   * a menu. Hermes handles only its inline directives (`/model`, `/think`,
   * `/reasoning`, `/fast`) and posts anything else as a plain prompt.
   */
  slashCommands: boolean;
  skills: boolean;
  skillDiscover: boolean;
  /** Refines `AgentAdapter.prompt` skill installation; it is not a Management method. */
  skillInstall: boolean;
  cron: boolean;
  cronCreate: boolean;
  /** Per-job IANA timezone and OpenClaw execution options; absent refinements fail closed. */
  cronTimeZone?: boolean;
  cronAdvanced?: boolean;
  /** Per-job `agentTurn` model override is stored and honoured; Hermes requires positive Bridge negotiation. */
  cronModel?: boolean;
  heartbeat: boolean;
  /** On-demand, bounded retrieval of explicitly referenced local session files. */
  sessionFiles?: boolean;
  files: boolean;
  fileEdit: boolean;
  usage: boolean;
  cost: boolean;
  configManage: boolean;
  permissions: boolean;
  diagnostics: boolean;
  backups: boolean;
  tools: boolean;
  channels: boolean;
  /**
   * Refines `channels` with Gateway config writes: the direct-message session
   * scope and per-account enable switches. Absent means unsupported.
   */
  channelManage?: boolean;
  devices: boolean;
  nodes: boolean;
  logs: boolean;
  execApproval: boolean;
  pairRequests: boolean;
  /** Phone-started official update of every managed Bridge on the computer; requires positive runtime negotiation. */
  bridgeRemoteUpdate?: boolean;
  linkUpgrade?: boolean;
}

export type Capability = keyof Capabilities;

export const CAPABILITY_KEYS = [
  'profileManagement',
  'projects',
  'agentQuestions',
  'sessionBranch',
  'chat',
  'promptStatus',
  'abort',
  'steer',
  'history',
  'attachments',
  'fileAttachments',
  'documentAttachments',
  'sessions',
  'sessionCreate',
  'sessionRename',
  'sessionReset',
  'sessionDelete',
  'sessionArchive',
  'sessionHolderRelease',
  'sessionQueue',
  'sessionPermissions',
  'agents',
  'agentEdit',
  'agentCreate',
  'models',
  'modelPerSession',
  'modelManage',
  'modelHealth',
  'fastMode',
  'thinkingLevels',
  'slashCommands',
  'skills',
  'skillDiscover',
  'skillInstall',
  'cron',
  'cronCreate',
  'cronTimeZone',
  'cronAdvanced',
  'cronModel',
  'heartbeat',
  'sessionFiles',
  'files',
  'fileEdit',
  'usage',
  'cost',
  'configManage',
  'permissions',
  'diagnostics',
  'backups',
  'tools',
  'channels',
  'channelManage',
  'devices',
  'nodes',
  'logs',
  'execApproval',
  'pairRequests',
  'bridgeRemoteUpdate',
  'linkUpgrade',
] as const satisfies readonly Capability[];

const OPENCLAW_CAPABILITIES: Capabilities = {
  chat: true,
  abort: true,
  history: true,
  attachments: true,
  fileAttachments: true,
  sessions: true,
  sessionCreate: true,
  sessionRename: true,
  sessionReset: true,
  sessionDelete: true,
  agents: true,
  agentEdit: true,
  agentCreate: true,
  models: true,
  modelPerSession: true,
  modelManage: true,
  modelHealth: false,
  thinkingLevels: true,
  slashCommands: true,
  skills: true,
  skillDiscover: true,
  skillInstall: true,
  cron: true,
  cronCreate: true,
  cronTimeZone: true,
  cronAdvanced: true,
  cronModel: true,
  heartbeat: true,
  sessionFiles: true,
  files: true,
  fileEdit: true,
  usage: true,
  cost: true,
  configManage: true,
  permissions: true,
  diagnostics: true,
  backups: true,
  tools: true,
  channels: true,
  channelManage: true,
  devices: true,
  nodes: true,
  logs: true,
  execApproval: true,
  pairRequests: true,
  bridgeRemoteUpdate: true, linkUpgrade: true,
  /** Off at runtime until the Gateway advertises the question methods. */
  agentQuestions: true,
};

const HERMES_CAPABILITIES: Capabilities = {
  chat: true,
  steer: true,
  abort: true,
  history: true,
  attachments: true,
  fileAttachments: false,
  documentAttachments: true,
  sessions: true,
  sessionCreate: true,
  sessionRename: true,
  sessionReset: true,
  sessionDelete: true,
  agents: true,
  agentEdit: false,
  agentCreate: false,
  models: true,
  modelPerSession: false,
  modelManage: false,
  modelHealth: true,
  thinkingLevels: true,
  slashCommands: false,
  skills: true,
  skillDiscover: true,
  skillInstall: true,
  cron: true,
  cronCreate: true,
  heartbeat: false,
  cronModel: true,
  sessionFiles: true,
  files: true,
  fileEdit: true,
  usage: true,
  cost: true,
  configManage: false,
  permissions: false,
  diagnostics: false,
  backups: false,
  tools: false,
  channels: false,
  channelManage: false,
  devices: false,
  nodes: false,
  logs: false,
  execApproval: true,
  pairRequests: false,
  bridgeRemoteUpdate: true, linkUpgrade: true,
};

/** Chat with abort and history and nothing else: the row the Agent backends build on. */
const MINIMAL_CHAT_CAPABILITIES: Capabilities = {
  chat: true,
  abort: true,
  history: true,
  attachments: false,
  fileAttachments: false,
  sessions: false,
  sessionCreate: false,
  sessionRename: false,
  sessionReset: false,
  sessionDelete: false,
  agents: false,
  agentEdit: false,
  agentCreate: false,
  models: false,
  modelPerSession: false,
  modelManage: false,
  thinkingLevels: false,
  slashCommands: false,
  skills: false,
  skillDiscover: false,
  skillInstall: false,
  cron: false,
  cronCreate: false,
  heartbeat: false,
  files: false,
  fileEdit: false,
  usage: false,
  cost: false,
  configManage: false,
  permissions: false,
  diagnostics: false,
  backups: false,
  tools: false,
  channels: false,
  channelManage: false,
  devices: false,
  nodes: false,
  logs: false,
  execApproval: false,
  pairRequests: false,
  bridgeRemoteUpdate: false, linkUpgrade: false,
};

export const CAPABILITY_MATRIX: Record<BackendKind, Capabilities> = {
  'claude-code': { ...MINIMAL_CHAT_CAPABILITIES, bridgeRemoteUpdate: true, linkUpgrade: true, promptStatus: true, steer: false, sessionBranch: true, projects: true, chat: true, abort: true, history: true, attachments: true,
    sessions: true, sessionCreate: true, sessionRename: true, sessionReset: true, sessionDelete: true,
    models: true, modelPerSession: true, agentQuestions: true, execApproval: true },
  codex: { ...MINIMAL_CHAT_CAPABILITIES, bridgeRemoteUpdate: true, linkUpgrade: true, profileManagement: true, promptStatus: true, projects: true, chat: true, abort: true, steer: true, history: true, attachments: true,
    sessions: true, sessionCreate: true, sessionRename: true, sessionReset: true, sessionDelete: true, sessionArchive: true, sessionHolderRelease: true, sessionQueue: true, sessionPermissions: true,
    models: true, modelPerSession: true, fastMode: true, thinkingLevels: true, skills: true, agentQuestions: true, sessionBranch: true, execApproval: true },
  pi: { ...MINIMAL_CHAT_CAPABILITIES, bridgeRemoteUpdate: true, linkUpgrade: true, promptStatus: true, chat: true, abort: true, steer: true, history: true, attachments: true,
    sessions: true, sessionCreate: true, sessionRename: true, sessionReset: true, sessionDelete: true,
    models: true, modelPerSession: true, thinkingLevels: true, skills: true, agentQuestions: true, sessionBranch: true },
  /** ACP profile: no rename/reset/delete of native conversations, no attachments yet (docs/3.1/deepseek-harness.md). */
  'deepseek-harness': { ...MINIMAL_CHAT_CAPABILITIES, bridgeRemoteUpdate: true, linkUpgrade: true, profileManagement: true, promptStatus: true, projects: true, chat: true, abort: true, history: true,
    sessions: true, sessionCreate: true, models: true, modelPerSession: true, thinkingLevels: true, skills: true, execApproval: true },
  openclaw: OPENCLAW_CAPABILITIES,
  hermes: HERMES_CAPABILITIES,
  'local-model': {
    ...MINIMAL_CHAT_CAPABILITIES,
    chat: true, abort: true, history: true, attachments: true,
    models: true, bridgeRemoteUpdate: true, linkUpgrade: false,
  },
};

export type AttachmentCapabilities = Pick<
  Capabilities,
  'attachments' | 'fileAttachments' | 'documentAttachments'
>;

/** Canonicalizes MIME for classification, analytics, and serialized prompts. */
export function normalizeAttachmentMimeType(
  mimeType: string | null | undefined,
  fallback = 'application/octet-stream',
): string {
  const normalized = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
  return normalized || fallback.trim().toLowerCase();
}

export function isImageAttachmentMimeType(
  mimeType: string | null | undefined,
): boolean {
  return normalizeAttachmentMimeType(mimeType, '').startsWith('image/');
}

export function supportsFileAttachments(
  capabilities: AttachmentCapabilities | null | undefined,
): boolean {
  return capabilities?.attachments === true && (capabilities.fileAttachments === true || capabilities.documentAttachments === true);
}

const DOCUMENT_MIME_TYPES = new Set([
  'text/plain', 'text/markdown', 'text/csv', 'application/json', 'application/pdf', 'application/x-ipynb+json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export function supportsAttachmentMimeType(
  capabilities: AttachmentCapabilities | null | undefined,
  mimeType: string | null | undefined,
): boolean {
  if (capabilities?.attachments !== true) return false;
  return isImageAttachmentMimeType(mimeType) || capabilities.fileAttachments === true
    || (capabilities.documentAttachments === true && DOCUMENT_MIME_TYPES.has(normalizeAttachmentMimeType(mimeType)));
}

/** Validates both the declared prompt kind and its normalized MIME class. */
export function supportsPromptAttachment(
  capabilities: AttachmentCapabilities | null | undefined,
  attachment: Pick<PromptAttachment, 'type' | 'mimeType'>,
): boolean {
  const expectedType = isImageAttachmentMimeType(attachment.mimeType) ? 'image' : 'file';
  return attachment.type === expectedType
    && supportsAttachmentMimeType(capabilities, attachment.mimeType);
}

/**
 * Applies runtime capability evidence without ever enabling something the
 * backend's product contract marks unsupported.
 */
export function resolveCapabilities(
  backendKind: BackendKind,
  runtime?: Partial<Capabilities>,
): Capabilities {
  const baseline = CAPABILITY_MATRIX[backendKind];
  const resolved = { ...baseline };
  for (const key of CAPABILITY_KEYS) {
    if (runtime?.[key] === false) resolved[key] = false;
  }
  return resolved;
}
