import { isOpenClawSubAgent, stripOpenClawMediaDirectives } from '@clawket/inbox';
import { reconcileOpenClawArtifactHistory } from './gateway-attachments';
import type { GatewayAdapterEvent } from './gateway-session-update';
import type { AgentAdapter, SessionUpdate, SessionHistory } from '@clawket/agent-protocol';
import { OpenClawAsks } from './openclaw-asks';
import { OpenClawHeartbeats } from './openclaw-heartbeats';
import { readRebuildingOpenClawHistory } from './openclaw-history-retry';
import { OpenClawArtifactReader } from './openclaw-artifacts';
import { requestLocalUsage } from '../../services/usage-time-zone';
import type { SessionFilesOperations } from '@clawket/agent-protocol';
import { openClawHistoryRequest, openClawHistoryCursor } from './openclaw-history-pagination';
import { withSkillInvocations } from './skill-invocation';
import { SessionCatalogSupersededError } from './session-catalog';
import {
  AdapterError,
  resolveCapabilities,
  type AgentDescriptor,
  type ChannelAccountEnabledWrite,
  type ChannelRoutingSettings,
  type ConnectionRecord,
  type CronRunContent,
  type CronRunLogEntry,
  type DiscoverResult,
  type HeartbeatSettings,
  type ManagementOperations,
  type ModelCatalogAddInput,
  type ModelCatalogModelRef,
  type ModelCatalogState,
  type ModelCatalogWrite,
  type ModelCostWrite,
  type ModelDeletionPreview,
  type ModelSelectionState,
  type ModelSelectionWrite,
  type ModelSelectionWriteResult,
  type PromptInput,
  type SessionDescriptor,
  type ThinkingLevel,
  type ToolPolicy,
} from '@clawket/agent-protocol';
import { searchDiscoverSkills } from '../../features/discover';
import { StorageService } from '../../services/storage';
import { parseLastHeartbeat } from '../../utils/console-heartbeat';
import type { ConnectionState as LegacyConnectionState, GatewayConfig } from '../../types';
import type { AgentIdentity, AgentsListResult } from '../../types/agent';
import type { RosterAgents } from '../roster-agents';
import {
  buildChannelAccountEnabledPatch,
  buildDmScopePatch,
  buildGatewayRuntimePatch,
  parseDmScope,
  parseGatewayRuntimeSettings,
} from '../../utils/gateway-settings';
import { buildModelCatalogPatch, buildModelCatalogState } from '../../utils/model-catalog';
import { analyzeModelDeletion, buildDeleteModelConfig } from '../../utils/model-config-delete';
import { buildAddModelPatch, buildModelCostPatch } from '../../utils/model-cost-config';
import {
  normalizeSessionUpdatedAt,
  OpenClawActivityClock,
  resolveOpenClawActivityAt,
  type OpenClawSessionMapOptions,
} from './gateway-activity';
import {
  GatewayAdapterBase,
  inferOpenClawAgentId,
  inferOpenClawSessionKind,
  sessionTitle,
  toAdapterError,
  type GatewayAdapterOptions,
  type GatewaySessionRecord,
  type GatewayHistoryPayload,
} from './gateway-adapter';
import { OPENCLAW_GATEWAY_PROTOCOL_PROFILE } from './gateway-profiles';
import { extractCronDeliveries, resolveCronRunSessionKey } from './cron-run-content';
import { BRIDGE_REMOTE_UPDATE_CAPABILITY, BRIDGE_UPDATE_START_METHOD, type BridgeUpdateOperations } from '@clawket/agent-protocol';
import { bridgeUpdateOperations } from './bridge-update';

// Message sends sit near the end of a run; one page covers every recorded run so far.
const CRON_RUN_HISTORY_LIMIT = 200;
const IDENTITY_FRESH_MS = 60_000;
type IdentityEntry = {
  signature: string;
  value?: AgentIdentity;
  expiresAt: number;
  pending?: Promise<void>;
};

function identityText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export const OPENCLAW_BRIDGE_CAPABILITY = 'bridge.capabilities.v2';

export type OpenClawBridgeCapabilityMode = 'unknown' | 'v2' | 'legacy';

export type OpenClawAdapterOptions = GatewayAdapterOptions & {
  bridgeCapabilityMode?: OpenClawBridgeCapabilityMode;
  loadBridgeCapabilityMode?: () => Promise<Exclude<OpenClawBridgeCapabilityMode, 'unknown'> | null>;
  onBridgeCapabilityMode?: (mode: Exclude<OpenClawBridgeCapabilityMode, 'unknown'>) => void | Promise<void>;
};

export type OpenClawConnectMetaGateway = {
  setConnectRequestMeta?: (meta?: { capabilities: string[] }) => void;
  getConnectResponseCapabilities?: () => readonly string[] | undefined;
};

export class OpenClawAdapter extends GatewayAdapterBase {
  private historyEpoch = 0;
  private artifactReader?: OpenClawArtifactReader;
  private readonly bridgeArtifacts = {
    open: (sessionKey: string, artifactId: string) => this.invoke(() => this.gateway.request<import('@clawket/agent-protocol').SessionFile>('clawket.artifacts.open', { sessionKey, artifactId }, 60_000)),
    read: (sessionKey: string, id: string, offset: number) => this.invoke(() => this.gateway.request<import('@clawket/agent-protocol').SessionFileChunk>('clawket.artifacts.read', { sessionKey, id, offset })),
  };
  public get artifacts(): import('@clawket/agent-protocol').ArtifactOperations | undefined {
    if (this.state !== 'ready') return undefined;
    if (this.gateway.supportsMethod?.('clawket.artifacts.open') && this.gateway.supportsMethod?.('clawket.artifacts.read')) return this.bridgeArtifacts;
    return this.connection.transportKind !== 'relay' && this.gateway.supportsMethod?.('artifacts.get') && this.gateway.supportsMethod?.('artifacts.download') ? this.artifactReader?.operations : undefined;
  }

  private readonly remoteUpdateOperations = bridgeUpdateOperations(method => this.invoke(() => method === BRIDGE_UPDATE_START_METHOD
    ? this.gateway.requestBridgeUpdate() : this.gateway.requestBridgeUpdateStatus()));
  public get bridgeUpdate(): BridgeUpdateOperations | undefined {
    return this.state === 'ready' && this.capabilities.bridgeRemoteUpdate ? this.remoteUpdateOperations : undefined;
  }

  public get sessionFiles(): SessionFilesOperations | undefined {
    if (!this.capabilities.sessionFiles) return undefined;
    return {
      list: sessionKey => this.invoke(() => this.gateway.request('clawket.files.list', { sessionKey })),
      read: (sessionKey, id, offset) => this.invoke(() => this.gateway.request('clawket.files.read', { sessionKey, id, offset })),
    };
  }
  public readonly management: ManagementOperations;

  private bridgeCapabilityMode: OpenClawBridgeCapabilityMode;
  private readonly loadBridgeCapabilityMode?: OpenClawAdapterOptions['loadBridgeCapabilityMode'];
  private readonly onBridgeCapabilityMode?: OpenClawAdapterOptions['onBridgeCapabilityMode'];
  private bridgeCapabilityModeLoad: Promise<void> | null = null;
  private bridgeCapabilityModeLoaded: boolean;
  private compatibilityFallbackAttempted = false;
  private v2HandshakeStarted = false;

  constructor(record: ConnectionRecord, options: OpenClawAdapterOptions = {}) {
    super({
      record,
      gatewayConfig: toOpenClawGatewayConfig(record),
      backendCapabilities: 'openclaw',
      protocolProfile: OPENCLAW_GATEWAY_PROTOCOL_PROFILE,
      fallbackSessionKey: 'agent:main:main',
      options,
    });
    this.artifactReader = new OpenClawArtifactReader((method, params) => this.invoke(() => this.gateway.request(method, params)), record.url);
    this.bridgeCapabilityMode = options.bridgeCapabilityMode ?? 'unknown';
    this.bridgeCapabilityModeLoaded = this.bridgeCapabilityMode !== 'unknown'
      || !options.loadBridgeCapabilityMode;
    this.loadBridgeCapabilityMode = options.loadBridgeCapabilityMode;
    this.onBridgeCapabilityMode = options.onBridgeCapabilityMode;
    this.currentCapabilities = resolveCapabilities('openclaw', { sessionFiles: false, bridgeRemoteUpdate: false, agentQuestions: false });
    this.management = this.createManagementOperations();
  }

  private readonly asks = new OpenClawAsks({
    gateway: this.gateway,
    readAgents: async () => { if (!this.latestRoster) await this.listRosterAgents().catch(() => undefined); },
    mainSessionKey: agentId => this.mainSessionKey(agentId),
    emit: update => this.emitUpdate(update),
  });
  private readonly heartbeats = new OpenClawHeartbeats();

  /** Absent until a Gateway offers questions; a short reconnect keeps an open answer on screen. */
  public get questions(): AgentAdapter['questions'] {
    return this.capabilities.agentQuestions ? this.asks.questions : undefined;
  }

  private mainSessionKey(agentId: string | undefined): string {
    const agents = this.latestRoster?.describe() ?? [];
    const agent = agents.find(candidate => (agentId ? candidate.agentId === agentId : candidate.isMain));
    return agent?.mainSessionKey ?? `agent:${agentId ?? 'main'}:main`;
  }

  protected override transformGatewayUpdates(event: GatewayAdapterEvent, mapped: SessionUpdate[]): SessionUpdate[] {
    const updates = event.type === 'heartbeatActivity' || event.type === 'heartbeatFinished'
      ? this.heartbeatUpdates(event, mapped)
      : this.asks.updates(event, mapped);
    if (!this.artifacts) return updates;
    return updates.map(update => {
      if (update.type === 'agent_message_chunk' || update.type === 'agent_commentary_chunk') return { ...update, text: stripOpenClawMediaDirectives(update.text) };
      if ((update.type === 'run_finished' || update.type === 'agent_message') && update.message) return { ...update, message: { ...update.message, content: stripOpenClawMediaDirectives(update.message.content) } };
      return update;
    });
  }

  /**
   * A heartbeat is no run, but the phone may have taken it for one: when it connects in the middle,
   * the list and the history count it as active before any event tells what it is.
   */
  private heartbeatUpdates(
    event: Extract<GatewayAdapterEvent, { type: 'heartbeatActivity' | 'heartbeatFinished' }>,
    mapped: SessionUpdate[],
  ): SessionUpdate[] {
    const { runId, sessionKey } = event.payload;
    const shown = this.heartbeats.observe(runId, sessionKey, event.type === 'heartbeatFinished') || this.isActiveRun(runId);
    if (!sessionKey) return mapped;
    if (!shown) {
      this.refreshActiveRunSnapshots(sessionKey);
      return mapped;
    }
    const message = mapped.flatMap(update => update.type === 'agent_message' ? update.message : [])[0];
    return [{ type: 'run_finished', sessionKey, runId, stopReason: 'end_turn', message }];
  }

  public override async loadSession(key: string, options?: { limit?: number; cursor?: string }): Promise<SessionHistory> {
    const epoch = this.historyEpoch;
    const askedAt = Date.now();
    const history = this.heartbeats.correct(await readRebuildingOpenClawHistory(
      () => super.loadSession(key, options),
      () => this.state === 'ready' && this.historyEpoch === epoch,
    ), askedAt);
    return this.artifacts ? { ...history, messages: reconcileOpenClawArtifactHistory(history.messages),
      ...(history.activeRun ? { activeRun: { ...history.activeRun, text: stripOpenClawMediaDirectives(history.activeRun.text) } } : {}),
    } : history;
  }

  protected override historyRequest(key: string, options?: { limit?: number; cursor?: string }): Record<string, unknown> {
    return openClawHistoryRequest(key, options);
  }

  protected override historyCursor(key: string, payload: GatewayHistoryPayload | undefined): string | undefined {
    return openClawHistoryCursor(key, payload);
  }

  /** Gateways with offset pages report `hasMore` on every page; older ones omit it. */
  protected override historyPaginationReported(payload: GatewayHistoryPayload | undefined): boolean {
    return typeof payload?.hasMore === 'boolean';
  }

  public get negotiatedBridgeCapabilityMode(): OpenClawBridgeCapabilityMode {
    return this.bridgeCapabilityMode;
  }

  public override async connect(): Promise<void> {
    await this.loadPersistedBridgeCapabilityMode();
    const extension = this.gateway as typeof this.gateway & OpenClawConnectMetaGateway;
    const canControlMeta = typeof extension.setConnectRequestMeta === 'function';

    if (!canControlMeta) {
      extension.setConnectRequestMeta?.(undefined);
      await this.connectGateway();
      if (this.bridgeCapabilityMode === 'unknown') this.rememberBridgeCapabilityMode('legacy');
      return;
    }

    // caps is Gateway-compatible even through old Bridges. Re-advertise it on
    // each handshake so a cached legacy result cannot hide a later Bridge upgrade.
    extension.setConnectRequestMeta?.({ capabilities: [OPENCLAW_BRIDGE_CAPABILITY] });
    try {
      await this.connectGateway();
      const capabilities = extension.getConnectResponseCapabilities?.();
      this.rememberBridgeCapabilityMode(
        capabilities?.includes(OPENCLAW_BRIDGE_CAPABILITY) ? 'v2' : 'legacy',
      );
    } catch (error) {
      if (
        this.compatibilityFallbackAttempted
        || !this.isV2FallbackEligible(error)
      ) {
        throw error;
      }
      this.compatibilityFallbackAttempted = true;
      extension.setConnectRequestMeta?.(undefined);
      this.restartGatewayForCompatibilityRetry();
      await this.connectGateway();
      this.rememberBridgeCapabilityMode('legacy');
    }
  }

  public async listAgents(): Promise<AgentDescriptor[]> {
    const scope = this.identities;
    const read = await this.listRosterAgents();
    const agents = read.identities ? await read.identities : read.agents;
    if (scope !== this.identities) return [];
    const latest = this.latestRoster;
    if (!latest || latest.read === read) return agents;
    // Join at most one replacement batch after a pull. A poll can change
    // only the routing, so even valid labels need the latest default and key.
    if (!agents.length && latest.read.identities) await latest.read.identities;
    return scope === this.identities ? this.latestRoster?.describe() ?? [] : [];
  }

  private identities = new Map<string, IdentityEntry>();
  private pendingAgentList?: Promise<AgentsListResult>;
  private latestRoster?: { read: RosterAgents; describe: () => AgentDescriptor[] };

  private invalidateIdentities(): void {
    this.identities = new Map();
    this.pendingAgentList = undefined;
    this.latestRoster = undefined;
  }

  public async listRosterAgents(refresh = false): Promise<RosterAgents> {
    // A connection generation owns only the current roster. Never allow late
    // metadata to refill it after a reconnect, an edit or a removed Agent.
    const scope = this.identities;
    const request = this.pendingAgentList ??= this.invoke(() => this.gateway.listAgents());
    let result: AgentsListResult;
    try {
      result = await request;
    } finally {
      if (this.pendingAgentList === request) this.pendingAgentList = undefined;
    }
    if (scope !== this.identities) throw new SessionCatalogSupersededError();
    const rawAgents = result.agents.length > 0
      ? result.agents
      : [{ id: result.defaultId || 'main', name: result.defaultId || 'main' }];
    const ids = new Set(rawAgents.map(agent => agent.id));
    for (const id of scope.keys()) if (!ids.has(id)) scope.delete(id);
    const entries = rawAgents.map(agent => {
      const { id, identity } = agent;
      const signature = JSON.stringify([agent.name, identity?.name, identity?.emoji, identity?.avatarUrl, identity?.avatar]);
      const current = scope.get(id);
      const same = current?.signature === signature ? current : undefined;
      if (same && !refresh && (same.pending || same.expiresAt > Date.now())) return same;
      // A failed lookup may be retried while another Agent is still loading.
      // A passive retry can finish the original roster too. An explicit
      // refresh replaces the entry so a delayed old reply cannot win.
      const entry: IdentityEntry = same && !refresh ? same : { signature, expiresAt: 0, value: same?.value };
      scope.set(id, entry);
      entry.pending = this.invoke(() => this.gateway.fetchIdentity(id)).catch(() => undefined).then(value => {
        const name = identityText(value?.name);
        const emoji = identityText(value?.emoji);
        const avatar = identityText(value?.avatar);
        entry.value = name || emoji || avatar ? { name, emoji, avatar } : undefined;
        entry.expiresAt = entry.value ? Date.now() + IDENTITY_FRESH_MS : 0;
        entry.pending = undefined;
      });
      return entry;
    });
    const describe = () => rawAgents.map((agent, i) => {
      const identity = entries[i].value;
      // agents.list reports the configured alias, sessions.list uses a scoped key.
      // Keep other agents scoped even when an older peer returns a fully qualified key.
      const mainAlias = result.mainKey?.trim() || 'main';
      const mainSessionKey = mainAlias.startsWith('agent:')
        ? (agent.id === result.defaultId ? mainAlias : `agent:${agent.id}:main`)
        : `agent:${agent.id}:${mainAlias.toLowerCase()}`;
      const avatar = identity?.avatar || agent.identity?.avatarUrl || agent.identity?.avatar;
      return {
        connectionId: this.connection.id,
        agentId: agent.id,
        name: identity?.name || agent.identity?.name || agent.name || agent.id,
        emoji: identity?.emoji || agent.identity?.emoji,
        avatarUrl: resolveGatewayAvatarUrl(avatar, () => this.gateway.getBaseUrl()),
        isMain: agent.id === 'main' || agent.id === result.defaultId,
        mainSessionKey,
      } satisfies AgentDescriptor;
    });
    const agents = describe();
    const preferred = agents.find((agent) => agent.isMain) ?? agents[0];
    if (preferred) this.setFallbackSessionKey(preferred.mainSessionKey);
    const pending = entries.flatMap(entry => entry.pending ?? []);
    const identities = pending.length ? Promise.all(pending).then(() => {
      if (scope !== this.identities || rawAgents.some((agent, i) => scope.get(agent.id) !== entries[i])) return [];
      return describe();
    }).catch(() => []) : undefined; // An optional profile must not fail discovery or block a later read.
    const read = { agents, identities };
    this.latestRoster = { read, describe };
    return read;
  }

  private readonly activityClock = new OpenClawActivityClock();
  // A Gateway that reports per-session thinking levels (2026.x) also validates
  // `sessions.patch` thinkingLevel; older ones keep the `/think` command path.
  private reportsSessionThinking = false;

  public async listSessions(agentId?: string): Promise<SessionDescriptor[]> {
    const snapshot = await this.readSessionSnapshot(async () => {
      const askedAt = Date.now();
      const sessions = (await this.invoke(() => this.gateway.listSessions({ limit: 200 }))).map((session) => (
        this.heartbeats.explains(session.key, askedAt) && !this.hasActiveRunForSession(session.key)
          ? { ...session, hasActiveRun: false } : session
      ));
      const options = this.activityClock.observe(sessions);
      this.reportsSessionThinking ||= sessions.some((session) => readOpenClawSessionThinking(session).thinkingLevels);
      return sessions.map((session) => mapOpenClawSession(this.connection.id, session, undefined, options));
    });
    return agentId ? snapshot.filter((session) => session.agentId === agentId) : snapshot;
  }

  public async prompt(key: string, input: PromptInput): Promise<{ runId: string }> {
    this.beginPrompt(key, input.idempotencyKey);
    try {
      const payload = await this.invoke(() => this.gateway.request<{ runId?: string }>('chat.send', {
        sessionKey: key,
        message: input.text,
        // Omission inherits Gateway session/model defaults; 'off' is an explicit override.
        ...(input.thinkingLevel !== undefined ? { thinking: input.thinkingLevel } : {}),
        deliver: false,
        idempotencyKey: input.idempotencyKey,
        ...(input.skillId ? { skillId: input.skillId } : {}),
        ...(input.attachments?.length
          ? { attachments: input.attachments.map((attachment) => ({ ...attachment })) }
          : {}),
      }));
      const runId = payload?.runId || input.idempotencyKey;
      this.confirmPrompt(key, input.idempotencyKey, runId);
      return { runId };
    } catch (error) {
      this.failPrompt(key, input.idempotencyKey);
      throw error;
    }
  }

  public async createSession(agentId: string, options?: { title?: string }): Promise<SessionDescriptor> {
    const payload = await this.invoke(() => this.gateway.request<{
      session?: GatewaySessionRecord;
      key?: string;
    }>('sessions.create', {
      agentId,
      ...(options?.title ? { title: options.title } : {}),
    }));
    const raw = payload?.session ?? (payload?.key
      ? { key: payload.key, title: options?.title }
      : null);
    if (!raw) throw new AdapterError('server', 'sessions.create did not return a session');
    const session = mapOpenClawSession(this.connection.id, raw, agentId);
    void this.refreshSessionsAfterMutation();
    return session;
  }

  public async patchSession(key: string, patch: { title?: string }): Promise<void> {
    if (patch.title === undefined) return;
    await this.invoke(() => this.gateway.patchSession(key, { label: patch.title || null }));
    void this.refreshSessionsAfterMutation();
  }

  public async resetSession(key: string): Promise<void> {
    await this.invoke(() => this.gateway.resetSession(key));
    void this.refreshSessionsAfterMutation();
  }

  public async deleteSession(key: string): Promise<void> {
    await this.invoke(() => this.gateway.deleteSession(key));
    void this.refreshSessionsAfterMutation();
  }

  protected override shouldSuppressConnectError(error: AdapterError): boolean {
    return !this.compatibilityFallbackAttempted
      && this.isV2FallbackEligible(error);
  }

  protected override handleGatewayConnectionTransition(state: LegacyConnectionState): void {
    if (state === 'ready') this.asks.negotiated();
    else { this.historyEpoch++; this.artifactReader?.clear(); this.invalidateIdentities(); this.heartbeats.clear(); }
    this.updateCapabilities(resolveCapabilities('openclaw', { sessionFiles: state === 'ready'
      && this.gateway.supportsMethod?.('clawket.files.list') === true && this.gateway.supportsMethod?.('clawket.files.read') === true,
      // Only the Relay Bridge's own negotiated handshake metadata can enable a phone-started update.
      bridgeRemoteUpdate: state === 'ready' && this.connection.transportKind === 'relay'
        && (this.gateway.getConnectResponseCapabilities?.() ?? []).includes(BRIDGE_REMOTE_UPDATE_CAPABILITY),
      agentQuestions: this.asks.offersQuestions }));
    if (state === 'connecting') this.v2HandshakeStarted = false;
    if (state === 'challenging') this.v2HandshakeStarted = true;
  }

  protected override historyCacheAgentId(key: string): string {
    return inferOpenClawAgentId(key);
  }

  private async loadPersistedBridgeCapabilityMode(): Promise<void> {
    if (this.bridgeCapabilityModeLoaded) return;
    if (this.bridgeCapabilityModeLoad) return this.bridgeCapabilityModeLoad;
    this.bridgeCapabilityModeLoad = Promise.resolve(this.loadBridgeCapabilityMode?.())
      .then((mode) => {
        if (mode && this.bridgeCapabilityMode === 'unknown') this.bridgeCapabilityMode = mode;
      })
      .catch(() => {})
      .finally(() => {
        this.bridgeCapabilityModeLoaded = true;
        this.bridgeCapabilityModeLoad = null;
      });
    return this.bridgeCapabilityModeLoad;
  }

  private rememberBridgeCapabilityMode(mode: Exclude<OpenClawBridgeCapabilityMode, 'unknown'>): void {
    if (this.bridgeCapabilityMode === mode) return;
    this.bridgeCapabilityMode = mode;
    void Promise.resolve(this.onBridgeCapabilityMode?.(mode)).catch(() => {});
  }

  private isV2FallbackEligible(error: unknown): boolean {
    if (!this.v2HandshakeStarted) return false;
    const normalized = toAdapterError(error);
    if (normalized.code !== 'server') return false;
    const rawCode = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
    const description = `${rawCode} ${normalized.message}`.toLowerCase();
    return /\bmeta\b/.test(description)
      && /(unknown|unrecognized|unexpected|additional|not allowed|not permitted|unsupported|closed schema|invalid (?:field|property))/.test(description);
  }

  private async refreshSessionsAfterMutation(): Promise<void> {
    try {
      await this.listSessions();
    } catch {
      // The mutation succeeded; a later foreground/list refresh will reconcile.
    }
  }

  private async readModelSelection(sessionKey?: string | null): Promise<ModelSelectionState> {
    const models = await this.gateway.listModels();
    let modelRef = '';
    let provider = '';
    let thinking: SessionThinking = {};
    if (sessionKey) {
      const session = (await this.gateway.listSessions()).find((item) => item.key === sessionKey);
      modelRef = session?.model?.trim() ?? '';
      provider = session?.modelProvider?.trim() ?? '';
      thinking = readOpenClawSessionThinking(session);
      this.reportsSessionThinking ||= Boolean(thinking.thinkingLevels);
    } else {
      const { config } = await this.gateway.getConfig();
      const agents = config?.agents as { defaults?: { model?: string | { primary?: string } } } | undefined;
      const model = agents?.defaults?.model;
      modelRef = (typeof model === 'string' ? model : model?.primary)?.trim() ?? '';
    }
    const slash = modelRef.indexOf('/');
    if (slash >= 0) {
      provider ||= modelRef.slice(0, slash);
      modelRef = modelRef.slice(slash + 1);
    }
    return { currentModel: modelRef, currentProvider: provider, currentBaseUrl: '', models, ...thinking };
  }

  private async writeModelSelection(input: ModelSelectionWrite): Promise<ModelSelectionWriteResult> {
    const model = input.model.trim();
    const reference = model.includes('/') || !input.provider ? model : `${input.provider}/${model}`;
    if (!model) throw new AdapterError('server', 'A model is required');
    const scope = input.scope ?? 'global';
    let thinking: SessionThinking = {};
    if (scope === 'session') {
      if (!input.sessionKey) throw new AdapterError('server', 'A session is required');
      // The result carries the new model's levels and the level the Gateway kept,
      // which falls back to a supported one when the old level is not.
      const result = await this.gateway.request<{ resolved?: unknown } | undefined>(
        'sessions.patch',
        { key: input.sessionKey, model: reference },
      );
      thinking = readOpenClawSessionThinking(result?.resolved);
    } else {
      const { hash } = await this.gateway.getConfig();
      if (!hash) throw new AdapterError('server', 'Configuration version is unavailable');
      const result = await this.gateway.patchConfig(JSON.stringify({ agents: { defaults: { model: { primary: reference } } } }), hash);
      if (!result.ok) throw new AdapterError('server', 'Gateway rejected model selection');
    }
    const slash = reference.indexOf('/');
    return { ok: true, scope, currentModel: slash < 0 ? reference : reference.slice(slash + 1),
      currentProvider: slash < 0 ? '' : reference.slice(0, slash), currentBaseUrl: '', models: [], ...thinking };
  }

  /** Validated by the Gateway against the session's current model; no chat message is sent. */
  private async writeThinkingLevel(sessionKey: string, level: ThinkingLevel): Promise<ModelSelectionState> {
    const result = await this.gateway.request<{ resolved?: { model?: unknown; modelProvider?: unknown } } | undefined>(
      'sessions.patch',
      { key: sessionKey, thinkingLevel: level },
    );
    const resolved = result?.resolved;
    const currentModel = typeof resolved?.model === 'string' ? resolved.model.trim() : '';
    const thinking = readOpenClawSessionThinking(resolved);
    // An older result shape names no model: read the session back rather than clear it.
    if (!currentModel || !thinking.thinkingLevels) return this.readModelSelection(sessionKey);
    return {
      currentModel,
      currentProvider: typeof resolved?.modelProvider === 'string' ? resolved.modelProvider.trim() : '',
      currentBaseUrl: '',
      models: [],
      ...thinking,
    };
  }

  private async readModelCatalog(): Promise<ModelCatalogState> {
    const [models, view] = await Promise.all([this.gateway.listModels(), this.gateway.getConfig()]);
    return buildModelCatalogState(view.config, models);
  }

  private async readVersionedConfig(): Promise<{ config: Record<string, unknown> | null; hash: string }> {
    const view = await this.gateway.getConfig();
    if (!view.hash) throw new AdapterError('server', 'Gateway config hash is missing');
    return { config: view.config, hash: view.hash };
  }

  private async patchGatewayConfig(
    patch: Record<string, unknown>,
    hash: string,
    rejection: string,
    replacePaths: ReadonlyArray<string> = [],
  ): Promise<void> {
    const result = replacePaths.length > 0
      ? await this.gateway.patchConfig(JSON.stringify(patch), hash, { replacePaths })
      : await this.gateway.patchConfig(JSON.stringify(patch), hash);
    if (!result.ok) throw new AdapterError('server', rejection);
  }

  private async writeModelCatalog(write: ModelCatalogWrite): Promise<void> {
    const view = await this.readVersionedConfig();
    const built = buildModelCatalogPatch(view.config, write);
    if (!built) return;
    await this.patchGatewayConfig(built.patch, view.hash, 'Gateway rejected model settings', built.replacePaths);
  }

  private async addCatalogModel(input: ModelCatalogAddInput): Promise<void> {
    const view = await this.readVersionedConfig();
    const patch = buildAddModelPatch({
      config: view.config,
      provider: input.provider.trim(),
      modelId: input.modelId.trim(),
      modelName: input.modelName.trim() || input.modelId.trim(),
    });
    if (!patch) throw new AdapterError('server', 'This model is already configured');
    await this.patchGatewayConfig(patch, view.hash, 'Gateway rejected the new model');
  }

  private async inspectCatalogModelDeletion(ref: ModelCatalogModelRef): Promise<ModelDeletionPreview> {
    const view = await this.gateway.getConfig();
    const analysis = analyzeModelDeletion({ config: view.config, provider: ref.provider, modelId: ref.modelId });
    return {
      canDelete: analysis.canDelete,
      blocks: analysis.blocks.map((block) => ({
        path: block.path,
        reason: block.reason,
        ...(block.detail ? { detail: block.detail } : {}),
      })),
      cleanupCount: analysis.cleanup.length,
    };
  }

  private async deleteCatalogModel(ref: ModelCatalogModelRef): Promise<void> {
    const view = await this.readVersionedConfig();
    const { nextConfig } = buildDeleteModelConfig({ config: view.config, provider: ref.provider, modelId: ref.modelId });
    if (!nextConfig) throw new AdapterError('server', 'This model is still referenced by Gateway config');
    const result = await this.gateway.setConfig(JSON.stringify(nextConfig), view.hash);
    if (!result.ok) throw new AdapterError('server', 'Gateway rejected model deletion');
  }

  private async writeCatalogModelCost(write: ModelCostWrite): Promise<void> {
    const values = [write.cost.input, write.cost.output, write.cost.cacheRead, write.cost.cacheWrite];
    if (!values.every((value) => Number.isFinite(value) && value >= 0)) {
      throw new AdapterError('server', 'Cost values must be non-negative numbers');
    }
    const view = await this.readVersionedConfig();
    const patch = buildModelCostPatch({
      config: view.config,
      provider: write.provider,
      modelId: write.modelId,
      modelName: write.modelName || write.modelId,
      cost: write.cost,
    });
    if (!patch) throw new AdapterError('server', 'Provider is not declared in Gateway config');
    await this.patchGatewayConfig(patch, view.hash, 'Gateway rejected the cost override');
  }

  private createManagementOperations(): ManagementOperations {
    const adapter = this;
    const editAgent = async <T>(operation: () => Promise<T>) => {
      const result = await this.invoke(operation);
      this.invalidateIdentities();
      return result;
    };
    return {
      models: {
        list: () => this.invoke(() => this.gateway.listModels()),
        getSelection: (sessionKey) => this.invoke(() => this.readModelSelection(sessionKey)),
        setSelection: (params) => this.invoke(() => this.writeModelSelection(params)),
        // Older Gateways: the sheet offers this list and writes through `/think <level>`.
        listThinkingLevels: () => ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'adaptive'],
        get setThinkingLevel() {
          return adapter.reportsSessionThinking
            ? (sessionKey: string, level: ThinkingLevel) => adapter.invoke(() => adapter.writeThinkingLevel(sessionKey, level))
            : undefined;
        },
        getCatalog: () => this.invoke(() => this.readModelCatalog()),
        saveCatalog: (write) => this.invoke(() => this.writeModelCatalog(write)),
        addModel: (input) => this.invoke(() => this.addCatalogModel(input)),
        inspectDeletion: (ref) => this.invoke(() => this.inspectCatalogModelDeletion(ref)),
        deleteModel: (ref) => this.invoke(() => this.deleteCatalogModel(ref)),
        setCost: (write) => this.invoke(() => this.writeCatalogModelCost(write)),
      },
      skills: {
        status: async (agentId) => withSkillInvocations(await this.invoke(() => this.gateway.getSkillsStatus(agentId)), 'reference'),
        get get() {
          return adapter.gateway.supportsMethod?.('skills.get')
            ? (key: string, params?: { agentId?: string; filePath?: string | null }) => adapter.invoke(() => adapter.gateway.getSkillDetail(key, params))
            : undefined;
        },
        update: (key, patch) => this.invoke(() => this.gateway.updateSkill(key, patch)),
        get updateContent() {
          return adapter.gateway.supportsMethod?.('skills.content.update')
            ? (key: string, content: string, agentId?: string) => adapter.invoke(() => adapter.gateway.updateSkillContent(key, content, agentId))
            : undefined;
        },
        remove: (key, agentId) => this.invoke(() => this.gateway.deleteSkill(key, agentId)),
        discover: (query) => discoverSkills(query),
      },
      cron: {
        list: (params) => this.invoke(() => this.gateway.listCronJobs(params)),
        add: (job) => this.invoke(() => this.gateway.addCronJob(job)),
        update: (id, patch) => this.invoke(() => this.gateway.updateCronJob(id, patch)),
        remove: (id) => this.invoke(() => this.gateway.removeCronJob(id)),
        run: (id, mode) => this.invoke(() => this.gateway.runCronJob(id, mode)),
        runs: (params) => this.invoke(() => this.gateway.listCronRuns(params)),
        runContent: (entry) => this.loadCronRunContent(entry),
        heartbeat: {
          get: () => this.readHeartbeatSettings(),
          set: (settings) => this.writeHeartbeatSettings(settings),
          last: () => this.invoke(async () => parseLastHeartbeat(await this.gateway.fetchLastHeartbeat())),
        },
      },
      agents: {
        list: () => this.invoke(() => this.gateway.listAgents()),
        create: (input) => editAgent(() => this.gateway.createAgent(input)),
        update: (id, patch) => editAgent(() => this.gateway.updateAgent(id, patch)),
        remove: (id, deleteFiles) => editAgent(() => this.gateway.deleteAgent(id, deleteFiles)),
        files: {
          list: (agentId) => this.invoke(() => this.gateway.listAgentFiles(agentId)),
          get: (name, agentId) => this.invoke(() => this.gateway.getAgentFile(name, agentId)),
          set: (name, content, agentId) => editAgent(() => (
            this.gateway.setAgentFile(name, content, agentId)
          )),
        },
      },
      usage: {
        sessions: (params) => this.invoke(() => requestLocalUsage((query) => this.gateway.fetchUsage(query), params)),
        cost: (params) => this.invoke(() => requestLocalUsage((query) => this.gateway.fetchCostSummary(query), params)),
      },
      config: {
        view: () => this.invoke(() => this.gateway.getConfig()),
        patch: (raw, baseHash) => this.invoke(() => this.gateway.patchConfig(raw, baseHash)),
        set: (raw, baseHash) => this.invoke(() => this.gateway.setConfig(raw, baseHash)),
        permissions: () => this.invoke(() => this.gateway.requestPermissions()),
        repair: () => this.invoke(() => this.gateway.requestDoctorFix()),
        doctor: () => this.invoke(() => this.gateway.requestDoctor()),
        backups: {
          list: () => this.invoke(() => StorageService.listGatewayConfigBackups()),
          create: () => this.createConfigBackup(),
          restore: (id) => this.restoreConfigBackup(id),
          remove: (id) => this.invoke(() => StorageService.deleteGatewayConfigBackup(id)),
        },
      },
      tools: {
        catalog: (agentId) => this.invoke(() => this.gateway.fetchToolsCatalog(agentId)),
        save: (params) => this.saveToolPolicy(params),
      },
      channels: {
        status: (params) => this.invoke(() => this.gateway.getChannelsStatus(params)),
        getRouting: () => this.readChannelRouting(),
        setRouting: (settings) => this.writeChannelRouting(settings),
        setAccountEnabled: (write) => this.writeChannelAccountEnabled(write),
      },
      devices: {
        list: () => this.invoke(() => this.gateway.listDevices()),
        approve: (id) => this.invoke(() => this.gateway.approveDevicePair(id)),
        reject: (id) => this.invoke(() => this.gateway.rejectDevicePair(id)),
        remove: (id) => this.invoke(() => this.gateway.removeDevice(id)),
      },
      nodes: {
        list: () => this.invoke(() => this.gateway.listNodes()),
        rename: (id, name) => this.invoke(() => this.gateway.renameNode(id, name)),
        pairRequests: () => this.invoke(() => this.gateway.listNodePairRequests()),
        approve: (id) => this.invoke(() => this.gateway.approveNodePair(id)),
        reject: (id) => this.invoke(() => this.gateway.rejectNodePair(id)),
      },
      logs: {
        fetch: (params) => this.invoke(() => this.gateway.fetchLogs(params)),
      },
      get approvals() { return adapter.asks.approvals; },
    };
  }

  /**
   * The messages a cron run sent through the message tool. `cron.runs` names the
   * hidden per-run session, which `chat.history` does not resolve; the transcript
   * of the newest run sits on the stable job key. The Gateway's `sessionId` on
   * that history proves the transcript is this run's and not a later one's.
   */
  private async loadCronRunContent(entry: CronRunLogEntry): Promise<CronRunContent> {
    const sessionKey = resolveCronRunSessionKey(entry.sessionKey);
    if (!sessionKey) return { deliveries: [] };
    const payload = await this.invoke(() => this.gateway.request<{ messages?: unknown[]; sessionId?: string }>(
      'chat.history',
      { sessionKey, limit: CRON_RUN_HISTORY_LIMIT },
    ));
    const historySessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
    if (entry.sessionId && historySessionId && historySessionId !== entry.sessionId) return { deliveries: [] };
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    return { deliveries: extractCronDeliveries(messages), sessionKey };
  }

  private async readHeartbeatSettings(): Promise<HeartbeatSettings> {
    const view = await this.invoke(() => this.gateway.getConfig());
    const settings = parseGatewayRuntimeSettings(view.config);
    return {
      every: settings.heartbeatEvery,
      activeStart: settings.heartbeatActiveStart,
      activeEnd: settings.heartbeatActiveEnd,
      activeTimezone: settings.heartbeatActiveTimezone,
      session: settings.heartbeatSession,
      model: settings.heartbeatModel,
    };
  }

  private async writeHeartbeatSettings(settings: HeartbeatSettings): Promise<void> {
    const view = await this.invoke(() => this.gateway.getConfig());
    if (!view.hash) throw new AdapterError('server', 'Gateway config hash is missing');
    const current = parseGatewayRuntimeSettings(view.config);
    const patch = buildGatewayRuntimePatch({
      ...current,
      heartbeatEvery: settings.every,
      heartbeatActiveStart: settings.activeStart,
      heartbeatActiveEnd: settings.activeEnd,
      heartbeatActiveTimezone: settings.activeTimezone,
      heartbeatSession: settings.session,
      heartbeatModel: settings.model,
    });
    const result = await this.invoke(() => this.gateway.patchConfig(JSON.stringify(patch), view.hash!));
    if (!result.ok) throw new AdapterError('server', 'Gateway rejected heartbeat settings');
  }

  private async readChannelRouting(): Promise<ChannelRoutingSettings> {
    const view = await this.invoke(() => this.gateway.getConfig());
    return { dmScope: parseDmScope(view.config) };
  }

  private async writeChannelRouting(settings: ChannelRoutingSettings): Promise<void> {
    const view = await this.invoke(() => this.gateway.getConfig());
    if (!view.hash) throw new AdapterError('server', 'Gateway config hash is missing');
    const patch = buildDmScopePatch(settings.dmScope);
    const result = await this.invoke(() => this.gateway.patchConfig(JSON.stringify(patch), view.hash!));
    if (!result.ok) throw new AdapterError('server', 'Gateway rejected the direct message scope');
  }

  private async writeChannelAccountEnabled(write: ChannelAccountEnabledWrite): Promise<void> {
    const view = await this.invoke(() => this.gateway.getConfig());
    if (!view.hash) throw new AdapterError('server', 'Gateway config hash is missing');
    const patch = buildChannelAccountEnabledPatch(write.channelId, write.accountId, write.enabled);
    const result = await this.invoke(() => this.gateway.patchConfig(JSON.stringify(patch), view.hash!));
    if (!result.ok) throw new AdapterError('server', 'Gateway rejected the channel account change');
  }

  private async createConfigBackup(): Promise<{ id: string; createdAt: number }> {
    const view = await this.invoke(() => this.gateway.getConfig());
    if (!view.config) throw new AdapterError('server', 'Gateway config is unavailable');
    return this.invoke(() => StorageService.saveGatewayConfigBackup(view.config!));
  }

  private async restoreConfigBackup(id: string): Promise<void> {
    const backup = await this.invoke(() => StorageService.getGatewayConfigBackup(id));
    if (!backup) throw new AdapterError('server', 'Gateway config backup was not found');
    const view = await this.invoke(() => this.gateway.getConfig());
    if (!view.hash) throw new AdapterError('server', 'Gateway config hash is missing');
    const result = await this.invoke(() => (
      this.gateway.setConfig(JSON.stringify(backup.config), view.hash!)
    ));
    if (!result.ok) throw new AdapterError('server', 'Gateway rejected the config backup');
  }

  private async saveToolPolicy(params: ToolPolicy): Promise<void> {
    const view = await this.invoke(() => this.gateway.getConfig());
    if (!view.hash) throw new AdapterError('server', 'Gateway config hash is missing');
    const patch = {
      agents: {
        list: [{
          id: params.agentId,
          tools: {
            ...(params.profile ? { profile: params.profile } : {}),
            ...(params.allow ? { allow: params.allow } : {}),
            ...(params.alsoAllow ? { alsoAllow: params.alsoAllow } : {}),
            ...(params.deny ? { deny: params.deny } : {}),
          },
        }],
      },
    };
    const result = await this.invoke(() => this.gateway.patchConfig(JSON.stringify(patch), view.hash!));
    if (!result.ok) throw new AdapterError('server', 'Gateway rejected the tool policy');
  }
}

type SessionThinking = Pick<ModelSelectionState, 'thinkingLevel' | 'thinkingLevels'>;

/** Depth from none to the most, then `adaptive`, where the model decides each time. */
const OPENCLAW_THINKING_ORDER: readonly ThinkingLevel[] = [
  'off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'adaptive',
];

function readOpenClawThinkingId(value: unknown): ThinkingLevel | undefined {
  const raw = typeof value === 'string'
    ? value
    : value && typeof value === 'object' ? (value as { id?: unknown }).id : undefined;
  if (typeof raw !== 'string') return undefined;
  const id = raw.trim().toLowerCase();
  return OPENCLAW_THINKING_ORDER.find((level) => level === id);
}

/**
 * The thinking levels an OpenClaw session row or `sessions.patch` result reports
 * for the session's current model (2026.x Gateways): `thinkingLevels` objects,
 * else the `thinkingOptions` labels, in display order, plus the level in effect.
 * Unknown ids are dropped. Rows from older Gateways yield nothing, so their
 * sessions keep the static list and the `/think` command path.
 */
export function readOpenClawSessionThinking(source: unknown): SessionThinking {
  if (!source || typeof source !== 'object') return {};
  const row = source as Record<string, unknown>;
  const reported = Array.isArray(row.thinkingLevels) ? row.thinkingLevels
    : Array.isArray(row.thinkingOptions) ? row.thinkingOptions : [];
  const ids = new Set(reported.map(readOpenClawThinkingId));
  const thinkingLevels = OPENCLAW_THINKING_ORDER.filter((level) => ids.has(level));
  if (thinkingLevels.length === 0) return {};
  // Session rows name the stored and effective levels; patch results name the effective one.
  const thinkingLevel = readOpenClawThinkingId(row.effectiveThinkingLevel ?? row.thinkingLevel ?? row.thinkingDefault);
  return { thinkingLevels, ...(thinkingLevel ? { thinkingLevel } : {}) };
}

export function mapOpenClawSession(
  connectionId: string,
  session: GatewaySessionRecord,
  fallbackAgentId = 'main',
  options: OpenClawSessionMapOptions = {},
): SessionDescriptor {
  const agentId = inferOpenClawAgentId(session.key, fallbackAgentId);
  const kind = inferOpenClawSessionKind(session);
  const isMain = kind === 'main';
  const deleteManagedExternally = kind === 'channel';
  const actions = session.allowedActions;
  return {
    connectionId,
    agentId,
    key: session.key,
    kind,
    title: sessionTitle(session),
    channel: session.channel,
    updatedAt: normalizeSessionUpdatedAt(session.updatedAt),
    lastActivityAt: resolveOpenClawActivityAt(session, options),
    preview: session.lastMessagePreview,
    model: session.model,
    modelProvider: session.modelProvider,
    sessionId: session.sessionId,
    hasActiveRun: session.hasActiveRun === true,
    attention: session.attention ?? null,
    parentSessionKey: session.parentSessionKey || session.spawnedBy,
    ...(isOpenClawSubAgent(session) ? { subAgent: true as const } : {}),
    source: session.source,
    allowedActions: {
      rename: actions?.rename ?? true,
      reset: actions?.reset ?? true,
      delete: isMain || deleteManagedExternally ? false : (actions?.delete ?? true),
      pin: actions?.pin ?? true,
    },
  };
}

function resolveGatewayAvatarUrl(
  avatar: string | null | undefined,
  getBaseUrl: () => string | null,
): string | undefined {
  const normalized = avatar?.trim();
  if (!normalized) return undefined;
  if (!normalized.startsWith('/')) return normalized;
  const baseUrl = getBaseUrl();
  return baseUrl ? `${baseUrl}${normalized}` : undefined;
}

function toOpenClawGatewayConfig(record: ConnectionRecord): GatewayConfig {
  return {
    url: record.url,
    token: record.auth?.token,
    password: record.auth?.password,
    bootstrap: record.bootstrap,
    backendKind: 'openclaw',
    transportKind: record.transportKind as GatewayConfig['transportKind'],
    mode: record.transportKind as GatewayConfig['mode'],
    relay: record.relay,
    debugMode: record.debugMode,
  };
}

async function discoverSkills(query: string): Promise<DiscoverResult> {
  try {
    const items = await searchDiscoverSkills(query);
    return { items, nextCursor: null, hasMore: false };
  } catch (error) {
    throw toAdapterError(error);
  }
}
