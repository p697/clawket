import { AdapterError, type AgentDescriptor, type SessionUpdate } from '@clawket/agent-protocol';

import { pairingFingerprint } from '@clawket/link/fingerprint';
import { agent, createHarness, flush, session, started } from './__fixtures__/live-connections';
import type { ConnectionRuntimeSnapshot, ObservedUpdate } from './index';
import {
  MAX_WATCHED_CONNECTIONS,
  WATCH_BACKGROUND_KEEP_MS,
  WATCH_RECOVERY_GRACE_MS,
  WATCH_REFRESH_INTERVAL_MS,
  WATCH_RETRY_MIN_MS,
} from './watchers';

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

  it('switches between two live connections without reading either catalog', async () => {
    const { coordinator, cache } = await started();
    const read = jest.spyOn(cache, 'getMany');
    await coordinator.activate('beta');
    expect(read).not.toHaveBeenCalled();
    await coordinator.stop();
  });

  it('restores only offline catalogs once while switching between live connections', async () => {
    const { coordinator, cache, adaptersOf } = await started({
      ids: ['alpha', 'beta', 'offline'], reached: ['alpha', 'beta'],
      backends: { beta: 'hermes' },
    });
    const read = jest.spyOn(cache, 'getMany');
    const beta = adaptersOf('beta')[0]!;
    await coordinator.activate('beta');
    expect(read.mock.calls).toEqual([[['offline']]]);
    expect(coordinator.getAdapter('beta')).toBe(beta);
    expect(beta.calls.connect).toBe(1);
    await coordinator.stop();
  });

  it('rests only covered readers and resumes them without changing the active connection', async () => {
    const { adaptersOf, coordinator, group } = await started();
    const active = coordinator.getAdapter('alpha');
    try {
      coordinator.setKeptOpen(new Set(['beta']));
      coordinator.setCoveredConnections(new Set(['alpha', 'beta']));
      await flush();
      expect(group('beta')?.source).toBe('watch');
      coordinator.setKeptOpen(new Set());
      await flush();
      expect(coordinator.getSnapshot().watchedConnections).toEqual([]);
      expect(coordinator.getAdapter('alpha')).toBe(active);
      expect(group('beta')?.agents.length).toBeGreaterThan(0);
      coordinator.setCoveredConnections(new Set());
      await flush();
      expect(group('beta')?.source).toBe('watch');
      expect(coordinator.getAdapter('alpha')).toBe(active);
      expect(adaptersOf('beta').flatMap(adapter => adapter.writes)).toEqual([]);
    } finally { await coordinator.stop(); }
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

const APPROVAL: SessionUpdate = {
  type: 'approval_requested',
  sessionKey: 'agent:main:main',
  approval: { kind: 'exec', id: 'ask-1', command: 'ls', expiresAtMs: 100 },
};

describe('observing a connection', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('passes on every update of the connection in use and of a watched one, after the rows changed', async () => {
    const { adaptersOf, coordinator, group } = await started();
    const seen: Array<ObservedUpdate & { id: string; title?: string }> = [];
    for (const id of ['alpha', 'beta']) {
      coordinator.observe(id, (event) => seen.push({
        ...event, id, title: group(id)?.agents[0]?.sessions[0]?.title,
      }));
    }
    const rename: SessionUpdate = { type: 'session_info_update', session: { key: 'agent:main:main', title: 'Renamed' } };
    for (const id of ['alpha', 'beta']) {
      adaptersOf(id)[0]!.emitUpdate(rename);
      adaptersOf(id)[0]!.emitUpdate(APPROVAL);
    }

    expect(seen.map(({ id, mode, title, update }) => [id, mode, title, update.type])).toEqual([
      ['alpha', 'active', 'Renamed', 'session_info_update'],
      ['alpha', 'active', 'Renamed', 'approval_requested'],
      ['beta', 'watched', 'Renamed', 'session_info_update'],
      ['beta', 'watched', 'Renamed', 'approval_requested'],
    ]);
    await coordinator.stop();
  });

  it('hears a watched connection before its first list is in place, but never its pairing request', async () => {
    const { adaptersOf, coordinator, prepare } = await createHarness();
    let answer!: () => void;
    const listed = new Promise<void>((resolve) => { answer = resolve; });
    prepare.set('beta', (adapter) => {
      const list = adapter.listSessions.bind(adapter);
      Object.assign(adapter, { listSessions: () => listed.then(() => list()) });
    });
    const seen: string[] = [];
    coordinator.observe('beta', ({ update }) => seen.push(update.type));
    await coordinator.start();
    await flush();
    const [beta] = adaptersOf('beta');
    expect(coordinator.getSnapshot().watchedConnections).toEqual([]);

    beta!.emitUpdate(APPROVAL);
    answer();
    await flush();
    beta!.emitUpdate({ type: 'pairing_required' });

    expect(seen).toEqual(['approval_requested']);
    expect(coordinator.standingOf('beta')).toBe('needs-user');
    await coordinator.stop();
  });

  it('keeps the generation through a change of roles and raises it with every lost socket and new adapter', async () => {
    const { adaptersOf, coordinator } = await started();
    const seen: Array<[number, string]> = [];
    const stop = coordinator.observe('beta', ({ generation, mode }) => seen.push([generation, mode]));
    const [beta] = adaptersOf('beta');
    beta!.emitUpdate(APPROVAL);
    await coordinator.activate('beta');
    beta!.emitUpdate(APPROVAL);
    const known = coordinator.generationOf('beta')!;
    const read: Array<number | null> = [];
    const unsubscribe = coordinator.subscribe(() => read.push(coordinator.generationOf('beta')));
    beta!.emitState('reconnecting', 'socket_close');
    unsubscribe();
    // Whoever hears of the lost socket must not still read the old number.
    expect(read.length).toBeGreaterThan(0);
    expect(read.every((generation) => generation! > known)).toBe(true);
    beta!.emitState('ready');
    beta!.emitUpdate(APPROVAL);
    await flush();
    await coordinator.reconnectConnection('beta');
    adaptersOf('beta')[1]!.emitUpdate(APPROVAL);
    // The adapter that was replaced is nobody's source any more.
    beta!.emitUpdate(APPROVAL);

    const [first, second, third, fourth] = seen;
    expect(seen).toHaveLength(4);
    expect([first![1], second![1], third![1], fourth![1]]).toEqual(['watched', 'active', 'active', 'active']);
    expect(second![0]).toBe(first![0]);
    expect(third![0]).toBeGreaterThan(second![0]);
    expect(fourth![0]).toBeGreaterThan(third![0]);
    expect(coordinator.generationOf('beta')).toBe(fourth![0]);

    stop();
    adaptersOf('beta')[1]!.emitUpdate(APPROVAL);
    expect(seen).toHaveLength(4);
    await coordinator.stop();
    expect(coordinator.generationOf('beta')).toBeNull();
  });

  it.each(['openclaw', 'claude-code'] as const)('asks a %s computer for nothing', async (backendKind) => {
    const backends = { alpha: backendKind, beta: backendKind };
    const contacts = async (observed: boolean) => {
      const { adaptersOf, coordinator, created } = await createHarness({ backends });
      const heard: string[] = [];
      if (observed) for (const id of ['alpha', 'beta']) coordinator.observe(id, ({ mode }) => heard.push(mode));
      await coordinator.start();
      await flush();
      for (const id of ['alpha', 'beta']) {
        coordinator.generationOf(id);
        adaptersOf(id)[0]!.emitUpdate(APPROVAL);
      }
      await flush();
      await coordinator.stop();
      expect(heard).toEqual(observed ? ['active', 'watched'] : []);
      return created.map((adapter) => adapter.contacts);
    };

    const alone = await contacts(false);
    expect(alone.flat().length).toBeGreaterThan(0);
    expect(await contacts(true)).toEqual(alone);
  });
});

describe('taking a connection into use for a source', () => {
  it('says why a connection may not be used, and then leaves everything as it is', async () => {
    const ids = ['alpha', 'locked', 'paused', 'waiting', 'cold'];
    const harness = await createHarness({ ids, reached: ['alpha', 'paused', 'waiting'], watchable: null });
    const { coordinator, created, prepare } = harness;
    prepare.set('waiting', (adapter) => {
      adapter.connectError = new AdapterError('unauthorized', 'pairing required');
    });
    expect(coordinator.standingOf('alpha')).toBe('starting');
    await coordinator.start();
    // Nobody has said yet what this account may use.
    expect(coordinator.standingOf('alpha')).toBe('starting');
    coordinator.setWatchableConnections(ids.filter((id) => id !== 'locked'));
    await coordinator.pauseConnection('paused');
    await flush();

    expect(Object.fromEntries([...ids, 'gone'].map((id) => [id, coordinator.standingOf(id)]))).toEqual({
      alpha: 'open', locked: 'locked', paused: 'paused', waiting: 'needs-user', cold: 'open', gone: 'removed',
    });
    const before = created.length;
    for (const id of ['locked', 'paused', 'waiting', 'gone']) {
      expect(await coordinator.takeIntoUse(id, 'open')).toBe(false);
      expect(await coordinator.takeIntoUse(id, 'swap')).toBe(false);
    }
    // Without the user a connection that is not open already stays closed.
    expect(await coordinator.takeIntoUse('cold', 'swap')).toBe(false);
    await flush();

    expect(created).toHaveLength(before);
    expect(coordinator.getSnapshot().activeConnectionId).toBe('alpha');
    expect(coordinator.getSnapshot().pausedConnectionIds).toEqual(['paused']);
    await coordinator.stop();
  });

  it('swaps two open sockets without the user and asks neither computer anything', async () => {
    const { adaptersOf, coordinator, created, group, telemetry } = await started({
      backends: { alpha: 'claude-code', beta: 'claude-code' },
    });
    const contacts = () => created.map((adapter) => [...adapter.contacts]);
    const before = contacts();

    expect(await coordinator.takeIntoUse('beta', 'swap')).toBe(true);
    expect(coordinator.getAdapter('beta')).toBe(adaptersOf('beta')[0]);
    await flush();
    expect([group('alpha')?.source, group('beta')?.source]).toEqual(['watch', 'live']);
    expect(await coordinator.takeIntoUse('alpha', 'swap')).toBe(true);
    await flush();

    expect(contacts()).toEqual(before);
    // The funnel counts connections the user opened.
    expect(telemetry.attempt).toHaveBeenCalledTimes(1);
    expect(telemetry.ready).toHaveBeenCalledTimes(1);
    expect(coordinator.getSnapshot()).toMatchObject({ activeState: 'ready', switching: false, error: null });

    // Opening it by hand reads its list and checks the socket, as before.
    await coordinator.takeIntoUse('beta', 'open');
    await flush();
    expect(adaptersOf('beta')[0]!.contacts.slice(before[1]!.length).sort()).toEqual(['listAgents', 'listSessions', 'probe']);
    await coordinator.stop();
  });

  it('dials nobody when the watched socket is lost while the swap is saved', async () => {
    const { adaptersOf, coordinator, created } = await started({ backends: { beta: 'claude-code' } });
    const [alpha] = adaptersOf('alpha');
    const [beta] = adaptersOf('beta');
    const before = [[...alpha!.contacts], [...beta!.contacts]];

    const swap = coordinator.takeIntoUse('beta', 'swap');
    beta!.emitState('reconnecting', 'socket_close');
    expect(await swap).toBe(false);
    await flush();

    expect(created).toHaveLength(2);
    expect([alpha!.contacts, beta!.contacts]).toEqual(before);
    // Not left with a connection that nobody would open.
    expect(coordinator.getAdapter('alpha')).toBe(alpha);
    expect(coordinator.getSnapshot()).toMatchObject({ activeConnectionId: 'alpha', activeState: 'ready', switching: false });

    // The user's own opening is not held back by it.
    await coordinator.activate('beta');
    expect(coordinator.getAdapter('beta')?.state).toBe('ready');
    await coordinator.stop();
  });

  it('steps aside only when no adapter is on its way for the connection in use', async () => {
    const { adaptersOf, coordinator, prepare } = await started({ ids: ['alpha', 'beta', 'fresh'], reached: ['alpha', 'beta'] });
    expect(coordinator.canStepAside()).toBe(true);
    const seen: boolean[] = [];
    prepare.set('fresh', (adapter) => { adapter.connectHangs = true; });
    const unsubscribe = coordinator.subscribe(() => {
      if (coordinator.getSnapshot().activeConnectionId === 'fresh') seen.push(coordinator.canStepAside());
    });
    const opened = coordinator.activate('fresh');
    await flush();
    unsubscribe();
    expect(seen.length).toBeGreaterThan(1);
    expect(seen).not.toContain(true);
    adaptersOf('fresh')[0]!.emitState('ready');
    await opened;
    expect(coordinator.canStepAside()).toBe(true);

    // Both sockets are lost during a swap, and without the user nothing is opened.
    const swap = coordinator.takeIntoUse('beta', 'swap');
    adaptersOf('beta')[0]!.emitState('reconnecting', 'socket_close');
    adaptersOf('fresh')[0]!.emitState('reconnecting', 'socket_close');
    expect(await swap).toBe(false);
    expect(coordinator.getAdapter('beta')).toBeNull();
    expect(coordinator.canStepAside()).toBe(true);
    // A new attempt counts from its first moment, also after one that failed.
    const again: boolean[] = [];
    coordinator.subscribe(() => { if (!coordinator.getAdapter('beta')) again.push(coordinator.canStepAside()); });
    await coordinator.updateConnection('beta', { label: 'renamed' });
    await coordinator.whenIdle();
    expect(coordinator.getAdapter('beta')?.state).toBe('ready');
    expect(again.length).toBeGreaterThan(1);
    expect(again).not.toContain(true);

    // It could not even be tried; then the user pulls to try again.
    prepare.set('beta', () => { throw new Error('no credentials'); });
    await coordinator.reconnectConnection('beta');
    expect([coordinator.getAdapter('beta'), coordinator.canStepAside()]).toEqual([null, true]);
    prepare.delete('beta');
    const tried = coordinator.probeActive();
    expect(coordinator.canStepAside()).toBe(false);
    again.length = 0;
    expect(await tried).toBe(true);
    expect(again.length).toBeGreaterThan(0);
    expect(again).not.toContain(true);
    await coordinator.stop();
  });

  it('opens no closed connection just because a source needs it', async () => {
    const ids = ['alpha', 'b', 'c', 'd', 'e', 'f'];
    const { adaptersOf, coordinator } = await started({ ids });
    await flush(400);
    const watched = () => (coordinator.getSnapshot().watchedConnections ?? []).map(({ connectionId }) => connectionId).sort();
    const before = watched();
    const closed = ids.find((id) => id !== 'alpha' && !before.includes(id))!;
    coordinator.setKeptOpen(new Set([closed]));
    adaptersOf('alpha')[0]!.emitUpdate({ type: 'pairing_resolved' } as SessionUpdate);
    await flush(200);
    expect(watched()).toEqual(before);
    expect(adaptersOf(closed)).toHaveLength(0);
    await coordinator.stop();
  });

  it('leaves a connection chosen while a swap failed where it is', async () => {
    const { adaptersOf, coordinator } = await started({ ids: ['alpha', 'beta', 'gamma'] });
    const swap = coordinator.takeIntoUse('beta', 'swap');
    adaptersOf('beta')[0]!.emitState('reconnecting', 'socket_close');
    const chosen = coordinator.activate('gamma');
    expect(await swap).toBe(false);
    await chosen;
    await flush();
    expect(coordinator.getSnapshot()).toMatchObject({ activeConnectionId: 'gamma', activeState: 'ready' });
    await coordinator.stop();
  });

  it('does not take the place of a connection the user has just chosen', async () => {
    const { coordinator } = await started({ ids: ['alpha', 'beta', 'gamma'] });
    const chosen = coordinator.activate('gamma');
    // The choice is not saved yet, so no snapshot shows it.
    expect(coordinator.getSnapshot().activeConnectionId).toBe('alpha');
    expect(coordinator.canSwapTo('beta')).toBe(false);
    expect(await coordinator.takeIntoUse('beta', 'swap')).toBe(false);
    await chosen;
    expect(coordinator.getSnapshot().activeConnectionId).toBe('gamma');
    expect(coordinator.canSwapTo('beta')).toBe(true);
    await coordinator.stop();
  });

  it('says so when the lost socket comes back before the swap is given up', async () => {
    const { adaptersOf, cache, coordinator } = await started();
    const [beta] = adaptersOf('beta');
    const read = cache.getMany.bind(cache);
    // The reconcile reads the saved rosters first. By then the socket answers again.
    jest.spyOn(cache, 'getMany').mockImplementationOnce(async (ids) => {
      beta!.emitState('ready');
      await flush();
      return read(ids);
    });
    const swap = coordinator.takeIntoUse('beta', 'swap');
    beta!.emitState('reconnecting', 'socket_close');
    expect(await swap).toBe(true);
    expect(coordinator.getAdapter('beta')).toBe(beta);
    expect(coordinator.getSnapshot()).toMatchObject({
      activeConnectionId: 'beta', activeState: 'ready', activeAdapter: beta, switching: false,
    });
    await coordinator.stop();
  });

  it('still checks every socket after a network change when two swap in between', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
    try {
      const { coordinator, created } = await started({ now: () => Date.now() });
      coordinator.observeNetworkState({ type: 'WIFI', isConnected: true });
      const probes = () => created.map((adapter) => adapter.calls.probe);
      const before = probes();
      coordinator.observeNetworkState({ type: 'CELLULAR', isConnected: true });
      await coordinator.takeIntoUse('beta', 'swap');
      await flush();
      expect(probes()).toEqual(before);
      jest.advanceTimersByTime(300);
      await flush();
      expect(probes()).toEqual(before.map((count) => count + 1));
      await coordinator.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the watchers a source still needs when more are usable than can be watched', async () => {
    const ids = ['alpha', 'b', 'c', 'd', 'e', 'f'];
    const { adaptersOf, coordinator } = await started({ ids });
    await flush(400);
    const watched = () => (coordinator.getSnapshot().watchedConnections ?? []).map(({ connectionId }) => connectionId);
    const needed = watched().at(-1)!;
    const closed = ids.find((id) => id !== 'alpha' && !watched().includes(id))!;
    const [adapter] = adaptersOf(needed);
    coordinator.setKeptOpen(new Set([needed]));

    for (const id of [closed, 'alpha', ...ids.filter((id) => id !== 'alpha' && id !== closed && id !== needed)]) {
      await coordinator.activate(id);
      await flush(200);
      expect(watched()).toContain(needed);
    }
    expect(adapter!.calls.disconnect).toBe(0);
    expect(watched().length).toBeLessThanOrEqual(MAX_WATCHED_CONNECTIONS);
    await coordinator.stop();
  });

  it('lets a source ask what waits for the user, and nothing that reads or changes a conversation', async () => {
    const { adaptersOf, coordinator } = await started({ backends: { beta: 'codex' } });
    await flush(200);
    const [watcher] = adaptersOf('beta');
    const question = { id: 'q1', kind: 'confirm', title: 'Go on?', expiresAtMs: null } as const;
    Object.assign(watcher!.questions!, { list: async (key: string) => key === 'talk' ? [question] : [] });
    const reader = coordinator.readerOf('beta')!;
    expect(await reader.questions!.of!('talk')).toEqual([{ sessionKey: 'talk', question }]);
    expect(reader.questions!.all).toBeUndefined();
    expect(reader.approvals).toEqual({});
    expect(Object.keys(reader).sort()).toEqual(['approvals', 'capabilities', 'generation', 'questions']);
    expect(reader.generation).toBe(coordinator.generationOf('beta'));
    watcher!.emitState('offline');
    expect(coordinator.readerOf('beta')).toBeNull();
    await coordinator.stop();
  });

  it('names a pairing by a fingerprint that holds no secret', async () => {
    const { coordinator } = await started({ backends: { beta: 'local-model' } });
    const alpha = await coordinator.fingerprintOf('alpha');
    expect(alpha).toBe(pairingFingerprint('openclaw', 'relay', 'gw_alpha'));
    expect(await coordinator.fingerprintOf('beta')).toBeUndefined();
    await coordinator.stop();
  });
});
