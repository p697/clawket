import { clearPageData } from '../client/cleanup';
import { reconnectTransportCause, type ReconnectDiagnostic } from '../services/transport-diagnostics';
import { startConnectionDiagnostic } from '../services/connection-diagnostics';
import { bindAdapterRecovery, notifyAdapterPathRecovered } from './adapter-recovery';
import { FirstMinute } from '../services/first-minute';
import { NetworkRecoveryHints, networkPathHint, type NetworkRecoveryHint } from './network-recovery';
import {
  forgetReachability,
  getReachability,
  resolveConnectionOutage,
  setNetworkOffline,
  useNetworkOffline,
  useReachability,
  useReachabilityRevision,
  type ConnectionOutage,
  type Reachability,
} from './reachability';
import { setTransportAppActive } from './transports/foreground';
import { connectionAgentDefaultName } from './registry/connection-name';
import { classifyBridge } from './bridge-upgrade';
import { ConversationArchives } from '../services/conversation-archives';
import { ManualSessions } from '../services/manual-sessions';
import { DocumentVersions } from '../services/document-versions';
import { updateRunActivities, type RunActivity } from './run-activity';
import { clearUncertainSends } from '../chat/sendRecovery';
import { runtimeSettingsStatus } from './runtime-settings-status';
import { ConnectionWatchers, MAX_WATCHED_CONNECTIONS } from './watchers';
import { ConnectionObservers, type ConnectionObserver } from './observers';
import { hasRosterProfiles, readRosterAgents, type RosterAgents } from './roster-agents';
import { HUMAN_SESSION_KINDS, sessionActivityAt } from '@clawket/agent-protocol';
import type {
  AgentAdapter,
  AgentDescriptor,
  ConnectionDescriptor,
  ConnectionRecord,
  ConnectionState,
  SessionDescriptor,
  SessionUpdate,
} from '@clawket/agent-protocol';
import { pairingFingerprint } from '@clawket/link/fingerprint';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { analyticsEvents } from '../services/analytics/events';
import { getMessageQueueStore } from '../chat/messageQueue';
import { ChatCacheService } from '../services/chat-cache';
import { CronFailureAckService } from '../services/cron-failure-acks';
import { ThreadActivityCacheService } from '../services/thread-activity-cache';
import { InboxMarks } from '../services/inbox-marks';
import { SessionPreferencesService } from '../services/session-preferences';
import { StorageService } from '../services/storage';

import {
  ConnectionNotFoundError,
  connectionStore,
  type ConnectionAdapterFactory,
  type ConnectionAdapterFactoryContext,
  type ConnectionRecordPatch,
  type ConnectionRecordReplacement,
  type ConnectionStore,
  type ConnectionStoreSnapshot,
  type ConnectionUpsertResult,
  type NewConnectionRecord,
} from './registry/connection-store';
import {
  aggregateRoster,
  rosterCache,
  type RosterCache,
  type RosterCacheSnapshot,
  type RosterConnectionGroup,
  type RosterSnapshotInput,
} from './registry/roster-cache';
import {
  unreadWatermarks,
  type SessionWatermarks,
  type UnreadWatermarks,
  type WatermarkSession,
} from './registry/unread-watermarks';
import { createConnectionAdapter } from './adapters';
import { SessionCatalogSupersededError } from './adapters/session-catalog';
import { ConnectionRecoveryWindow, requiresConnectionAction } from './recovery-window';
import { connectionReader, type ConnectionReader } from './reader';
import { pausedConnectionStore, type PausedConnectionStore } from './registry/paused-connections';
import { ownConnectionRuntime } from './runtime-owner';
import {
  readConnectionRuntimeMetadata,
  type ConnectionRuntimeDetails,
} from './runtime-details';

export type ConnectionRuntimeFailure = Readonly<{
  operation: 'load' | 'connect' | 'roster' | 'probe' | 'remove';
  connectionId?: string;
  message: string;
}>;

/**
 * A connection that is live beside the one in use: its rows are current, and
 * these are the requests its backend can raise. It has no adapter to act through.
 */
export type WatchedConnection = Readonly<{
  connectionId: string;
  /** Negotiated on this watcher's own connection. A write still needs activation. */
  chat?: boolean;
  questions: boolean;
  approvals: boolean;
  nativeBranch: boolean;
}>;

/**
 * Whether a source may act through a connection. `starting`: not known yet.
 * Everything but `open` and `starting` lasts until the user does something.
 */
export type ConnectionStanding = 'open' | 'starting' | 'removed' | 'paused' | 'locked' | 'needs-user';

export type ConnectionRuntimeSnapshot = Readonly<{
  revision: number;
  initialized: boolean;
  switching: boolean;
  launchPaywallShownThisProcess: boolean;
  connectionsRevision: number;
  connections: ReadonlyArray<ConnectionDescriptor>;
  activeConnectionId: string | null;
  freeConnectionId: string | null;
  activeAdapter: AgentAdapter | null;
  activeState: ConnectionState;
  activePairingRequired?: boolean;
  runActivities?: ReadonlyArray<RunActivity>;
  recovering?: boolean;
  recoveryFailed?: boolean;
  pausedConnectionIds?: ReadonlyArray<string>;
  /** Connections live beside the active one, in connection order. */
  watchedConnections?: ReadonlyArray<WatchedConnection>;
  connectionDetails: Readonly<Record<string, ConnectionRuntimeDetails>>;
  roster: ReadonlyArray<RosterConnectionGroup>;
  error: ConnectionRuntimeFailure | null;
}>;

type ConnectionStorePort = Pick<
  ConnectionStore,
  | 'add'
  | 'clearPersisted'
  | 'createAdapter'
  | 'getRuntimeRecord'
  | 'getSnapshot'
  | 'load'
  | 'remove'
  | 'replace'
  | 'rollback'
  | 'setActive'
  | 'setFreeConnection'
  | 'subscribe'
  | 'update'
  | 'upsert'
>;

type RosterCachePort = Pick<RosterCache, 'getMany' | 'remove' | 'set' | 'updateAgents'>;
type ConnectionChatCachePort = Pick<typeof ChatCacheService, 'clearConnection'>;
type ConnectionSessionPreferencesPort = Pick<
  typeof SessionPreferencesService,
  'clearConnection'
>;
type ConnectionCronFailureAcksPort = Pick<typeof CronFailureAckService, 'clearConnection'>;
type ConnectionThreadActivityCachePort = Pick<typeof ThreadActivityCacheService, 'clearConnection'>;
type ConnectionCredentialStorePort = Pick<
  typeof StorageService,
  'deleteDeviceToken' | 'getIdentity'
>;
type UnreadWatermarksPort = Pick<
  UnreadWatermarks,
  'clearConnection' | 'get' | 'markOpened' | 'markPromptSucceeded'
> & Partial<Pick<UnreadWatermarks, 'seedIfUnset'>>;

export interface ConnectionCoordinatorOptions {
  store?: ConnectionStorePort;
  pausedStore?: PausedConnectionStore;
  cache?: RosterCachePort;
  chatCache?: ConnectionChatCachePort;
  sessionPreferences?: ConnectionSessionPreferencesPort;
  cronFailureAcks?: ConnectionCronFailureAcksPort;
  threadActivityCache?: ConnectionThreadActivityCachePort;
  credentialStore?: ConnectionCredentialStorePort;
  watermarks?: UnreadWatermarksPort;
  adapterFactory?: ConnectionAdapterFactory;
  now?: () => number;
  telemetry?: ConnectionTelemetry;
  rosterRefreshIntervalMs?: number;
  hermesProbeIntervalMs?: number;
}

export interface ConnectionTelemetry {
  attempt(connection: ConnectionDescriptor, reason: ConnectReason): void;
  ready(connection: ConnectionDescriptor, elapsedMs: number, attempt: number): void;
  failed(
    connection: ConnectionDescriptor,
    code: string,
    stage: 'socket' | 'handshake' | 'ready',
    attempt: number,
  ): void;
  reconnect(connection: ConnectionDescriptor, reason: ReconnectReason, diagnostic?: ReconnectDiagnostic): void;
}

type ConnectReason = 'launch' | 'switch' | 'foreground' | 'manual' | 'retry';
type ReconnectReason = 'tick_timeout' | 'socket_close' | 'probe_failed' | 'seq_gap' | 'foreground';

type ActiveAdapterEntry = {
  connectionId: string;
  adapter: AgentAdapter;
  factoryRevision: number;
  unsubscribers: Array<() => void>;
  attempt: number;
  connectStartedAt: number;
  diagnostic: ReturnType<typeof startConnectionDiagnostic>;
  failureStage: 'socket' | 'handshake' | 'ready';
  lastState: ConnectionState;
  stateRevision: number;
  rosterRefreshTimer: ReturnType<typeof setInterval> | null;
  hermesProbeTimer: ReturnType<typeof setInterval> | null;
  rosterRefreshInFlight: Promise<void> | null;
  readyRefresh: Promise<void> | null;
  readyRevision: number;
  hasReportedReady: boolean;
  needsUserAction: boolean;
  pairingRequired: boolean;
  probeInFlight: Promise<boolean> | null;
  probeGeneration: number;
  probeReconnectReason: Extract<ReconnectReason, 'probe_failed' | 'foreground'> | null;
  lastProbeSucceededAt: number;
  lastProbeRevision: number;
  sessionSnapshotRevision: number;
  rosterReadRevision: number;
};

export const DEFAULT_ROSTER_REFRESH_INTERVAL_MS = 30_000;
export const DEFAULT_HERMES_PROBE_INTERVAL_MS = 15_000;

const EMPTY_CONNECTIONS = Object.freeze([]) as ReadonlyArray<ConnectionDescriptor>;
const EMPTY_ROSTER = Object.freeze([]) as ReadonlyArray<RosterConnectionGroup>;
const EMPTY_WATCHED = Object.freeze([]) as ReadonlyArray<WatchedConnection>;
/** How long a connection taken over from a watcher has to prove its socket still answers. */
const WATCH_PROMOTION_PROBE_TIMEOUT_MS = 5_000;
const EMPTY_CONNECTION_DETAILS = Object.freeze({}) as Readonly<Record<
  string,
  ConnectionRuntimeDetails
>>;

const INITIAL_SNAPSHOT: ConnectionRuntimeSnapshot = Object.freeze({
  revision: 0,
  initialized: false,
  switching: false,
  launchPaywallShownThisProcess: false,
  connectionsRevision: 0,
  connections: EMPTY_CONNECTIONS,
  activeConnectionId: null,
  freeConnectionId: null,
  activeAdapter: null,
  activeState: 'idle',
  connectionDetails: EMPTY_CONNECTION_DETAILS,
  roster: EMPTY_ROSTER,
  error: null,
});

/**
 * Owns every adapter independently from React. One connection is in use: its
 * adapter is the only one screens can reach, send through or recover. The other
 * connections the account may use stay live as read-only watchers
 * (`ConnectionWatchers`) while the app is in the foreground, and a switch moves
 * adapters between the two roles instead of reconnecting. A connection without
 * a watcher shows its saved rows.
 */
export class ConnectionCoordinator {
  private readonly store: ConnectionStorePort;
  private readonly cache: RosterCachePort;
  private readonly chatCache: ConnectionChatCachePort;
  private readonly sessionPreferences: ConnectionSessionPreferencesPort;
  private readonly cronFailureAcks: ConnectionCronFailureAcksPort;
  private readonly threadActivityCache: ConnectionThreadActivityCachePort;
  private readonly credentialStore: ConnectionCredentialStorePort;
  private readonly watermarks: UnreadWatermarksPort;
  private readonly now: () => number;
  private readonly telemetry: ConnectionTelemetry;
  private readonly rosterRefreshIntervalMs: number | null;
  private readonly hermesProbeIntervalMs: number | null;
  private readonly listeners = new Set<() => void>();
  private readonly rosterInputs = new Map<string, RosterSnapshotInput>();
  private readonly connectionDetails = new Map<string, ConnectionRuntimeDetails>();

  private readonly pausedStore: PausedConnectionStore;
  private pausedIds: ReadonlyArray<string> = [];
  private rosterMemo: { inputs: RosterSnapshotInput[]; activeId: string | null; value: ReadonlyArray<RosterConnectionGroup> } | null = null;
  private adapterFactory: ConnectionAdapterFactory | null;
  private adapterFactoryRevision = 0;
  private active: ActiveAdapterEntry | null = null;
  private storeUnsubscribe: (() => void) | null = null;
  private operation: Promise<void> = Promise.resolve();
  private startPromise: Promise<ConnectionRuntimeSnapshot> | null = null;
  private retired = false;
  private reconcileScheduled = false;
  private started = false;
  private appActive = true;
  private lifecycleRevision = 0;
  private snapshot: ConnectionRuntimeSnapshot = INITIAL_SNAPSHOT;
  private error: ConnectionRuntimeFailure | null = null;
  private nextConnectReason: ConnectReason = 'launch';
  private runActivities: ReadonlyArray<RunActivity> = [];
  private watchable: ReadonlySet<string> = new Set();
  /** False until the app has said once which connections the account may use. */
  private accessKnown = false;
  private readonly unpublishedListeners = new Set<() => void>();
  private watchReconcileScheduled = false;
  private watchPublishPending = false;
  private watchedMemo: ReadonlyArray<WatchedConnection> = EMPTY_WATCHED;
  /** The user asked to reconnect this connection: its live watcher must not be taken over as it is. */
  private freshHandshakeFor: string | null = null;
  /** Coming into use as a swap: only its open socket may be taken over, as it is. */
  private swapOnly: string | null = null;
  /** Openings and reconnects of the user that are not carried out yet: no swap may come between. */
  private choosing = 0;
  /** The connection in use for which no adapter is on its way: creating it failed, or a swap found its socket lost. */
  private leftWithoutAdapter: string | null = null;
  /** Watchers a source still needs, kept before others at the cap. */
  private keptOpen: ReadonlySet<string> = new Set();
  private covered: ReadonlySet<string> = new Set();
  private readonly observers = new ConnectionObservers();
  private readonly synced = new Set<string>();
  /** When each connection was last the one in use, to rank watchers at the cap. */
  private readonly watchRecency = new Map<string, number>();
  private readonly watchers: ConnectionWatchers = new ConnectionWatchers({
    createAdapter: (connectionId) => {
      const factory = this.adapterFactory;
      if (!factory) return Promise.reject(new Error('No adapter factory'));
      return this.createConnectionAdapter(connectionId, factory);
    },
    wants: (connectionId) => this.appActive && this.active?.connectionId !== connectionId
      && this.store.getSnapshot().activeConnectionId !== connectionId
      && this.watchEligible(connectionId),
    snapshot: (connectionId, adapter, agents, sessions) => this.acceptWatchSnapshot(connectionId, adapter, agents, sessions),
    sessions: (connectionId, sessions) => this.acceptWatchSessions(connectionId, sessions),
    update: (connectionId, update) => this.acceptWatchUpdate(connectionId, update),
    observed: (connectionId, adapter, update) => this.observers.deliver(connectionId, adapter, 'watched', update),
    lost: (connectionId) => this.handleWatchLost(connectionId),
    changed: () => this.scheduleWatchReconcile(true),
    now: () => this.now(),
  });
  private readonly recovery = new ConnectionRecoveryWindow(() => this.publish());
  private readonly networkRecovery = new NetworkRecoveryHints(
    () => {
      const entry = this.active;
      if (!entry) return;
      entry.lastProbeSucceededAt = Number.NEGATIVE_INFINITY;
      entry.lastProbeRevision = -1;
      entry.probeGeneration += 1;
      entry.probeInFlight = null;
      entry.probeReconnectReason = null;
    },
    () => {
      if (this.started && this.appActive) this.watchers.checkAll();
      const entry = this.active;
      if (!this.started || !this.appActive || !entry || entry.needsUserAction) return;
      // Do not dismantle an in-progress authenticated handshake. A queued
      // transport retry, however, may use one bounded early attempt on a new path.
      if (!['ready', 'reconnecting', 'offline', 'error'].includes(entry.adapter.state)) return;
      const revision = entry.stateRevision;
      const generation = entry.probeGeneration;
      void this.probeEntry(entry, 2_000).then(healthy => {
        // A new handshake already drives history recovery. A still-ready socket
        // needs the same reconciliation even when its state never changed.
        if (healthy && this.started && this.appActive && this.active === entry
          && entry.adapter.state === 'ready' && entry.stateRevision === revision
          && entry.probeGeneration === generation) notifyAdapterPathRecovered(entry.adapter, generation);
      }).catch(() => undefined);
    },
    () => this.now(),
  );

  observeNetworkState(hint: NetworkRecoveryHint): void {
    if (this.retired) return;
    setNetworkOffline(networkPathHint(hint) === 'offline');
    this.networkRecovery.update(hint);
  }

  setAppActive(active: boolean): void {
    const becameInactive = this.appActive && !active;
    this.appActive = active;
    setTransportAppActive(active);
    this.networkRecovery.setActive(active);
    this.recovery.setActive(active);
    this.watchers.setForeground(active);
    if (this.active?.needsUserAction) this.recovery.fail();
    if (this.active) {
      if (!active) {
        // A second brief trip to Settings can change networks again. Never
        // reuse a health result from before that lifecycle boundary.
        this.active.lastProbeSucceededAt = Number.NEGATIVE_INFINITY;
        this.active.lastProbeRevision = -1;
        if (becameInactive) {
          // A health request issued before suspension cannot certify the path
          // after resume. Its late answer is fenced; foreground owns a fresh one.
          this.active.probeGeneration += 1;
          this.active.probeInFlight = null;
          this.active.probeReconnectReason = null;
        }
        this.clearActiveMaintenance(this.active);
      }
      else if (this.active.adapter.state === 'ready') this.startActiveMaintenance(this.active);
    }
    this.publish();
  }

  constructor(options: ConnectionCoordinatorOptions = {}) {
    this.store = options.store ?? connectionStore;
    this.pausedStore = options.pausedStore ?? pausedConnectionStore;
    this.cache = options.cache ?? rosterCache;
    this.chatCache = options.chatCache ?? ChatCacheService;
    this.sessionPreferences = options.sessionPreferences ?? SessionPreferencesService;
    this.cronFailureAcks = options.cronFailureAcks ?? CronFailureAckService;
    this.threadActivityCache = options.threadActivityCache ?? ThreadActivityCacheService;
    this.credentialStore = options.credentialStore ?? StorageService;
    this.watermarks = options.watermarks ?? unreadWatermarks;
    this.adapterFactory = options.adapterFactory ?? null;
    this.now = options.now ?? Date.now;
    this.telemetry = options.telemetry ?? defaultConnectionTelemetry;
    this.rosterRefreshIntervalMs = readMaintenanceInterval(
      options.rosterRefreshIntervalMs,
      DEFAULT_ROSTER_REFRESH_INTERVAL_MS,
    );
    this.hermesProbeIntervalMs = readMaintenanceInterval(
      options.hermesProbeIntervalMs,
      DEFAULT_HERMES_PROBE_INTERVAL_MS,
    );
  }

  getSnapshot = (): ConnectionRuntimeSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getAdapter(connectionId: string | null | undefined): AgentAdapter | null {
    if (!connectionId || this.active?.connectionId !== connectionId) return null;
    return this.active.adapter;
  }

  /**
   * Trusted-runtime escape hatch for credential-dependent sidecars. The
   * returned record is a defensive clone and is never published in snapshots.
   */
  async getRuntimeConnectionRecord(connectionId: string): Promise<ConnectionRecord> {
    return this.store.getRuntimeRecord(connectionId);
  }

  setAdapterFactory(factory: ConnectionAdapterFactory): void {
    if (this.adapterFactory === factory) return;
    this.adapterFactory = factory;
    this.adapterFactoryRevision += 1;
    this.watchers.retireAll();
    if (!this.started) return;
    this.disconnectActiveImmediately();
    this.scheduleReconcile();
  }

  async start(): Promise<ConnectionRuntimeSnapshot> {
    if (this.retired) return this.snapshot;
    if (this.startPromise) return this.startPromise;
    this.started = true;
    const lifecycleRevision = ++this.lifecycleRevision;
    this.startPromise = this.enqueue(async () => {
      try {
        const [storeSnapshot, paused] = await Promise.all([this.store.load(), this.pausedStore.read()]);
        if (!this.started || lifecycleRevision !== this.lifecycleRevision) return this.snapshot;
        this.pausedIds = paused;
        this.storeUnsubscribe ??= this.store.subscribe(this.handleStoreChange);
        await this.hydrateRosterCaches(storeSnapshot);
        if (!this.started || lifecycleRevision !== this.lifecycleRevision) return this.snapshot;
        this.publish({ initialized: true });
        await this.reconcileActiveAdapter(storeSnapshot);
        if (this.started && lifecycleRevision === this.lifecycleRevision) this.publish({ initialized: true });
      } catch (error) {
        if (!this.started || lifecycleRevision !== this.lifecycleRevision) return this.snapshot;
        this.error = failure('load', error);
        this.publish({ initialized: true, switching: false });
      }
      return this.snapshot;
    });
    return this.startPromise;
  }

  /**
   * The connections the account may use right now (entitlement and free slot,
   * decided by the app). Only these are kept live beside the active one; until
   * the app says so, none is.
   */
  setWatchableConnections(connectionIds: ReadonlyArray<string>): void {
    const next = new Set(connectionIds);
    const same = next.size === this.watchable.size && [...next].every((id) => this.watchable.has(id));
    this.watchable = next;
    if (!same) this.scheduleWatchReconcile(false);
    if (same && this.accessKnown) return;
    this.accessKnown = true;
    this.notifyUnpublished();
  }

  /** A superseded process owner must never be revived by a stale React effect. */
  retire(): void {
    this.retired = true;
    void this.stop().catch(() => undefined);
  }

  async stop(): Promise<void> {
    this.started = false;
    this.networkRecovery.reset();
    const lifecycleRevision = ++this.lifecycleRevision;
    this.startPromise = null;
    this.storeUnsubscribe?.();
    this.storeUnsubscribe = null;
    this.watchers.retireAll();
    this.disconnectActiveImmediately();
    await this.enqueue(async () => {
      if (lifecycleRevision !== this.lifecycleRevision) return;
      this.error = null;
      this.publish({ initialized: false, switching: false });
    });
  }

  async whenIdle(): Promise<void> {
    let pending: Promise<void>;
    do {
      pending = this.operation;
      await pending;
    } while (pending !== this.operation);
  }

  private async selectConnection(connectionId: string): Promise<void> {
    // setActive publishes even when reselecting. Its listener has already
    // queued a reconcile, which may be reading the cache by the time we resume.
    const subscribed = this.storeUnsubscribe;
    await this.store.setActive(connectionId);
    if (!subscribed) this.scheduleReconcile();
  }

  async activate(connectionId: string): Promise<ConnectionRuntimeSnapshot> {
    if (this.swapOnly === connectionId) this.swapOnly = null;
    if (this.store.getSnapshot().activeConnectionId !== connectionId) {
      this.nextConnectReason = 'switch';
    }
    await this.whileChoosing(async () => {
      if (this.pausedIds.includes(connectionId)) {
        const next = this.pausedIds.filter((id) => id !== connectionId);
        await this.pausedStore.write(next);
        this.pausedIds = next;
      }
      await this.selectConnection(connectionId);
    });
    await this.whenIdle();
    return this.snapshot;
  }

  /**
   * Every update of a connection's adapter, in use or watched, after the
   * coordinator has applied it. Observing opens, reads and sends nothing.
   */
  observe(connectionId: string, listener: ConnectionObserver): () => void {
    return this.observers.add(connectionId, listener);
  }

  /** The generation `observe` reports for this connection now; null without an adapter. */
  generationOf(connectionId: string): number | null {
    const adapter = this.getAdapter(connectionId) ?? this.watchers.adapterOf(connectionId);
    return adapter ? this.observers.generationOf(adapter) : null;
  }

  /** What a source may ask a connection that is up, in use or watched. Never a history and never a write. */
  readerOf(connectionId: string): ConnectionReader | null {
    const adapter = this.getAdapter(connectionId) ?? this.watchers.adapterOf(connectionId);
    return adapter?.state === 'ready' ? connectionReader(adapter, this.observers.generationOf(adapter)) : null;
  }

  /** The fingerprint of its pairing, by which a computer names the connections it covers. The secret stays here. */
  async fingerprintOf(connectionId: string): Promise<string | undefined> {
    const { backendKind, transportKind, auth, relay } = await this.store.getRuntimeRecord(connectionId);
    return transportKind === 'relay'
      ? pairingFingerprint(backendKind, 'relay', relay?.gatewayId ?? '')
      : pairingFingerprint(backendKind, 'direct', auth?.token ?? '');
  }

  standingOf(connectionId: string): ConnectionStanding {
    if (!this.started || !this.snapshot.initialized) return 'starting';
    if (!this.connectionDescriptor(connectionId)) return 'removed';
    if (this.pausedIds.includes(connectionId)) return 'paused';
    if (!this.accessKnown) return 'starting';
    if (!this.watchable.has(connectionId)) return 'locked';
    const waits = this.active?.connectionId === connectionId
      ? this.active.needsUserAction || this.active.pairingRequired
      : this.watchers.needsUser(connectionId);
    return waits ? 'needs-user' : 'open';
  }

  /**
   * After a change that no snapshot shows, so that `subscribe` does not say it: the
   * account's connections were named anew, or a choice of the user was carried out.
   */
  onUnpublishedChange(listener: () => void): () => void {
    this.unpublishedListeners.add(listener);
    return () => { this.unpublishedListeners.delete(listener); };
  }

  private notifyUnpublished(): void {
    for (const listener of [...this.unpublishedListeners]) listener();
  }

  private async whileChoosing<T>(choice: () => Promise<T>): Promise<T> {
    this.choosing += 1;
    try {
      return await choice();
    } finally {
      this.choosing -= 1;
      this.notifyUnpublished();
    }
  }

  /**
   * Whether another connection may take the place of the one in use now: that one stays
   * open as a watcher, or has no adapter and none is on its way.
   */
  canStepAside(): boolean {
    if (this.active) return this.canStayWatched(this.active);
    const { activeConnectionId } = this.store.getSnapshot();
    return !activeConnectionId || this.adapterFactory === null || this.pausedIds.includes(activeConnectionId)
      || this.leftWithoutAdapter === activeConnectionId;
  }

  /** Whether `takeIntoUse` can put this connection into use without connecting it. */
  canSwapTo(connectionId: string): boolean {
    return this.choosing === 0 && this.standingOf(connectionId) === 'open'
      && this.watchers.liveAdapter(connectionId)?.state === 'ready'
      && this.rosterInputs.get(connectionId)?.source === 'watch';
  }

  setKeptOpen(connectionIds: ReadonlySet<string>): void {
    this.keptOpen = connectionIds;
    if (this.covered.size) this.scheduleWatchReconcile(false);
  }

  /** Only suspend a spare reader. Never change activation, the registry, access or an in-flight operation. */
  setCoveredConnections(ids: ReadonlySet<string>): void {
    if (this.covered.size === ids.size && [...ids].every(id => this.covered.has(id))) return;
    this.covered = new Set(ids);
    this.scheduleWatchReconcile(false);
  }

  /**
   * Puts a connection into use for a source of the 4.0 client; false when it may
   * not or cannot. Unlike `activate` it never resumes a paused connection and does
   * not wait until the new one is ready.
   *
   * `open` is the user opening the connection, with everything that does today.
   * With `swap` two open sockets change roles and nothing else happens: no
   * connect, no list, no health check. For Claude Code each of those starts a
   * program under the user's account, which only the user's opening may cause.
   */
  async takeIntoUse(connectionId: string, how: 'open' | 'swap'): Promise<boolean> {
    if (this.standingOf(connectionId) !== 'open') return false;
    if (how === 'open') {
      if (this.swapOnly === connectionId) this.swapOnly = null;
      if (this.store.getSnapshot().activeConnectionId !== connectionId) this.nextConnectReason = 'switch';
      await this.selectConnection(connectionId);
      return true;
    }
    if (this.active?.connectionId === connectionId) return true;
    if (!this.canSwapTo(connectionId)) return false;
    let target = connectionId;
    this.swapOnly = target;
    try {
      const { previousConnectionId: previous } = await this.store.setActive(target);
      if (this.active?.connectionId === target) return true;
      // Its socket was lost while the change was saved. The reconcile that follows must not dial.
      await this.whenIdle();
      if (this.active?.connectionId === target) return true;
      if (previous && this.swapOnly === target && this.canSwapTo(previous)
        // Someone may have chosen another connection meanwhile.
        && this.store.getSnapshot().activeConnectionId === target) {
        // Nobody would open it now, so the one before, still open, goes on.
        target = previous;
        this.swapOnly = target;
        await this.store.setActive(target);
      }
      return false;
    } finally {
      if (this.swapOnly === target) this.swapOnly = null;
    }
  }

  async pauseConnection(connectionId: string): Promise<void> {
    await this.store.getRuntimeRecord(connectionId);
    await this.enqueue(async () => {
      const next = [...new Set([...this.pausedIds, connectionId])];
      await this.pausedStore.write(next);
      this.pausedIds = next;
      if (this.active?.connectionId === connectionId) this.disconnectActiveImmediately();
      this.publish({ switching: false });
    });
  }

  /** An explicit user reconnect always creates a fresh adapter and backend handshake. */
  reconnectConnection(connectionId: string): Promise<ConnectionRuntimeSnapshot> {
    return this.whileChoosing(() => this.performReconnect(connectionId));
  }

  private async performReconnect(connectionId: string): Promise<ConnectionRuntimeSnapshot> {
    const alreadyActive = this.active?.connectionId === connectionId;
    if (!alreadyActive) {
      // A connection kept live beside the active one would be taken over as it
      // is; the user asked for a new handshake.
      this.freshHandshakeFor = connectionId;
      try {
        await this.activate(connectionId);
      } finally {
        if (this.freshHandshakeFor === connectionId) this.freshHandshakeFor = null;
      }
      return this.snapshot;
    }
    await this.activate(connectionId);
    await this.enqueue(async () => {
      if (this.store.getSnapshot().activeConnectionId !== connectionId) return;
      this.nextConnectReason = 'manual';
      this.disconnectActiveImmediately();
      await this.reconcileActiveAdapter(this.store.getSnapshot());
    });
    return this.snapshot;
  }

  async addConnection(input: NewConnectionRecord, onSaved?: (connection: ConnectionDescriptor) => void): Promise<ConnectionDescriptor> {
    const descriptor = await this.store.add(input);
    // Setup owns the persisted target before waiting for a native handshake.
    onSaved?.(descriptor);
    await this.whenIdle();
    return descriptor;
  }

  async upsertConnection(input: NewConnectionRecord, insertOnly?: () => boolean): Promise<ConnectionUpsertResult> {
    const result = insertOnly ? await this.store.upsert(input, insertOnly) : await this.store.upsert(input);
    if (insertOnly) {
      if (result.created && input.backendKind !== 'openclaw' && insertOnly()) {
        this.synced.add(result.connection.id);
        this.scheduleWatchReconcile(false);
      }
      return result;
    }
    if (!result.created) this.watchers.retire(result.connection.id);
    if (!result.created && this.active?.connectionId === result.connection.id) {
      this.disconnectActiveImmediately();
      this.scheduleReconcile();
    }
    await this.whenIdle();
    return result;
  }

  async replaceConnection(
    connectionId: string,
    replacement: ConnectionRecordReplacement,
    onSaved?: (connection: ConnectionDescriptor) => void,
  ): Promise<ConnectionDescriptor> {
    const descriptor = await this.store.replace(connectionId, replacement);
    this.watchers.retire(connectionId);
    onSaved?.(descriptor);
    if (this.active?.connectionId === connectionId) {
      this.disconnectActiveImmediately();
      this.scheduleReconcile();
      await this.whenIdle();
    }
    return descriptor;
  }

  async updateConnection(
    connectionId: string,
    patch: ConnectionRecordPatch,
  ): Promise<ConnectionDescriptor> {
    const descriptor = await this.store.update(connectionId, patch);
    this.watchers.retire(connectionId);
    if (this.active?.connectionId === connectionId) {
      this.disconnectActiveImmediately();
      this.scheduleReconcile();
      await this.whenIdle();
    }
    return descriptor;
  }

  /**
   * Local display name only: credentials and transport are untouched, so an
   * OpenClaw socket keeps running. Adapters that name their sole Agent after the
   * connection (Hermes without a Bridge name, local model) read the label at
   * handshake time, so the roster mirrors the rename onto those Agents at once
   * and a live one re-handshakes to make it authoritative. Codex/Claude Code
   * use the current local label directly, without interrupting the socket.
   */
  async renameConnection(connectionId: string, label: string): Promise<ConnectionDescriptor> {
    const name = label.trim();
    if (!name) throw new Error('Connection name is required.');
    const previous = this.connectionDescriptor(connectionId)?.label ?? '';
    const followsLabel = Boolean(connectionAgentDefaultName(this.connectionDescriptor(connectionId)?.backendKind));
    const descriptor = await this.store.update(connectionId, { label: name });
    if (previous === name) return descriptor;
    // Serialized behind the reconcile the store change already scheduled.
    await this.enqueue(async () => {
      const input = this.rosterInputs.get(connectionId);
      if (followsLabel && this.active?.connectionId === connectionId) {
        this.active.adapter.connection.label = name;
      }
      const watched = this.watchers.adapterOf(connectionId);
      if (watched) {
        if (followsLabel) watched.connection.label = name;
        // An Agent named by its backend is read again on a fresh handshake.
        else this.watchers.retire(connectionId);
      }
      if (!input || !input.agents.some((agent) => followsLabel || agent.name === previous)) return;
      const rename = (agents: ReadonlyArray<AgentDescriptor>) => agents.map((agent) => (
        followsLabel || agent.name === previous ? { ...agent, name } : agent
      ));
      try {
        await this.cache.updateAgents(connectionId, rename);
      } catch {
        // The cache is a convenience copy; the next roster listing rewrites it.
      }
      const current = this.rosterInputs.get(connectionId);
      if (current) this.rosterInputs.set(connectionId, { ...current, agents: rename(current.agents) });
      if (!followsLabel && this.active?.connectionId === connectionId) {
        this.nextConnectReason = 'manual';
        this.disconnectActiveImmediately();
        this.scheduleReconcile();
        return;
      }
      this.publish();
    });
    await this.whenIdle();
    return descriptor;
  }

  async removeConnection(connectionId: string): Promise<boolean> {
    let record: ConnectionRecord;
    try {
      record = await this.store.getRuntimeRecord(connectionId);
    } catch (error) {
      if (error instanceof ConnectionNotFoundError) return false;
      throw error;
    }
    const removed = await this.store.remove(connectionId);
    if (!removed) return false;
    this.pausedIds = this.pausedIds.filter((id) => id !== connectionId);
    this.rosterInputs.delete(connectionId);
    this.connectionDetails.delete(connectionId);
    // Undelivered composer queues belong to the connection; drop them with it.
    getMessageQueueStore().clearConnection(connectionId);
    forgetReachability(connectionId);
    clearUncertainSends(connectionId);
    runtimeSettingsStatus.clearConnection(connectionId);
    const cleanupPromise = Promise.allSettled([
      this.pausedStore.write(this.pausedIds),
      this.cache.remove(connectionId),
      this.chatCache.clearConnection(connectionId),
      ManualSessions.removeConnection(connectionId),
      DocumentVersions.clearConnection(connectionId),
      ConversationArchives.clearConnection(connectionId),
      StorageService.clearConnectionComposerDrafts(connectionId),
      clearPageData('remove', connectionId),
      this.sessionPreferences.clearConnection(connectionId),
      InboxMarks.clearConnection(connectionId),
      this.cronFailureAcks.clearConnection(connectionId),
      FirstMinute.clearConnection(connectionId),
      this.threadActivityCache.clearConnection(connectionId),
      this.watermarks.clearConnection(connectionId),
      this.clearConnectionDeviceTokens(record),
    ]);
    // Removal must not wait for the fallback connection's network handshake.
    // Store reconciliation continues independently after the durable removal.
    if (this.error?.connectionId === connectionId) this.error = null;
    this.publish();
    const cleanup = await cleanupPromise;
    if (cleanup.some((result) => result.status === 'rejected')) {
      this.error = failure(
        'remove',
        new Error('Connection data was removed, but some local data cleanup failed.'),
        connectionId,
      );
    }
    this.publish();
    return true;
  }

  /**
   * Fresh-install reset, called before `start()`. Every connection takes the
   * normal removal path (device tokens, caches, watermarks, queues), and
   * finally the persisted registry — rollback copy included — is deleted so
   * no credential outlives the app bundle. Device identity and the Pro entitlement record beside it are
   * deliberately untouched (docs/3.0/06-paywall-and-growth.md §宽限期).
   */
  async removeAllConnections(): Promise<number> {
    const { connections } = await this.store.load();
    let removed = 0;
    for (const { id } of connections) {
      if (await this.removeConnection(id)) removed += 1;
    }
    await this.store.clearPersisted();
    return removed;
  }

  private async clearConnectionDeviceTokens(record: ConnectionRecord): Promise<void> {
    const identity = await this.credentialStore.getIdentity();
    if (!identity) return;
    const baseScope = record.transportKind === 'relay'
      && record.relay?.serverUrl?.trim()
      && record.relay.gatewayId?.trim()
      ? {
        serverUrl: record.relay.serverUrl.trim().replace(/\/+$/, ''),
        gatewayId: record.relay.gatewayId.trim(),
      }
      : { gatewayUrl: record.url.trim().replace(/\/+$/, '') };
    await Promise.all([
      this.credentialStore.deleteDeviceToken(identity.deviceId, baseScope),
      this.credentialStore.deleteDeviceToken(identity.deviceId, { ...baseScope, role: 'node' }),
    ]);
  }

  async setFreeConnection(connectionId: string): Promise<ConnectionRuntimeSnapshot> {
    await this.store.setFreeConnection(connectionId);
    await this.whenIdle();
    return this.snapshot;
  }

  /**
   * Claims the one automatic launch-paywall opportunity for this process.
   * This deliberately survives coordinator stop/start cycles and is never
   * persisted, so reconnects and connection switches cannot show it again.
   */
  markLaunchPaywallShown(): boolean {
    if (this.snapshot.launchPaywallShownThisProcess) return false;
    this.publish({ launchPaywallShownThisProcess: true });
    return true;
  }

  async rollbackConnections(): Promise<ConnectionRuntimeSnapshot> {
    await this.store.rollback();
    this.watchers.retireAll();
    this.disconnectActiveImmediately();
    this.scheduleReconcile();
    await this.whenIdle();
    return this.snapshot;
  }

  async refreshRoster(reason: 'manual' | 'automatic' = 'manual'): Promise<ReadonlyArray<RosterConnectionGroup>> {
    await this.enqueue(async () => {
      const entry = this.active;
      if (!entry) return;
      // The timer can be reading outside this queue and may reuse cached
      // profiles. Keep reads serial but still honor a pull during that poll.
      const pending = entry.rosterRefreshInFlight;
      if (reason === 'manual' && pending && pending !== entry.readyRefresh && hasRosterProfiles(entry.adapter)) {
        const revision = entry.readyRevision;
        await pending;
        if (entry.readyRevision !== revision || this.active !== entry) return;
      }
      await this.refreshActiveRoster(entry, reason);
    });
    return this.snapshot.roster;
  }

  async probeActive(
    timeoutMs?: number,
    reconnectReason: Extract<ReconnectReason, 'probe_failed' | 'foreground'> = 'probe_failed',
  ): Promise<boolean> {
    let entry = this.active;
    if (entry?.needsUserAction || (!entry && requiresConnectionAction(this.error?.message))) return false;
    if (!entry) {
      if (
        !this.started
        || !this.adapterFactory
        || !this.store.getSnapshot().activeConnectionId
      ) return false;
      this.nextConnectReason = 'retry';
      this.scheduleReconcile();
      await this.whenIdle();
      entry = this.active;
      if (!entry) return false;
    }
    if (this.recovery.phase === 'failed') {
      this.recovery.begin(true);
      this.publish();
    }
    return this.probeEntry(entry, timeoutMs, reconnectReason);
  }

  private async performActiveProbe(
    entry: ActiveAdapterEntry,
    timeoutMs?: number,
    reconnectReason: Extract<ReconnectReason, 'probe_failed' | 'foreground'> = 'probe_failed',
    probeGeneration = entry.probeGeneration,
  ): Promise<boolean> {
    const stateRevision = entry.stateRevision;
    const isCurrentReady = () => this.active === entry && entry.probeGeneration === probeGeneration
      && !entry.needsUserAction && entry.adapter.state === 'ready';
    const phaseChanged = () => this.active !== entry || entry.probeGeneration !== probeGeneration
      || entry.stateRevision !== stateRevision;
    let probeCompleted = false;
    try {
      if (entry.adapter.state === 'connecting' || entry.adapter.state === 'handshaking') {
        // A foreground event can follow an automatic transport reconnect. Join
        // the adapter's bounded readiness promise instead of retiring the socket
        // that is already authenticating. This is not cached health evidence.
        probeCompleted = true;
        await entry.adapter.connect();
        if (!isCurrentReady()) return false;
        this.recovery.finish();
        if (this.error?.operation === 'probe' || this.error?.operation === 'connect') this.error = null;
        this.publish();
        return true;
      }
      const healthy = entry.adapter.state === 'ready' && await entry.adapter.probe(timeoutMs);
      // Adapter-owned recovery may finish before an older probe settles. Its
      // result cannot tear down the successor or mark its handshake healthy.
      if (phaseChanged()) return isCurrentReady();
      probeCompleted = true;
      if (!healthy && this.active === entry) {
        this.telemetry.reconnect(entry.adapter.connection, reconnectReason, {
          origin: reconnectReason === 'foreground' ? 'foreground' : 'health_probe',
          cause: entry.adapter.state === 'ready' ? 'health_failed' : 'not_ready',
        });
        this.recovery.begin();
        this.publish();
        entry.adapter.disconnect();
        await entry.adapter.connect();
        if (this.active === entry && entry.probeGeneration === probeGeneration) {
          this.error = null;
          if (entry.adapter.state === 'ready') void this.handleActiveReady(entry);
          this.publish({ switching: false });
        }
        return isCurrentReady();
      }
      if (healthy && this.active === entry) {
        this.recovery.finish();
        if (this.error?.operation === 'probe' || this.error?.operation === 'connect') this.error = null;
        this.publish();
      }
      return healthy;
    } catch (error) {
      // Our own disconnect/reconnect necessarily changes phase. Keep its real
      // failure, but still discard a retired probe or an error after recovery.
      if (this.active !== entry || entry.probeGeneration !== probeGeneration || (!probeCompleted && phaseChanged())
        || (probeCompleted && entry.adapter.state === 'ready')) {
        return isCurrentReady();
      }
      if (this.active === entry) {
        this.recovery.begin();
        if (requiresConnectionAction(error)) this.blockAutomaticRecovery(entry, error);
        this.error = failure('probe', error, entry.connectionId);
        this.publish({ switching: false });
      }
      return false;
    }
  }

  async markSessionOpened(
    session: WatermarkSession,
    openedAt = this.now(),
  ): Promise<SessionWatermarks> {
    const values = await this.watermarks.markOpened(session, openedAt);
    this.applyWatermarks(session.connectionId, values);
    return values;
  }

  /** A visible answer can beat its session list. Only the current owner can
   * refresh that preview. Never derive a catalog entry from the chat body. */
  async refreshReadReply(adapter: AgentAdapter, agentId: string, sessionKey: string, replyAt: number): Promise<void> {
    const entry = this.active;
    if (!entry || entry.adapter !== adapter || adapter.state !== 'ready' || !this.appActive) return;
    const revision = entry.readyRevision;
    if (entry.rosterRefreshInFlight) await entry.rosterRefreshInFlight;
    if (!this.started || !this.appActive || this.active !== entry || entry.readyRevision !== revision
      || adapter.state !== 'ready' || entry.needsUserAction) return;
    const catalog = this.rosterInputs.get(entry.connectionId);
    const row = catalog?.sessions.find(item => item.agentId === agentId && item.key === sessionKey);
    if (catalog?.source !== 'live' || !row || row.archived || !HUMAN_SESSION_KINDS.has(row.kind)
      || (sessionActivityAt(row) ?? 0) >= replyAt) return;
    await this.refreshActiveRoster(entry);
  }

  async markPromptSucceeded(
    session: WatermarkSession,
    acceptedAt = this.now(),
  ): Promise<SessionWatermarks> {
    const values = await this.watermarks.markPromptSucceeded(session, acceptedAt);
    this.applyWatermarks(session.connectionId, values);
    return values;
  }

  private readonly handleStoreChange = (): void => {
    if (!this.started) return;
    // The reconcile below tries again, and the snapshot before it must not say otherwise.
    this.leftWithoutAdapter = null;
    const storeSnapshot = this.store.getSnapshot();
    if (this.active && this.active.connectionId !== storeSnapshot.activeConnectionId) {
      // Published once below, after a live watcher (if any) has taken its place.
      this.disconnectActiveImmediately(true, false);
    }
    this.promoteWatcher(storeSnapshot);
    const needsSwitch = Boolean(
      storeSnapshot.activeConnectionId
      && this.adapterFactory
      && !this.pausedIds.includes(storeSnapshot.activeConnectionId)
      && (
        this.active?.connectionId !== storeSnapshot.activeConnectionId
        || this.active.factoryRevision !== this.adapterFactoryRevision
      ),
    );
    this.publishStoreSnapshot(storeSnapshot, {
      switching: needsSwitch,
    });
    this.scheduleReconcile();
  };

  private scheduleReconcile(): void {
    this.leftWithoutAdapter = null;
    if (!this.started || this.reconcileScheduled) return;
    this.reconcileScheduled = true;
    void this.enqueue(async () => {
      this.reconcileScheduled = false;
      const storeSnapshot = this.store.getSnapshot();
      await this.hydrateRosterCaches(storeSnapshot);
      await this.reconcileActiveAdapter(storeSnapshot);
    });
  }

  private async reconcileActiveAdapter(storeSnapshot: ConnectionStoreSnapshot): Promise<void> {
    if (!this.started) return;
    if (this.store.getSnapshot() !== storeSnapshot) return;
    this.publishStoreSnapshot(storeSnapshot);
    const connectionId = storeSnapshot.activeConnectionId;
    const factory = this.adapterFactory;
    const factoryRevision = this.adapterFactoryRevision;
    if (!connectionId || !factory || this.pausedIds.includes(connectionId)) {
      this.disconnectActiveImmediately();
      this.publish({ switching: false });
      return;
    }
    if (
      this.active?.connectionId === connectionId
      && this.active.factoryRevision === factoryRevision
    ) {
      this.publish({ switching: false });
      return;
    }

    this.disconnectActiveImmediately(true);
    if (this.promoteWatcher(storeSnapshot)) return;
    if (this.swapOnly === connectionId) {
      this.leftWithoutAdapter = connectionId;
      this.publish({ switching: false });
      return;
    }
    // A watcher that is still connecting is replaced by the user's own attempt.
    this.watchers.retire(connectionId);
    this.publish({ switching: true });
    let adapter: AgentAdapter;
    try {
      adapter = await this.createConnectionAdapter(connectionId, factory);
    } catch (error) {
      if (requiresConnectionAction(error)) this.recovery.fail();
      this.error = failure('connect', error, connectionId);
      this.leftWithoutAdapter = connectionId;
      this.publish({ switching: false });
      return;
    }

    if (
      !this.started
      || this.store.getSnapshot().activeConnectionId !== connectionId
      || this.adapterFactoryRevision !== factoryRevision
    ) {
      disposeAdapter(adapter);
      return;
    }

    const entry = this.installActive(connectionId, adapter, factoryRevision);
    this.publish({ switching: true });

    try {
      await adapter.connect();
      if (this.active !== entry) return;
      if (adapter.state === 'ready') {
        await this.handleActiveReady(entry);
      } else {
        this.publish({ switching: false });
      }
    } catch (error) {
      if (this.active !== entry) return;
      if (requiresConnectionAction(error)) this.blockAutomaticRecovery(entry, error);
      this.telemetry.failed(
        adapter.connection,
        readConnectionErrorCode(error),
        entry.failureStage,
        entry.attempt,
      );
      const code = readConnectionErrorCode(error);
      entry.diagnostic.finish({ outcome: code === 'timeout' ? 'timeout' : 'error', code, phase: entry.failureStage });
      // A rejected connect attempt is a known failure. Socket retries are not
      // evidence of recovery; keep the failure visible until authenticated ready.
      this.recovery.fail();
      this.error = failure('connect', error, connectionId);
      this.publish({ switching: false });
    }
  }

  /**
   * Moves a connection that is already live beside the active one into use,
   * in the same tick: its socket, handshake and rows stay, so nothing
   * reconnects and no screen sees a switch in progress.
   */
  private promoteWatcher(storeSnapshot: ConnectionStoreSnapshot): boolean {
    const connectionId = storeSnapshot.activeConnectionId;
    if (!this.started || this.active || !connectionId || !this.adapterFactory
      || this.pausedIds.includes(connectionId) || !this.watchers.isLive(connectionId)) return false;
    if (this.freshHandshakeFor === connectionId) {
      this.watchers.retire(connectionId);
      return false;
    }
    const watched = this.rosterInputs.get(connectionId);
    if (watched?.source !== 'watch') return false;
    const adapter = this.watchers.release(connectionId);
    if (!adapter) return false;
    this.rosterInputs.set(connectionId, { ...watched, source: 'live' });
    if (this.swapOnly === connectionId) {
      this.swapOnly = null;
      const entry = this.installActive(connectionId, adapter, this.adapterFactoryRevision, true);
      entry.readyRevision += 1;
      entry.hasReportedReady = true;
      this.captureConnectionReady(entry);
      this.startActiveMaintenance(entry);
      // Found by the reconcile instead of the store listener, nothing else would say so.
      this.publish({ switching: false });
      return true;
    }
    const entry = this.installActive(connectionId, adapter, this.adapterFactoryRevision);
    // Its rows are already live on this socket. The usual ready refresh runs
    // behind the switch instead of holding it, and so does a health check: a
    // watcher is not probed as often as the connection in use, so a socket
    // that died quietly must enter recovery before the first message, not after.
    void this.handleActiveReady(entry);
    void this.probeEntry(entry, WATCH_PROMOTION_PROBE_TIMEOUT_MS).catch(() => undefined);
    return true;
  }

  /** Puts an adapter into use: from here it is the one screens act through. */
  private installActive(
    connectionId: string,
    adapter: AgentAdapter,
    factoryRevision: number,
    /** Not the user's connection attempt: the funnel does not count it. */
    quiet = false,
  ): ActiveAdapterEntry {
    const entry: ActiveAdapterEntry = {
      connectionId,
      adapter,
      factoryRevision,
      unsubscribers: [],
      attempt: 1,
      connectStartedAt: this.now(),
      diagnostic: startConnectionDiagnostic({ backend: adapter.connection.backendKind,
        transport: adapter.connection.transportKind, environment: adapter.connection.environment ?? 'unknown', operation: 'connect' }),
      failureStage: 'socket',
      lastState: adapter.state,
      rosterRefreshTimer: null,
      hermesProbeTimer: null,
      rosterRefreshInFlight: null,
      readyRefresh: null,
      readyRevision: 0,
      stateRevision: 0,
      hasReportedReady: false,
      needsUserAction: false,
      pairingRequired: false,
      probeInFlight: null,
      probeGeneration: 0,
      probeReconnectReason: null,
      lastProbeSucceededAt: Number.NEGATIVE_INFINITY,
      lastProbeRevision: -1,
      sessionSnapshotRevision: 0,
      rosterReadRevision: 0,
    };
    if (quiet) {
      entry.diagnostic.cancel();
    } else {
      const connectReason = this.nextConnectReason;
      this.nextConnectReason = 'retry';
      this.telemetry.attempt(adapter.connection, connectReason);
    }
    entry.unsubscribers.push(
      adapter.on('state', (state, reason) => {
        if (this.active !== entry) return;
        if (state !== entry.lastState) entry.stateRevision += 1;
        if (state === 'reconnecting' && entry.lastState !== 'reconnecting') {
          const stateReason = reconnectReasonFromAdapterState(reason);
          this.telemetry.reconnect(
            adapter.connection,
            stateReason === 'socket_close'
              ? entry.probeReconnectReason ?? stateReason
              : stateReason,
            { origin: entry.probeReconnectReason === 'foreground' ? 'foreground'
              : entry.probeReconnectReason ? 'health_probe' : 'transport',
              cause: reconnectTransportCause(reason) },
          );
        }
        const enteredReady = state === 'ready' && entry.lastState !== 'ready';
        if (state !== 'ready') {
          this.dropRunActivities(entry.connectionId);
          if (entry.hasReportedReady) this.recovery.begin();
          if (requiresConnectionAction(reason)) this.blockAutomaticRecovery(entry, reason);
          if (entry.needsUserAction) this.recovery.fail();
          entry.readyRefresh = null;
          const roster = this.rosterInputs.get(entry.connectionId);
          if (roster?.source === 'live') {
            this.rosterInputs.set(entry.connectionId, demoteRoster(roster));
          }
        }
        if (state === 'handshaking') entry.failureStage = 'handshake';
        if (state === 'ready') entry.failureStage = 'ready';
        entry.lastState = state;
        if (enteredReady) {
          void this.handleActiveReady(entry);
        } else {
          this.publish();
        }
      }),
      adapter.on('update', (update) => {
        if (this.active !== entry) return;
        this.acceptActiveUpdate(entry, update);
        this.observers.deliver(connectionId, adapter, 'active', update);
      }),
      adapter.on('sessions', (sessions) => {
        if (this.active === entry) this.acceptSessionSnapshot(entry, sessions);
      }),
    );
    this.active = entry;
    bindAdapterRecovery(adapter, (timeoutMs, reason) => this.active === entry && this.started
      ? this.probeEntry(entry, timeoutMs, reason) : Promise.resolve(false));
    this.error = null;
    return entry;
  }

  private acceptActiveUpdate(entry: ActiveAdapterEntry, update: SessionUpdate): void {
    if (update.type === 'pairing_required' || update.type === 'pairing_resolved') {
      entry.pairingRequired = update.type === 'pairing_required';
      this.publish();
    }
    if (update.type === 'session_info_update') {
      this.acceptSessionPatch(entry, update.session);
    }
    const next = updateRunActivities(this.runActivities, entry.connectionId, update);
    if (next === this.runActivities) return;
    this.runActivities = next;
    this.publish();
  }

  private keepsRoster(id: string): boolean {
    const current = this.rosterInputs.get(id);
    if (!current) return false;
    return (current.source === 'watch' && this.watchers.isLive(id))
      || (this.active?.connectionId === id && (current.source === 'live' || this.active.adapter.state === 'ready'));
  }

  private async hydrateRosterCaches(storeSnapshot: ConnectionStoreSnapshot): Promise<void> {
    const descriptors = storeSnapshot.connections;
    const descriptorById = new Map(descriptors.map((connection) => [connection.id, connection]));
    for (const connectionId of this.rosterInputs.keys()) {
      if (!descriptorById.has(connectionId)) this.rosterInputs.delete(connectionId);
    }
    for (const connectionId of this.connectionDetails.keys()) {
      if (!descriptorById.has(connectionId)) this.connectionDetails.delete(connectionId);
    }
    let cached: Awaited<ReturnType<RosterCachePort['getMany']>> = EMPTY_CACHED_ROSTERS;
    try {
      // A live catalog always wins below. In particular, a swap between
      // two open sockets need not read either saved catalog from disk.
      const ids = descriptors.filter(({ id }) => !this.keepsRoster(id)).map(({ id }) => id);
      if (ids.length) cached = await this.cache.getMany(ids);
    } catch (error) {
      if (this.store.getSnapshot() === storeSnapshot) {
        this.error = failure('roster', error, storeSnapshot.activeConnectionId ?? undefined);
      }
    }
    if (!this.started || this.store.getSnapshot() !== storeSnapshot) return;
    const cachedById = new Map(cached.map((entry) => [entry.connectionId, entry]));
    let activeWatermarks: SessionWatermarks = {};
    if (storeSnapshot.activeConnectionId) {
      try {
        activeWatermarks = await this.watermarks.get(storeSnapshot.activeConnectionId);
      } catch (error) {
        if (this.store.getSnapshot() === storeSnapshot) {
          this.error = failure('roster', error, storeSnapshot.activeConnectionId);
        }
      }
    }
    if (!this.started || this.store.getSnapshot() !== storeSnapshot) return;

    for (const connection of descriptors) {
      const current = this.rosterInputs.get(connection.id);
      if (current?.source === 'watch' && this.watchers.isLive(connection.id)) {
        this.rosterInputs.set(connection.id, {
          ...current,
          connection,
          watermarks: connection.id === storeSnapshot.activeConnectionId ? activeWatermarks : current.watermarks,
        });
        continue;
      }
      if (current && this.active?.connectionId === connection.id
        && (current.source === 'live' || this.active.adapter.state === 'ready')) {
        this.rosterInputs.set(connection.id, {
          ...current,
          connection,
          watermarks: connection.id === storeSnapshot.activeConnectionId
            ? activeWatermarks
            : undefined,
        });
        continue;
      }
      const entry = cachedById.get(connection.id);
      if (entry?.savedAt && entry.savedAt > 0) {
        const currentDetails = this.connectionDetails.get(connection.id);
        if (entry.savedAt > (currentDetails?.lastReadyAt ?? 0)) {
          this.connectionDetails.set(connection.id, Object.freeze({
            ...currentDetails,
            lastReadyAt: entry.savedAt,
            bridgeVersion: currentDetails?.bridgeVersion ?? null,
            bridgeCapabilities: currentDetails?.bridgeCapabilities ?? Object.freeze([]),
          }));
        }
      }
      this.rosterInputs.set(connection.id, {
        connection,
        agents: connectionAgentDefaultName(connection.backendKind)
          ? (entry?.agents ?? current?.agents ?? EMPTY_AGENTS).map(agent => ({ ...agent, name: connection.label }))
          : entry?.agents ?? current?.agents ?? EMPTY_AGENTS,
        sessions: entry?.sessions ?? current?.sessions ?? EMPTY_SESSIONS,
        source: 'cache',
        syncedAt: entry?.savedAt ?? current?.syncedAt ?? 0,
        ...(connection.id === storeSnapshot.activeConnectionId
          ? { watermarks: activeWatermarks }
          : {}),
      });
    }
    this.publishStoreSnapshot(storeSnapshot);
  }

  private refreshActiveRoster(
    entry: ActiveAdapterEntry,
    reason: 'automatic' | 'manual' | 'ready' = 'automatic',
    allowTrailingRead = true,
  ): Promise<void> {
    if (entry.rosterRefreshInFlight && reason !== 'ready') return entry.rosterRefreshInFlight;
    // Recovery has priority over optional catalog work. A stale catalog read
    // from the previous socket must never block a new ready snapshot.
    const pendingRecovery = entry.probeInFlight;
    const operation = Promise.resolve().then(async () => {
      if (pendingRecovery) await pendingRecovery;
      if (!this.started || this.active !== entry) return;
      const readyRevision = entry.readyRevision;
      const result = await this.performActiveRosterRefresh(entry, reason !== 'automatic');
      if (result !== 'superseded' || !allowTrailingRead || !this.started || !this.appActive
        || this.active !== entry || entry.adapter.state !== 'ready'
        || entry.readyRevision !== readyRevision || entry.rosterRefreshInFlight !== tracked) return;
      // Management can invalidate the catalog while callers still share this
      // outer flight. Release it before one fresh read, and let those callers
      // await the new snapshot without retrying errors or looping on writes.
      entry.rosterRefreshInFlight = null;
      await this.refreshActiveRoster(entry, reason, false);
    });
    let tracked: Promise<void>;
    tracked = operation.finally(() => {
      if (entry.rosterRefreshInFlight === tracked) entry.rosterRefreshInFlight = null;
    });
    entry.rosterRefreshInFlight = tracked;
    return tracked;
  }

  private async performActiveRosterRefresh(entry: ActiveAdapterEntry, refreshIdentities: boolean): Promise<'superseded' | void> {
    if (this.active !== entry || entry.adapter.state !== 'ready') return;
    const readyRevision = entry.readyRevision;
    const rosterReadRevision = ++entry.rosterReadRevision;
    const isCurrentRead = () => this.active === entry && entry.adapter.state === 'ready'
      && entry.readyRevision === readyRevision && entry.rosterReadRevision === rosterReadRevision;
    let enriched: AgentDescriptor[] | undefined;
    let complete = false;
    try {
      const sessionSnapshotRevision = entry.sessionSnapshotRevision;
      const [listedAgents, sessions] = await Promise.all([
        readRosterAgents(entry.adapter, refreshIdentities).then(({ agents, identities }) => {
          if (!isCurrentRead()) return agents;
          const connection = this.connectionDescriptor(entry.connectionId);
          if (!connection) return agents;
          const current = this.rosterInputs.get(entry.connectionId);
          // Agent discovery stands on its own. Keep the last complete catalog
          // and its freshness until sessions succeed; never persist a partial
          // catalog or turn a first-load failure into a missing Agent.
          this.rosterInputs.set(entry.connectionId, {
            connection,
            agents: cloneAgents(connectionAgentDefaultName(connection.backendKind)
              ? agents.map(agent => ({ ...agent, name: connection.label }))
              : agents),
            sessions: current?.sessions ?? EMPTY_SESSIONS,
            source: current?.source ?? 'cache',
            syncedAt: current?.syncedAt ?? 0,
            watermarks: current?.watermarks,
          });
          this.publish();
          void identities?.then(rows => {
            if (!rows.length || !isCurrentRead()) return;
            enriched = this.acceptIdentityUpdate(entry.connectionId, rows, complete);
          });
          return agents;
        }),
        entry.adapter.listSessions(),
      ]);
      // A never-tracked connection takes this first snapshot as its read baseline.
      const watermarks = this.watermarks.seedIfUnset
        ? await this.watermarks.seedIfUnset(entry.connectionId, sessions)
        : await this.watermarks.get(entry.connectionId);
      if (!isCurrentRead()) return;
      const connection = this.connectionDescriptor(entry.connectionId);
      if (!connection) return;
      const resolved = enriched ?? listedAgents;
      const agents = connectionAgentDefaultName(connection.backendKind)
        ? resolved.map(agent => ({ ...agent, name: connection.label }))
        : resolved;
      const syncedAt = this.now();
      const acceptedSessions = entry.sessionSnapshotRevision === sessionSnapshotRevision
        ? cloneSessions(sessions)
        : cloneSessions(this.rosterInputs.get(entry.connectionId)?.sessions ?? sessions);
      const acceptedSessionRevision = entry.sessionSnapshotRevision;
      this.rosterInputs.set(entry.connectionId, {
        connection,
        agents: cloneAgents(agents),
        sessions: acceptedSessions,
        source: 'live',
        syncedAt,
        watermarks,
      });
      complete = true;
      this.error = null;
      this.publish();
      const cacheSnapshot = await this.cache.set(
        entry.connectionId,
        agents,
        acceptedSessions,
        entry.adapter.state,
      );
      if (!isCurrentRead()) return;
      if (entry.sessionSnapshotRevision !== acceptedSessionRevision || (enriched && enriched !== resolved)) return;
      // A local rename can finish while the cache write is pending.
      const currentConnection = this.connectionDescriptor(entry.connectionId) ?? connection;
      this.rosterInputs.set(entry.connectionId, {
        connection: currentConnection,
        agents: connectionAgentDefaultName(currentConnection.backendKind)
          ? cacheSnapshot.agents.map(agent => ({ ...agent, name: currentConnection.label }))
          : cacheSnapshot.agents,
        // Persisted descriptors deliberately discard holder-specific queue grants.
        // Only the very same live read may restore one after cache normalization.
        sessions: acceptedSessions.some(row => row.canQueue === true)
          ? cacheSnapshot.sessions.map((row, index) => {
            const fresh = acceptedSessions[index];
            return fresh?.canQueue === true && fresh.key === row.key
              && fresh.agentId === row.agentId && fresh.connectionId === row.connectionId
              ? { ...row, canQueue: true } : row;
          }) : cacheSnapshot.sessions,
        source: 'live',
        syncedAt: cacheSnapshot.savedAt,
        watermarks,
      });
      this.publish();
    } catch (error) {
      if (!isCurrentRead()) return;
      if (error instanceof SessionCatalogSupersededError) return 'superseded';
      // A timed-out list is often the first sign of a half-open socket. Use
      // the coalesced health path before surfacing a list error or waiting for
      // the much longer heartbeat watchdog. Recovery never waits for roster work.
      void this.probeEntry(entry, 5_000, 'probe_failed', readyRevision).then((healthy) => {
        if (!healthy || !isCurrentRead()) return;
        this.error = failure('roster', error, entry.connectionId);
        this.publish();
      });
    }
  }

  private acceptSessionPatch(
    entry: ActiveAdapterEntry,
    patch: Partial<SessionDescriptor> & Pick<SessionDescriptor, 'key'>,
  ): void {
    const merged = mergeSessionPatch(
      this.rosterInputs.get(entry.connectionId)?.sessions ?? [],
      patch,
      entry.connectionId,
    );
    if (merged) this.acceptSessionSnapshot(entry, merged);
  }

  private acceptSessionSnapshot(
    entry: ActiveAdapterEntry,
    sessions: ReadonlyArray<SessionDescriptor>,
  ): void {
    const existing = this.rosterInputs.get(entry.connectionId);
    const connection = this.connectionDescriptor(entry.connectionId);
    if (!connection || this.active !== entry) return;
    entry.sessionSnapshotRevision += 1;
    const next: RosterSnapshotInput = {
      connection,
      agents: existing?.agents ?? EMPTY_AGENTS,
      sessions: cloneSessions(sessions),
      source: 'live',
      syncedAt: this.now(),
      watermarks: existing?.watermarks ?? {},
    };
    this.rosterInputs.set(entry.connectionId, next);
    this.publish();
    void this.cache.set(
      entry.connectionId,
      next.agents,
      next.sessions,
      entry.adapter.state,
    ).catch((error: unknown) => {
      if (this.active !== entry) return;
      this.error = failure('roster', error, entry.connectionId);
      this.publish();
    });
  }

  private applyWatermarks(connectionId: string, watermarks: SessionWatermarks): void {
    const existing = this.rosterInputs.get(connectionId);
    if (!existing) return;
    this.rosterInputs.set(connectionId, { ...existing, watermarks });
    this.publish();
  }

  /**
   * Takes the active adapter out of use. With `keepWatching`, a healthy adapter
   * of a connection that may stay live becomes its watcher: the socket, its
   * handshake and the rows stay, and only the right to act through it ends.
   * Everything else is disposed, as before watchers existed.
   */
  private disconnectActiveImmediately(keepWatching = false, publish = true): void {
    // Opening a connection checks its socket. A swap does not, so a check that is due still comes.
    if (this.swapOnly === null) this.networkRecovery.cancelPending();
    this.recovery.finish();
    const entry = this.active;
    if (!entry) return;
    this.active = null;
    entry.diagnostic.cancel();
    const liveRoster = this.rosterInputs.get(entry.connectionId);
    const keep = keepWatching && this.canStayWatched(entry);
    if (!keep) this.dropRunActivities(entry.connectionId);
    this.clearActiveMaintenance(entry);
    let cleanupFailed = false;
    for (const unsubscribe of entry.unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        cleanupFailed = true;
      }
    }
    if (keep && !cleanupFailed && liveRoster) {
      this.rosterInputs.set(entry.connectionId, { ...liveRoster, source: 'watch' });
      // The connection just left is the likeliest to be opened again.
      this.watchRecency.set(entry.connectionId, this.now());
      this.watchers.adopt(entry.connectionId, entry.adapter);
      if (publish) this.publish({ switching: false });
      return;
    }
    this.dropRunActivities(entry.connectionId);
    const roster = this.rosterInputs.get(entry.connectionId);
    if (roster?.source === 'live') {
      this.rosterInputs.set(entry.connectionId, demoteRoster(roster));
    }
    try {
      disposeAdapter(entry.adapter);
    } catch {
      cleanupFailed = true;
      try {
        entry.adapter.disconnect();
      } catch {
        // The coordinator still publishes the detached state and continues the switch.
      }
    }
    if (cleanupFailed) {
      this.error = failure(
        'connect',
        new Error('The previous connection did not shut down cleanly.'),
        entry.connectionId,
      );
    }
    // Left while it waited for pairing or authentication: watching it would ask again.
    if (entry.needsUserAction || entry.pairingRequired) this.watchers.holdForUser(entry.connectionId);
    if (publish) this.publish({ switching: false });
  }

  private canStayWatched(entry: ActiveAdapterEntry): boolean {
    return this.appActive && entry.adapter.state === 'ready'
      && !entry.needsUserAction && !entry.pairingRequired
      && entry.factoryRevision === this.adapterFactoryRevision
      && this.rosterInputs.get(entry.connectionId)?.source === 'live' && this.watchEligible(entry.connectionId);
  }

  private probeEntry(
    entry: ActiveAdapterEntry,
    timeoutMs?: number,
    reconnectReason: Extract<ReconnectReason, 'probe_failed' | 'foreground'> = 'probe_failed',
    onlyIfReadyRevision?: number,
  ): Promise<boolean> {
    if (entry.needsUserAction) return Promise.resolve(false);
    if (entry.probeInFlight) return entry.probeInFlight;
    if (reconnectReason === 'foreground' && entry.adapter.state === 'ready'
      && entry.lastProbeRevision === entry.stateRevision
      && this.now() - entry.lastProbeSucceededAt < 1_500) return Promise.resolve(true);
    const probeGeneration = entry.probeGeneration;
    const operation = Promise.resolve().then(async () => {
      if (!this.started || this.active !== entry || entry.probeGeneration !== probeGeneration) return false;
      if (onlyIfReadyRevision !== undefined && (entry.adapter.state !== 'ready'
        || entry.readyRevision !== onlyIfReadyRevision)) return false;
      const diagnostic = reconnectReason === 'foreground'
        ? startConnectionDiagnostic({ backend: entry.adapter.connection.backendKind,
          transport: entry.adapter.connection.transportKind, environment: entry.adapter.connection.environment ?? 'unknown',
          operation: 'foreground_recovery' }) : null;
      entry.probeReconnectReason = reconnectReason;
      try {
        const healthy = await this.performActiveProbe(entry, timeoutMs, reconnectReason, probeGeneration);
        if (this.active !== entry || !this.started || entry.probeGeneration !== probeGeneration) diagnostic?.cancel();
        else diagnostic?.finish({ outcome: healthy ? 'success' : 'error',
          phase: entry.adapter.state === 'ready' ? 'ready' : entry.adapter.state === 'handshaking' ? 'handshake' : 'socket',
          ...(healthy ? {} : { code: 'unknown' }) });
        if (healthy && this.active === entry && entry.probeGeneration === probeGeneration && entry.adapter.state === 'ready') {
          entry.lastProbeSucceededAt = this.now();
          entry.lastProbeRevision = entry.stateRevision;
        }
        return healthy;
      } finally {
        if (entry.probeGeneration === probeGeneration) entry.probeReconnectReason = null;
      }
    });
    let tracked: Promise<boolean>;
    tracked = operation.finally(() => {
      if (entry.probeInFlight === tracked) entry.probeInFlight = null;
    });
    entry.probeInFlight = tracked;
    return tracked;
  }

  private startActiveMaintenance(entry: ActiveAdapterEntry): void {
    this.clearActiveMaintenance(entry);
    if (!this.appActive || entry.needsUserAction) return;
    if (this.rosterRefreshIntervalMs !== null) {
      entry.rosterRefreshTimer = setInterval(() => {
        if (this.active !== entry || !this.started) return;
        void this.refreshActiveRoster(entry);
      }, this.rosterRefreshIntervalMs);
      unrefTimer(entry.rosterRefreshTimer);
    }
    if (
      entry.adapter.connection.backendKind === 'hermes'
      && this.hermesProbeIntervalMs !== null
    ) {
      entry.hermesProbeTimer = setInterval(() => {
        if (this.active !== entry || !this.started) return;
        void this.probeEntry(entry);
      }, this.hermesProbeIntervalMs);
      unrefTimer(entry.hermesProbeTimer);
    }
  }

  private clearActiveMaintenance(entry: ActiveAdapterEntry): void {
    if (entry.rosterRefreshTimer !== null) {
      clearInterval(entry.rosterRefreshTimer);
      entry.rosterRefreshTimer = null;
    }
    if (entry.hermesProbeTimer !== null) {
      clearInterval(entry.hermesProbeTimer);
      entry.hermesProbeTimer = null;
    }
  }

  private connectionDescriptor(connectionId: string): ConnectionDescriptor | null {
    return this.store.getSnapshot().connections.find(
      (connection) => connection.id === connectionId,
    ) ?? null;
  }

  /**
   * Handles every non-ready -> ready transition, including adapter-owned
   * reconnects after the original connect promise has already rejected. Each
   * transition owns one forced roster refresh so approval evidence cannot be
   * mistaken for data from the previous backend session.
   */
  private handleActiveReady(entry: ActiveAdapterEntry): Promise<void> {
    if (this.active !== entry || entry.adapter.state !== 'ready') return Promise.resolve();
    entry.needsUserAction = false;
    this.recovery.finish();
    if (entry.readyRefresh) return entry.readyRefresh;

    entry.pairingRequired = false;
    entry.readyRevision += 1;
    this.captureConnectionReady(entry);
    if (!entry.hasReportedReady) {
      entry.hasReportedReady = true;
      entry.diagnostic.finish({ outcome: 'success', phase: 'ready' });
      this.telemetry.ready(
        entry.adapter.connection,
        Math.max(0, this.now() - entry.connectStartedAt),
        entry.attempt,
      );
    }
    this.error = null;
    this.publish({ switching: false });
    this.startActiveMaintenance(entry);
    const refresh = this.refreshActiveRoster(entry, 'ready');
    entry.readyRefresh = refresh;
    return refresh;
  }

  private blockAutomaticRecovery(entry: ActiveAdapterEntry, error: unknown): void {
    if (this.active !== entry || entry.needsUserAction) return;
    entry.needsUserAction = true;
    entry.probeGeneration += 1;
    entry.probeInFlight = null;
    entry.probeReconnectReason = null;
    this.error = failure('connect', error, entry.connectionId);
    this.recovery.fail();
    this.networkRecovery.cancelPending();
    this.clearActiveMaintenance(entry);
    // A state listener may run inside transport.scheduleReconnect. Retire that
    // socket after the current state emission, cancelling its own retry timer.
    void Promise.resolve().then(() => {
      if (this.active !== entry || !entry.needsUserAction) return;
      entry.adapter.disconnect();
      this.publish();
    }).catch(() => undefined);
  }

  private captureConnectionReady(entry: ActiveAdapterEntry): void {
    if (this.active !== entry) return;
    const metadata = readConnectionRuntimeMetadata(entry.adapter);
    this.connectionDetails.set(entry.connectionId, Object.freeze({
      lastReadyAt: this.now(),
      ...metadata,
      bridgeGeneration: classifyBridge(entry.adapter.connection, metadata.bridgeVersion, metadata.bridgeCapabilities),
    }));
  }

  private publishStoreSnapshot(
    storeSnapshot: ConnectionStoreSnapshot,
    patch: Partial<Pick<ConnectionRuntimeSnapshot, 'switching'>> = {},
  ): void {
    this.publish({
      connectionsRevision: storeSnapshot.revision,
      connections: storeSnapshot.connections,
      activeConnectionId: storeSnapshot.activeConnectionId,
      freeConnectionId: storeSnapshot.freeConnectionId,
      ...patch,
    });
  }

  private publish(patch: Partial<ConnectionRuntimeSnapshot> = {}): void {
    const storeSnapshot = this.store.getSnapshot();
    const activeConnectionId = patch.activeConnectionId === undefined
      ? storeSnapshot.activeConnectionId
      : patch.activeConnectionId;
    const retainedIds = new Set(storeSnapshot.connections.map((connection) => connection.id));
    const inputs = [...this.rosterInputs.values()].filter((input) => retainedIds.has(input.connection.id));
    if (!this.rosterMemo || this.rosterMemo.activeId !== activeConnectionId
      || inputs.length !== this.rosterMemo.inputs.length
      || inputs.some((input, index) => input !== this.rosterMemo!.inputs[index])) {
      this.rosterMemo = { inputs, activeId: activeConnectionId, value: aggregateRoster(inputs, activeConnectionId) };
    }
    const roster = this.rosterMemo.value;
    this.snapshot = Object.freeze({
      revision: this.snapshot.revision + 1,
      initialized: patch.initialized ?? this.snapshot.initialized,
      switching: patch.switching ?? this.snapshot.switching,
      launchPaywallShownThisProcess: patch.launchPaywallShownThisProcess
        ?? this.snapshot.launchPaywallShownThisProcess,
      connectionsRevision: patch.connectionsRevision ?? storeSnapshot.revision,
      connections: patch.connections ?? storeSnapshot.connections,
      activeConnectionId,
      freeConnectionId: patch.freeConnectionId === undefined
        ? storeSnapshot.freeConnectionId
        : patch.freeConnectionId,
      activeAdapter: this.active?.adapter ?? null,
      activeState: this.active?.adapter.state ?? 'idle',
      activePairingRequired: Boolean(this.active?.connectionId === activeConnectionId && this.active?.pairingRequired),
      runActivities: this.runActivities,
      recovering: this.recovery.phase === 'recovering',
      recoveryFailed: this.recovery.phase === 'failed',
      pausedConnectionIds: this.pausedIds,
      watchedConnections: this.watchedConnections(storeSnapshot),
      connectionDetails: freezeConnectionDetails(this.connectionDetails),
      roster,
      error: this.recovery.phase === 'recovering' ? null : this.error,
    });
    for (const listener of this.listeners) listener();
    // Every state change may move a connection in or out of the watched set.
    this.scheduleWatchReconcile(false);
  }

  private createConnectionAdapter(connectionId: string, factory: ConnectionAdapterFactory): Promise<AgentAdapter> {
    let created: AgentAdapter | null = null;
    return this.store.createAdapter(connectionId, (record, descriptor) => {
      created = factory(record, descriptor, {
        // A watcher's own reconnects are not the user's connection.
        onReconnect: (reason) => {
          if (created && this.active?.adapter === created) this.telemetry.reconnect(descriptor, reason);
        },
        previouslyReady: (this.connectionDetails.get(connectionId)?.lastReadyAt ?? 0) > 0,
      });
      return created;
    });
  }

  private dropRunActivities(connectionId: string): void {
    if (!this.runActivities.some((item) => item.connectionId === connectionId)) return;
    this.runActivities = this.runActivities.filter((item) => item.connectionId !== connectionId);
  }

  /** May this connection be live at all: the app allows it, it exists and is not paused. */
  private watchEligible(
    connectionId: string,
    storeSnapshot: ConnectionStoreSnapshot = this.store.getSnapshot(),
  ): boolean {
    return this.started && !this.retired && this.adapterFactory !== null
      && this.watchable.has(connectionId)
      && (!this.covered.has(connectionId) || this.keptOpen.has(connectionId))
      && !this.pausedIds.includes(connectionId)
      && storeSnapshot.connections.some((connection) => connection.id === connectionId);
  }

  private scheduleWatchReconcile(publish: boolean): void {
    if (publish) this.watchPublishPending = true;
    if (this.watchReconcileScheduled) return;
    this.watchReconcileScheduled = true;
    void Promise.resolve().then(() => {
      this.watchReconcileScheduled = false;
      const shouldPublish = this.watchPublishPending;
      this.watchPublishPending = false;
      this.reconcileWatchers();
      if (shouldPublish) this.publish();
    });
  }

  /**
   * Chooses which connections stay live beside the active one. Existing
   * watchers keep their place; new ones wait until the active connection has
   * finished its own handshake, and only for connections this phone has
   * already reached or just enrolled by computer sync. OpenClaw first pairing stays interactive.
   */
  private reconcileWatchers(): void {
    if (!this.started || this.retired) {
      this.watchers.retireAll();
      return;
    }
    const storeSnapshot = this.store.getSnapshot();
    const inUse = this.active?.connectionId ?? null;
    const holdNew = this.snapshot.switching || !this.snapshot.initialized;
    const eligible = storeSnapshot.connections
      .filter(({ id }) => id !== inUse && this.watchEligible(id, storeSnapshot))
      .map(({ id }) => id);
    for (const id of this.synced) {
      if (!storeSnapshot.connections.some(connection => connection.id === id)) this.synced.delete(id);
    }
    for (const id of [...this.watchRecency.keys()]) {
      if (!storeSnapshot.connections.some((connection) => connection.id === id)) this.watchRecency.delete(id);
    }
    const desired = eligible
      .map((id) => {
        const readyAt = this.connectionDetails.get(id)?.lastReadyAt ?? 0;
        return {
          id,
          watching: this.watchers.adapterOf(id) !== null,
          readyAt,
          // Most recently used first: the last time it was ready or was the connection in use.
          recency: Math.max(readyAt, this.watchRecency.get(id) ?? 0),
        };
      })
      .filter((candidate) => candidate.watching
        || (!holdNew && candidate.id !== storeSnapshot.activeConnectionId && (candidate.readyAt > 0 || this.synced.has(candidate.id))
          // One that waits for the user takes no place until the user opens it.
          && !this.watchers.needsUser(candidate.id)))
      // Keeping a socket open is not a reason to open one.
      .sort((a, b) => Number(b.watching && this.keptOpen.has(b.id)) - Number(a.watching && this.keptOpen.has(a.id))
        || Number(b.watching) - Number(a.watching) || b.recency - a.recency || a.id.localeCompare(b.id))
      .slice(0, MAX_WATCHED_CONNECTIONS)
      .map((candidate) => candidate.id);
    this.watchers.reconcile(desired, eligible);
  }

  private watchedConnections(storeSnapshot: ConnectionStoreSnapshot): ReadonlyArray<WatchedConnection> {
    const next: WatchedConnection[] = [];
    for (const { id } of storeSnapshot.connections) {
      const adapter = this.watchers.liveAdapter(id);
      if (!adapter || this.rosterInputs.get(id)?.source !== 'watch') continue;
      next.push({
        connectionId: id,
        chat: adapter.connection.id === id && !this.pausedIds.includes(id) && adapter.capabilities.chat === true,
        questions: adapter.capabilities.agentQuestions === true,
        approvals: adapter.capabilities.execApproval === true,
        nativeBranch: adapter.capabilities.sessionBranch === true,
      });
    }
    const previous = this.watchedMemo;
    if (next.length === previous.length && next.every((item, index) => {
      const old = previous[index]!;
      return old.connectionId === item.connectionId && old.chat === item.chat && old.questions === item.questions
        && old.approvals === item.approvals && old.nativeBranch === item.nativeBranch;
    })) return previous;
    this.watchedMemo = next.length ? Object.freeze(next.map((item) => Object.freeze(item))) : EMPTY_WATCHED;
    return this.watchedMemo;
  }

  private async acceptWatchSnapshot(
    connectionId: string,
    adapter: AgentAdapter,
    { agents: listedAgents, identities }: RosterAgents,
    sessions: ReadonlyArray<SessionDescriptor> | undefined,
  ): Promise<void> {
    const seed = sessions ?? this.rosterInputs.get(connectionId)?.sessions ?? EMPTY_SESSIONS;
    // A never-tracked connection takes this first snapshot as its read baseline.
    const watermarks = this.watermarks.seedIfUnset
      ? await this.watermarks.seedIfUnset(connectionId, seed)
      : await this.watermarks.get(connectionId);
    if (this.watchers.adapterOf(connectionId) !== adapter || adapter.state !== 'ready') return;
    const connection = this.connectionDescriptor(connectionId);
    if (!connection) return;
    const current = this.rosterInputs.get(connectionId);
    const agents = connectionAgentDefaultName(connection.backendKind)
      ? listedAgents.map((agent) => ({ ...agent, name: connection.label }))
      : listedAgents;
    const accepted = cloneSessions(sessions ?? current?.sessions ?? EMPTY_SESSIONS);
    if (current?.source !== 'watch') {
      const metadata = readConnectionRuntimeMetadata(adapter);
      this.connectionDetails.set(connectionId, Object.freeze({
        lastReadyAt: this.now(),
        ...metadata,
        bridgeGeneration: classifyBridge(adapter.connection, metadata.bridgeVersion, metadata.bridgeCapabilities),
      }));
    }
    const snapshotAgents = cloneAgents(agents);
    this.rosterInputs.set(connectionId, {
      connection,
      agents: snapshotAgents,
      sessions: accepted,
      source: 'watch',
      syncedAt: this.now(),
      watermarks: current?.source === 'watch' ? current.watermarks ?? watermarks : watermarks,
    });
    this.publish();
    // The saved copy is a convenience: a failed write changes nothing on screen.
    void this.cache.set(connectionId, agents, accepted, adapter.state).catch(() => undefined);
    void identities?.then(rows => {
      if (!rows.length || this.watchers.adapterOf(connectionId) !== adapter || adapter.state !== 'ready'
        || this.rosterInputs.get(connectionId)?.agents !== snapshotAgents) return;
      this.acceptIdentityUpdate(connectionId, rows, true);
    });
  }

  // A delayed label is not a new session snapshot. Keep current routing,
  // grants, unread watermarks and save time, including any intervening push.
  private acceptIdentityUpdate(connectionId: string, labels: AgentDescriptor[], persist: boolean): AgentDescriptor[] | undefined {
    const current = this.rosterInputs.get(connectionId);
    if (!current) return;
    const byId = new Map(labels.map(agent => [agent.agentId, agent]));
    const update = (agents: readonly AgentDescriptor[]) => agents.map(agent => {
      const next = byId.get(agent.agentId);
      if (next?.connectionId !== connectionId || agent.connectionId !== connectionId
        || (next.name === agent.name && next.emoji === agent.emoji && next.avatarUrl === agent.avatarUrl)) return agent;
      return { ...agent, name: next.name, emoji: next.emoji, avatarUrl: next.avatarUrl };
    });
    const agents = update(current.agents);
    if (agents.every((agent, i) => agent === current.agents[i])) return;
    this.rosterInputs.set(connectionId, { ...current, agents });
    this.publish();
    if (persist) void this.cache.updateAgents(connectionId, update).catch(() => undefined);
    return agents;
  }

  private acceptWatchSessions(connectionId: string, sessions: ReadonlyArray<SessionDescriptor>): void {
    const existing = this.rosterInputs.get(connectionId);
    const connection = this.connectionDescriptor(connectionId);
    if (!existing || existing.source !== 'watch' || !connection || !this.watchers.isLive(connectionId)) return;
    const next: RosterSnapshotInput = {
      ...existing,
      connection,
      sessions: cloneSessions(sessions),
      syncedAt: this.now(),
    };
    this.rosterInputs.set(connectionId, next);
    this.publish();
    void this.cache.set(connectionId, next.agents, next.sessions, 'ready').catch(() => undefined);
  }

  private acceptWatchUpdate(connectionId: string, update: SessionUpdate): void {
    if (update.type === 'session_info_update') {
      const merged = mergeSessionPatch(
        this.rosterInputs.get(connectionId)?.sessions ?? [],
        update.session,
        connectionId,
      );
      if (merged) this.acceptWatchSessions(connectionId, merged);
    }
    const next = updateRunActivities(this.runActivities, connectionId, update);
    if (next === this.runActivities) return;
    this.runActivities = next;
    this.publish();
  }

  private handleWatchLost(connectionId: string): void {
    this.dropRunActivities(connectionId);
    const roster = this.rosterInputs.get(connectionId);
    if (roster?.source === 'watch') this.rosterInputs.set(connectionId, demoteRoster(roster));
    this.publish();
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.operation.then(operation, operation);
    this.operation = pending.then(() => undefined, () => undefined);
    return pending;
  }
}

const EMPTY_AGENTS = Object.freeze([]) as ReadonlyArray<AgentDescriptor>;
const EMPTY_SESSIONS = Object.freeze([]) as ReadonlyArray<SessionDescriptor>;
const EMPTY_CACHED_ROSTERS = Object.freeze([]) as ReadonlyArray<RosterCacheSnapshot>;

/** Applies one partial session update; `null` when it cannot stand as a conversation. */
function mergeSessionPatch(
  sessions: ReadonlyArray<SessionDescriptor>,
  patch: Partial<SessionDescriptor> & Pick<SessionDescriptor, 'key'>,
  connectionId: string,
): SessionDescriptor[] | null {
  if (patch.connectionId && patch.connectionId !== connectionId) return null;
  const previous = sessions.find(session => session.key === patch.key);
  const merged = { ...previous, ...patch, connectionId };
  if (patch.canContinue === true) delete merged.continuationBlockedReason;
  // Queue permission is scoped to the exact native holder snapshot. Never inherit it across a recheck.
  if (patch.canQueue !== true && (patch.canContinue !== undefined || patch.continuationBlockedReason !== undefined
    || patch.continuationHolderApp !== undefined || patch.archived !== undefined || patch.source !== undefined)) {
    delete merged.canQueue;
  }
  // The holder app travels with its reason: a reason without one, or no reason, retires it.
  if (patch.canContinue === true || (patch.continuationBlockedReason !== undefined && patch.continuationHolderApp === undefined)) delete merged.continuationHolderApp;
  // Partial updates cannot invent a conversation or its permitted actions.
  if (!merged.agentId || !merged.kind || typeof merged.title !== 'string'
    || merged.updatedAt === undefined || typeof merged.hasActiveRun !== 'boolean'
    || !merged.allowedActions) return null;
  const session = merged as SessionDescriptor;
  return previous
    ? sessions.map(candidate => candidate.key === session.key ? session : candidate)
    : [...sessions, session];
}

function freezeConnectionDetails(
  details: ReadonlyMap<string, ConnectionRuntimeDetails>,
): Readonly<Record<string, ConnectionRuntimeDetails>> {
  return Object.freeze(Object.fromEntries(details));
}

function cloneAgents(agents: ReadonlyArray<AgentDescriptor>): AgentDescriptor[] {
  return agents.map((agent) => ({ ...agent }));
}

// A partial update for one chat can make its whole group live again. Strip every
// previous holder's transient permission before that can happen on a new socket.
function demoteRoster(roster: RosterSnapshotInput): RosterSnapshotInput {
  const sessions = roster.sessions.some(row => row.canQueue !== undefined)
    ? roster.sessions.map(row => {
      if (row.canQueue === undefined) return row;
      const copy = { ...row };
      delete copy.canQueue;
      return copy;
    }) : roster.sessions;
  return { ...roster, sessions, source: 'cache' };
}

function cloneSessions(sessions: ReadonlyArray<SessionDescriptor>): SessionDescriptor[] {
  return sessions.map((session) => ({
    ...session,
    allowedActions: { ...session.allowedActions },
  }));
}

function failure(
  operation: ConnectionRuntimeFailure['operation'],
  error: unknown,
  connectionId?: string,
): ConnectionRuntimeFailure {
  return Object.freeze({
    operation,
    ...(connectionId ? { connectionId } : {}),
    message: error instanceof Error ? error.message : String(error ?? 'Unknown connection error'),
  });
}

function readConnectionErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) return code.trim();
  }
  return 'unknown';
}

function reconnectReasonFromAdapterState(reason?: string): ReconnectReason {
  const normalized = reason?.trim().toLowerCase() ?? '';
  if (
    normalized.includes('heartbeat')
    && (normalized.includes('timeout') || normalized.includes('timed out'))
  ) {
    return 'tick_timeout';
  }
  return 'socket_close';
}

function readMaintenanceInterval(value: number | undefined, fallback: number): number | null {
  if (value === 0) return null;
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function unrefTimer(timer: ReturnType<typeof setInterval>): void {
  const nodeTimer = timer as unknown as { unref?: () => void };
  nodeTimer.unref?.();
}

const defaultConnectionTelemetry: ConnectionTelemetry = {
  attempt(connection, reason) {
    analyticsEvents.connectAttempt({
      backend: connection.backendKind,
      transport: connection.transportKind,
      reason,
    });
  },
  ready(connection, elapsedMs, attempt) {
    analyticsEvents.connectReady({
      backend: connection.backendKind,
      transport: connection.transportKind,
      elapsed_ms: elapsedMs,
      attempt,
    });
  },
  failed(connection, code, stage, attempt) {
    analyticsEvents.connectFailed({
      backend: connection.backendKind,
      transport: connection.transportKind,
      code,
      stage,
      attempt,
    });
  },
  reconnect(connection, reason, diagnostic) {
    analyticsEvents.reconnect({
      backend: connection.backendKind,
      transport: connection.transportKind,
      reason,
      ...(diagnostic ?? { origin: 'adapter', cause: reason === 'seq_gap' ? 'seq_gap' : 'unknown' }),
    });
  },
};

const defaultAdapterFactory: ConnectionAdapterFactory = (
  record,
  descriptor,
  context?: ConnectionAdapterFactoryContext,
) => createConnectionAdapter(record, descriptor, {
  onReconnect: context?.onReconnect,
});

let defaultCoordinator = ownConnectionRuntime(new ConnectionCoordinator({
  adapterFactory: defaultAdapterFactory,
}));

export function getConnectionRuntime(): ConnectionCoordinator {
  return defaultCoordinator;
}

export function configureConnectionRuntime(
  factory: ConnectionAdapterFactory,
): ConnectionCoordinator {
  defaultCoordinator.setAdapterFactory(factory);
  return defaultCoordinator;
}

export async function resetConnectionRuntimeForTests(
  options: ConnectionCoordinatorOptions = {},
): Promise<ConnectionCoordinator> {
  await defaultCoordinator.stop();
  defaultCoordinator = ownConnectionRuntime(new ConnectionCoordinator(options));
  return defaultCoordinator;
}

function useConnectionRuntimeSnapshot(): ConnectionRuntimeSnapshot {
  const coordinator = getConnectionRuntime();
  useEffect(() => {
    void coordinator.start();
  }, [coordinator]);
  return useSyncExternalStore(
    coordinator.subscribe,
    coordinator.getSnapshot,
    coordinator.getSnapshot,
  );
}

/** Connection registry state. Mutations remain on the exported coordinator. */
export function useConnections(): ConnectionRuntimeSnapshot {
  return useConnectionRuntimeSnapshot();
}

/** Why one saved connection cannot be used now, for any screen that says so. */
export function connectionOutage(
  snapshot: Pick<ConnectionRuntimeSnapshot, 'activeConnectionId' | 'activeState' | 'switching' | 'recovering'
    | 'recoveryFailed' | 'watchedConnections'>,
  connectionId: string,
  reachability: Reachability,
  networkOffline: boolean,
): ConnectionOutage | null {
  const active = snapshot.activeConnectionId === connectionId;
  return resolveConnectionOutage({
    ready: active ? snapshot.activeState === 'ready'
      : snapshot.watchedConnections?.some(item => item.connectionId === connectionId) === true,
    trying: active && snapshot.recoveryFailed !== true && (snapshot.switching || snapshot.recovering === true
      || snapshot.activeState === 'idle' || snapshot.activeState === 'connecting' || snapshot.activeState === 'handshaking'),
    networkOffline,
    reachability,
  });
}

export function useConnectionOutage(connectionId: string | null | undefined): ConnectionOutage | null {
  const snapshot = useConnectionRuntimeSnapshot();
  const reachability = useReachability(connectionId);
  const networkOffline = useNetworkOffline();
  return useMemo(() => connectionId ? connectionOutage(snapshot, connectionId, reachability, networkOffline) : null,
    [connectionId, networkOffline, reachability, snapshot]);
}

/** Why each saved connection is not live; `undefined` when this phone is not trying to hold it. */
export function useConnectionOutages(): ReadonlyMap<string, ConnectionOutage | null | undefined> {
  const snapshot = useConnectionRuntimeSnapshot();
  const evidence = useReachabilityRevision();
  const networkOffline = useNetworkOffline();
  return useMemo(() => new Map(snapshot.connections.map(({ id }) => {
    const outage = connectionOutage(snapshot, id, getReachability(id), networkOffline);
    return [id, outage?.kind === 'unreachable' && snapshot.activeConnectionId !== id ? undefined : outage];
  })), [evidence, networkOffline, snapshot]);
}

export type { ConnectionOutage };

/** Returns an adapter only while that connection is the one live connection. */
export function useAdapter(connectionId: string | null | undefined): AgentAdapter | null {
  const snapshot = useConnectionRuntimeSnapshot();
  return useMemo(
    () => connectionId && snapshot.activeConnectionId === connectionId
      ? snapshot.activeAdapter
      : null,
    [connectionId, snapshot.activeAdapter, snapshot.activeConnectionId, snapshot.revision],
  );
}

/** Live active-connection rows plus cache-only rows for every inactive connection. */
export function useRoster(): ReadonlyArray<RosterConnectionGroup> {
  return useConnectionRuntimeSnapshot().roster;
}

export type { ConnectionObserver, ObservedUpdate } from './observers';
export type { ConnectionReader, Waiting } from './reader';
export type {
  ConnectionAdapterFactory,
  ConnectionAdapterFactoryContext,
  ConnectionRecordPatch,
  ConnectionRecordReplacement,
  ConnectionUpsertResult,
  NewConnectionRecord,
  RosterConnectionGroup,
  ConnectionRuntimeDetails,
};

export {
  connectBackendPairingCode,
  connectBackendPairingLink,
  connectBackendPairingPayload,
} from './pairing/backend-pairing-profile';
export { resolvePairingPayloadBackend } from './pairing/gateway-scan-flow';
export { resolvePairingValidationReason } from './pairing/pairing-validation';
export type { PairingValidationReason } from './pairing/pairing-validation';
export type {
  BackendCodePairingInput,
  BackendLinkPairingInput,
  BackendPairingPayload,
  BackendPairingResult,
  BackendPayloadPairingInput,
  PairingBackendKind,
} from './pairing/backend-pairing-profile';

function disposeAdapter(adapter: AgentAdapter): void {
  const disposable = adapter as AgentAdapter & { dispose?: () => void };
  if (typeof disposable.dispose === 'function') disposable.dispose();
  else adapter.disconnect();
}

export { compareAgentSummaries } from './registry/roster-cache';

export { buildOpenClawDirectRecord, connectOpenClawDirect, DirectConnectionInputError, classifyOpenClawDirectFailure, findOpenClawDirectConnection } from './pairing/openclaw-direct';
export type { OpenClawDirectDraft } from './pairing/openclaw-direct';
