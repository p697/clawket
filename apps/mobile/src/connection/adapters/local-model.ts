import type { ConnectionAdapterRuntimeMetadata } from '../runtime-details';
import { sessionActivityUpdate, validateSessionActivity } from './session-activity';
import {
  AdapterError, resolveCapabilities,
  type AgentAdapter, type AgentDescriptor, type ConnectionDescriptor, type ConnectionRecord,
  type ConnectionState, type SessionDescriptor, type SessionHistory, type SessionUpdate,
  type PromptInput, type ManagementOperations, type ModelSelectionState, type ModelSelectionWriteResult,
} from '@clawket/agent-protocol';
import { generateId } from '../../services/gateway-auth';
import { reachabilityReporter } from '../reachability';
import { RelayWsTransport } from '../transports/relay-ws';
import type { WebSocketFactory } from '../transports/types';
import { bridgeUpdateOperations } from './bridge-update';
import type { BridgeUpdateOperations } from '@clawket/agent-protocol';

type Listeners = {
  update: (update: SessionUpdate) => void;
  state: (state: ConnectionState, reason?: string) => void;
  sessions: (sessions: SessionDescriptor[]) => void;
};

/** Backend-neutral chat UI with a Bridge-owned durable conversation. */
export class LocalModelAdapter implements AgentAdapter {
  readonly connection: ConnectionDescriptor;
  readonly capabilities = resolveCapabilities('local-model', { bridgeRemoteUpdate: false, attachments: false });
  private readonly remoteUpdateOperations = bridgeUpdateOperations(method => this.rpc(method));
  get bridgeUpdate(): BridgeUpdateOperations | undefined { return this.currentState === 'ready' && this.capabilities.bridgeRemoteUpdate ? this.remoteUpdateOperations : undefined; }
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
  private model = '';
  /** Whether a reply is being written. Unknown after connecting, because one may have begun or gone on meanwhile. */
  private active: boolean | undefined;
  private epoch = 0;
  private handshakeError: AdapterError | null = null;
  private unavailableAttempts = 0;
  private connectPromise: Promise<void> | null = null;
  private cancelConnect: (() => void) | null = null;
  private pending = new Map<string, { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private listeners: { [K in keyof Listeners]: Set<Listeners[K]> } = { update: new Set(), state: new Set(), sessions: new Set() };

  constructor(private readonly record: ConnectionRecord, options: { isFreeSlot?: boolean; webSocketFactory?: WebSocketFactory } = {}) {
    if (record.backendKind !== 'local-model') throw new TypeError('Expected local-model connection');
    this.connection = { id: record.id, backendKind: record.backendKind, transportKind: record.transportKind, label: record.label, createdAt: record.createdAt, environment: record.environment, isFreeSlot: options.isFreeSlot ?? false };
    const url = new URL(record.url);
    if (record.transportKind === 'relay') {
      if (!record.relay?.gatewayId || !record.relay.clientToken) throw new TypeError('Missing Relay credentials');
      url.searchParams.set('gatewayId', record.relay.gatewayId);
      url.searchParams.set('role', 'client');
      url.searchParams.set('clientId', record.id);
      url.searchParams.set('token', record.relay.clientToken);
      url.searchParams.set('capabilities', 'relay.client-pong.v1');
      url.searchParams.set('presence', '1');
    }
    this.transport = new RelayWsTransport({ url: url.toString(), webSocketFactory: options.webSocketFactory,
      onReachability: reachabilityReporter(record.id),
      tickIntervalMs: 30_000, missedTickTolerance: 3 });
    this.transport.onOpen(() => { void this.handshake(); });
    this.transport.onMessage(data => this.receive(data));
    this.transport.onStateChange(change => {
      if (change.state !== 'ready') this.setState(change.state === 'closed' ? 'offline' : change.state);
    });
    this.transport.onClose(() => { this.epoch++; this.rejectPending(); });
    this.management = { models: {
      list: async () => (await this.rpc<ModelSelectionState>('models.list')).models,
      getSelection: () => this.rpc<ModelSelectionState>('models.list'),
      setSelection: async params => {
        if (params.scope === 'session') throw new AdapterError('unsupported', 'Only global model selection is supported');
        const result = await this.rpc<ModelSelectionWriteResult>('models.select', { model: params.model });
        if (!await this.probe()) throw new AdapterError('server', 'Model switched but its health check failed');
        return result;
      },
    } };
  }

  get state(): ConnectionState { return this.currentState; }

  private setState(state: ConnectionState): void {
    if (state !== 'ready') { this.activityEnabled = false; this.active = undefined; }
    this.currentState = state;
    for (const listener of this.listeners.state) listener(state);
  }

  private async handshake(): Promise<void> {
    const epoch = ++this.epoch;
    this.bridgeVersion = undefined;
    try {
      // Relay authenticates its socket; only direct connections need connect/token.
      // A Relay connect request starts OpenClaw's challenge lifecycle.
      const health = await this.rpc<{ bridgeVersion?: string; remoteUpdate?: unknown; sessionActivity?: unknown; backend: string; vision: boolean; model: string }>(this.record.transportKind === 'relay' ? 'health' : 'connect', { token: this.record.auth?.token });
      if (epoch !== this.epoch) return;
      if (health.backend !== 'local-model') throw new AdapterError('unsupported', 'Endpoint is not a local model Bridge');
      this.bridgeVersion = typeof health.bridgeVersion === 'string' ? health.bridgeVersion : undefined; this.capabilities.bridgeRemoteUpdate = health.remoteUpdate === 1;
      this.activityEnabled = health.sessionActivity === 1;
      this.capabilities.attachments = health.vision === true;
      this.model = health.model;
      this.handshakeError = null; this.unavailableAttempts = 0;
      this.transport.markReady(); this.setState('ready');
    } catch (error) {
      if (epoch !== this.epoch) return;
      this.handshakeError = error instanceof AdapterError ? error : null;
      const unavailable = this.handshakeError?.code === 'bridge_offline';
      // An absent computer cannot recover through rapid phone handshakes.
      const delay = unavailable ? Math.min(120_000, 30_000 * 2 ** Math.min(this.unavailableAttempts++, 2)) : 0;
      this.transport.retryHandshake(delay);
    }
  }

  connect(): Promise<void> {
    if (this.state === 'ready') return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    const ready = new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer); off(); this.cancelConnect = null;
        error ? reject(error) : resolve();
      };
      const timer = setTimeout(() => finish(this.handshakeError ?? new AdapterError('timeout', 'Local model Bridge did not become ready')), 25_000);
      const off = this.on('state', state => { if (state === 'ready') finish(); });
      this.cancelConnect = () => finish(new AdapterError('bridge_offline', 'Local model connection cancelled'));
    });
    const attempt = ready.finally(() => { if (this.connectPromise === attempt) this.connectPromise = null; });
    this.connectPromise = attempt;
    this.transport.connect();
    return attempt;
  }

  disconnect(): void {
    this.epoch++; this.cancelConnect?.(); this.connectPromise = null;
    this.transport.disconnect(); this.rejectPending(); this.setState('offline');
    this.handshakeError = null; this.unavailableAttempts = 0;
  }

  async probe(timeoutMs = 5_000): Promise<boolean> {
    const epoch = this.epoch;
    try {
      const health = await this.rpc<{ bridgeVersion?: string; remoteUpdate?: unknown; sessionActivity?: unknown; backend: string; vision: boolean; model: string }>('health', {}, timeoutMs);
      if (epoch !== this.epoch || health.backend !== 'local-model') return false;
      this.bridgeVersion = typeof health.bridgeVersion === 'string' ? health.bridgeVersion : undefined; this.capabilities.bridgeRemoteUpdate = health.remoteUpdate === 1;
      this.activityEnabled = health.sessionActivity === 1;
      this.capabilities.attachments = health.vision === true; this.model = health.model;
      return true;
    } catch { return false; }
  }

  async listAgents(): Promise<AgentDescriptor[]> {
    return [{ connectionId: this.record.id, agentId: 'main', name: this.record.label, isMain: true, mainSessionKey: 'main' }];
  }

  async listSessions(): Promise<SessionDescriptor[]> {
    // Only the history says so. The page before the first message is empty, however long the conversation is.
    if (this.active === undefined) await this.loadSession('main', { cursor: '0' });
    return [{ connectionId: this.record.id, agentId: 'main', key: 'main', kind: 'main', title: this.record.label,
      updatedAt: null, model: this.model, modelProvider: 'local-model', hasActiveRun: this.active === true,
      allowedActions: { rename: false, reset: false, delete: false, pin: false } }];
  }

  async loadSession(key: string, options?: { limit?: number; cursor?: string }): Promise<SessionHistory> {
    this.assertMain(key);
    const history = await this.rpc<SessionHistory>('chat.history', { cursor: options?.cursor }); this.active = history.hasActiveRun; return history;
  }

  async prompt(key: string, input: PromptInput): Promise<{ runId: string }> {
    this.assertMain(key);
    if (this.state !== 'ready') throw new AdapterError('bridge_offline', 'Local model Bridge is offline');
    return this.rpc('chat.send', { sessionKey: key, ...input });
  }

  async cancel(key: string, runId?: string): Promise<void> { this.assertMain(key); await this.rpc('chat.abort', { runId }); }

  on<K extends keyof Listeners>(event: K, listener: Listeners[K]): () => void {
    this.listeners[event].add(listener); return () => { this.listeners[event].delete(listener); };
  }

  private assertMain(key: string): void { if (key !== 'main') throw new AdapterError('unsupported', 'Unknown local conversation'); }

  private rpc<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = method === 'models.select' ? 190_000 : 20_000): Promise<T> {
    // Fresh identity across adapter replacement and process restarts; late replies
    // must never resolve a different request on the same saved connection.
    const id = generateId();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new AdapterError('timeout', 'Local model request timed out')); }, timeoutMs);
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer });
      try { this.transport.send(JSON.stringify({ type: 'req', id, method, params })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  private receive(data: unknown): void {
    let frame: { type?: string; id?: string; ok?: boolean; payload?: unknown; event?: string; error?: { code?: string; message?: string } };
    try { frame = JSON.parse(String(data)); } catch { return; }
    if (frame.type === 'res' && frame.id) {
      const pending = this.pending.get(frame.id); if (!pending) return;
      this.pending.delete(frame.id); clearTimeout(pending.timer);
      if (frame.ok) pending.resolve(frame.payload);
      else pending.reject(new AdapterError(frame.error?.code === 'BRIDGE_UNAVAILABLE' ? 'bridge_offline' : 'server', frame.error?.code === 'BRIDGE_UNAVAILABLE' ? 'Local model Bridge is offline. Keep the Bridge running on your computer.' : frame.error?.message ?? 'Local model request failed'));
    } else if (frame.type === 'event' && frame.event === 'local-model.update') {
      let update = frame.payload as SessionUpdate;
      if (!update || typeof update.type !== 'string') return;
      if (update.type === 'session_activity_update') {
        if (!this.activityEnabled) return;
        const checked = sessionActivityUpdate(update); if (!checked) return; update = checked;
      }
      if (update.type === 'run_started') this.active = true;
      if (update.type === 'run_finished') this.active = false;
      for (const listener of this.listeners.update) listener(update.type === 'agent_message_chunk'
        ? { ...update, textMode: 'delta' } : update);
    }
  }

  private rejectPending(): void {
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new AdapterError('network', 'Connection interrupted')); }
    this.pending.clear();
  }
}
