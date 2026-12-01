import type { ConnectionAdapterRuntimeMetadata } from '../runtime-details';
import { sessionActivityUpdate, validateSessionActivity } from './session-activity';
import { validProfileReply } from './profile-reply';
import { declareProfileTraits } from './profile-traits';
import { artifactHistoryDisplay, artifactUpdateDisplay } from './artifact-display';
import {
  AdapterError, resolveCapabilities,
  type AgentAdapter, type AgentDescriptor, type AgentProfileOperations, type ArtifactOperations, type BridgeUpdateOperations,
  type ConnectionDescriptor, type ConnectionRecord, type ConnectionState, type SessionDescriptor, type SessionHistory, type SessionUpdate,
  type PromptStatus, type PromptInput, type ManagementOperations, type ModelSelectionState, type ModelSelectionWriteResult,
  type ApprovalRequest, type ProjectDescriptor, type SkillStatusEntry, type SkillStatusReport, type ThinkingLevel,
} from '@clawket/agent-protocol';
import { generateId } from '../../services/gateway-auth';
import { RelayWsTransport } from '../transports/relay-ws';
import { scheduleRequestTimeout } from '../transports/request-timeout';
import { RELAY_CLIENT_CAPABILITIES } from '../protocol/relay-control';
import { createTransportDiagnosticReporter } from '../../services/transport-diagnostics';
import { bridgeUnavailableDelay } from './bridge-availability';
import { SessionCatalogConsumer } from './session-catalog';
import { requiresConnectionAction } from '../recovery-window';
import type { WebSocketFactory } from '../transports/types';
import { bridgeUpdateOperations } from './bridge-update';

type Listeners = {
  update: (update: SessionUpdate) => void;
  state: (state: ConnectionState, reason?: string) => void;
  sessions: (sessions: SessionDescriptor[]) => void;
};

type Health = {
  backend: string; bridgeVersion?: string; remoteUpdate?: unknown; sessionActivity?: unknown; sessionCatalogSync?: unknown;
  profileVersion?: unknown; artifacts?: boolean; promptStatus?: boolean; projects?: boolean;
  capabilities?: { thinkingLevels?: unknown; skills?: unknown };
};

/** Instruction files the Bridge offers: the project's own, and the computer-wide ones it labels by home. */
const INSTRUCTION_NAMES: ReadonlySet<string> = new Set([
  'AGENTS.md', 'CLAUDE.md', 'DeepSeek Harness · AGENTS.md', '.agents · AGENTS.md',
]);

const SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/;

/** dsh recognizes `/<skill-name>` at the start of a prompt and loads that skill (measured on 0.2.2-rc.5). */
export function dshSkillInvocation(name: string): string {
  return `/${name} `;
}

/** The Bridge lists the conversation's skill folders as a skill report (older Bridges: plain rows). */
export function dshSkillReport(value: unknown): SkillStatusReport {
  const rows: unknown[] = Array.isArray(value) ? value
    : value && typeof value === 'object' && Array.isArray((value as { skills?: unknown }).skills) ? (value as { skills: unknown[] }).skills : [];
  const skills: SkillStatusEntry[] = rows.slice(0, 500).flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const { name, description, enabled, disabled } = row as { name?: unknown; description?: unknown; enabled?: unknown; disabled?: unknown };
    if (typeof name !== 'string' || !SKILL_NAME.test(name)) return [];
    const off = enabled === false || disabled === true;
    return [{ name, description: typeof description === 'string' ? description.slice(0, 2000) : '', source: 'deepseek-harness', bundled: false,
      filePath: '', baseDir: '', skillKey: name, always: false, disabled: off, blockedByAllowlist: false, eligible: !off,
      requirements: {}, missing: {}, configChecks: [], install: [],
      ...(off ? {} : { invocation: dshSkillInvocation(name) }) }];
  });
  return { workspaceDir: '', managedSkillsDir: '', skills };
}

function withNativeModelOrder<T extends ModelSelectionState>(state: T): T {
  return { ...state, models: state.models.map((model, sortOrder) => ({ ...model, sortOrder })) };
}

/**
 * DeepSeek Harness conversations over the authenticated Bridge, which drives the
 * official `dsh --profile acp` server. Text only; a conversation the desktop app
 * holds stays readable and is continued there (docs/3.1/deepseek-harness.md).
 */
export class DeepSeekHarnessAdapter implements AgentAdapter {
  private artifactsEnabled = false;
  private readonly artifactOperations: ArtifactOperations = {
    open: (sessionKey, artifactId) => this.rpc('clawket.artifacts.open', { sessionKey, artifactId }),
    read: (sessionKey, id, offset) => this.rpc('clawket.artifacts.read', { sessionKey, id, offset }),
  };
  get artifacts(): ArtifactOperations | undefined { return this.currentState === 'ready' && this.artifactsEnabled ? this.artifactOperations : undefined; }
  private readonly remoteUpdateOperations = bridgeUpdateOperations(method => this.rpc(method));
  get bridgeUpdate(): BridgeUpdateOperations | undefined { return this.currentState === 'ready' && this.capabilities.bridgeRemoteUpdate ? this.remoteUpdateOperations : undefined; }
  readonly connection: ConnectionDescriptor;
  readonly capabilities = resolveCapabilities('deepseek-harness', {
    bridgeRemoteUpdate: false, promptStatus: false, profileManagement: false, projects: false, thinkingLevels: false, skills: false,
  });
  readonly projects = { list: () => this.rpc<ProjectDescriptor[]>('projects.list') };
  readonly management: ManagementOperations;
  private activityEnabled = false;
  private readonly readActivity = async (keys: readonly string[]) => {
    validateSessionActivity(keys.map(key => ({ key, state: 'unknown' })), keys);
    if (!this.activityEnabled || this.state !== 'ready') throw new AdapterError('unsupported', 'Session activity is unavailable');
    const epoch = this.epoch;
    const value = await this.rpc<unknown>('sessions.activity', { keys }, 10_000);
    if (epoch !== this.epoch || this.state !== 'ready') throw new AdapterError('network', 'Session activity belongs to a previous connection');
    return validateSessionActivity(value, keys);
  };
  get readSessionActivity() { return this.activityEnabled && this.state === 'ready' ? this.readActivity : undefined; }
  private transport: RelayWsTransport;
  private currentState: ConnectionState = 'idle';
  private bridgeVersion: string | undefined;
  getConnectionRuntimeMetadata(): ConnectionAdapterRuntimeMetadata { return { bridgeVersion: this.bridgeVersion }; }
  private epoch = 0;
  private readonly sessionCatalog = new SessionCatalogConsumer((method, params) => this.rpc(method, params));
  /**
   * The Bridge applies reasoning effort with the next message rather than through
   * a settings call, so a choice made in the model sheet waits here for that send.
   */
  private readonly chosenThinking = new Map<string, ThinkingLevel>();
  private handshakeError: AdapterError | null = null;
  private unavailableAttempts = 0;
  private previouslyReady = false;
  private connectPromise: Promise<void> | null = null;
  private cancelConnect: (() => void) | null = null;
  private pending = new Map<string, { resolve: (value: unknown) => void; reject: (reason: Error) => void; cancelTimeout: () => void }>();
  private listeners: { [K in keyof Listeners]: Set<Listeners[K]> } = { update: new Set(), state: new Set(), sessions: new Set() };

  constructor(private readonly record: ConnectionRecord, options: { isFreeSlot?: boolean; previouslyReady?: boolean; webSocketFactory?: WebSocketFactory } = {}) {
    // A saved connection that was ready in an earlier run keeps the short owner-recovery retries.
    this.previouslyReady = options.previouslyReady === true;
    if (record.backendKind !== 'deepseek-harness') throw new TypeError('Expected deepseek-harness connection');
    this.connection = { id: record.id, backendKind: record.backendKind, transportKind: record.transportKind, label: record.label, createdAt: record.createdAt, environment: record.environment, isFreeSlot: options.isFreeSlot ?? false };
    const url = new URL(record.url);
    if (record.transportKind === 'relay') {
      if (!record.relay?.gatewayId || !record.relay.clientToken) throw new TypeError('Missing Relay credentials');
      url.searchParams.set('gatewayId', record.relay.gatewayId);
      url.searchParams.set('role', 'client');
      url.searchParams.set('clientId', record.id);
      url.searchParams.set('token', record.relay.clientToken);
      url.searchParams.set('capabilities', RELAY_CLIENT_CAPABILITIES);
    }
    this.transport = new RelayWsTransport({ url: url.toString(), webSocketFactory: options.webSocketFactory,
      onDiagnostic: createTransportDiagnosticReporter({ backend: record.backendKind, transport: record.transportKind, environment: record.environment }),
      tickIntervalMs: 30_000, missedTickTolerance: 3 });
    this.transport.onOpen(() => { void this.handshake(); });
    this.transport.onMessage(data => this.receive(data));
    this.transport.onStateChange(change => {
      if (change.state !== 'ready') this.setState(change.state === 'closed' ? 'offline' : change.state, change.reason);
    });
    this.transport.onSocketRetired(() => { this.epoch++; this.sessionCatalog.retire(); this.rejectPending(); });
    const profile: AgentProfileOperations = declareProfileTraits({
      projects: () => this.profileRpc('profile.projects'),
      defaults: () => this.profileRpc('profile.defaults'),
      setDefaults: input => this.profileRpc('profile.defaults.set', input),
      usage: () => this.profileRpc('profile.usage'),
      skills: (projectId, forceReload) => this.profileRpc('profile.skills', { projectId, forceReload }),
      // Skills are folders on the computer; the Bridge refuses toggles, so none is sent.
      setSkillEnabled: async () => { throw new AdapterError('unsupported', 'DeepSeek Harness skills are managed on the computer'); },
      instructions: projectId => this.profileRpc('profile.instructions', { projectId }),
      document: id => this.profileRpc('profile.document', { id }),
      saveDocument: input => this.profileRpc('profile.document.set', input),
      mcp: () => this.profileRpc('profile.mcp'),
      plugins: projectId => this.profileRpc('profile.plugins', { projectId }),
    }, { skillToggles: false, quota: false, skillInvocation: dshSkillInvocation });
    this.management = {
      profile,
      approvals: {
        listExec: async sessionKey => (await this.rpc<Array<Extract<ApprovalRequest, { kind: 'exec' }>>>('approvals.list', { sessionKey }))
          .map(approval => ({ sessionKey, approval })),
        // ACP offers allow-once and reject only; never send persistent consent.
        resolveExec: async (id, decision) => { await this.rpc('approvals.resolve', { id, decision: decision === 'deny' ? 'deny' : 'allow-once' }); },
      },
      skills: { status: async (_agentId, context) => dshSkillReport(await this.rpc<unknown>('skills.list', context?.sessionKey ? { sessionKey: context.sessionKey } : {})) },
      models: {
        list: async () => withNativeModelOrder(await this.rpc<ModelSelectionState>('models.list')).models,
        getSelection: async key => this.withChosenThinking(key, withNativeModelOrder(await this.rpc<ModelSelectionState>('models.list', { sessionKey: key ?? undefined }))),
        setSelection: async params => this.withChosenThinking(params.sessionKey, withNativeModelOrder(await this.rpc<ModelSelectionWriteResult>('models.select', { ...params }))),
        listThinkingLevels: () => [],
        setThinkingLevel: async (sessionKey, level) => {
          if (!this.capabilities.thinkingLevels) throw new AdapterError('unsupported', 'Update the Bridge to change the thinking level.');
          const selection = withNativeModelOrder(await this.rpc<ModelSelectionState>('models.list', { sessionKey }));
          const levels = selection.thinkingLevels ?? [];
          if (levels.length && !levels.includes(level)) throw new AdapterError('unsupported', 'This model does not offer that thinking level.');
          this.chosenThinking.set(sessionKey, level);
          return { ...selection, thinkingLevel: level };
        },
      },
    };
  }

  private withChosenThinking<T extends ModelSelectionState>(sessionKey: string | null | undefined, state: T): T {
    const chosen = sessionKey ? this.chosenThinking.get(sessionKey) : undefined;
    return chosen && (!state.thinkingLevels?.length || state.thinkingLevels.includes(chosen)) ? { ...state, thinkingLevel: chosen } : state;
  }

  private async profileRpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (!this.capabilities.profileManagement) throw new AdapterError('unsupported', 'Update the Bridge to manage the DeepSeek Harness profile.');
    const value = await this.rpc<T>(method, params);
    if (!validProfileReply(method, value, { instructionNames: INSTRUCTION_NAMES })) throw new AdapterError('unsupported', 'Profile data could not be validated. Refresh and try again.');
    return value;
  }

  get state(): ConnectionState { return this.currentState; }

  private setState(state: ConnectionState, reason?: string): void {
    if (state !== 'ready') this.activityEnabled = false;
    this.currentState = state;
    for (const listener of this.listeners.state) listener(state, reason);
  }

  private applyHealth(health: Health): void {
    this.bridgeVersion = typeof health.bridgeVersion === 'string' ? health.bridgeVersion : undefined;
    this.capabilities.bridgeRemoteUpdate = health.remoteUpdate === 1;
    this.activityEnabled = health.sessionActivity === 1;
    this.sessionCatalog.configure(health.sessionCatalogSync);
    this.artifactsEnabled = health.artifacts === true;
    this.capabilities.profileManagement = health.profileVersion === 1;
    this.capabilities.promptStatus = health.promptStatus === true;
    this.capabilities.projects = health.projects === true;
    this.capabilities.thinkingLevels = health.capabilities?.thinkingLevels === true;
    this.capabilities.skills = health.capabilities?.skills === true;
  }

  private async handshake(): Promise<void> {
    const epoch = ++this.epoch;
    this.bridgeVersion = undefined;
    this.sessionCatalog.retire();
    try {
      // Relay authenticates its socket; only direct connections need connect/token.
      const health = await this.rpc<Health>(this.record.transportKind === 'relay' ? 'health' : 'connect', { token: this.record.auth?.token });
      if (epoch !== this.epoch) return;
      if (health?.backend !== 'deepseek-harness') throw new AdapterError('unsupported', 'Endpoint is not a DeepSeek Harness Bridge');
      this.applyHealth(health);
      this.handshakeError = null; this.unavailableAttempts = 0;
      this.previouslyReady = true;
      this.transport.markReady(); this.setState('ready');
    } catch (error) {
      if (epoch !== this.epoch) return;
      this.handshakeError = error instanceof AdapterError ? error : null;
      if (requiresConnectionAction(error)) {
        this.transport.disconnect(1000, 'unauthorized');
        this.setState('error', 'unauthorized');
        return;
      }
      const unavailable = this.handshakeError?.code === 'bridge_offline';
      // A recovered owner may return seconds after this response. Bound that
      // fast window, then preserve the longer absent-computer backoff.
      const delay = unavailable ? bridgeUnavailableDelay(this.unavailableAttempts++, this.previouslyReady) : 0;
      this.transport.retryHandshake(delay);
    }
  }

  connect(): Promise<void> {
    if (this.state === 'ready') return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    const ready = new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        cancelTimeout(); off(); this.cancelConnect = null;
        error ? reject(error) : resolve();
      };
      const cancelTimeout = scheduleRequestTimeout(this.transport, 25_000, () => finish(this.handshakeError ?? new AdapterError('timeout', 'DeepSeek Harness Bridge did not become ready')));
      const off = this.on('state', (state, reason) => {
        if (state === 'ready') finish();
        else if (requiresConnectionAction(reason)) finish(new AdapterError('unauthorized', 'Connection authorization is required'));
      });
      this.cancelConnect = () => finish(new AdapterError('bridge_offline', 'DeepSeek Harness connection cancelled'));
    });
    const attempt = ready.finally(() => { if (this.connectPromise === attempt) this.connectPromise = null; });
    this.connectPromise = attempt;
    this.transport.connect();
    return attempt;
  }

  disconnect(): void {
    this.epoch++; this.sessionCatalog.retire(); this.cancelConnect?.(); this.connectPromise = null;
    this.transport.disconnect(); this.rejectPending(); this.setState('offline');
    this.handshakeError = null;
    if (!this.previouslyReady) this.unavailableAttempts = 0;
  }

  async probe(timeoutMs = 5_000): Promise<boolean> {
    const epoch = this.epoch;
    try {
      const health = await this.rpc<Health>('health', {}, timeoutMs);
      if (epoch !== this.epoch || health?.backend !== 'deepseek-harness') return false;
      this.applyHealth(health);
      return true;
    } catch (error) {
      if (epoch === this.epoch && requiresConnectionAction(error)) throw error;
      return false;
    }
  }

  async listAgents(): Promise<AgentDescriptor[]> {
    return (await this.rpc<AgentDescriptor[]>('agents.list')).map(agent => ({ ...agent, connectionId: this.record.id, name: this.connection.label }));
  }
  async listSessions(): Promise<SessionDescriptor[]> {
    return (await this.sessionCatalog.list()).map(session => ({ ...session, connectionId: this.record.id }));
  }
  loadSession(key: string, options?: { limit?: number; cursor?: string }): Promise<SessionHistory> {
    // The Bridge pages by cursor: a page without `nextCursor` is the oldest.
    return this.rpc<SessionHistory>('chat.history', { sessionKey: key, cursor: options?.cursor })
      .then(history => artifactHistoryDisplay({ ...history, pagination: 'cursor' }));
  }
  prompt(key: string, input: PromptInput): Promise<{ runId: string }> {
    if (this.state !== 'ready') throw new AdapterError('bridge_offline', 'DeepSeek Harness Bridge is offline');
    if (input.attachments?.length) throw new AdapterError('unsupported', 'DeepSeek Harness accepts text messages only');
    const thinkingLevel = input.thinkingLevel ?? this.chosenThinking.get(key);
    return this.rpc('chat.send', { sessionKey: key, text: input.text, idempotencyKey: input.idempotencyKey,
      ...(thinkingLevel ? { thinkingLevel } : {}) });
  }
  async getPromptStatus(key: string, idempotencyKey: string): Promise<PromptStatus> {
    if (!this.capabilities.promptStatus) return { status: 'unknown' };
    const result = await this.rpc<PromptStatus>('chat.promptStatus', { sessionKey: key, idempotencyKey }, 5_000);
    return result?.status === 'recorded' && typeof result.runId === 'string' && result.runId.length > 0 && result.runId.length <= 200
      ? { status: 'recorded', runId: result.runId } : { status: 'unknown' };
  }
  async cancel(key: string, runId?: string): Promise<void> { await this.rpc('chat.abort', { sessionKey: key, runId }); }
  async createSession(_agentId: string, options?: { title?: string; fromSession?: string; projectId?: string }): Promise<SessionDescriptor> {
    // There is no fork: a new conversation never carries `fromSession`.
    const session = await this.rpc<SessionDescriptor>('sessions.create', { ...(options?.projectId ? { projectId: options.projectId } : {}), ...(options?.title ? { title: options.title } : {}) });
    this.sessionCatalog.invalidate();
    const scoped = { ...session, connectionId: this.record.id };
    for (const listener of this.listeners.update) listener({ type: 'session_info_update', session: scoped });
    return scoped;
  }
  /** Only an empty conversation created on the phone; the Bridge refuses any other. */
  async deleteSession(key: string): Promise<void> {
    await this.rpc('sessions.delete', { sessionKey: key });
    this.chosenThinking.delete(key);
    this.sessionCatalog.invalidate();
  }

  on<K extends keyof Listeners>(event: K, listener: Listeners[K]): () => void {
    this.listeners[event].add(listener); return () => { this.listeners[event].delete(listener); };
  }

  private rpc<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = method === 'models.select' ? 190_000
    // Model reads and a first send may start the native ACP process.
    : method === 'models.list' ? 60_000 : method === 'chat.send' ? 45_000 : 20_000): Promise<T> {
    // Fresh identity across adapter replacement and process restarts; late replies
    // must never resolve a different request on the same saved connection.
    const id = generateId();
    return new Promise<T>((resolve, reject) => {
      const cancelTimeout = scheduleRequestTimeout(this.transport, timeoutMs, () => { this.pending.delete(id); reject(new AdapterError('timeout', 'DeepSeek Harness request timed out')); });
      this.pending.set(id, { resolve: value => resolve(value as T), reject, cancelTimeout });
      try { this.transport.send(JSON.stringify({ type: 'req', id, method, params })); }
      catch (error) { cancelTimeout(); this.pending.delete(id); reject(error); }
    });
  }

  private receive(data: unknown): void {
    let frame: { type?: string; id?: string; ok?: boolean; payload?: unknown; event?: string; error?: { code?: string; message?: string } };
    try { frame = JSON.parse(String(data)); } catch { return; }
    if (frame.type === 'res' && frame.id) {
      const pending = this.pending.get(frame.id); if (!pending) return;
      this.pending.delete(frame.id); pending.cancelTimeout();
      if (frame.ok) pending.resolve(frame.payload);
      else pending.reject(new AdapterError(frame.error?.code === 'BRIDGE_UNAVAILABLE' ? 'bridge_offline' : requiresConnectionAction(frame.error) ? 'unauthorized' : 'server', frame.error?.code === 'BRIDGE_UNAVAILABLE' ? 'DeepSeek Harness Bridge is offline. Keep the Bridge running on your computer.' : frame.error?.message ?? 'DeepSeek Harness request failed'));
    } else if (frame.type === 'event' && frame.event === 'deepseek-harness.update') {
      let update = artifactUpdateDisplay(frame.payload as SessionUpdate);
      if (!update || typeof update.type !== 'string') return;
      if (update.type === 'history_reconciled') update = { ...update, history: { ...update.history, pagination: 'cursor' } };
      if (update.type === 'session_activity_update') {
        if (!this.activityEnabled) return;
        const checked = sessionActivityUpdate(update); if (!checked) return; update = checked;
      }
      if (update.type === 'session_info_update') update.session.connectionId = this.record.id;
      for (const listener of this.listeners.update) listener(update.type === 'agent_message_chunk'
        ? { ...update, textMode: update.textMode ?? 'snapshot' } : update);
    }
  }

  private rejectPending(): void {
    for (const entry of this.pending.values()) { entry.cancelTimeout(); entry.reject(new AdapterError('network', 'Connection interrupted')); }
    this.pending.clear();
  }
}
