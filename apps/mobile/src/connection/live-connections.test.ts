import {
  AdapterError,
  resolveCapabilities,
  type AgentAdapter,
  type AgentDescriptor,
  type ConnectionDescriptor,
  type ConnectionState,
  type SessionDescriptor,
  type SessionUpdate,
} from '@clawket/agent-protocol';

import {
  ConnectionStore,
  type LegacyConnectionStorage,
  type SecureConnectionStorage,
} from './registry/connection-store';
import { RosterCache, type RosterCacheStorage } from './registry/roster-cache';
import { UnreadWatermarks } from './registry/unread-watermarks';
import { ConnectionCoordinator, type ConnectionRuntimeSnapshot, type ConnectionTelemetry } from './index';
import {
  MAX_WATCHED_CONNECTIONS,
  WATCH_BACKGROUND_KEEP_MS,
  WATCH_RECOVERY_GRACE_MS,
  WATCH_REFRESH_INTERVAL_MS,
  WATCH_RETRY_MIN_MS,
} from './watchers';

class MemorySecureStorage implements SecureConnectionStorage {
  private readonly values = new Map<string, string>();
  async getItemAsync(key: string): Promise<string | null> { return this.values.get(key) ?? null; }
  async setItemAsync(key: string, value: string): Promise<void> { this.values.set(key, value); }
  async deleteItemAsync(key: string): Promise<void> { this.values.delete(key); }
}

class MemoryDashboardStorage implements RosterCacheStorage {
  private readonly values = new Map<string, unknown>();
  async getDashboardCache<T>(scopeKey: string): Promise<T | null> { return (this.values.get(scopeKey) as T | undefined) ?? null; }
  async setDashboardCache<T>(scopeKey: string, entry: T): Promise<void> { this.values.set(scopeKey, entry); }
}

const legacyStorage: LegacyConnectionStorage = {
  async readLegacyGatewayConfigsState() { return { activeId: null, configs: [] }; },
};

function connectionInput(id: string, index: number) {
  return {
    id,
    createdAt: index + 1,
    backendKind: 'openclaw' as const,
    transportKind: 'relay' as const,
    label: id,
    environment: 'preview' as const,
    url: `wss://${id}.example/ws`,
    relay: { serverUrl: `https://${id}.example`, gatewayId: `gw_${id}`, clientToken: `gct_${id}` },
  };
}

function agent(connectionId: string): AgentDescriptor {
  return { connectionId, agentId: 'main', name: `${connectionId} agent`, isMain: true, mainSessionKey: 'agent:main:main' };
}

function session(connectionId: string, patch: Partial<SessionDescriptor> = {}): SessionDescriptor {
  return {
    connectionId,
    agentId: 'main',
    key: 'agent:main:main',
    kind: 'main',
    title: `${connectionId} session`,
    updatedAt: 20,
    preview: `${connectionId} preview`,
    hasActiveRun: false,
    attention: null,
    allowedActions: { rename: true, reset: true, delete: false, pin: true },
    ...patch,
  };
}

type FakeAdapter = AgentAdapter & {
  readonly writes: string[];
  readonly calls: { connect: number; disconnect: number; probe: number; listSessions: number };
  sessions: SessionDescriptor[];
  healthy: boolean;
  connectError: Error | null;
  listError: Error | null;
  emitState(state: ConnectionState, reason?: string): void;
  emitSessions(sessions: SessionDescriptor[]): void;
  emitUpdate(update: SessionUpdate): void;
};

/** A complete stand-in: every way of writing to the backend is recorded. */
function fakeAdapter(descriptor: ConnectionDescriptor): FakeAdapter {
  const listeners = {
    state: new Set<(state: ConnectionState, reason?: string) => void>(),
    sessions: new Set<(sessions: SessionDescriptor[]) => void>(),
    update: new Set<(update: SessionUpdate) => void>(),
  };
  let state: ConnectionState = 'idle';
  const writes: string[] = [];
  const calls = { connect: 0, disconnect: 0, probe: 0, listSessions: 0 };
  const emitState = (next: ConnectionState, reason?: string) => {
    state = next;
    for (const listener of [...listeners.state]) listener(next, reason);
  };
  const target = {
    connection: { ...descriptor },
    capabilities: { ...resolveCapabilities(descriptor.backendKind), agentQuestions: true, execApproval: true },
    writes,
    calls,
    sessions: [session(descriptor.id)],
    healthy: true,
    connectError: null as Error | null,
    listError: null as Error | null,
    get state() { return state; },
    async connect() {
      calls.connect += 1;
      emitState('connecting');
      if (target.connectError) {
        emitState('offline', target.connectError.message);
        throw target.connectError;
      }
      emitState('handshaking');
      emitState('ready');
    },
    disconnect() {
      calls.disconnect += 1;
      emitState('idle', 'disconnected');
    },
    async probe() {
      calls.probe += 1;
      return target.healthy && state === 'ready';
    },
    async listAgents() { return [agent(descriptor.id)]; },
    async listSessions() {
      calls.listSessions += 1;
      if (target.listError) throw target.listError;
      return target.sessions.map((row) => ({ ...row }));
    },
    on(event: 'state' | 'sessions' | 'update', listener: never) {
      (listeners[event] as Set<unknown>).add(listener);
      return () => { (listeners[event] as Set<unknown>).delete(listener); };
    },
    emitState,
    emitSessions(next: SessionDescriptor[]) {
      target.sessions = next;
      for (const listener of [...listeners.sessions]) listener(next.map((row) => ({ ...row })));
    },
    emitUpdate(update: SessionUpdate) {
      for (const listener of [...listeners.update]) listener(update);
    },
  };
  // Anything else an adapter can do changes the backend or reads a conversation.
  return new Proxy(target, {
    get(object, property, receiver) {
      if (property in object || typeof property === 'symbol' || property === 'then'
        || property === 'dispose' || property === 'getConnectionRuntimeMetadata'
        || property === 'bridgeUpdate') return Reflect.get(object, property, receiver);
      return (...args: unknown[]) => {
        writes.push(String(property));
        void args;
        return Promise.resolve(undefined);
      };
    },
  }) as unknown as FakeAdapter;
}

async function flush(turns = 80): Promise<void> {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
}

async function createHarness(options: {
  ids?: string[];
  /** Connections this phone reached before: they have a saved roster. */
  reached?: string[];
  watchable?: string[] | null;
  now?: () => number;
} = {}) {
  const ids = options.ids ?? ['alpha', 'beta'];
  const store = new ConnectionStore({
    secureStorage: new MemorySecureStorage(),
    legacyStorage,
    now: () => 100,
    random: () => 0.5,
  });
  await store.load();
  for (const [index, id] of ids.entries()) await store.add(connectionInput(id, index));
  await store.setActive(ids[0]!);
  const dashboardStorage = new MemoryDashboardStorage();
  const now = options.now ?? (() => 50);
  const cache = new RosterCache({ storage: dashboardStorage, now });
  for (const id of options.reached ?? ids) await cache.set(id, [agent(id)], [session(id)], 'ready');
  const created: FakeAdapter[] = [];
  const telemetry: jest.Mocked<ConnectionTelemetry> = {
    attempt: jest.fn(), ready: jest.fn(), failed: jest.fn(), reconnect: jest.fn(),
  };
  const prepare = new Map<string, (adapter: FakeAdapter) => void>();
  const coordinator = new ConnectionCoordinator({
    store,
    cache,
    watermarks: new UnreadWatermarks({ storage: dashboardStorage, now }),
    adapterFactory: (_record, descriptor) => {
      const adapter = fakeAdapter(descriptor);
      prepare.get(descriptor.id)?.(adapter);
      created.push(adapter);
      return adapter;
    },
    telemetry,
    now,
    rosterRefreshIntervalMs: 0,
    hermesProbeIntervalMs: 0,
  });
  const watchable = options.watchable === undefined ? ids : options.watchable;
  if (watchable) coordinator.setWatchableConnections(watchable);
  const adaptersOf = (id: string) => created.filter((adapter) => adapter.connection.id === id);
  const group = (id: string) => coordinator.getSnapshot().roster.find((row) => row.connection.id === id);
  return { adaptersOf, cache, coordinator, created, group, prepare, store, telemetry };
}

async function started(options: Parameters<typeof createHarness>[0] = {}) {
  const harness = await createHarness(options);
  await harness.coordinator.start();
  await harness.coordinator.whenIdle();
  await flush();
  return harness;
}

describe('connections that stay live beside the active one', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps today\'s single connection until the app names the connections the account may use', async () => {
    const { adaptersOf, coordinator, group } = await started({ watchable: null });

    expect(adaptersOf('alpha')).toHaveLength(1);
    expect(adaptersOf('beta')).toHaveLength(0);
    expect(group('beta')?.source).toBe('cache');
    expect(coordinator.getSnapshot().watchedConnections).toEqual([]);
    await coordinator.stop();
  });

  it('opens a read-only watcher for another usable connection once the active one is ready', async () => {
    const { adaptersOf, coordinator, group, telemetry } = await started();

    const [beta] = adaptersOf('beta');
    expect(adaptersOf('alpha')).toHaveLength(1);
    expect(beta?.state).toBe('ready');
    expect(group('alpha')?.source).toBe('live');
    expect(group('beta')?.source).toBe('watch');
    expect(coordinator.getSnapshot().watchedConnections).toEqual([
      { connectionId: 'beta', chat: true, questions: true, approvals: true, nativeBranch: false },
    ]);
    // A watcher is never the adapter a screen can act through.
    expect(coordinator.getAdapter('beta')).toBeNull();
    expect(coordinator.getSnapshot().activeAdapter).toBe(adaptersOf('alpha')[0]);
    expect(beta?.writes).toEqual([]);
    // Watching is not the user's connection: the funnel sees one attempt.
    expect(telemetry.attempt).toHaveBeenCalledTimes(1);
    expect(telemetry.ready).toHaveBeenCalledTimes(1);
    expect(coordinator.getSnapshot().error).toBeNull();
    await coordinator.stop();
    expect(beta?.state).toBe('idle');
  });

  it('never watches a connection this phone has not reached, a paused one, or one the account may not use', async () => {
    const unreached = await started({ reached: ['alpha'] });
    expect(unreached.adaptersOf('beta')).toHaveLength(0);
    await unreached.coordinator.stop();

    const locked = await started({ watchable: ['alpha'] });
    expect(locked.adaptersOf('beta')).toHaveLength(0);
    expect(locked.group('beta')?.source).toBe('cache');
    await locked.coordinator.stop();

    const paused = await started();
    const [beta] = paused.adaptersOf('beta');
    await paused.coordinator.pauseConnection('beta');
    await flush();
    expect(beta?.state).toBe('idle');
    expect(paused.group('beta')?.source).toBe('cache');
    expect(paused.adaptersOf('beta')).toHaveLength(1);
    await paused.coordinator.stop();
  });

  it('stops watching when the account loses access', async () => {
    const { adaptersOf, coordinator, group } = await started();
    const [beta] = adaptersOf('beta');

    coordinator.setWatchableConnections(['alpha']);
    await flush();

    expect(beta?.calls.disconnect).toBe(1);
    expect(group('beta')?.source).toBe('cache');
    expect(coordinator.getSnapshot().watchedConnections).toEqual([]);
    await coordinator.stop();
  });

  it('shows what a watched computer is doing and what waits there', async () => {
    const { adaptersOf, coordinator, group } = await started();
    const [beta] = adaptersOf('beta');

    beta!.emitSessions([session('beta', { attention: 'approval', hasActiveRun: true, updatedAt: 60 })]);
    beta!.emitUpdate({ type: 'run_started', sessionKey: 'agent:main:main', runId: 'run-1' } as SessionUpdate);
    await flush();

    expect(group('beta')?.attentionCount).toBe(1);
    expect(group('beta')?.agents[0]?.sessions[0]?.hasActiveRun).toBe(true);
    expect(coordinator.getSnapshot().runActivities).toEqual([
      { connectionId: 'beta', sessionKey: 'agent:main:main', runId: 'run-1', phase: 'thinking' },
    ]);
    // Hearing about a request is all a watcher does with it.
    expect(beta?.writes).toEqual([]);
    await coordinator.stop();
  });

  it('publishes a watched catalog before slow identity details and leaves newer sessions intact', async () => {
    const { coordinator, prepare, group, adaptersOf, cache } = await createHarness();
    let resolve!: (agents: AgentDescriptor[]) => void;
    const identities = new Promise<AgentDescriptor[]>(finish => { resolve = finish; });
    const discover = jest.fn(async (_refresh: boolean) => ({ agents: [agent('beta')], identities }));
    prepare.set('beta', adapter => { Object.assign(adapter, { listRosterAgents: discover }); });
    try {
      await coordinator.start();
      await flush();
      expect(discover.mock.calls).toEqual([[false]]);
      expect(group('beta')?.source).toBe('watch');
      const [beta] = adaptersOf('beta');
      beta.emitSessions([session('beta', { title: 'New title', attention: 'input' })]);
      resolve([{ ...agent('beta'), name: 'New name' }]);
      await flush();
      expect(group('beta')?.agents[0].agent.name).toBe('New name');
      expect(group('beta')?.agents[0].sessions[0]).toMatchObject({ title: 'New title', attention: 'input' });
      expect((await cache.get('beta'))?.agents[0].name).toBe('New name');
      expect(coordinator.getAdapter('beta')).toBeNull();
      expect(beta.writes).toEqual([]);
    } finally { await coordinator.stop(); }
  });

  it('refreshes identity on promotion and ignores an old watcher even on the same socket', async () => {
    const { coordinator, prepare, group, adaptersOf } = await createHarness();
    let resolve!: (agents: AgentDescriptor[]) => void;
    const identities = new Promise<AgentDescriptor[]>(finish => { resolve = finish; });
    const discover = jest.fn(async (refresh: boolean) => refresh
      ? { agents: [{ ...agent('beta'), name: 'Opened' }] }
      : { agents: [agent('beta')], identities });
    prepare.set('beta', adapter => { Object.assign(adapter, { listRosterAgents: discover }); });
    try {
      await coordinator.start();
      await flush();
      await coordinator.activate('beta');
      await flush();
      resolve([{ ...agent('beta'), name: 'Old watch' }]);
      await flush();
      expect(discover.mock.calls).toEqual([[false], [true]]);
      expect(group('beta')?.source).toBe('live');
      expect(group('beta')?.agents[0].agent.name).toBe('Opened');
      expect(adaptersOf('beta')).toHaveLength(1);
    } finally { await coordinator.stop(); }
  });

  it('applies a partial session update from a watched connection', async () => {
    const { adaptersOf, coordinator, group } = await started();
    const [beta] = adaptersOf('beta');

    beta!.emitUpdate({
      type: 'session_info_update',
      session: { key: 'agent:main:main', attention: 'input' },
    } as SessionUpdate);
    await flush();

    expect(group('beta')?.agents[0]?.sessions[0]?.attention).toBe('input');
    await coordinator.stop();
  });

  it('moves a watched connection into use without reconnecting, and keeps the previous one live', async () => {
    const { adaptersOf, coordinator, created, group, telemetry } = await started();
    const [alpha] = adaptersOf('alpha');
    const [beta] = adaptersOf('beta');
    const seen: Array<Pick<ConnectionRuntimeSnapshot, 'switching' | 'activeState' | 'activeConnectionId'>> = [];
    const unsubscribe = coordinator.subscribe(() => {
      const { switching, activeState, activeConnectionId } = coordinator.getSnapshot();
      seen.push({ switching, activeState, activeConnectionId });
    });

    await coordinator.activate('beta');
    unsubscribe();

    expect(created).toHaveLength(2);
    expect(alpha?.calls).toMatchObject({ connect: 1, disconnect: 0 });
    expect(beta?.calls).toMatchObject({ connect: 1, disconnect: 0 });
    expect(coordinator.getAdapter('beta')).toBe(beta);
    expect(coordinator.getAdapter('alpha')).toBeNull();
    expect(group('beta')?.source).toBe('live');
    expect(group('alpha')?.source).toBe('watch');
    // No screen saw a switch in progress or a connection that was not ready.
    expect(seen.filter((entry) => entry.activeConnectionId === 'beta')
      .every((entry) => !entry.switching && entry.activeState === 'ready')).toBe(true);
    expect(telemetry.attempt).toHaveBeenCalledTimes(2);
    expect(telemetry.ready).toHaveBeenCalledTimes(2);

    await coordinator.activate('alpha');
    await flush();

    expect(created).toHaveLength(2);
    expect(coordinator.getAdapter('alpha')).toBe(alpha);
    expect(group('alpha')?.source).toBe('live');
    expect(group('beta')?.source).toBe('watch');
    expect(alpha?.calls.disconnect).toBe(0);
    expect(beta?.calls.disconnect).toBe(0);
    await coordinator.stop();
  });

  it('stops listening to the demoted adapter as the active connection', async () => {
    const { adaptersOf, coordinator } = await started();
    const [alpha] = adaptersOf('alpha');
    await coordinator.activate('beta');

    // The old adapter dropping must read as a watcher going quiet, never as the
    // user's connection failing.
    alpha!.emitState('reconnecting', 'socket_close');
    await flush();

    const snapshot = coordinator.getSnapshot();
    expect(snapshot.activeState).toBe('ready');
    expect(snapshot.recovering).toBe(false);
    expect(snapshot.error).toBeNull();
    expect(snapshot.roster.find((row) => row.connection.id === 'alpha')?.source).toBe('cache');
    await coordinator.stop();
  });

  it('connects afresh when the watcher is not ready at the moment of the switch', async () => {
    const { adaptersOf, coordinator, group } = await started();
    const [beta] = adaptersOf('beta');
    beta!.emitState('reconnecting', 'socket_close');
    await flush();
    expect(group('beta')?.source).toBe('cache');

    await coordinator.activate('beta');
    await flush();

    expect(adaptersOf('beta')).toHaveLength(2);
    expect(beta?.calls.disconnect).toBe(1);
    expect(coordinator.getAdapter('beta')).toBe(adaptersOf('beta')[1]);
    expect(group('beta')?.source).toBe('live');
    await coordinator.stop();
  });

  it('keeps a watcher failure out of the user\'s connection state and backs off', async () => {
    jest.useFakeTimers();
    const harness = await createHarness({ now: () => Date.now() });
    harness.prepare.set('beta', (adapter) => { adapter.connectError = new AdapterError('network', 'unreachable'); });
    await harness.coordinator.start();
    await harness.coordinator.whenIdle();
    await flush();

    expect(harness.adaptersOf('beta')).toHaveLength(1);
    expect(harness.adaptersOf('beta')[0]?.calls.disconnect).toBe(1);
    expect(harness.coordinator.getSnapshot().error).toBeNull();
    expect(harness.coordinator.getSnapshot().activeState).toBe('ready');
    expect(harness.telemetry.failed).not.toHaveBeenCalled();
    expect(harness.group('beta')?.source).toBe('cache');

    // Ordinary state changes do not shorten the wait.
    await harness.coordinator.refreshRoster();
    await flush();
    expect(harness.adaptersOf('beta')).toHaveLength(1);

    jest.advanceTimersByTime(WATCH_RETRY_MIN_MS);
    await flush();
    expect(harness.adaptersOf('beta')).toHaveLength(2);

    jest.advanceTimersByTime(WATCH_RETRY_MIN_MS);
    await flush();
    expect(harness.adaptersOf('beta')).toHaveLength(2);
    jest.advanceTimersByTime(WATCH_RETRY_MIN_MS);
    await flush();
    expect(harness.adaptersOf('beta')).toHaveLength(3);
    await harness.coordinator.stop();
  });

  it('never retries a watcher that needs the user, and never shows its pairing request', async () => {
    jest.useFakeTimers();
    const harness = await createHarness();
    harness.prepare.set('beta', (adapter) => { adapter.connectError = new AdapterError('unauthorized', 'pairing_required'); });
    await harness.coordinator.start();
    await harness.coordinator.whenIdle();
    await flush();

    jest.advanceTimersByTime(60 * 60_000);
    await flush();

    expect(harness.adaptersOf('beta')).toHaveLength(1);
    expect(harness.coordinator.getSnapshot().activePairingRequired).toBe(false);
    expect(harness.coordinator.getSnapshot().error).toBeNull();

    // Opening that connection is the user's own attempt, with its own errors.
    harness.prepare.delete('beta');
    await harness.coordinator.activate('beta');
    await flush();
    expect(harness.adaptersOf('beta')).toHaveLength(2);
    expect(harness.coordinator.getAdapter('beta')?.state).toBe('ready');
    await harness.coordinator.stop();
  });

  it('keeps a watcher that needs the user closed through later switches and reconnects', async () => {
    const harness = await createHarness({ ids: ['alpha', 'beta', 'gamma'], watchable: ['alpha', 'beta'] });
    harness.prepare.set('beta', (adapter) => { adapter.connectError = new AdapterError('unauthorized', 'pairing_required'); });
    await harness.coordinator.start();
    await harness.coordinator.whenIdle();
    await flush();
    expect(harness.adaptersOf('beta')).toHaveLength(1);

    // Gamma has no watcher, so this is an ordinary connect with a switching state.
    await harness.coordinator.activate('gamma');
    await flush();
    await harness.coordinator.reconnectConnection('gamma');
    await flush();
    await harness.coordinator.activate('alpha');
    await flush();

    expect(harness.coordinator.getAdapter('alpha')?.state).toBe('ready');
    expect(harness.adaptersOf('beta')).toHaveLength(1);
    await harness.coordinator.stop();
  });

  it('does not watch a connection that was left while it waited for the user', async () => {
    const harness = await createHarness();
    harness.prepare.set('alpha', (adapter) => { adapter.connectError = new AdapterError('unauthorized', 'pairing_required'); });
    await harness.coordinator.start();
    await harness.coordinator.whenIdle();
    await flush();
    expect(harness.adaptersOf('alpha')).toHaveLength(1);

    await harness.coordinator.activate('beta');
    await flush();

    expect(harness.coordinator.getAdapter('beta')?.state).toBe('ready');
    expect(harness.adaptersOf('alpha')).toHaveLength(1);
    // Opening it again is the user's own attempt.
    harness.prepare.delete('alpha');
    await harness.coordinator.activate('alpha');
    await flush();
    expect(harness.adaptersOf('alpha')).toHaveLength(2);
    await harness.coordinator.stop();
  });

  it('stops showing a watched computer as online when its list fails on a socket that no longer answers', async () => {
    jest.useFakeTimers();
    const harness = await createHarness({ now: () => Date.now() });
    await harness.coordinator.start();
    await harness.coordinator.whenIdle();
    await flush();
    const [beta] = harness.adaptersOf('beta');
    expect(harness.group('beta')?.source).toBe('watch');

    // A list that fails while the socket still answers keeps the rows.
    beta!.listError = new Error('server busy');
    jest.advanceTimersByTime(WATCH_REFRESH_INTERVAL_MS);
    await flush();
    expect(beta!.calls.probe).toBe(1);
    expect(harness.group('beta')?.source).toBe('watch');

    // The same failure on a dead socket retires it; it is tried again later, not at once.
    beta!.healthy = false;
    jest.advanceTimersByTime(WATCH_REFRESH_INTERVAL_MS);
    await flush();
    expect(harness.group('beta')?.source).toBe('cache');
    expect(beta!.calls.disconnect).toBeGreaterThan(0);
    expect(harness.adaptersOf('beta')).toHaveLength(1);
    expect(harness.coordinator.getSnapshot().error).toBeNull();
    jest.advanceTimersByTime(WATCH_RETRY_MIN_MS);
    await flush();
    expect(harness.adaptersOf('beta')).toHaveLength(2);
    await harness.coordinator.stop();
  });

  it('checks the socket it takes over, and recovers in the open when it had died quietly', async () => {
    const { adaptersOf, coordinator } = await started();
    const [beta] = adaptersOf('beta');
    const probes = beta!.calls.probe;

    await coordinator.activate('beta');
    await flush();
    expect(coordinator.getAdapter('beta')).toBe(beta);
    expect(beta!.calls.probe).toBeGreaterThan(probes);

    const [alpha] = adaptersOf('alpha');
    alpha!.healthy = false;
    await coordinator.activate('alpha');
    await flush(200);
    // The dead socket was not trusted: the connection in use went through recovery.
    expect(alpha!.calls.probe).toBeGreaterThan(0);
    expect(alpha!.calls.connect + adaptersOf('alpha').length).toBeGreaterThan(2);
    await coordinator.stop();
  });

  it('opens a new handshake when the user reconnects a watched connection', async () => {
    const { adaptersOf, coordinator } = await started();
    const [beta] = adaptersOf('beta');

    await coordinator.reconnectConnection('beta');
    await flush();

    expect(adaptersOf('beta')).toHaveLength(2);
    expect(coordinator.getAdapter('beta')).toBe(adaptersOf('beta')[1]);
    expect(beta!.calls.disconnect).toBeGreaterThan(0);
    await coordinator.stop();
  });

  it('keeps the connection just left when more are usable than can be watched', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    let clock = 1_000;
    const { adaptersOf, coordinator, group } = await started({ ids, now: () => clock });
    await flush(400);
    const watched = () => coordinator.getSnapshot().watchedConnections?.map((item) => item.connectionId) ?? [];
    expect(watched()).toHaveLength(MAX_WATCHED_CONNECTIONS);
    const target = watched()[0]!;

    clock += 60_000;
    await coordinator.activate(target);
    await flush(400);

    // `a` was ready long before the others, but it is the one most likely to be opened again.
    expect(watched()).toContain('a');
    expect(watched()).toHaveLength(MAX_WATCHED_CONNECTIONS);
    expect(group('a')?.source).toBe('watch');
    expect(adaptersOf('a')).toHaveLength(1);
    await coordinator.activate('a');
    await flush(400);
    expect(adaptersOf('a')).toHaveLength(1);
    expect(coordinator.getAdapter('a')?.state).toBe('ready');
    await coordinator.stop();
  });

  it('gives a dropped watcher a short window, then stops its socket', async () => {
    jest.useFakeTimers();
    const { adaptersOf, coordinator, group } = await started();
    const [beta] = adaptersOf('beta');

    beta!.emitState('reconnecting', 'socket_close');
    await flush();
    expect(group('beta')?.source).toBe('cache');
    expect(beta?.calls.disconnect).toBe(0);

    jest.advanceTimersByTime(WATCH_RECOVERY_GRACE_MS);
    await flush();
    expect(beta?.calls.disconnect).toBe(1);
    expect(adaptersOf('beta')).toHaveLength(1);
    await coordinator.stop();
  });

  it('keeps sockets through a short trip away and checks them on return', async () => {
    let clock = 1_000;
    const { adaptersOf, coordinator, group } = await started({ now: () => clock });
    const [beta] = adaptersOf('beta');
    const reads = beta!.calls.listSessions;

    coordinator.setAppActive(false);
    clock += 5_000;
    coordinator.setAppActive(true);
    await flush();

    expect(beta?.calls.disconnect).toBe(0);
    expect(beta?.calls.probe).toBe(1);
    expect(beta!.calls.listSessions).toBe(reads + 1);
    expect(group('beta')?.source).toBe('watch');

    // A socket that no longer answers is replaced without a retry delay.
    beta!.healthy = false;
    coordinator.setAppActive(false);
    clock += 5_000;
    coordinator.setAppActive(true);
    await flush();

    expect(beta?.calls.disconnect).toBe(1);
    expect(adaptersOf('beta')).toHaveLength(2);
    expect(group('beta')?.source).toBe('watch');
    await coordinator.stop();
  });

  it('closes watchers after a long time away and reopens them on return', async () => {
    let clock = 1_000;
    const { adaptersOf, coordinator, group } = await started({ now: () => clock });
    const [beta] = adaptersOf('beta');

    coordinator.setAppActive(false);
    clock += WATCH_BACKGROUND_KEEP_MS;
    coordinator.setAppActive(true);
    await flush();

    expect(beta?.calls.disconnect).toBe(1);
    expect(adaptersOf('beta')).toHaveLength(2);
    expect(group('beta')?.source).toBe('watch');
    await coordinator.stop();
  });

  it('closes watchers in the background even when the app keeps running', async () => {
    jest.useFakeTimers();
    const { adaptersOf, coordinator, group } = await started();
    const [beta] = adaptersOf('beta');

    coordinator.setAppActive(false);
    jest.advanceTimersByTime(WATCH_BACKGROUND_KEEP_MS);
    await flush();

    expect(beta?.calls.disconnect).toBe(1);
    expect(group('beta')?.source).toBe('cache');
    expect(adaptersOf('beta')).toHaveLength(1);
    await coordinator.stop();
  });

  it('replaces a watcher when its connection record changes, and drops it when the connection is removed', async () => {
    const { adaptersOf, coordinator, group } = await started();
    const [first] = adaptersOf('beta');

    await coordinator.updateConnection('beta', { url: 'wss://beta-next.example/ws' });
    await flush();

    expect(first?.calls.disconnect).toBe(1);
    expect(adaptersOf('beta')).toHaveLength(2);
    expect(group('beta')?.source).toBe('watch');

    await coordinator.removeConnection('beta');
    await flush();

    expect(adaptersOf('beta')[1]?.calls.disconnect).toBe(1);
    expect(coordinator.getSnapshot().roster.some((row) => row.connection.id === 'beta')).toBe(false);
    expect(coordinator.getSnapshot().watchedConnections).toEqual([]);
    await coordinator.stop();
  });

  it('disposes instead of demoting when the user pauses or reconnects the active connection', async () => {
    const { adaptersOf, coordinator } = await started();
    const [alpha] = adaptersOf('alpha');

    await coordinator.reconnectConnection('alpha');
    await flush();
    expect(alpha?.calls.disconnect).toBe(1);
    expect(adaptersOf('alpha')).toHaveLength(2);

    await coordinator.pauseConnection('alpha');
    await flush();
    expect(adaptersOf('alpha')[1]?.calls.disconnect).toBe(1);
    expect(adaptersOf('alpha')).toHaveLength(2);
    await coordinator.stop();
  });

  it('watches a bounded number of connections', async () => {
    const ids = ['alpha', 'b', 'c', 'd', 'e', 'f', 'g'];
    const { coordinator, created } = await started({ ids });
    await flush(400);

    const watched = coordinator.getSnapshot().watchedConnections ?? [];
    expect(watched).toHaveLength(MAX_WATCHED_CONNECTIONS);
    expect(created).toHaveLength(MAX_WATCHED_CONNECTIONS + 1);
    await coordinator.stop();
    expect(created.every((adapter) => adapter.state === 'idle')).toBe(true);
  });

  it('never sends, answers or reads a conversation through any adapter on its own', async () => {
    const { coordinator, created } = await started();
    await coordinator.activate('beta');
    await coordinator.activate('alpha');
    coordinator.setAppActive(false);
    coordinator.setAppActive(true);
    await flush();

    expect(created.flatMap((adapter) => adapter.writes)).toEqual([]);
    await coordinator.stop();
  });
});
