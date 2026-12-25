import {
  resolveCapabilities,
  type AgentAdapter,
  type AgentDescriptor,
  type BackendKind,
  type ConnectionDescriptor,
  type ConnectionState,
  type SessionDescriptor,
  type SessionUpdate,
} from '@clawket/agent-protocol';

import { ConnectionCoordinator, type ConnectionTelemetry } from '../index';
import {
  ConnectionStore,
  type LegacyConnectionStorage,
  type SecureConnectionStorage,
} from '../registry/connection-store';
import { RosterCache, type RosterCacheStorage } from '../registry/roster-cache';
import { UnreadWatermarks } from '../registry/unread-watermarks';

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

function connectionInput(id: string, index: number, backendKind: BackendKind) {
  return {
    id,
    createdAt: index + 1,
    backendKind,
    transportKind: 'relay' as const,
    label: id,
    environment: 'preview' as const,
    url: `wss://${id}.example/ws`,
    relay: { serverUrl: `https://${id}.example`, gatewayId: `gw_${id}`, clientToken: `gct_${id}` },
  };
}

export function agent(connectionId: string): AgentDescriptor {
  return { connectionId, agentId: 'main', name: `${connectionId} agent`, isMain: true, mainSessionKey: 'agent:main:main' };
}

export function session(connectionId: string, patch: Partial<SessionDescriptor> = {}): SessionDescriptor {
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

export type FakeAdapter = AgentAdapter & {
  readonly writes: string[];
  /** Every request this adapter would make of the computer, reads and the handshake included. */
  readonly contacts: string[];
  readonly calls: { connect: number; disconnect: number; probe: number; listSessions: number };
  sessions: SessionDescriptor[];
  healthy: boolean;
  connectError: Error | null;
  /** The handshake stays open until a state is emitted or the adapter is disconnected, like a real one. */
  connectHangs: boolean;
  listError: Error | null;
  emitState(state: ConnectionState, reason?: string): void;
  emitSessions(sessions: SessionDescriptor[]): void;
  emitUpdate(update: SessionUpdate): void;
};

/** A complete stand-in: every way of writing to the backend is recorded, also those inside a group of operations. */
function fakeAdapter(descriptor: ConnectionDescriptor, onWrite: (adapter: AgentAdapter, method: string) => void): FakeAdapter {
  const listeners = {
    state: new Set<(state: ConnectionState, reason?: string) => void>(),
    sessions: new Set<(sessions: SessionDescriptor[]) => void>(),
    update: new Set<(update: SessionUpdate) => void>(),
  };
  let state: ConnectionState = 'idle';
  const writes: string[] = [];
  const contacts: string[] = [];
  const calls = { connect: 0, disconnect: 0, probe: 0, listSessions: 0 };
  let cancelConnect: (() => void) | null = null;
  const emitState = (next: ConnectionState, reason?: string) => {
    state = next;
    for (const listener of [...listeners.state]) listener(next, reason);
  };
  const record = (method: string) => async (): Promise<undefined> => {
    writes.push(method);
    contacts.push(method);
    onWrite(adapter, method);
    return undefined;
  };
  const target = {
    questions: { respond: record('questions.respond') },
    management: { approvals: { resolveExec: record('management.approvals.resolveExec') } },
    connection: { ...descriptor },
    capabilities: { ...resolveCapabilities(descriptor.backendKind), agentQuestions: true, execApproval: true },
    writes,
    contacts,
    calls,
    sessions: [session(descriptor.id)],
    healthy: true,
    connectError: null as Error | null,
    connectHangs: false,
    listError: null as Error | null,
    get state() { return state; },
    async connect() {
      calls.connect += 1;
      contacts.push('connect');
      emitState('connecting');
      if (target.connectError) {
        emitState('offline', target.connectError.message);
        throw target.connectError;
      }
      emitState('handshaking');
      if (target.connectHangs) {
        await new Promise<void>((resolve, reject) => {
          cancelConnect = () => reject(new Error('disconnected'));
          listeners.state.add((next) => { if (next === 'ready') resolve(); });
        });
        return;
      }
      emitState('ready');
    },
    disconnect() {
      calls.disconnect += 1;
      cancelConnect?.();
      emitState('idle', 'disconnected');
    },
    async probe() {
      calls.probe += 1;
      contacts.push('probe');
      return target.healthy && state === 'ready';
    },
    async listAgents() {
      contacts.push('listAgents');
      return [agent(descriptor.id)];
    },
    async listSessions() {
      calls.listSessions += 1;
      contacts.push('listSessions');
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
  const adapter: AgentAdapter = new Proxy(target, {
    get(object, property, receiver) {
      if (property in object || typeof property === 'symbol' || property === 'then'
        || property === 'dispose' || property === 'getConnectionRuntimeMetadata'
        || property === 'bridgeUpdate') return Reflect.get(object, property, receiver);
      return record(String(property));
    },
  }) as unknown as FakeAdapter;
  return adapter as FakeAdapter;
}

export async function flush(turns = 80): Promise<void> {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
}

/** A coordinator over a real registry, with a stand-in for every adapter it creates. */
export async function createHarness(options: {
  ids?: string[];
  /** OpenClaw unless named here. */
  backends?: Record<string, BackendKind>;
  /** Connections this phone reached before: they have a saved roster. */
  reached?: string[];
  watchable?: string[] | null;
  now?: () => number;
  rosterRefreshIntervalMs?: number;
} = {}) {
  const ids = options.ids ?? ['alpha', 'beta'];
  const store = new ConnectionStore({
    secureStorage: new MemorySecureStorage(),
    legacyStorage,
    now: () => 100,
    random: () => 0.5,
  });
  await store.load();
  for (const [index, id] of ids.entries()) {
    await store.add(connectionInput(id, index, options.backends?.[id] ?? 'openclaw'));
  }
  await store.setActive(ids[0]!);
  const dashboardStorage = new MemoryDashboardStorage();
  const now = options.now ?? (() => 50);
  const cache = new RosterCache({ storage: dashboardStorage, now });
  for (const id of options.reached ?? ids) await cache.set(id, [agent(id)], [session(id)], 'ready');
  const created: FakeAdapter[] = [];
  /** Writes by an adapter that was not the one in use: there must never be any. */
  const misplacedWrites: string[] = [];
  const telemetry: jest.Mocked<ConnectionTelemetry> = {
    attempt: jest.fn(), ready: jest.fn(), failed: jest.fn(), reconnect: jest.fn(),
  };
  const prepare = new Map<string, (adapter: FakeAdapter) => void>();
  const coordinator: ConnectionCoordinator = new ConnectionCoordinator({
    store,
    cache,
    watermarks: new UnreadWatermarks({ storage: dashboardStorage, now }),
    adapterFactory: (_record, descriptor) => {
      const adapter = fakeAdapter(descriptor, (writer, method) => {
        if (coordinator.getAdapter(descriptor.id) !== writer) misplacedWrites.push(`${descriptor.id}.${method}`);
      });
      prepare.get(descriptor.id)?.(adapter);
      created.push(adapter);
      return adapter;
    },
    telemetry,
    now,
    rosterRefreshIntervalMs: options.rosterRefreshIntervalMs ?? 0,
    hermesProbeIntervalMs: 0,
  });
  const watchable = options.watchable === undefined ? ids : options.watchable;
  if (watchable) coordinator.setWatchableConnections(watchable);
  const adaptersOf = (id: string) => created.filter((adapter) => adapter.connection.id === id);
  const group = (id: string) => coordinator.getSnapshot().roster.find((row) => row.connection.id === id);
  return { adaptersOf, cache, coordinator, created, group, misplacedWrites, prepare, store, telemetry };
}

export async function started(options: Parameters<typeof createHarness>[0] = {}) {
  const harness = await createHarness(options);
  await harness.coordinator.start();
  await harness.coordinator.whenIdle();
  await flush();
  return harness;
}
