import { mapGatewayHistoryMessage, stableMessageId } from '@clawket/inbox';
import type { ConnectionRecord, SessionUpdate } from '@clawket/agent-protocol';
import type { GatewayClient } from '../protocol';
import type { ConnectionState, GatewayConfig } from '../../types';
import { mergeGatewayHistory, SESSION_INVALIDATION_READ_INTERVAL_MS } from './gateway-adapter';
import { HermesAdapter } from './hermes';
import { OPENCLAW_BRIDGE_CAPABILITY, OpenClawAdapter } from './openclaw';
import { readConnectionRuntimeMetadata } from '../runtime-details';

type GatewayEventName =
  | 'connection'
  | 'health'
  | 'sessionsChanged'
  | 'seqGap'
  | 'chatRunStart'
  | 'chatDelta'
  | 'chatTool'
  | 'chatFinal'
  | 'chatAborted'
  | 'chatError'
  | 'chatCompaction'
  | 'execApprovalRequested'
  | 'execApprovalResolved'
  | 'pairApprovalRequested'
  | 'pairApprovalResolved'
  | 'pairingRequired'
  | 'pairingResolved'
  | 'error';

class LifecycleGateway {
  public state: ConnectionState = 'idle';
  public connectCalls = 0;
  public disconnectCalls = 0;
  public currentConnectMeta: { capabilities: string[] } | undefined;
  public readonly connectMetas: Array<{ capabilities: string[] } | undefined> = [];
  public connectResponseBridgeVersion: string | undefined;
  public onConnect: (() => void) | undefined;
  public requestHandler: ((method: string, params: object) => unknown | Promise<unknown>) | undefined;
  public sessions: Array<Record<string, unknown>> = [];

  private readonly listeners = new Map<string, Set<(payload: any) => void>>();

  public configure(_config: GatewayConfig | null): void {}
  public getTransferGraceMs(): number { return 0; }

  public on(event: GatewayEventName, listener: (payload: any) => void): () => void {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return () => listeners.delete(listener);
  }

  public emit(event: GatewayEventName, payload: any): void {
    if (event === 'connection') this.state = payload.state;
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }

  public connect(): void {
    this.connectCalls += 1;
    this.connectMetas.push(this.currentConnectMeta
      ? { capabilities: [...this.currentConnectMeta.capabilities] }
      : undefined);
    this.onConnect?.();
  }

  public disconnect(): void {
    this.disconnectCalls += 1;
    this.emit('connection', { state: 'closed' });
  }

  public setConnectRequestMeta(meta?: { capabilities: string[] }): void {
    this.currentConnectMeta = meta;
  }

  public getConnectResponseCapabilities(): readonly string[] | undefined {
    return undefined;
  }

  public getConnectResponseBridgeVersion(): string | undefined {
    return this.connectResponseBridgeVersion;
  }

  public async probeConnection(): Promise<boolean> {
    return this.state === 'ready';
  }

  public async request<T>(method: string, params: object = {}): Promise<T> {
    return await this.requestHandler?.(method, params) as T;
  }

  public async abortChat(): Promise<void> {}

  public async listSessions(): Promise<any[]> {
    return this.sessions;
  }

  public async listAgents(): Promise<any> {
    return { defaultId: 'main', mainKey: 'agent:main:main', agents: [] };
  }

  public async fetchIdentity(): Promise<any> {
    return {};
  }
}

function gateway(value: LifecycleGateway): GatewayClient {
  return value as unknown as GatewayClient;
}

function connection(backendKind: 'openclaw' | 'hermes', id: string = backendKind): ConnectionRecord {
  return {
    id,
    backendKind,
    transportKind: backendKind === 'openclaw' ? 'relay' : 'local',
    label: backendKind,
    createdAt: 1,
    url: backendKind === 'openclaw' ? 'wss://relay.invalid/ws' : 'ws://127.0.0.1:8787',
  };
}

function credentialConnection(
  backendKind: 'openclaw' | 'hermes',
  id: string,
): ConnectionRecord {
  return {
    ...connection(backendKind, id),
    transportKind: 'relay',
    url: `wss://${id}.invalid/ws`,
    auth: {
      token: `${id}-auth-token`,
      password: `${id}-auth-password`,
    },
    bootstrap: {
      token: `${id}-bootstrap-token`,
      strategy: 'mobile-setup',
    },
    relay: {
      serverUrl: `wss://${id}-relay.invalid`,
      gatewayId: `${id}-gateway`,
      clientToken: `${id}-client-token`,
    },
  };
}

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('GatewayAdapter lifecycle boundaries', () => {
  it.each(['openclaw', 'hermes'] as const)('declares %s wire text semantics at the adapter boundary', (backend) => {
    const fake = new LifecycleGateway();
    const options = { gateway: gateway(fake), historyCache: null };
    const adapter = backend === 'openclaw'
      ? new OpenClawAdapter(connection(backend), options)
      : new HermesAdapter(connection(backend), options);
    const updates: SessionUpdate[] = [];
    adapter.on('update', update => updates.push(update));
    for (const text of ['Same', 'Same']) fake.emit('chatDelta', { runId: 'run', sessionKey: 'main', text });
    expect(updates).toEqual(['Same', 'Same'].map(text => ({ type: 'agent_message_chunk',
      runId: 'run', sessionKey: 'main', text, textMode: backend === 'openclaw' ? 'snapshot' : 'delta' })));
    adapter.disconnect();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps OpenClaw and Hermes runtime credentials out of enumerable adapter state', () => {
    const openClawRecord = credentialConnection('openclaw', 'openclaw-private');
    const hermesRecord = credentialConnection('hermes', 'hermes-private');
    const adapters = [
      new OpenClawAdapter(openClawRecord, {
        bridgeCapabilityMode: 'legacy',
        historyCache: null,
      }),
      new HermesAdapter(hermesRecord, { historyCache: null }),
    ];

    for (const [adapter, record] of [
      [adapters[0], openClawRecord],
      [adapters[1], hermesRecord],
    ] as const) {
      const serialized = JSON.stringify(adapter);
      expect(Reflect.ownKeys(adapter)).not.toEqual(expect.arrayContaining([
        'record',
        'gateway',
        'gatewayConfig',
      ]));
      expect(serialized).not.toContain(record.auth!.token!);
      expect(serialized).not.toContain(record.auth!.password!);
      expect(serialized).not.toContain(record.bootstrap!.token);
      expect(serialized).not.toContain(record.relay!.clientToken!);
      adapter.dispose();
    }
  });

  it('starts the OpenClaw handshake without waiting for a cached capability', async () => {
    const fake = new LifecycleGateway();
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    let release!: (mode: 'v2') => void;
    const cached = new Promise<'v2'>(resolve => { release = resolve; });
    const adapter = new OpenClawAdapter(connection('openclaw', 'slow-cache'), {
      gateway: gateway(fake), historyCache: null, loadBridgeCapabilityMode: () => cached,
    });
    await adapter.connect();
    expect(adapter.negotiatedBridgeCapabilityMode).toBe('legacy');
    release('v2');
    await cached;
    expect(adapter.negotiatedBridgeCapabilityMode).toBe('legacy');
    adapter.dispose();
  });

  it('loads a persisted legacy bridge mode only once across handshakes', async () => {
    const fake = new LifecycleGateway();
    fake.onConnect = () => fake.emit('connection', { state: 'ready' });
    const loadMode = jest.fn(async () => 'legacy' as const);
    const adapter = new OpenClawAdapter(connection('openclaw', 'persisted'), {
      gateway: gateway(fake),
      historyCache: null,
      loadBridgeCapabilityMode: loadMode,
    });

    await adapter.connect();
    adapter.disconnect();
    await adapter.connect();

    expect(loadMode).toHaveBeenCalledTimes(1);
    expect(fake.connectMetas).toEqual([
      { capabilities: ['bridge.capabilities.v2'] },
      { capabilities: ['bridge.capabilities.v2'] },
    ]);
    expect(adapter.negotiatedBridgeCapabilityMode).toBe('legacy');
  });

  it('clears Hermes Bridge version before a reconnect to versionless legacy health', async () => {
    const fake = new LifecycleGateway();
    const adapter = new HermesAdapter(connection('hermes', 'hermes-version'), {
      gateway: gateway(fake),
      historyCache: null,
    });

    const firstConnect = adapter.connect();
    fake.emit('health', {
      status: 'ok',
      hermesApiReachable: true,
      bridgeVersion: '3.0.0',
      capabilities: ['bridge.capabilities.v2', 'hermes.multi-session.v2'],
    });
    await firstConnect;
    expect(readConnectionRuntimeMetadata(adapter).bridgeVersion).toBe('3.0.0');
    expect(readConnectionRuntimeMetadata(adapter).bridgeCapabilities).toEqual([
      'bridge.capabilities.v2',
      'hermes.multi-session.v2',
    ]);

    adapter.disconnect();
    expect(readConnectionRuntimeMetadata(adapter)).toEqual({
      bridgeVersion: null,
      bridgeCapabilities: [],
    });
    const legacyConnect = adapter.connect();
    fake.emit('health', {
      status: 'ok',
      hermesApiReachable: true,
      capabilities: ['bridge.capabilities.v2'],
    });
    await legacyConnect;

    expect(readConnectionRuntimeMetadata(adapter).bridgeVersion).toBeNull();
  });

  it('does not downgrade a v2 handshake after a transient network failure', async () => {
    const fake = new LifecycleGateway();
    fake.onConnect = () => {
      fake.emit('connection', { state: 'challenging' });
      queueMicrotask(() => fake.emit('error', {
        code: 'network',
        message: 'socket reset during challenge',
      }));
    };
    const persistMode = jest.fn();
    const adapter = new OpenClawAdapter(connection('openclaw', 'network'), {
      gateway: gateway(fake),
      historyCache: null,
      onBridgeCapabilityMode: persistMode,
    });

    await expect(adapter.connect()).rejects.toMatchObject({ code: 'network' });

    expect(fake.connectCalls).toBe(1);
    expect(fake.connectMetas).toEqual([{ capabilities: [OPENCLAW_BRIDGE_CAPABILITY] }]);
    expect(persistMode).not.toHaveBeenCalled();
  });

  it('closes a timed-out handshake and ignores a late ready transition', async () => {
    jest.useFakeTimers();
    const fake = new LifecycleGateway();
    const adapter = new OpenClawAdapter(connection('openclaw', 'timeout'), {
      gateway: gateway(fake),
      historyCache: null,
      bridgeCapabilityMode: 'legacy',
      connectTimeoutMs: 25,
    });
    const connecting = adapter.connect();
    const rejection = expect(connecting).rejects.toMatchObject({ code: 'timeout' });

    await jest.advanceTimersByTimeAsync(26);
    await rejection;
    fake.emit('connection', { state: 'ready' });

    expect(fake.disconnectCalls).toBe(1);
    expect(adapter.state).toBe('offline');
  });

  it.each([OpenClawAdapter, HermesAdapter])('keeps waiting at the Relay for a sleeping computer, and starts over when asked', async Adapter => {
    jest.useFakeTimers();
    const fake = new LifecycleGateway();
    Object.assign(fake, { usesRelay: true });
    const backend = Adapter === OpenClawAdapter ? 'openclaw' : 'hermes';
    const adapter = new Adapter(connection(backend), { gateway: gateway(fake), historyCache: null, connectTimeoutMs: 25 });
    const wake = () => {
      fake.emit('connection', { state: 'ready' });
      if (backend === 'hermes') fake.emit('health', { status: 'ok', hermesApiReachable: true });
    };
    const first = expect(adapter.connect()).rejects.toMatchObject({ code: 'timeout' });
    await jest.advanceTimersByTimeAsync(26);
    await first;
    expect(fake.disconnectCalls).toBe(0);
    expect(adapter.state).toBe('offline');
    wake();
    expect(adapter.state).toBe('ready');

    fake.emit('connection', { state: 'reconnecting' });
    const second = expect(adapter.connect()).rejects.toMatchObject({ code: 'timeout' });
    await jest.advanceTimersByTimeAsync(26);
    await second;
    const third = adapter.connect();
    expect(fake.disconnectCalls).toBe(1);
    wake();
    await expect(third).resolves.toBeUndefined();
    adapter.disconnect();
  });

  it.each([OpenClawAdapter, HermesAdapter])('joins a bounded known-transfer handshake instead of closing its outer connection timer', async Adapter => {
    jest.useFakeTimers(); const fake = new LifecycleGateway();
    jest.spyOn(fake, 'getTransferGraceMs').mockReturnValue(60_000);
    const backend = Adapter === OpenClawAdapter ? 'openclaw' : 'hermes';
    const adapter = new Adapter(connection(backend), { gateway: gateway(fake), historyCache: null, connectTimeoutMs: 25_000 });
    const connecting = adapter.connect();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(fake.disconnectCalls).toBe(0);
    fake.emit('connection', { state: 'ready' });
    if (backend === 'hermes') fake.emit('health', { status: 'ok', hermesApiReachable: true });
    await expect(connecting).resolves.toBeUndefined();
    expect(adapter.state).toBe('ready'); adapter.disconnect();
  });

  it('uses the prompted non-main session for legacy events without a session key', async () => {
    const fake = new LifecycleGateway();
    fake.requestHandler = (_method, params) => {
      fake.emit('chatDelta', { runId: 'run-child', text: 'child delta' });
      return { runId: 'run-child', params };
    };
    const adapter = new OpenClawAdapter(connection('openclaw', 'fallback-key'), {
      gateway: gateway(fake),
      historyCache: null,
      bridgeCapabilityMode: 'legacy',
    });
    const updates: SessionUpdate[] = [];
    adapter.on('update', (update) => updates.push(update));

    await adapter.prompt('agent:main:subagent:child', {
      text: 'continue',
      idempotencyKey: 'prompt-child',
    });

    expect(updates).toContainEqual({
      type: 'agent_message_chunk',
      sessionKey: 'agent:main:subagent:child',
      runId: 'run-child',
      text: 'child delta',
      textMode: 'snapshot',
    });
  });

  it('refreshes the canonical session snapshot after a negotiated session invalidation', async () => {
    const fake = new LifecycleGateway();
    fake.sessions = [{ key: 'agent:main:main', title: 'Main', updatedAt: 42 }];
    const adapter = new OpenClawAdapter(connection('openclaw', 'sessions-changed'), {
      gateway: gateway(fake),
      historyCache: null,
      bridgeCapabilityMode: 'legacy',
    });
    const snapshots: Array<Array<{ key: string }>> = [];
    const off = adapter.on('sessions', (sessions) => snapshots.push(sessions));

    fake.emit('sessionsChanged', {});
    await flushAsync();

    expect(snapshots).toEqual([
      [expect.objectContaining({ key: 'agent:main:main' })],
    ]);
    off();
    adapter.disconnect();
  });

  it.each(['openclaw', 'hermes'] as const)('coalesces a burst of %s session invalidations into one read and one trailing read', async (backend) => {
    jest.useFakeTimers();
    const fake = new LifecycleGateway();
    fake.sessions = [{ key: 'agent:main:main', title: 'Main', updatedAt: 1 }];
    const adapter = backend === 'openclaw'
      ? new OpenClawAdapter(connection(backend, `burst-${backend}`), {
        gateway: gateway(fake), historyCache: null, bridgeCapabilityMode: 'legacy',
      })
      : new HermesAdapter(connection(backend, `burst-${backend}`), { gateway: gateway(fake), historyCache: null });
    const reads = jest.spyOn(adapter, 'listSessions');

    // A busy OpenClaw Gateway broadcasts sessions.changed for every transcript
    // write; one read per event exceeded the Relay's 300-frame window (4008).
    for (let index = 0; index < 400; index += 1) fake.emit('sessionsChanged', {});
    await jest.advanceTimersByTimeAsync(0);
    expect(reads).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(SESSION_INVALIDATION_READ_INTERVAL_MS);
    expect(reads).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(SESSION_INVALIDATION_READ_INTERVAL_MS * 5);
    expect(reads).toHaveBeenCalledTimes(2);
    adapter.disconnect();
  });

  it('keeps an OpenClaw session stream under the Relay frame limit and ends on the newest catalog', async () => {
    jest.useFakeTimers();
    const fake = new LifecycleGateway();
    let catalog = 0;
    let reads = 0;
    // A Relay round trip: each read answers with the catalog as it was when it was asked.
    fake.listSessions = () => {
      reads += 1;
      const answer = [{ key: 'agent:main:main', title: `Main ${catalog}`, updatedAt: catalog }];
      return new Promise((resolve) => setTimeout(() => resolve(answer), 250));
    };
    const adapter = new OpenClawAdapter(connection('openclaw', 'session-stream'), {
      gateway: gateway(fake),
      historyCache: null,
      bridgeCapabilityMode: 'legacy',
    });
    const titles: string[] = [];
    adapter.on('sessions', (sessions) => titles.push(sessions[0]?.title ?? ''));

    // Sixty invalidations a second for the Relay's whole ten-second window.
    for (let tick = 0; tick < 600; tick += 1) {
      catalog += 1;
      fake.emit('sessionsChanged', {});
      await jest.advanceTimersByTimeAsync(1_000 / 60);
    }
    expect(reads).toBeLessThanOrEqual(10_000 / SESSION_INVALIDATION_READ_INTERVAL_MS + 1);

    await jest.advanceTimersByTimeAsync(SESSION_INVALIDATION_READ_INTERVAL_MS * 3);
    expect(titles.at(-1)).toBe(`Main ${catalog}`);
    adapter.disconnect();
  });

  it('drops a trailing session read when the adapter disconnects and keeps reading after a failure', async () => {
    jest.useFakeTimers();
    const fake = new LifecycleGateway();
    let fail = true;
    let reads = 0;
    fake.listSessions = async () => {
      reads += 1;
      if (fail) throw new Error('sessions.list failed');
      return [{ key: 'agent:main:main', title: 'Main' }];
    };
    const adapter = new OpenClawAdapter(connection('openclaw', 'session-trailing'), {
      gateway: gateway(fake),
      historyCache: null,
      bridgeCapabilityMode: 'legacy',
    });
    const updates: SessionUpdate[] = [];
    adapter.on('update', (update) => updates.push(update));

    fake.emit('sessionsChanged', {});
    await jest.advanceTimersByTimeAsync(0);
    expect(reads).toBe(1);
    expect(updates.filter((update) => update.type === 'error')).toHaveLength(1);

    fail = false;
    fake.emit('sessionsChanged', {});
    await jest.advanceTimersByTimeAsync(SESSION_INVALIDATION_READ_INTERVAL_MS);
    expect(reads).toBe(2);

    fake.emit('sessionsChanged', {});
    adapter.disconnect();
    await jest.advanceTimersByTimeAsync(SESSION_INVALIDATION_READ_INTERVAL_MS * 3);
    expect(reads).toBe(2);
    expect(updates.filter((update) => update.type === 'error')).toHaveLength(1);
  });

  it('emits reconciled history after a sequence gap', async () => {
    const fake = new LifecycleGateway();
    const onReconnect = jest.fn();
    fake.requestHandler = (method) => method === 'chat.history'
      ? { messages: [{ id: 'history-1', role: 'assistant', content: 'recovered' }] }
      : {};
    const adapter = new OpenClawAdapter(connection('openclaw', 'seq-gap'), {
      gateway: gateway(fake),
      historyCache: null,
      bridgeCapabilityMode: 'legacy',
      onReconnect,
    });
    const updates: SessionUpdate[] = [];
    adapter.on('update', (update) => updates.push(update));

    fake.emit('seqGap', { sessionKey: 'agent:main:main', fromSeq: 4, toSeq: 6 });
    await flushAsync();

    expect(updates).toContainEqual({
      type: 'history_reconciled',
      sessionKey: 'agent:main:main',
      history: {
        key: 'agent:main:main',
        messages: [expect.objectContaining({ id: 'history-1', text: 'recovered' })],
        hasActiveRun: false,
      },
    });
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onReconnect).toHaveBeenCalledWith('seq_gap');
  });

  it('clears optimistic active-run state when the server proves the session idle', async () => {
    const fake = new LifecycleGateway();
    fake.sessions = [{ key: 'agent:main:main', title: 'Main', hasActiveRun: false }];
    fake.requestHandler = () => ({ runId: 'server-run' });
    const adapter = new OpenClawAdapter(connection('openclaw', 'active-state'), {
      gateway: gateway(fake),
      historyCache: null,
      bridgeCapabilityMode: 'legacy',
    });
    const snapshots: boolean[] = [];
    adapter.on('sessions', (sessions) => snapshots.push(sessions[0]?.hasActiveRun ?? false));

    await adapter.listSessions();
    await adapter.prompt('agent:main:main', { text: 'hello', idempotencyKey: 'optimistic-run' });
    await adapter.listSessions();

    expect(snapshots).toEqual([false, true, false]);
    await expect(adapter.loadSession('agent:main:main')).resolves.toMatchObject({
      hasActiveRun: false,
    });
  });

  it('maps a Hermes command final that arrives before its different response run id', async () => {
    const fake = new LifecycleGateway();
    fake.requestHandler = () => {
      fake.emit('chatFinal', {
        runId: 'server-command-run',
        sessionKey: 'main',
        message: { role: 'assistant', content: 'Model switched early' },
      });
      return { runId: 'server-command-run' };
    };
    const adapter = new HermesAdapter(connection('hermes', 'command-race'), {
      gateway: gateway(fake),
      historyCache: null,
    });
    const updates: SessionUpdate[] = [];
    adapter.on('update', (update) => updates.push(update));

    await adapter.prompt('main', { text: '/model fixture', idempotencyKey: 'local-command-id' });

    expect(updates).toContainEqual(expect.objectContaining({
      type: 'system_event',
      sessionKey: 'main',
      kind: 'command_ack',
      text: 'Model switched early',
    }));
    expect(updates).toContainEqual(expect.objectContaining({
      type: 'run_finished',
      sessionKey: 'main',
      runId: 'server-command-run',
      message: undefined,
    }));
    await expect(adapter.loadSession('main')).resolves.toMatchObject({ hasActiveRun: false });
  });
});

describe('mergeGatewayHistory', () => {
  it('reconciles a cold cached final after history projection changed only its display ID', () => {
    const ts = 1789948223842;
    const user = { id: 'af23cfbc', role: 'user' as const, text: '$agents-sdk',
      timestampMs: ts - 9854, idempotencyKey: '1789948221367_64ef988i' };
    const answer = { id: '1e1dff2a', role: 'assistant' as const,
      text: 'ANDROID_OC_SKILL_0921_OK', timestampMs: ts };
    const cached = { ...answer, id: 'final_1789948221367_64ef988i',
      cacheRowId: stableMessageId('assistant', ts + 7_000, answer.text), timestampMs: ts + 7_000 };
    expect(mergeGatewayHistory([user, answer], [user, cached])).toEqual([user, answer]);
    expect(mergeGatewayHistory([user, answer], [user, answer, cached])).toEqual([user, answer]);
    const nextUser = { ...user, id: 'next-user', idempotencyKey: 'next-send', timestampMs: ts + 3_000 };
    expect(mergeGatewayHistory([user, answer, nextUser], [user, answer, nextUser, cached]))
      .toEqual([user, answer, nextUser, cached]);
    const later = { ...cached, timestampMs: ts + 90_000 };
    expect(mergeGatewayHistory([user, answer], [user, later])).toEqual([user, answer, later]);
  });

  it('repairs the observed cold-restart duplicate with a reprojected ID 4622ms after the server reply', () => {
    const ts = 1789530456944;
    const user = { id: 'server-user', role: 'user' as const, text: 'Check', timestampMs: ts - 14_157 };
    const answer = { id: 'server-answer', role: 'assistant' as const, text: 'The check is complete.', timestampMs: ts };
    const duplicate = { ...answer, id: stableMessageId('assistant', ts + 4622, answer.text), timestampMs: ts + 4622 };
    expect(mergeGatewayHistory([user, answer], [user, answer, duplicate])).toEqual([user, answer]);
    const nextUser = { ...user, id: 'next-user', text: 'Check again', timestampMs: ts + 3_000 };
    expect(mergeGatewayHistory([user, answer, nextUser], [user, answer, nextUser, duplicate]))
      .toEqual([user, answer, nextUser, duplicate]);
    // Missing anchors and long gaps are not enough evidence to merge old history.
    expect(mergeGatewayHistory([answer], [duplicate])).toEqual([answer, duplicate]);
    const later = { ...duplicate, timestampMs: ts + 90_000 };
    expect(mergeGatewayHistory([user, answer], [user, later])).toEqual([user, answer, later]);
  });

  it('repairs legacy tool-turn cache copies whose display time differs from their history identity', () => {
    const timestampMs = 1789530456944;
    const remote = [
      { id: 'prompt', role: 'user' as const, text: 'Check the schedule', timestampMs: timestampMs - 30_000 },
      { id: 'tool', role: 'tool' as const, text: '', timestampMs: timestampMs - 10_000,
        tool: { name: 'read', callId: 'read-1', status: 'success' as const } },
      { id: 'answer', role: 'assistant' as const, text: 'The schedule is ready.', timestampMs },
    ];
    expect(mergeGatewayHistory(remote, [
      { ...remote[2], id: stableMessageId('assistant', timestampMs, remote[2].text), timestampMs: timestampMs + 8_000 },
      { ...remote[2], id: 'stream_segment_run_0', timestampMs: timestampMs + 8_000 },
    ])).toEqual(remote);
  });

  it('matches legacy live segments one-to-one and retains different or later replies', () => {
    const remote = [{ id: 'answer', role: 'assistant' as const, text: 'OK', timestampMs: 100_000 }];
    const second = { ...remote[0], id: 'stream_segment_next_0', timestampMs: 102_000 };
    const later = { ...remote[0], id: 'stream_segment_later_0', timestampMs: 300_000 };
    const changed = { ...remote[0], id: 'stream_segment_changed_0', text: 'Different', timestampMs: 104_000 };
    expect(mergeGatewayHistory(remote, [
      { ...remote[0], id: 'stream_segment_first_0', timestampMs: 101_000 }, second, changed, later,
    ])).toEqual([...remote, second, changed, later]);
  });

  it('does not acknowledge another user turn with an identical streamed reply inside the time window', () => {
    const first = { id: 'user-first', role: 'user' as const, text: 'Check', timestampMs: 100_000, idempotencyKey: 'send-first' };
    const next = { ...first, id: 'user-next', timestampMs: 103_000, idempotencyKey: 'send-next' };
    const remote = [first, { id: 'answer-first', role: 'assistant' as const, text: 'OK', timestampMs: 101_000 }, next];
    const pending = { id: 'stream_segment_next_0', role: 'assistant' as const, text: 'OK', timestampMs: 104_000 };
    expect(mergeGatewayHistory(remote, [next, pending])).toEqual([...remote, pending]);
  });

  it('replaces an optimistic send and its cache copy with one confirmed server message', () => {
    const remote = [{ id: 'server-user', role: 'user' as const, text: 'Hello', timestampMs: 10_140 }];
    expect(mergeGatewayHistory(remote, [
      { id: 'usr_10000', role: 'user', text: 'Hello', timestampMs: 10_000 },
      { id: 'h_user_10140_copy', role: 'user', text: 'Hello', timestampMs: 10_140 },
    ])).toEqual(remote);
    expect(mergeGatewayHistory(remote, [
      { id: 'usr_10000', role: 'user', text: 'Hello', timestampMs: 10_000 },
      { id: 'usr_11000', role: 'user', text: 'Hello', timestampMs: 11_000 },
    ]).map((message) => message.id)).toEqual(['server-user', 'usr_11000']);
  });

  it('reconciles confirmed cache copies with server timestamps without collapsing repeated sends', () => {
    const remote = [
      { id: 'server-u', role: 'user' as const, text: 'Received', timestampMs: 10_000 },
      { id: 'server-a', role: 'assistant' as const, text: 'OK', timestampMs: 11_000 },
    ];
    const pending = { id: 'u_pending', role: 'user' as const, text: 'Received', timestampMs: 11_200 };
    expect(mergeGatewayHistory(remote, [
      { ...remote[0], id: 'h_user_local', timestampMs: 10_264 },
      { ...remote[1], id: 'h_assistant_local', timestampMs: 11_340 }, pending,
    ])).toEqual([...remote, pending]);
  });

  it('keeps a live-only tool step before the reply it preceded when history omits the step', () => {
    // Observed 2026-10-01: the provider ran `ls` itself, so chat.history held
    // only the prompt and a reply stamped at response start, before the step.
    const user = { id: 'server-user', role: 'user' as const, text: 'Count the files', timestampMs: 1790784965713,
      idempotencyKey: 'send-1' };
    const reply = { id: 'h_assistant_1790784986809_c6fa3ea7', role: 'assistant' as const, text: 'There are 31 entries.',
      timestampMs: 1790784986809 };
    const step = { id: 'toolcall_toolu_X', role: 'tool' as const, text: '', timestampMs: 1790784993000,
      tool: { name: 'exec', callId: 'toolu_X', status: 'success' as const } };
    const merged = mergeGatewayHistory([user, reply], [{ ...user, id: 'usr_1790784965000' }, step, reply]);
    expect(merged.map(message => message.id)).toEqual(['server-user', 'toolcall_toolu_X', reply.id]);
    expect(mergeGatewayHistory([user, reply], merged)).toEqual(merged);

    // Consecutive steps keep their order; a step with no confirmed successor
    // still follows the clock.
    const second = { ...step, id: 'toolcall_toolu_Y', timestampMs: 1790784994000, tool: { ...step.tool, callId: 'toolu_Y' } };
    expect(mergeGatewayHistory([user, reply], [user, step, second, reply]).map(message => message.id))
      .toEqual(['server-user', 'toolcall_toolu_X', 'toolcall_toolu_Y', reply.id]);
    expect(mergeGatewayHistory([user, reply], [user, reply, step]).map(message => message.id))
      .toEqual(['server-user', reply.id, 'toolcall_toolu_X']);
  });

  it('keeps the remote canonical message and only the optimistic cache tail', () => {
    expect(mergeGatewayHistory(
      [
        { id: 'remote-user', role: 'user', text: 'hello', timestampMs: 2_000, idempotencyKey: 'same' },
        { id: 'remote-answer', role: 'assistant', text: 'answer', timestampMs: 3_000 },
      ],
      [
        { id: 'too-old', role: 'assistant', text: 'old', timestampMs: 1_000 },
        { id: 'cached-user', role: 'user', text: 'stale hello', timestampMs: 2_100, idempotencyKey: 'same' },
        { id: 'optimistic', role: 'user', text: 'next', timestampMs: 4_000 },
      ],
    )).toEqual([
      expect.objectContaining({ id: 'remote-user' }),
      expect.objectContaining({ id: 'remote-answer' }),
      expect.objectContaining({ id: 'optimistic' }),
    ]);
  });
});

describe('mapGatewayHistoryMessage', () => {
  it('keeps tool pairing and timing metadata in the adapter contract', () => {
    expect(mapGatewayHistoryMessage('agent:main:main', {
      id: 'result-message',
      role: 'toolResult',
      toolCallId: 'call-1',
      name: 'read',
      content: 'two lines',
      args: { path: '/tmp/file' },
      toolStartedAt: 1_000,
      toolFinishedAt: 1_050,
      toolDurationMs: 50,
    }, 0)).toMatchObject({
      id: 'result-message',
      role: 'tool',
      text: 'two lines',
      tool: {
        callId: 'call-1',
        name: 'read',
        status: 'success',
        input: { path: '/tmp/file' },
        startedAtMs: 1_000,
        finishedAtMs: 1_050,
        durationMs: 50,
      },
    });
  });
});

describe('history reconciliation ordering regression', () => {
  it.each(['openclaw', 'hermes'] as const)('scopes CLI rollup suppression to OpenClaw after cache reconciliation (%s)', async backend => {
    const fake = new LifecycleGateway();
    fake.requestHandler = () => ({ messages: [
      { id: 'u', role: 'user', content: 'Check', timestamp: 100_000, __openclaw: { idempotencyKey: 'run:user' } },
      { id: 'part', role: 'assistant', content: 'Done', timestamp: 110_000,
        __openclaw: { importedFrom: 'claude-cli', cliSessionId: 'cli' } },
      { id: 'rollup', role: 'assistant', content: 'Done', timestamp: 110_300, provider: 'claude-cli',
        __openclaw: { idempotencyKey: 'cli-assistant:run' } },
    ] });
    const options = { gateway: gateway(fake), historyCache: { load: async () => [
      { id: stableMessageId('assistant', 110_300, 'Done'), role: 'assistant' as const, text: 'Done', timestampMs: 110_300 },
    ] } };
    const adapter = backend === 'hermes' ? new HermesAdapter(connection(backend), options)
      : new OpenClawAdapter(connection(backend), { ...options, bridgeCapabilityMode: 'legacy' });
    expect((await adapter.loadSession('main')).messages.map(message => message.id))
      .toEqual(backend === 'openclaw' ? ['u', 'part'] : ['u', 'part', 'rollup']);
    adapter.disconnect();
  });

  it.each(['hermes', 'openclaw'] as const)('scopes provider tool aliases to Hermes (%s)', async backend => {
    const fake = new LifecycleGateway();
    fake.requestHandler = () => ({ toolCallAliases: { native: 'live' }, messages: [{
      id: 'remote', role: 'toolResult', toolCallId: 'live', toolName: 'terminal', content: 'done', timestamp: 1_789_000_000_000,
    }] });
    const options = { gateway: gateway(fake), historyCache: { load: async () => [{
      id: 'cached', role: 'tool' as const, text: '', timestampMs: 1_789_000_000_000,
      tool: { name: 'terminal', callId: 'native', status: 'running' as const },
    }] } };
    const adapter = backend === 'hermes' ? new HermesAdapter(connection(backend), options)
      : new OpenClawAdapter(connection(backend), { ...options, bridgeCapabilityMode: 'legacy' });
    expect((await adapter.loadSession('main')).messages).toHaveLength(backend === 'hermes' ? 1 : 2);
    adapter.disconnect();
  });

  it('removes an old Hermes tool copy only with a confirmed alias and matching canonical tool', () => {
    const cached = { id: 'old-native', role: 'tool' as const, text: '', timestampMs: 100_000,
      tool: { name: 'terminal', status: 'running' as const, callId: 'native-id' } };
    const remote = [{ ...cached, id: 'new-live', text: '1147',
      tool: { ...cached.tool, status: 'success' as const, callId: 'run:tool:1' } }];
    const options = { hermesToolAliases: { 'native-id': 'run:tool:1' } };
    const merged = mergeGatewayHistory(remote, [cached], options);
    expect(merged).toEqual(remote);
    expect(mergeGatewayHistory(remote, merged, options)).toEqual(remote);
    // A real repeated invocation, missing page, wrong tool, or malformed map is retained.
    expect(mergeGatewayHistory(remote, [cached])).toHaveLength(2);
    expect(mergeGatewayHistory(remote, [cached], { hermesToolAliases: [] })).toHaveLength(2);
    expect(mergeGatewayHistory(remote, [cached], { hermesToolAliases: { 'native-id': 42 } })).toHaveLength(2);
    expect(mergeGatewayHistory([], [cached], options)).toEqual([cached]);
    expect(mergeGatewayHistory(remote, [{ ...cached, tool: { ...cached.tool, name: 'read' } }], options)).toHaveLength(2);
  });

  it('keeps untimed cached tools before new chat and converges without duplicate IDs', () => {
    const oldTool = { id: 'toolresult_old', role: 'tool' as const, text: '', tool: { name: 'bash', status: 'success' as const, callId: 'old' } };
    const remote = [
      { id: 'user-new', role: 'user' as const, text: 'hi', timestampMs: 100_000 },
      { id: 'assistant-new', role: 'assistant' as const, text: 'hello', timestampMs: 101_000 },
    ];
    const merged = mergeGatewayHistory(remote, [oldTool, ...remote, oldTool]);
    expect(merged.map((message) => message.id)).toEqual(['toolresult_old', 'user-new', 'assistant-new']);
    expect(mergeGatewayHistory(remote, merged)).toEqual(merged);
  });

  it('uses a stable call identity when cached and remote tool IDs differ', () => {
    const tool = { name: 'bash', status: 'success' as const, callId: 'call-1' };
    const remote = [{ id: 'canonical', role: 'tool' as const, text: 'ok', timestampMs: 100_000, tool }];
    expect(mergeGatewayHistory(remote, [{ id: 'toolresult_call-1', role: 'tool', text: '', tool }])).toEqual(remote);
  });

  it('reads ISO timestamps without discarding tool chronology', () => {
    expect(mapGatewayHistoryMessage('main', { role: 'toolResult', timestamp: '2026-09-06T01:00:00Z', content: 'done', name: 'bash' }, 0)?.timestampMs)
      .toBe(Date.parse('2026-09-06T01:00:00Z'));
  });
});

it('reconciles final replies timed at run start with history timed at completion', () => {
  const remote = [{ id: 'reply', role: 'assistant' as const, text: 'Test received', timestampMs: 112_000 }];
  expect(mergeGatewayHistory(remote, [{ id: 'final_run', role: 'assistant', text: 'Test received', timestampMs: 100_000 }])).toEqual(remote);
});


describe('OpenClaw history recovery protocol', () => {
  it('reads nested activity and recovers the empty thinking snapshot on reentry', async () => {
    const fake = new LifecycleGateway();
    fake.requestHandler = () => ({ messages: [], sessionInfo: { hasActiveRun: true },
      inFlightRun: { runId: 'running', text: '', startedAt: 1000, sessionAbortable: true } });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    await expect(adapter.loadSession('main')).resolves.toMatchObject({ hasActiveRun: true,
      activeRun: { runId: 'running', text: '', startedAtMs: 1000, sessionAbortable: true } });
    fake.requestHandler = () => ({ messages: [], sessionInfo: { hasActiveRun: false },
      inFlightRun: { runId: 'running', text: 'stale' } });
    const idle = await adapter.loadSession('main');
    expect(idle.hasActiveRun).toBe(false);
    expect(idle.activeRun).toBeUndefined();
  });

  it('does not resurrect a run that finishes while history is pending', async () => {
    const fake = new LifecycleGateway();
    let resolve!: (value: unknown) => void;
    fake.requestHandler = () => new Promise(r => { resolve = r; });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    const pending = adapter.loadSession('main');
    fake.emit('chatFinal', { runId: 'running', sessionKey: 'main', message: { content: 'done' } });
    resolve({ messages: [], sessionInfo: { hasActiveRun: true }, inFlightRun: { runId: 'running', text: 'old' } });
    expect((await pending).hasActiveRun).toBe(false);
  });

  it('normalizes imported resume context before matching the optimistic bubble', () => {
    const text = "OpenClaw resumed this CLI session after prompt content changed. Follow the current turn's instructions; changed=system-prompt.\n\nHello";
    const imported = mapGatewayHistoryMessage('main', { role: 'user', content: text, timestamp: 10100,
      __openclaw: { id: 'imported', importedFrom: 'claude-cli' } }, 0)!;
    expect(imported.text).toBe('Hello');
    expect(mergeGatewayHistory([imported], [{ id: 'usr_10000', role: 'user', text: 'Hello', timestampMs: 10000 }])).toEqual([imported]);
    expect(mapGatewayHistoryMessage('main', { role: 'user', content: text }, 0)?.text).toBe(text);
  });
});

it('recovers a Hermes run from history and clears it on authoritative idle evidence', async () => {
  const fake = new LifecycleGateway();
  fake.requestHandler = () => ({ messages: [], hasActiveRun: true,
    inFlightRun: { runId: 'hermes-running', text: 'partial', startedAt: 1000, sessionAbortable: true } });
  const adapter = new HermesAdapter(connection('hermes'), { gateway: gateway(fake), historyCache: null });
  await expect(adapter.loadSession('main')).resolves.toMatchObject({ hasActiveRun: true,
    activeRun: { runId: 'hermes-running', text: 'partial', startedAtMs: 1000, sessionAbortable: true } });
  fake.requestHandler = () => ({ messages: [], hasActiveRun: false });
  const idle = await adapter.loadSession('main');
  expect(idle.hasActiveRun).toBe(false);
  expect(idle.activeRun).toBeUndefined();
});


it('keeps malformed imported tool prose inspectable without declaring execution success', () => {
  const raw = 'antml:invoke name="Bash"\n<parameter name="command">echo test</parameter>\n</invoke>\n<function_results>unverified</function_results>';
  const value = { role: 'assistant', content: raw, __openclaw: { id: 'raw-tool', importedFrom: 'claude-cli' } };
  expect(mapGatewayHistoryMessage('main', value, 0)).toMatchObject({ role: 'tool', text: '',
    tool: { name: 'Bash', status: 'unknown', input: raw } });
  expect(mapGatewayHistoryMessage('main', { ...value, __openclaw: undefined }, 0)?.role).toBe('assistant');
});

describe('OpenClaw image send recovery', () => {
  it('removes the recorded CLI echo from a cached history reload only for OpenClaw', async () => {
    const rows = require('./__fixtures__/openclaw-cli-resume-user.json');
    const cached = rows.map((row: unknown, index: number) => mapGatewayHistoryMessage('main', row, index)!);
    for (const backend of ['openclaw', 'hermes'] as const) {
      const fake = new LifecycleGateway();
      fake.requestHandler = () => ({ messages: rows, hasActiveRun: false });
      const options = { gateway: gateway(fake), historyCache: { load: async () => cached } };
      const adapter = backend === 'openclaw'
        ? new OpenClawAdapter(connection(backend), options)
        : new HermesAdapter(connection(backend), options);
      const recovered = await adapter.loadSession('main');
      expect(recovered.messages.map(message => message.id)).toEqual(backend === 'openclaw'
        ? ['persisted-user'] : ['persisted-user', 'imported-user']);
    }
  });
  const sendKey = '1789390790301_afobgrvb';
  const cached = { id: 'usr_1789390790301', role: 'user' as const, text: '你看',
    timestampMs: 1789390790301, idempotencyKey: sendKey,
    attachments: [{ type: 'image' as const, mimeType: 'image/jpeg', uri: 'file:///one.jpg' },
      { type: 'image' as const, mimeType: 'image/jpeg', uri: 'file:///two.jpg' }] };
  const echo = () => mapGatewayHistoryMessage('agent:main:main', {
    role: 'user', content: '你看', timestamp: 1789390788461,
    idempotencyKey: `${sendKey}:user`, __openclaw: { id: 'persisted', senderIsOwner: true },
  }, 0)!;

  it('reconciles the persisted user-key suffix and retains both local images after reconnect', () => {
    const merged = mergeGatewayHistory([echo()], [cached]);
    expect(merged).toEqual([{ ...echo(), idempotencyKey: sendKey, attachments: cached.attachments }]);
    expect(mergeGatewayHistory([echo()], merged)).toEqual(merged);
  });

  it('keeps a separate intentional send with identical text and different images', () => {
    const second = { ...cached, id: 'usr_1789390791301', idempotencyKey: '1789390791301_otherkey',
      attachments: [{ type: 'image' as const, mimeType: 'image/jpeg', uri: 'file:///other.jpg' }] };
    expect(mergeGatewayHistory([echo()], [cached, second])).toEqual([
      { ...echo(), idempotencyKey: sendKey, attachments: cached.attachments }, second,
    ]);
  });

  it('repairs already persisted duplicate cache through the real OpenClaw adapter', async () => {
    const fake = new LifecycleGateway();
    fake.requestHandler = () => ({ messages: [{ role: 'user', content: '你看',
      timestamp: 1789390788461, idempotencyKey: `${sendKey}:user`,
      __openclaw: { id: 'persisted', senderIsOwner: true } }], sessionInfo: { hasActiveRun: false } });
    const legacyCopy = { ...cached, id: 'h_user_old', idempotencyKey: `${sendKey}:user`, attachments: undefined };
    const adapter = new OpenClawAdapter(connection('openclaw'), {
      gateway: gateway(fake), historyCache: { load: async () => [cached, legacyCopy] },
    });
    const recovered = await adapter.loadSession('agent:main:main');
    expect(recovered.messages).toEqual([{ ...echo(), attachments: cached.attachments }]);
    const untouched = mergeGatewayHistory([echo()], [legacyCopy]);
    expect(untouched).toHaveLength(2); // No OpenClaw cache-key migration on another backend.
  });

  it('does not collapse separate same-caption, same-image-count sends with different keys', () => {
    const second = { ...cached, id: 'usr_1789390791301', idempotencyKey: '1789390791301_otherkey' };
    expect(mergeGatewayHistory([echo()], [cached, second])).toHaveLength(2);
  });

  it('does not rewrite Hermes or arbitrary external idempotency keys', () => {
    for (const value of [
      { role: 'user', content: 'Hi', idempotencyKey: `${sendKey}:user` },
      { role: 'user', content: 'Hi', idempotencyKey: 'external:user', __openclaw: {} },
      { role: 'assistant', content: 'Hi', idempotencyKey: `${sendKey}:user`, __openclaw: {} },
    ]) expect(mapGatewayHistoryMessage('main', value, 0)?.idempotencyKey).toBe(value.idempotencyKey);
  });
});

it('pages OpenClaw physical history with native offsets while retaining Hermes opaque cursors', async () => {
  for (const backend of ['openclaw', 'hermes'] as const) {
    const fake = new LifecycleGateway();
    const calls: object[] = [];
    fake.requestHandler = (_method, params) => {
      calls.push(params);
      return calls.length === 1 ? { sessionId: 'physical-1', messages: [],
        ...(backend === 'openclaw' ? { hasMore: true, nextOffset: 100 } : { nextCursor: 'hermes-page-2' }) }
        : { sessionId: 'physical-1', messages: [], hasMore: false };
    };
    const adapter = backend === 'openclaw'
      ? new OpenClawAdapter(connection(backend), { gateway: gateway(fake), historyCache: null })
      : new HermesAdapter(connection(backend), { gateway: gateway(fake), historyCache: null });
    const first = await adapter.loadSession('main', { limit: 100 });
    expect(first.nextCursor).toBeDefined();
    const second = await adapter.loadSession('main', { limit: 100, cursor: first.nextCursor });
    expect(calls[1]).toEqual(backend === 'openclaw'
      ? { sessionKey: 'main', limit: 100, sessionId: 'physical-1', offset: 100 }
      : { sessionKey: 'main', limit: 100, cursor: 'hermes-page-2' });
    expect(second.nextCursor).toBeUndefined();
    if (backend === 'openclaw') {
      await expect(adapter.loadSession('other', { cursor: first.nextCursor })).rejects.toThrow('Invalid history cursor');
      fake.requestHandler = () => ({ hasMore: true, nextOffset: 0, messages: [] });
      await expect(adapter.loadSession('main')).rejects.toThrow('Invalid history pagination');
    }
    adapter.dispose();
  }
});


it('marks explicit OpenClaw pages as complete pagination evidence and keeps older Gateways on the legacy path', async () => {
  const fake = new LifecycleGateway();
  let payload: Record<string, unknown> = { sessionId: 'physical-1', messages: [], hasMore: false, totalMessages: 2 };
  fake.requestHandler = () => payload;
  const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
  const complete = await adapter.loadSession('main', { limit: 50 });
  expect(complete.pagination).toBe('cursor');
  expect(complete.nextCursor).toBeUndefined();
  payload = { sessionId: 'physical-1', messages: [] };
  const legacy = await adapter.loadSession('main', { limit: 50 });
  expect(legacy.pagination).toBeUndefined();
  adapter.dispose();
});

it('treats a cursorless page from a multi-session Hermes Bridge as the oldest page', async () => {
  const fake = new LifecycleGateway();
  fake.requestHandler = () => ({ sessionId: 'physical-1', messages: [] });
  const adapter = new HermesAdapter(connection('hermes'), { gateway: gateway(fake), historyCache: null });
  expect((await adapter.loadSession('main', { limit: 50 })).pagination).toBeUndefined();
  fake.emit('health', { status: 'ok', hermesApiReachable: true, capabilities: ['hermes.multi-session.v2'] });
  expect((await adapter.loadSession('main', { limit: 50 })).pagination).toBe('cursor');
  adapter.dispose();
});

describe('session-file capability negotiation', () => {
  it.each(['openclaw', 'hermes'] as const)('preserves %s capability identity across equivalent health evidence', async (backend) => {
    const fake = new LifecycleGateway();
    Object.assign(fake, { supportsMethod: () => true });
    const adapter = backend === 'openclaw'
      ? new OpenClawAdapter(connection(backend), { gateway: gateway(fake), historyCache: null })
      : new HermesAdapter(connection(backend), { gateway: gateway(fake), historyCache: null });
    const evidence = () => backend === 'openclaw'
      ? fake.emit('connection', { state: 'ready' })
      : fake.emit('health', { status: 'ok', hermesApiReachable: true, capabilities: ['bridge.session-files.v1'] });
    evidence();
    const capabilities = adapter.capabilities;
    evidence();
    expect(adapter.capabilities).toBe(capabilities);
    expect(adapter.capabilities.sessionFiles).toBe(true);
    adapter.disconnect();
    expect(adapter.capabilities.sessionFiles).toBe(false);
  });

  it('hides OpenClaw retrieval until both methods are advertised and clears it on disconnect', () => {
    const fake = new LifecycleGateway(); let available = false;
    Object.assign(fake, { supportsMethod: () => available });
    const adapter = new OpenClawAdapter(connection('openclaw'), { gateway: gateway(fake), historyCache: null });
    expect(adapter.sessionFiles).toBeUndefined(); fake.emit('connection', { state: 'ready' });
    expect(adapter.sessionFiles).toBeUndefined(); available = true; fake.emit('connection', { state: 'ready' });
    expect(adapter.sessionFiles).toBeDefined(); adapter.disconnect(); expect(adapter.sessionFiles).toBeUndefined();
  });
  it('requires Hermes advertised support and downgrades on legacy reconnect', async () => {
    const fake = new LifecycleGateway();
    const adapter = new HermesAdapter(connection('hermes'), { gateway: gateway(fake), historyCache: null });
    expect(adapter.sessionFiles).toBeUndefined(); const started = adapter.connect();
    fake.emit('health', { status: 'ok', hermesApiReachable: true, capabilities: ['bridge.session-files.v1'] });
    await started; expect(adapter.sessionFiles).toBeDefined(); adapter.disconnect(); expect(adapter.sessionFiles).toBeUndefined();
    const reconnected = adapter.connect(); fake.emit('health', { status: 'ok', hermesApiReachable: true, capabilities: [] });
    await reconnected; expect(adapter.sessionFiles).toBeUndefined(); adapter.disconnect();
  });
});


describe('complete and ordered roster snapshots', () => {
  it('filters the caller result without removing sibling Agents from emitted snapshots', async () => {
    const fake = new LifecycleGateway();
    fake.sessions = [
      { key: 'agent:main:main', lastActivityAt: 100 },
      { key: 'agent:other:main', lastActivityAt: 50 },
    ];
    const adapter = new OpenClawAdapter(connection('openclaw'), {
      gateway: gateway(fake), historyCache: null, bridgeCapabilityMode: 'legacy',
    });
    const snapshots: string[][] = [];
    adapter.on('sessions', (sessions) => snapshots.push(sessions.map((session) => session.agentId)));
    expect((await adapter.listSessions('other')).map((session) => session.agentId)).toEqual(['other']);
    expect(snapshots).toEqual([['main', 'other']]);
    fake.sessions = [{ key: 'agent:other:main', updatedAt: 999 }];
    expect((await adapter.listSessions())[0].lastActivityAt).toBeNull();
    adapter.disconnect();
  });

  it.each(['openclaw', 'hermes'] as const)('ignores late older %s reads for subscribers and callers', async (backend) => {
    const fake = new LifecycleGateway();
    const pending: Array<(value: any) => void> = [];
    fake.listSessions = () => new Promise((resolve) => pending.push(resolve));
    fake.requestHandler = () => new Promise((resolve) => pending.push(resolve));
    const adapter = backend === 'openclaw'
      ? new OpenClawAdapter(connection(backend), { gateway: gateway(fake), historyCache: null, bridgeCapabilityMode: 'legacy' })
      : new HermesAdapter(connection(backend), { gateway: gateway(fake), historyCache: null });
    if (backend === 'hermes') fake.emit('health', {
      status: 'ok', hermesApiReachable: true,
      capabilities: ['bridge.capabilities.v2', 'hermes.multi-session.v2'],
    });
    const snapshots: Array<number | null | undefined> = [];
    adapter.on('sessions', (sessions) => snapshots.push(sessions[0].lastActivityAt));
    const older = adapter.listSessions();
    const newer = adapter.listSessions();
    const response = (time: number) => {
      const sessions = [{ key: backend === 'hermes' ? 'main' : 'agent:main:main', updatedAt: time, lastActivityAt: time }];
      return backend === 'hermes' ? { sessions } : sessions;
    };
    pending[1](response(200));
    await newer;
    pending[0](response(100));
    expect((await older)[0].lastActivityAt).toBe(200);
    expect(snapshots).toEqual([200]);
    const retired = adapter.listSessions();
    adapter.disconnect();
    pending[2](response(300));
    await expect(retired).rejects.toThrow('previous connection');
    expect(snapshots).toEqual([200]);
  });
});

it.each([['openclaw', true], ['openclaw', false], ['hermes', true]] as const)('handles delivery directives only on artifact-capable OpenClaw (%s, %s)', (backend, supported) => {
  const fake = new LifecycleGateway();
  (fake as any).supportsMethod = (method: string) => supported && method.startsWith('clawket.artifacts.');
  const options = { gateway: gateway(fake), historyCache: null, bridgeCapabilityMode: 'legacy' as const };
  const adapter = backend === 'openclaw' ? new OpenClawAdapter(connection('openclaw', 'media'), options) : new HermesAdapter(connection('hermes', 'media'), options);
  const updates: SessionUpdate[] = []; adapter.on('update', update => updates.push(update));
  fake.emit('connection', { state: 'ready' });
  fake.emit('chatDelta', { sessionKey: 'agent:main:test', runId: 'r', text: 'MEDIA: /tmp/image.png' });
  fake.emit('chatFinal', { sessionKey: 'agent:main:test', runId: 'r', message: { content: 'MEDIA: /tmp/image.png' } });
  const expected = backend === 'openclaw' && supported ? '' : 'MEDIA: /tmp/image.png';
  expect(updates.find(update => update.type === 'agent_message_chunk')).toMatchObject({ text: expected });
  expect(updates.find(update => update.type === 'run_finished')).toMatchObject({ message: { content: expected } });
  adapter.disconnect();
});

it.each([false, true])('rebuild retries preserve native artifacts and fence a replaced connection (replace=%s)', async replace => {
  jest.useFakeTimers();
  const fake = new LifecycleGateway();
  const adapter = new OpenClawAdapter(connection('openclaw', 'retry-media'), { gateway: gateway(fake), historyCache: null, bridgeCapabilityMode: 'legacy' });
  let reads = 0;
  fake.requestHandler = method => {
    if (method !== 'chat.history') return {};
    if (++reads === 1) throw new Error('[UNAVAILABLE] session history is rebuilding; retry shortly');
    return { messages: [{ id: 'managed', role: 'assistant', content: [{ type: 'image', artifactId: 'confirmed', mimeType: 'image/png' }] }] };
  };
  fake.emit('connection', { state: 'ready' });
  try {
    const pending = adapter.loadSession('agent:main:main').catch(error => error);
    await jest.advanceTimersByTimeAsync(0);
    if (replace) { fake.emit('connection', { state: 'reconnecting' }); fake.emit('connection', { state: 'ready' }); }
    await jest.runAllTimersAsync();
    const result = await pending;
    if (replace) { expect(result).toBeInstanceOf(Error); expect(reads).toBe(1); }
    else { expect(result.messages[0].attachments[0].artifactId).toBe('confirmed'); expect(reads).toBe(2); }
  } finally { adapter.dispose(); jest.useRealTimers(); }
});
