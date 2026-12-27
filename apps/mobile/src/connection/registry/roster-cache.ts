import {
  HUMAN_SESSION_KINDS,
  NATIVE_SESSION_ORIGINS,
  isSessionHolderAppName,
  sessionActivityAt,
  type AgentDescriptor,
  type ConnectionDescriptor,
  type SessionDescriptor,
  type SessionKind,
} from '@clawket/agent-protocol';
import {
  StorageService,
  type DashboardCacheEntry,
} from '../../services/storage';
import {
  summarizeSessionSignals,
  type SessionWatermarks,
} from './unread-watermarks';

const ROSTER_CACHE_VERSION = 1;
const ROSTER_SCOPE_PREFIX = 'connection-registry:roster-cache:v1:';
const SESSION_KINDS = new Set<SessionKind>([
  'main',
  'channel',
  'direct',
  'group',
  'subagent',
  'cron',
  'other',
]);
const ATTENTION_KINDS = new Set<NonNullable<SessionDescriptor['attention']>>([
  'input',
  'approval',
  'error',
  'cron_failed',
]);

type PersistedRoster = {
  version: typeof ROSTER_CACHE_VERSION;
  connectionId: string;
  deleted?: true;
  agents: AgentDescriptor[];
  sessions: SessionDescriptor[];
};

export type RosterCacheSnapshot = Readonly<{
  connectionId: string;
  savedAt: number;
  connectionStateAtSave: string;
  agents: ReadonlyArray<AgentDescriptor>;
  sessions: ReadonlyArray<SessionDescriptor>;
}>;

/**
 * Where a connection's rows come from: the one live connection, a read-only
 * watcher of another connection (current data, no adapter to act through), or
 * the saved copy.
 */
export type RosterSource = 'live' | 'watch' | 'cache';

export type RosterSnapshotInput = Readonly<{
  connection: ConnectionDescriptor;
  agents: ReadonlyArray<AgentDescriptor>;
  sessions: ReadonlyArray<SessionDescriptor>;
  source: RosterSource;
  syncedAt: number;
  watermarks?: SessionWatermarks;
}>;

export type RosterAgentSummary = Readonly<{
  agent: AgentDescriptor;
  sessions: ReadonlyArray<SessionDescriptor>;
  preview?: string;
  /** Latest activity a person took part in across this Agent's human sessions; orders the roster. */
  lastActivityAt: number | null;
  unreadCount: number;
  hasUnread: boolean;
  /** Every unread ordinary session of this Agent; the roster badge itself only counts the main chat. */
  unreadSessionKeys?: ReadonlyArray<string>;
  attentionCount: number;
  attention: SessionDescriptor['attention'];
}>;

export type RosterConnectionGroup = Readonly<{
  connection: ConnectionDescriptor;
  source: RosterSource;
  syncedAt: number;
  agents: ReadonlyArray<RosterAgentSummary>;
  unreadCount: number;
  attentionCount: number;
  lastActivityAt: number | null;
}>;

export interface RosterCacheStorage {
  getDashboardCache<T>(scopeKey: string): Promise<DashboardCacheEntry<T> | null>;
  setDashboardCache<T>(scopeKey: string, entry: DashboardCacheEntry<T>): Promise<void>;
}

export interface RosterCacheOptions {
  storage?: RosterCacheStorage;
  now?: () => number;
}

function rosterScope(connectionId: string): string {
  return `${ROSTER_SCOPE_PREFIX}${encodeURIComponent(connectionId)}`;
}

function readString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized || undefined;
}

function normalizeAgent(value: unknown, connectionId: string): AgentDescriptor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const agentId = readString(record.agentId);
  const name = readString(record.name);
  const mainSessionKey = record.entryMode === 'sessions' && record.mainSessionKey === '' ? '' : readString(record.mainSessionKey);
  if (record.connectionId !== connectionId || !agentId || !name || mainSessionKey === undefined || typeof record.isMain !== 'boolean') {
    return null;
  }
  const emoji = readString(record.emoji);
  const avatarUrl = readString(record.avatarUrl);
  return {
    connectionId,
    agentId,
    name,
    ...(emoji ? { emoji } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
    isMain: record.isMain,
    mainSessionKey,
    ...(record.entryMode === 'sessions' ? { entryMode: 'sessions' as const } : {}),
  };
}

function normalizeSession(value: unknown, connectionId: string): SessionDescriptor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const agentId = readString(record.agentId);
  const key = readString(record.key);
  const title = readString(record.title);
  const updatedAt = record.updatedAt === null
    ? null
    : typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : undefined;
  const lastActivityAt = record.lastActivityAt;
  const lastActivityAtValid = lastActivityAt === undefined
    || lastActivityAt === null
    || (typeof lastActivityAt === 'number' && Number.isFinite(lastActivityAt));
  const actions = record.allowedActions;
  if (
    record.connectionId !== connectionId
    || !agentId
    || !key
    || !title
    || !SESSION_KINDS.has(record.kind as SessionKind)
    || updatedAt === undefined
    || !lastActivityAtValid
    || typeof record.hasActiveRun !== 'boolean'
    || !actions
    || typeof actions !== 'object'
    || Array.isArray(actions)
  ) {
    return null;
  }
  const allowedActions = actions as Record<string, unknown>;
  if (
    typeof allowedActions.rename !== 'boolean'
    || typeof allowedActions.reset !== 'boolean'
    || typeof allowedActions.delete !== 'boolean'
    || typeof allowedActions.pin !== 'boolean'
  ) {
    return null;
  }
  const attention = record.attention === null || record.attention === undefined
    ? null
    : ATTENTION_KINDS.has(record.attention as NonNullable<SessionDescriptor['attention']>)
      ? record.attention as NonNullable<SessionDescriptor['attention']>
      : undefined;
  if (attention === undefined) return null;
  const channel = readString(record.channel);
  const preview = readString(record.preview);
  const model = readString(record.model);
  const sessionId = readString(record.sessionId);
  const parentSessionKey = readString(record.parentSessionKey);
  const candidateProject = record.project as Record<string, unknown> | undefined;
  const project = candidateProject && typeof candidateProject === 'object' && !Array.isArray(candidateProject)
    && typeof candidateProject.id === 'string' && candidateProject.id.length > 0 && candidateProject.id.length <= 200
    && typeof candidateProject.name === 'string' && candidateProject.name.length <= 1024
    && typeof candidateProject.path === 'string' && candidateProject.path.length <= 8192
    && typeof candidateProject.available === 'boolean'
    ? { id: candidateProject.id, name: candidateProject.name, path: candidateProject.path, available: candidateProject.available }
    : undefined;
  const source = record.source === 'bridge' || record.source === 'native'
    ? record.source
    : undefined;
  const nativeOrigin = (NATIVE_SESSION_ORIGINS as readonly unknown[]).includes(record.nativeOrigin)
    ? record.nativeOrigin as SessionDescriptor['nativeOrigin']
    : undefined;
  return {
    connectionId,
    agentId,
    key,
    kind: record.kind as SessionKind,
    title,
    ...(channel ? { channel } : {}),
    updatedAt,
    ...(lastActivityAt !== undefined ? { lastActivityAt: lastActivityAt as number | null } : {}),
    ...(preview ? { preview } : {}),
    ...(model ? { model } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(typeof record.archived === 'boolean' ? { archived: record.archived } : {}),
    hasActiveRun: record.hasActiveRun,
    attention,
    ...(parentSessionKey ? { parentSessionKey } : {}),
    ...(record.subAgent === true ? { subAgent: true as const } : {}),
    ...(source ? { source } : {}),
    ...(nativeOrigin ? { nativeOrigin } : {}),
    ...(project ? { project } : {}),
    ...(typeof record.canContinue === 'boolean' ? { canContinue: record.canContinue } : {}),
    ...(['in_use', 'ownership_unknown', 'project_unavailable'].includes(record.continuationBlockedReason as string)
      ? { continuationBlockedReason: record.continuationBlockedReason as SessionDescriptor['continuationBlockedReason'] } : {}),
    ...(record.continuationBlockedReason === 'in_use' && isSessionHolderAppName(record.continuationHolderApp) ? { continuationHolderApp: record.continuationHolderApp } : {}),
    allowedActions: {
      rename: allowedActions.rename,
      reset: allowedActions.reset,
      delete: allowedActions.delete,
      pin: allowedActions.pin,
      ...(typeof allowedActions.archive === 'boolean' ? { archive: allowedActions.archive } : {}),
    },
  };
}

function normalizePersistedRoster(value: unknown, connectionId: string): PersistedRoster | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Partial<PersistedRoster>;
  if (
    record.version !== ROSTER_CACHE_VERSION
    || record.connectionId !== connectionId
    || record.deleted === true
    || !Array.isArray(record.agents)
    || !Array.isArray(record.sessions)
  ) {
    return null;
  }
  const agents = record.agents.map((agent) => normalizeAgent(agent, connectionId));
  const sessions = record.sessions.map((session) => normalizeSession(session, connectionId));
  if (agents.some((agent) => agent === null) || sessions.some((session) => session === null)) {
    return null;
  }
  const agentIds = new Set((agents as AgentDescriptor[]).map((agent) => agent.agentId));
  const sessionKeys = new Set((sessions as SessionDescriptor[]).map((session) => session.key));
  if (agentIds.size !== agents.length || sessionKeys.size !== sessions.length) return null;
  return {
    version: ROSTER_CACHE_VERSION,
    connectionId,
    agents: agents as AgentDescriptor[],
    sessions: sessions as SessionDescriptor[],
  };
}

function activityValue(value: number | null): number {
  return value ?? Number.NEGATIVE_INFINITY;
}

/**
 * Roster order is recency of human activity only (owner decision 2026-09-16).
 * Unread and attention stay badges: ordering on transient state made rows move
 * without the user doing anything, and the list is short enough to scan.
 */
export function compareAgentSummaries(a: RosterAgentSummary, b: RosterAgentSummary): number {
  return activityValue(b.lastActivityAt) - activityValue(a.lastActivityAt)
    || a.agent.connectionId.localeCompare(b.agent.connectionId)
    || a.agent.agentId.localeCompare(b.agent.agentId);
}

function compareConnectionGroups(a: RosterConnectionGroup, b: RosterConnectionGroup): number {
  return activityValue(b.lastActivityAt) - activityValue(a.lastActivityAt)
    || a.connection.createdAt - b.connection.createdAt
    || a.connection.id.localeCompare(b.connection.id);
}

function buildAgentSummary(
  agent: AgentDescriptor,
  agentSessions: SessionDescriptor[],
  watermarks: SessionWatermarks,
  liveSignalsEnabled: boolean,
): RosterAgentSummary {
  const signals = summarizeSessionSignals(agentSessions, watermarks, {
    unreadEnabled: liveSignalsEnabled,
  });
  const mainUnreadCount = Number(signals.unreadSessionKeys.includes(agent.mainSessionKey));
  let main: SessionDescriptor | undefined;
  let recentSession: SessionDescriptor | undefined;
  let latest = Number.NEGATIVE_INFINITY;
  for (const session of agentSessions) {
    if (session.key === agent.mainSessionKey) main ??= session;
    if (!HUMAN_SESSION_KINDS.has(session.kind)) continue;
    const at = sessionActivityAt(session);
    if (at === null) continue;
    if (!recentSession || at > latest || (at === latest && recentSession.key !== agent.mainSessionKey
      && (session.key === agent.mainSessionKey || session.key.localeCompare(recentSession.key) < 0))) {
      recentSession = session;
      latest = at;
    }
  }
  const previewSession = recentSession ?? main;
  const previewText = previewSession?.preview;
  // An untitled session's descriptor title falls back to its opaque key, which is not a name.
  const namedTitle = previewSession?.title?.trim() && previewSession.title.trim() !== previewSession.key
    ? previewSession.title : undefined;
  const sourceTitle = previewSession && previewSession.key !== agent.mainSessionKey
    ? previewSession.channel || namedTitle : undefined;
  const messageFirst = agent.entryMode === 'sessions' || agent.agentId === 'pi';
  const preview = previewText && sourceTitle && !messageFirst ? `${sourceTitle}: ${previewText}` : previewText
    ?? (agent.entryMode === 'sessions' && recentSession ? readString(recentSession.title) : undefined);
  return Object.freeze({
    agent,
    sessions: Object.freeze(agentSessions),
    ...(preview ? { preview } : {}),
    lastActivityAt: signals.lastActivityAt,
    unreadCount: mainUnreadCount,
    hasUnread: mainUnreadCount > 0,
    unreadSessionKeys: signals.unreadSessionKeys,
    attentionCount: liveSignalsEnabled ? signals.attentionCount : 0,
    attention: liveSignalsEnabled ? signals.attention : null,
  });
}

export function aggregateRoster(
  inputs: ReadonlyArray<RosterSnapshotInput>,
  activeConnectionId: string | null,
): ReadonlyArray<RosterConnectionGroup> {
  const groups = inputs.map((input): RosterConnectionGroup => {
    const liveSignalsEnabled = input.source === 'watch'
      || (input.source === 'live' && input.connection.id === activeConnectionId);
    const watermarks = input.watermarks ?? {};
    const byAgent = new Map<string, SessionDescriptor[]>();
    for (const session of input.sessions) {
      if (session.connectionId !== input.connection.id) continue;
      const group = byAgent.get(session.agentId);
      if (group) group.push(session);
      else byAgent.set(session.agentId, [session]);
    }
    const agents = input.agents
      .filter((agent) => agent.connectionId === input.connection.id)
      .map((agent) => buildAgentSummary(
        agent,
        byAgent.get(agent.agentId) ?? [],
        watermarks,
        liveSignalsEnabled,
      ))
      .sort(compareAgentSummaries);
    const unreadCount = agents.reduce((total, agent) => total + agent.unreadCount, 0);
    const attentionCount = agents.reduce((total, agent) => total + agent.attentionCount, 0);
    const lastActivityAt = agents.reduce<number | null>(
      (latest, agent) => latest === null || activityValue(agent.lastActivityAt) > latest
        ? agent.lastActivityAt
        : latest,
      null,
    );
    return Object.freeze({
      connection: input.connection,
      source: input.source,
      syncedAt: input.syncedAt,
      agents: Object.freeze(agents),
      unreadCount,
      attentionCount,
      lastActivityAt,
    });
  });
  return Object.freeze(groups.sort(compareConnectionGroups));
}

export function flattenRoster(
  groups: ReadonlyArray<RosterConnectionGroup>,
): ReadonlyArray<RosterAgentSummary> {
  return Object.freeze(groups.flatMap((group) => group.agents));
}

export class RosterCache {
  private readonly storage: RosterCacheStorage;
  private readonly now: () => number;
  private operation: Promise<void> = Promise.resolve();

  constructor(options: RosterCacheOptions = {}) {
    this.storage = options.storage ?? StorageService;
    this.now = options.now ?? Date.now;
  }

  async set(
    connectionId: string,
    agents: ReadonlyArray<AgentDescriptor>,
    sessions: ReadonlyArray<SessionDescriptor>,
    connectionStateAtSave = 'ready',
  ): Promise<RosterCacheSnapshot> {
    return this.enqueue(async () => {
      const normalizedConnectionId = connectionId.trim();
      if (!normalizedConnectionId) throw new Error('Connection id is required.');
      const payload = normalizePersistedRoster({
        version: ROSTER_CACHE_VERSION,
        connectionId: normalizedConnectionId,
        agents,
        sessions,
      }, normalizedConnectionId);
      if (!payload) throw new Error('Roster cache contains invalid or cross-connection descriptors.');
      const scope = rosterScope(normalizedConnectionId);
      const savedAt = this.now();
      await this.storage.setDashboardCache(scope, {
        version: 2,
        cacheKey: scope,
        savedAt,
        source: 'network',
        connectionStateAtSave,
        data: payload,
      });
      return Object.freeze({
        connectionId: normalizedConnectionId,
        savedAt,
        connectionStateAtSave,
        agents: Object.freeze(payload.agents),
        sessions: Object.freeze(payload.sessions),
      });
    });
  }

  /**
   * Rewrites the cached Agent descriptors in place while keeping the entry's own
   * save time and state, so a local edit cannot pose as fresh backend evidence.
   */
  async updateAgents(
    connectionId: string,
    update: (agents: ReadonlyArray<AgentDescriptor>) => ReadonlyArray<AgentDescriptor>,
  ): Promise<RosterCacheSnapshot | null> {
    return this.enqueue(async () => {
      const normalizedConnectionId = connectionId.trim();
      if (!normalizedConnectionId) return null;
      const scope = rosterScope(normalizedConnectionId);
      const entry = await this.storage.getDashboardCache<PersistedRoster>(scope);
      const payload = normalizePersistedRoster(entry?.data, normalizedConnectionId);
      if (!entry || !payload) return null;
      const next = normalizePersistedRoster({
        version: ROSTER_CACHE_VERSION,
        connectionId: normalizedConnectionId,
        agents: [...update(payload.agents)],
        sessions: payload.sessions,
      }, normalizedConnectionId);
      if (!next) throw new Error('Roster cache contains invalid or cross-connection descriptors.');
      await this.storage.setDashboardCache(scope, { ...entry, data: next });
      return Object.freeze({
        connectionId: normalizedConnectionId,
        savedAt: entry.savedAt,
        connectionStateAtSave: entry.connectionStateAtSave,
        agents: Object.freeze(next.agents),
        sessions: Object.freeze(next.sessions),
      });
    });
  }

  async get(connectionId: string): Promise<RosterCacheSnapshot | null> {
    return this.enqueue(() => this.read(connectionId));
  }

  private async read(connectionId: string): Promise<RosterCacheSnapshot | null> {
    const normalizedConnectionId = connectionId.trim();
    if (!normalizedConnectionId) return null;
    const entry = await this.storage.getDashboardCache<PersistedRoster>(rosterScope(normalizedConnectionId));
    const payload = normalizePersistedRoster(entry?.data, normalizedConnectionId);
    if (!entry || !payload) return null;
    return Object.freeze({
      connectionId: normalizedConnectionId,
      savedAt: entry.savedAt,
      connectionStateAtSave: entry.connectionStateAtSave,
      agents: Object.freeze(payload.agents),
      sessions: Object.freeze(payload.sessions),
    });
  }

  async getMany(connectionIds: ReadonlyArray<string>): Promise<ReadonlyArray<RosterCacheSnapshot>> {
    // Keep writes behind the entire read, including a failed pair. Limit
    // simultaneous deserialization of large saved catalogs at cold start.
    return this.enqueue(async () => {
      const snapshots: RosterCacheSnapshot[] = [];
      for (let i = 0; i < connectionIds.length; i += 2) {
        const pair = await Promise.allSettled(connectionIds.slice(i, i + 2).map(id => this.read(id)));
        for (const result of pair) {
          if (result.status === 'rejected') throw result.reason;
          if (result.value) snapshots.push(result.value);
        }
      }
      return Object.freeze(snapshots);
    });
  }

  async remove(connectionId: string): Promise<void> {
    await this.enqueue(async () => {
      const normalizedConnectionId = connectionId.trim();
      if (!normalizedConnectionId) return;
      const scope = rosterScope(normalizedConnectionId);
      await this.storage.setDashboardCache(scope, {
        version: 2,
        cacheKey: scope,
        savedAt: this.now(),
        source: 'network',
        connectionStateAtSave: 'deleted',
        data: {
          version: ROSTER_CACHE_VERSION,
          connectionId: normalizedConnectionId,
          deleted: true,
          agents: [],
          sessions: [],
        },
      });
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.operation.then(operation, operation);
    this.operation = pending.then(() => undefined, () => undefined);
    return pending;
  }
}

export const rosterCache = new RosterCache();
