import { linkOperations } from './link-upgrade';
import type { ConnectionAdapterRuntimeMetadata } from '../runtime-details';
import { sessionActivityUpdate, validateSessionActivity } from './session-activity';
import { validProfileReply } from './profile-reply';
import { artifactHistoryDisplay, artifactUpdateDisplay } from './artifact-display';
import type { ArtifactOperations } from '@clawket/agent-protocol';
import {
  AdapterError, LocalSendRejectedError, resolveCapabilities,
  type AgentAdapter, type AgentDescriptor, type ConnectionDescriptor, type ConnectionRecord,
  type ConnectionState, type SessionDescriptor, type SessionHistory, type SessionUpdate,
  type AgentQuestion, type QueueReceipt, type PromptStatus, type PromptInput, type SessionHolderRelease, type ManagementOperations, type ModelSelectionState, type ModelSelectionWriteResult,
} from '@clawket/agent-protocol';
import { generateId } from '../../services/gateway-auth';
import { reachabilityReporter } from '../reachability';
import { RelayWsTransport } from '../transports/relay-ws';
import { scheduleRequestTimeout } from '../transports/request-timeout';
import { RELAY_CLIENT_CAPABILITIES } from '../protocol/relay-control';
import { createTransportDiagnosticReporter } from '../../services/transport-diagnostics';
import { bridgeUnavailableDelay } from './bridge-availability';
import { SessionCatalogConsumer } from './session-catalog';
import { requiresConnectionAction } from '../recovery-window';
import type { WebSocketFactory } from '../transports/types';
import { assertWebSocketFrameWithinLimit, WebSocketFrameTooLargeError } from '../transports/frame-limit';
import { bridgeUpdateOperations } from './bridge-update';
import type { BridgeUpdateOperations } from '@clawket/agent-protocol';

type Listeners = {
  update: (update: SessionUpdate) => void;
  state: (state: ConnectionState, reason?: string) => void;
  sessions: (sessions: SessionDescriptor[]) => void;
};

function withNativeModelOrder<T extends ModelSelectionState>(state: T, unencryptedTransport = false): T {
  return { ...state, ...(state.permissions ? { permissions: { ...state.permissions, unencryptedTransport } } : {}), models: state.models.map((model, sortOrder) => ({ ...model, sortOrder })) };
}

function codexPromptParams(key: string, input: PromptInput): Record<string, unknown> {
  return { sessionKey: key, ...input, thinkingLevel: input.thinkingLevel === 'off' ? undefined : input.thinkingLevel };
}

function codexRequest(id: string, method: string, params: Record<string, unknown>): string {
  const frame = JSON.stringify({ type: 'req', id, method, params });
  if (method === 'chat.send') {
    try { assertWebSocketFrameWithinLimit(frame); }
    catch (error) {
      if (error instanceof WebSocketFrameTooLargeError) throw new LocalSendRejectedError();
      throw error;
    }
  }
  return frame;
}

/** Project-scoped Codex sessions, native history and extension questions over the authenticated Bridge. */
export class CodexAdapter implements AgentAdapter {
  private artifactsEnabled = false;
  private readonly artifactOperations: ArtifactOperations = {
    open: (sessionKey, artifactId) => this.rpc('clawket.artifacts.open', { sessionKey, artifactId }),
    read: (sessionKey, id, offset) => this.rpc('clawket.artifacts.read', { sessionKey, id, offset }),
  };
  get artifacts(): ArtifactOperations | undefined { return this.currentState === 'ready' && this.artifactsEnabled ? this.artifactOperations : undefined; }
  private readonly upgrade = linkOperations((method, params) => this.rpc(method, params, 10_000));
  get linkUpgrade() { return this.state === 'ready' && this.capabilities.linkUpgrade ? this.upgrade : undefined; }
  private readonly remoteUpdateOperations = bridgeUpdateOperations(method => this.rpc(method));
  get bridgeUpdate(): BridgeUpdateOperations | undefined { return this.currentState === 'ready' && this.capabilities.bridgeRemoteUpdate ? this.remoteUpdateOperations : undefined; }
  readonly connection: ConnectionDescriptor;
  readonly capabilities = resolveCapabilities('codex', { bridgeRemoteUpdate: false, linkUpgrade: false, promptStatus: false, attachments: false, fastMode: false, sessionPermissions: false, sessionArchive: false, sessionHolderRelease: false, sessionQueue: false, profileManagement: false });
  readonly projects = { list: () => this.rpc<import('@clawket/agent-protocol').ProjectDescriptor[]>('projects.list') };
  readonly questions = {
    list: (key: string) => this.rpc<AgentQuestion[]>('questions.list', { sessionKey: key }),
    respond: async (key: string, id: string, answer: { value?: string; confirmed?: boolean; cancelled?: boolean; answers?: Record<string, string[]> }) => { await this.rpc('questions.respond', { sessionKey: key, questionId: id, ...answer }); },
  };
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
  private readonly unencryptedTransport: boolean;
  private currentState: ConnectionState = 'idle';
  private bridgeVersion: string | undefined;
  getConnectionRuntimeMetadata(): ConnectionAdapterRuntimeMetadata { return { bridgeVersion: this.bridgeVersion }; }
  private epoch = 0;
  private readonly sessionCatalog = new SessionCatalogConsumer((method, params) => this.rpc(method, params));
  private handshakeError: AdapterError | null = null;
  private unavailableAttempts = 0;
  private previouslyReady = false;
  private connectPromise: Promise<void> | null = null;
  private cancelConnect: (() => void) | null = null;
  private pending = new Map<string, { method: string; resolve: (value: unknown) => void; reject: (reason: Error) => void; cancelTimeout: () => void }>();
  private listeners: { [K in keyof Listeners]: Set<Listeners[K]> } = { update: new Set(), state: new Set(), sessions: new Set() };

  constructor(private readonly record: ConnectionRecord, options: { isFreeSlot?: boolean; previouslyReady?: boolean; webSocketFactory?: WebSocketFactory } = {}) {
    // A saved connection that was ready in an earlier run keeps the short owner-recovery retries.
    this.previouslyReady = options.previouslyReady === true;
    if (record.backendKind !== 'codex') throw new TypeError('Expected codex connection');
    this.connection = { id: record.id, backendKind: record.backendKind, transportKind: record.transportKind, label: record.label, createdAt: record.createdAt, environment: record.environment, isFreeSlot: options.isFreeSlot ?? false };
    const url = new URL(record.url);
    this.unencryptedTransport = url.protocol === 'ws:' && !/^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(url.hostname);
    if (record.transportKind === 'relay') {
      if (!record.relay?.gatewayId || !record.relay.clientToken) throw new TypeError('Missing Relay credentials');
      url.searchParams.set('gatewayId', record.relay.gatewayId);
      url.searchParams.set('role', 'client');
      url.searchParams.set('clientId', record.id);
      url.searchParams.set('token', record.relay.clientToken);
      url.searchParams.set('capabilities', RELAY_CLIENT_CAPABILITIES);
      url.searchParams.set('presence', '1');
    }
    this.transport = new RelayWsTransport({ url: url.toString(), webSocketFactory: options.webSocketFactory,
      onReachability: reachabilityReporter(record.id),
      onDiagnostic: createTransportDiagnosticReporter({ backend: record.backendKind, transport: record.transportKind, environment: record.environment }),
      tickIntervalMs: 30_000, missedTickTolerance: 3 });
    this.transport.onOpen(() => { void this.handshake(); });
    this.transport.onMessage(data => this.receive(data));
    this.transport.onStateChange(change => {
      if (change.state !== 'ready') this.setState(change.state === 'closed' ? 'offline' : change.state, change.reason);
    });
    this.transport.onSocketRetired(() => { this.epoch++; this.sessionCatalog.retire(); this.rejectPending(); });
    this.management = { profile: {
      projects: () => this.profileRpc('profile.projects'),
      defaults: () => this.profileRpc('profile.defaults'),
      setDefaults: input => this.profileRpc('profile.defaults.set', input),
      usage: () => this.profileRpc('profile.usage'),
      skills: (projectId, forceReload) => this.profileRpc('profile.skills', { projectId, forceReload }),
      setSkillEnabled: (id, enabled) => this.profileRpc('profile.skills.set', { id, enabled }),
      instructions: projectId => this.profileRpc('profile.instructions', { projectId }),
      document: id => this.profileRpc('profile.document', { id }),
      saveDocument: input => this.profileRpc('profile.document.set', input),
      mcp: () => this.profileRpc('profile.mcp'),
      plugins: projectId => this.profileRpc('profile.plugins', { projectId }),
    }, approvals: { listExec: sessionKey => this.rpc('approvals.list', { sessionKey }), resolveExec: async (id, decision) => { await this.rpc('approvals.resolve', { id, decision }); } }, skills: { status: (_agentId, context) => this.rpc('skills.list', context?.sessionKey ? { sessionKey: context.sessionKey } : {}) }, models: {
      list: async () => withNativeModelOrder(await this.rpc<ModelSelectionState>('models.list'), this.unencryptedTransport).models,
      getSelection: async key => withNativeModelOrder(await this.rpc<ModelSelectionState>('models.list', { sessionKey: key ?? undefined }), this.unencryptedTransport),
      setSelection: async params => withNativeModelOrder(await this.rpc<ModelSelectionWriteResult>('models.select', { ...params }), this.unencryptedTransport),
      setUltrafastMode: async (sessionKey) => {
        if (!this.capabilities.fastMode) throw new AdapterError('unsupported', 'Update the Codex Bridge to change speed.');
        return withNativeModelOrder(await this.rpc<ModelSelectionState>('models.fast', { sessionKey, speed: 'ultrafast' }), this.unencryptedTransport);
      },
      setFastMode: async (sessionKey, enabled) => {
        if (!this.capabilities.fastMode) throw new AdapterError('unsupported', 'Update the Codex Bridge to change speed.');
        return withNativeModelOrder(await this.rpc<ModelSelectionState>('models.fast', { sessionKey, enabled }), this.unencryptedTransport);
      },
      setPermissions: async (mode, sessionKey) => {
        if (!this.capabilities.sessionPermissions) throw new AdapterError('unsupported', 'Update the Codex Bridge to change permissions.');
        return withNativeModelOrder(await this.rpc<ModelSelectionState>('models.permissions', { sessionKey, mode }), this.unencryptedTransport);
      },
      listThinkingLevels: () => [],
      setThinkingLevel: async (sessionKey, level) => withNativeModelOrder(await this.rpc<ModelSelectionState>('models.thinking', { sessionKey, level }), this.unencryptedTransport),
    } };
  }

  private async profileRpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (!this.capabilities.profileManagement) throw new AdapterError('unsupported', 'Update the Bridge to manage the Codex profile.');
    const value = await this.rpc<T>(method, params);
    if (!validProfileReply(method, value)) throw new AdapterError('unsupported', 'Profile data could not be validated. Refresh and try again.');
    return value;
  }

  get state(): ConnectionState { return this.currentState; }

  private setState(state: ConnectionState, reason?: string): void {
    if (state !== 'ready') this.activityEnabled = false;
    this.currentState = state;
    for (const listener of this.listeners.state) listener(state, reason);
  }

  private async handshake(): Promise<void> {
    const epoch = ++this.epoch;
    this.bridgeVersion = undefined;
    this.sessionCatalog.retire();
    try {
      // Relay authenticates its socket; only direct connections need connect/token.
      // A Relay connect request starts OpenClaw's challenge lifecycle.
      const health = await this.rpc<{ bridgeVersion?: string; remoteUpdate?: unknown; linkUpgrade?: unknown; sessionActivity?: unknown; profileVersion?: unknown; artifacts?: boolean; promptStatus?: boolean; sessionCatalogSync?: unknown; sessionCatalogPageIndex?: unknown; backend: string; vision: boolean; model: string; projects?: boolean; fastMode?: boolean; sessionPermissions?: boolean; sessionArchive?: boolean; sessionHolderRelease?: unknown; sessionQueue?: unknown }>(this.record.transportKind === 'relay' ? 'health' : 'connect', { token: this.record.auth?.token });
      if (epoch !== this.epoch) return;
      if (health.backend !== 'codex') throw new AdapterError('unsupported', 'Endpoint is not a Codex Bridge');
      this.bridgeVersion = typeof health.bridgeVersion === 'string' ? health.bridgeVersion : undefined; this.capabilities.bridgeRemoteUpdate = health.remoteUpdate === 1;
      this.capabilities.linkUpgrade = health.linkUpgrade === 1;
      this.activityEnabled = health.sessionActivity === 1;
      this.sessionCatalog.configure(health.sessionCatalogSync, health.sessionCatalogPageIndex);
      this.artifactsEnabled = health.artifacts === true;
      this.capabilities.profileManagement = health.profileVersion === 1;
      this.capabilities.promptStatus = health.promptStatus === true;
      this.capabilities.attachments = true; this.capabilities.projects = health.projects === true; this.capabilities.fastMode = health.fastMode === true;
      this.capabilities.sessionPermissions = health.sessionPermissions === true; this.capabilities.sessionArchive = health.sessionArchive === true;
      this.capabilities.sessionHolderRelease = health.sessionHolderRelease === 1;
      this.capabilities.sessionQueue = health.sessionQueue === 1;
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
      const cancelTimeout = scheduleRequestTimeout(this.transport, 25_000, () => finish(this.handshakeError ?? new AdapterError('timeout', 'Codex Bridge did not become ready')));
      const off = this.on('state', (state, reason) => {
        if (state === 'ready') finish();
        else if (requiresConnectionAction(reason)) finish(new AdapterError('unauthorized', 'Connection authorization is required'));
      });
      this.cancelConnect = () => finish(new AdapterError('bridge_offline', 'Codex connection cancelled'));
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
      const health = await this.rpc<{ bridgeVersion?: string; remoteUpdate?: unknown; linkUpgrade?: unknown; sessionActivity?: unknown; profileVersion?: unknown; artifacts?: boolean; promptStatus?: boolean; sessionCatalogSync?: unknown; sessionCatalogPageIndex?: unknown; backend: string; vision: boolean; model: string; projects?: boolean; fastMode?: boolean; sessionPermissions?: boolean; sessionArchive?: boolean; sessionHolderRelease?: unknown; sessionQueue?: unknown }>('health', {}, timeoutMs);
      if (epoch !== this.epoch || health.backend !== 'codex') return false;
      this.bridgeVersion = typeof health.bridgeVersion === 'string' ? health.bridgeVersion : undefined; this.capabilities.bridgeRemoteUpdate = health.remoteUpdate === 1;
      this.capabilities.linkUpgrade = health.linkUpgrade === 1;
      this.activityEnabled = health.sessionActivity === 1;
      this.sessionCatalog.configure(health.sessionCatalogSync, health.sessionCatalogPageIndex);
      this.artifactsEnabled = health.artifacts === true;
      this.capabilities.profileManagement = health.profileVersion === 1;
      this.capabilities.promptStatus = health.promptStatus === true;
      this.capabilities.attachments = true; this.capabilities.projects = health.projects === true; this.capabilities.fastMode = health.fastMode === true;
      this.capabilities.sessionPermissions = health.sessionPermissions === true; this.capabilities.sessionArchive = health.sessionArchive === true;
      this.capabilities.sessionHolderRelease = health.sessionHolderRelease === 1;
      this.capabilities.sessionQueue = health.sessionQueue === 1;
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
  async listArchivedSessions(): Promise<SessionDescriptor[]> {
    if (!this.capabilities.sessionArchive) throw new AdapterError('unsupported', 'Update the Codex Bridge to view archived conversations.');
    return (await this.rpc<SessionDescriptor[]>('sessions.archived')).map(session => ({ ...session, connectionId: this.record.id }));
  }
  /** Asks the app holding this conversation on the computer (the ChatGPT app) to quit; the user confirmed that first. */
  async releaseSessionHolder(key: string): Promise<SessionHolderRelease> {
    if (!this.capabilities.sessionHolderRelease) throw new AdapterError('unsupported', 'Update the Codex Bridge to quit the app holding this conversation.');
    // The Bridge waits up to 20 seconds for the app to let go, after its own checks.
    const result = await this.rpc<unknown>('sessions.releaseHolder', { sessionKey: key }, 60_000);
    if (result && typeof result === 'object' && (result as { released?: unknown }).released === true) return { released: true };
    const reason = result && typeof result === 'object' && (result as { released?: unknown }).released === false ? (result as { reason?: unknown }).reason : undefined;
    if (reason === 'busy' || reason === 'not_quittable' || reason === 'did_not_quit') return { released: false, reason };
    throw new AdapterError('server', 'Codex Bridge returned an invalid answer');
  }
  async archiveSession(key: string, archived: boolean): Promise<void> {
    if (!this.capabilities.sessionArchive) throw new AdapterError('unsupported', 'Update the Codex Bridge to archive conversations.');
    await this.rpc('sessions.archive', { sessionKey: key, archived });
    this.sessionCatalog.invalidate();
  }
  loadSession(key: string, options?: { limit?: number; cursor?: string }): Promise<SessionHistory> {
    return this.rpc<SessionHistory>('chat.history', { sessionKey: key, cursor: options?.cursor })
      .then(history => artifactHistoryDisplay({ ...history, pagination: 'cursor' }));
  }
  validatePrompt(key: string, input: PromptInput): void {
    // generateId() produces 32 hex characters. Use the same complete UTF-8 envelope without allocating a request.
    codexRequest('0'.repeat(32), 'chat.send', codexPromptParams(key, input));
  }
  prompt(key: string, input: PromptInput): Promise<{ runId: string }> {
    if (this.state !== 'ready') throw new AdapterError('bridge_offline', 'Codex Bridge is offline');
    return this.rpc('chat.send', codexPromptParams(key, input));
  }
  /** The desktop owner only acknowledges queuing. Never reinterpret this as a chat.send result. */
  async queuePrompt(key: string, message: string, idempotencyKey: string): Promise<QueueReceipt> {
    if (!this.capabilities.sessionQueue) return { status: 'rejected', reason: 'unsupported' };
    if (!key || !message.trim() || message.length > 128_000 || !idempotencyKey || idempotencyKey.length > 200) {
      return { status: 'rejected', reason: 'invalid' };
    }
    if (this.state !== 'ready') return { status: 'rejected', reason: 'unavailable' };
    return this.readQueueReply('chat.queue', { sessionKey: key, message, idempotencyKey });
  }

  async getQueueReceipt(key: string, idempotencyKey: string): Promise<QueueReceipt> {
    if (this.state !== 'ready' || !this.capabilities.sessionQueue || !key || !idempotencyKey || idempotencyKey.length > 200) {
      return { status: 'unknown' };
    }
    return this.readQueueReply('chat.queueReceipt', { sessionKey: key, idempotencyKey });
  }

  private async readQueueReply(method: 'chat.queue' | 'chat.queueReceipt', params: Record<string, string>): Promise<QueueReceipt> {
    const epoch = this.epoch;
    try {
      const reply = await this.rpc<QueueReceipt>(method, params, method === 'chat.queue' ? 15_000 : 5_000);
      if (epoch !== this.epoch) return { status: 'unknown' };
      if (reply?.status === 'queued') return { status: 'queued' };
      if (reply?.status === 'rejected' && ['unsupported', 'unavailable', 'invalid', 'conflict', 'full'].includes(reply.reason)) {
        return { status: 'rejected', reason: reply.reason };
      }
    } catch {
      // A lost response says nothing about dispatch. The only safe follow-up is a receipt read.
    }
    return { status: 'unknown' };
  }

  async getPromptStatus(key: string, idempotencyKey: string): Promise<PromptStatus> {
    if (!this.capabilities.promptStatus) return { status: 'unknown' };
    const result = await this.rpc<PromptStatus>('chat.promptStatus', { sessionKey: key, idempotencyKey }, 5_000);
    return result?.status === 'recorded' && typeof result.runId === 'string' && result.runId.length > 0 && result.runId.length <= 200
      ? { status: 'recorded', runId: result.runId } : { status: 'unknown' };
  }
  async cancel(key: string, runId?: string): Promise<void> { await this.rpc('chat.abort', { sessionKey: key, runId }); }
  async steer(key: string, runId: string, text: string): Promise<void> { await this.rpc('chat.steer', { sessionKey: key, runId, text }); }
  async createSession(_agentId: string, options?: { title?: string; fromSession?: string; projectId?: string }): Promise<SessionDescriptor> {
    const session = await this.rpc<SessionDescriptor>('sessions.create', options);
    this.sessionCatalog.invalidate();
    const scoped = { ...session, connectionId: this.record.id };
    for (const listener of this.listeners.update) listener({ type: 'session_info_update', session: scoped });
    return scoped;
  }
  async patchSession(key: string, patch: { title?: string }): Promise<void> { await this.rpc('sessions.rename', { sessionKey: key, ...patch }); this.sessionCatalog.invalidate(); }
  async resetSession(key: string): Promise<void> { await this.rpc('sessions.reset', { sessionKey: key }); this.sessionCatalog.invalidate(); }
  async deleteSession(key: string): Promise<void> { await this.rpc('sessions.delete', { sessionKey: key }); this.sessionCatalog.invalidate(); }

  on<K extends keyof Listeners>(event: K, listener: Listeners[K]): () => void {
    this.listeners[event].add(listener); return () => { this.listeners[event].delete(listener); };
  }


  private rpc<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = ['models.select', 'models.thinking', 'models.fast', 'models.permissions'].includes(method) ? 45_000 : 20_000): Promise<T> {
    // Fresh identity across adapter replacement and process restarts; late replies
    // must never resolve a different request on the same saved connection.
    const id = generateId();
    return new Promise<T>((resolve, reject) => {
      let frame: string;
      try { frame = codexRequest(id, method, params); }
      catch (error) { reject(error); return; }
      const cancelTimeout = scheduleRequestTimeout(this.transport, timeoutMs, () => { this.pending.delete(id); reject(new AdapterError('timeout', 'Codex request timed out')); });
      this.pending.set(id, { method, resolve: value => resolve(value as T), reject, cancelTimeout });
      try { this.transport.send(frame); }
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
      else if (pending.method === 'chat.send' && this.capabilities.sessionPermissions
        && frame.error?.code === 'codex_error'
        // Both direct-send refusals precede turn dispatch. A settings response
        // or a later native error event does not establish that send outcome.
        && (frame.error.message === 'Codex did not restore the conversation permissions. Select and confirm permissions before sending.'
          || frame.error.message === 'The previous conversation permissions cannot be verified safely. Select and confirm permissions before sending.')) {
        pending.reject(new AdapterError('server', frame.error.message, 'confirm_permissions'));
      }
      else pending.reject(new AdapterError(frame.error?.code === 'BRIDGE_UNAVAILABLE' ? 'bridge_offline' : requiresConnectionAction(frame.error) ? 'unauthorized' : 'server', frame.error?.code === 'BRIDGE_UNAVAILABLE' ? 'Codex Bridge is offline. Keep the Bridge running on your computer.' : frame.error?.message ?? 'Codex request failed'));
    } else if (frame.type === 'event' && frame.event === 'codex.update') {
      let update = artifactUpdateDisplay(frame.payload as SessionUpdate);
      if (!update || typeof update.type !== 'string') return;
      if (update.type === 'history_reconciled') update = { ...update, history: { ...update.history, pagination: 'cursor' } };
      if (update.type === 'session_activity_update') {
        if (!this.activityEnabled) return;
        const checked = sessionActivityUpdate(update); if (!checked) return; update = checked;
      }
      // Older Bridges report failed completion without any displayable content.
      // Explicit failure is evidence; silence or a lost connection is not.
      if (update.type === 'run_finished' && update.stopReason === 'error' && !update.terminalMessage
        && !update.message?.content?.trim() && !update.message?.attachments?.length
        && typeof update.runId === 'string' && update.runId.length > 0 && update.runId.length <= 200) {
        update = { ...update, terminalMessage: { id: `codex-run-error:${update.runId}`, role: 'system',
          text: "The agent couldn't complete this reply. Please try again." } };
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
