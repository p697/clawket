import type {
  AgentAdapter,
  SessionDescriptor,
  SessionUpdate,
} from '@clawket/agent-protocol';

import { SessionCatalogSupersededError } from './adapters/session-catalog';
import { requiresConnectionAction } from './recovery-window';
import { readRosterAgents, type RosterAgents } from './roster-agents';

/** At most this many connections stay live beside the one in use. */
export const MAX_WATCHED_CONNECTIONS = 4;
/** Handshakes opened at once: a foreground return must not dial every computer together. */
export const WATCH_OPEN_CONCURRENCY = 2;
/** A watcher that loses readiness gets this long to recover on its own socket. */
export const WATCH_RECOVERY_GRACE_MS = 20_000;
export const WATCH_REFRESH_INTERVAL_MS = 60_000;
export const WATCH_RETRY_MIN_MS = 30_000;
export const WATCH_RETRY_MAX_MS = 5 * 60_000;
/** Sockets survive a short trip away from the app; a longer one closes them. */
export const WATCH_BACKGROUND_KEEP_MS = 30_000;
export const WATCH_FOREGROUND_PROBE_TIMEOUT_MS = 5_000;

/**
 * What the coordinator lends its watchers. Every callback names one connection
 * and is only called for that connection's current watcher.
 */
export type ConnectionWatcherHost = Readonly<{
  createAdapter(connectionId: string): Promise<AgentAdapter>;
  /** Still wanted once an awaited step finishes: eligible, not in use, same factory. */
  wants(connectionId: string): boolean;
  /**
   * A complete read; resolves once the rows are in place. `sessions` is absent
   * when a session event delivered since the read began already replaced it.
   */
  snapshot(
    connectionId: string,
    adapter: AgentAdapter,
    agents: RosterAgents,
    sessions: ReadonlyArray<SessionDescriptor> | undefined,
  ): Promise<void>;
  sessions(connectionId: string, sessions: ReadonlyArray<SessionDescriptor>): void;
  update(connectionId: string, update: SessionUpdate): void;
  /** Every update, also before the first read is in place. Called after `update`. */
  observed(connectionId: string, adapter: AgentAdapter, update: SessionUpdate): void;
  /** The watcher stopped being a live source; its rows return to the saved copy. */
  lost(connectionId: string): void;
  /** Live watchers changed, a slot freed up, or a retry delay ran out. */
  changed(): void;
  now(): number;
}>;

type WatchEntry = {
  connectionId: string;
  adapter: AgentAdapter;
  unsubscribers: Array<() => void>;
  lastState: string;
  everReady: boolean;
  live: boolean;
  sessionRevision: number;
  reading: Promise<void> | null;
  refreshTimer: ReturnType<typeof setInterval> | null;
  graceTimer: ReturnType<typeof setTimeout> | null;
  verifying: boolean;
};

type Blocked = { until: number; delay: number };

/**
 * The connections that stay live beside the one in use. While the app is in
 * the foreground each keeps its own adapter open to list Agents and sessions
 * and to hear session changes, so the home screen can say what every computer
 * is doing. A watcher only reads: it never sends, approves or repairs, and its
 * adapter is never handed to a screen. Opening a conversation moves that
 * adapter into use (`release`), and the adapter that was in use takes its
 * place here (`adopt`), so moving between computers does not reconnect.
 *
 * Failure is quiet and bounded. A refused or failed connect retires the adapter
 * together with its own retry loop and waits 30 s, doubling to five minutes; a
 * watcher that needs the user (pairing, authentication) stays retired until
 * that connection is opened. Nothing here reports errors, analytics or
 * recovery state.
 */
export class ConnectionWatchers {
  private readonly entries = new Map<string, WatchEntry>();
  private readonly opening = new Set<string>();
  private readonly blocked = new Map<string, Blocked>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Bumped whenever a watcher is retired from outside, so an adapter still being created is dropped. */
  private epoch = 0;
  private foreground = true;
  private backgroundedAt: number | null = null;
  private backgroundTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: ConnectionWatcherHost) {}

  /**
   * Opens missing watchers and retires the ones no longer wanted. `eligible`
   * names every connection that may be watched at all: a failure is forgotten
   * only when its connection leaves that set, never because this round holds
   * new watchers back (a switch in progress must not re-dial a computer that
   * is waiting for the user or backing off).
   */
  reconcile(desired: ReadonlyArray<string>, eligible: ReadonlyArray<string> = desired): void {
    const wanted = new Set(desired);
    const allowed = new Set(eligible);
    for (const entry of [...this.entries.values()]) {
      if (!wanted.has(entry.connectionId)) this.retireEntry(entry);
    }
    for (const connectionId of [...this.blocked.keys()]) {
      if (!allowed.has(connectionId)) this.unblock(connectionId);
    }
    if (!this.foreground) return;
    for (const connectionId of wanted) {
      if (this.opening.size >= WATCH_OPEN_CONCURRENCY) return;
      if (this.entries.has(connectionId) || this.opening.has(connectionId)) continue;
      const blocked = this.blocked.get(connectionId);
      if (blocked && blocked.until > this.host.now()) continue;
      void this.open(connectionId);
    }
  }

  /** Stops watching one connection and forgets its failure history. */
  retire(connectionId: string): void {
    this.epoch += 1;
    const entry = this.entries.get(connectionId);
    if (entry) this.retireEntry(entry);
    this.unblock(connectionId);
  }

  /**
   * Stops every watcher. Retry delays are dropped, so the next reconcile asks
   * each computer once; a connection that needs the user stays retired until
   * it is opened, because asking again could raise another pairing request.
   */
  retireAll(): void {
    this.epoch += 1;
    for (const entry of [...this.entries.values()]) this.retireEntry(entry);
    for (const [connectionId, blocked] of [...this.blocked]) {
      if (Number.isFinite(blocked.delay)) this.unblock(connectionId);
    }
  }

  /**
   * Takes over an adapter that is ready and was in use until now. The caller
   * has removed its own listeners and keeps the connection's rows current.
   */
  adopt(connectionId: string, adapter: AgentAdapter): void {
    this.retire(connectionId);
    const entry = this.attach(connectionId, adapter);
    entry.everReady = true;
    entry.live = true;
    if (this.foreground) this.startRefresh(entry);
    this.host.changed();
  }

  /**
   * Hands a live watcher's adapter to the caller, which now owns it; its rows
   * stay as they are. Anything short of a ready adapter with a complete read is
   * retired instead and `null` is returned, so the caller connects afresh.
   */
  release(connectionId: string): AgentAdapter | null {
    const entry = this.entries.get(connectionId);
    if (!entry || !entry.live || entry.adapter.state !== 'ready') {
      this.retire(connectionId);
      return null;
    }
    this.epoch += 1;
    this.entries.delete(connectionId);
    this.detach(entry);
    this.unblock(connectionId);
    entry.live = false;
    return entry.adapter;
  }

  /** Whether this connection waits for the user (pairing, authentication) before it may be watched again. */
  needsUser(connectionId: string): boolean {
    const blocked = this.blocked.get(connectionId);
    return blocked !== undefined && !Number.isFinite(blocked.delay);
  }

  /**
   * The connection in use was left while it needed the user. Watching it would
   * ask that computer again, so it stays closed until the user opens it.
   */
  holdForUser(connectionId: string): void {
    this.retire(connectionId);
    this.block(connectionId, true);
  }

  /** The network path may have changed: a socket that no longer answers is replaced at once. */
  checkAll(): void {
    if (!this.foreground) return;
    for (const entry of [...this.entries.values()]) void this.verify(entry, 'reopen');
  }

  isLive(connectionId: string): boolean {
    return this.entries.get(connectionId)?.live === true;
  }

  /** The adapter of a watcher that currently holds a complete live read. */
  liveAdapter(connectionId: string): AgentAdapter | null {
    const entry = this.entries.get(connectionId);
    return entry?.live ? entry.adapter : null;
  }

  liveConnectionIds(): string[] {
    return [...this.entries.values()].filter((entry) => entry.live).map((entry) => entry.connectionId);
  }

  /** Every watcher's adapter, connecting ones included. */
  adapterOf(connectionId: string): AgentAdapter | null {
    return this.entries.get(connectionId)?.adapter ?? null;
  }

  /**
   * Leaving the app keeps the sockets for a short trip and closes them after
   * that. Coming back checks each one before its rows are trusted again.
   */
  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (!foreground) {
      this.backgroundedAt = this.host.now();
      for (const entry of this.entries.values()) this.stopRefresh(entry);
      this.backgroundTimer = setTimeout(() => {
        this.backgroundTimer = null;
        if (!this.foreground) this.retireAll();
      }, WATCH_BACKGROUND_KEEP_MS);
      unref(this.backgroundTimer);
      return;
    }
    if (this.backgroundTimer !== null) {
      clearTimeout(this.backgroundTimer);
      this.backgroundTimer = null;
    }
    const away = this.backgroundedAt === null ? 0 : this.host.now() - this.backgroundedAt;
    this.backgroundedAt = null;
    // Timers may not have run while the app was suspended.
    if (away >= WATCH_BACKGROUND_KEEP_MS || away < 0) {
      this.retireAll();
    } else {
      for (const entry of [...this.entries.values()]) void this.verify(entry, 'reopen');
    }
    this.host.changed();
  }

  private current(entry: WatchEntry): boolean {
    return this.entries.get(entry.connectionId) === entry;
  }

  private async open(connectionId: string): Promise<void> {
    const epoch = this.epoch;
    this.opening.add(connectionId);
    let adapter: AgentAdapter;
    try {
      adapter = await this.host.createAdapter(connectionId);
    } catch {
      this.opening.delete(connectionId);
      if (epoch === this.epoch && this.host.wants(connectionId)) this.block(connectionId, false);
      this.host.changed();
      return;
    }
    if (epoch !== this.epoch || !this.foreground || !this.host.wants(connectionId) || this.entries.has(connectionId)) {
      this.opening.delete(connectionId);
      dispose(adapter);
      this.host.changed();
      return;
    }
    const entry = this.attach(connectionId, adapter);
    try {
      await adapter.connect();
      if (this.current(entry)) {
        if (adapter.state === 'ready') await this.read(entry);
        else if (!entry.everReady) this.fail(entry, false);
      }
    } catch (error) {
      if (this.current(entry)) this.fail(entry, requiresConnectionAction(error));
    } finally {
      this.opening.delete(connectionId);
      // The next connection in line, if any, opens from the host's reconcile.
      this.host.changed();
    }
  }

  private attach(connectionId: string, adapter: AgentAdapter): WatchEntry {
    const entry: WatchEntry = {
      connectionId,
      adapter,
      unsubscribers: [],
      lastState: adapter.state,
      everReady: false,
      live: false,
      sessionRevision: 0,
      reading: null,
      refreshTimer: null,
      graceTimer: null,
      verifying: false,
    };
    this.entries.set(connectionId, entry);
    entry.unsubscribers.push(
      adapter.on('state', (state, reason) => {
        if (!this.current(entry)) return;
        const enteredReady = state === 'ready' && entry.lastState !== 'ready';
        entry.lastState = state;
        if (state === 'ready') {
          if (enteredReady) void this.read(entry);
          return;
        }
        this.setLive(entry, false);
        if (requiresConnectionAction(reason)) {
          this.fail(entry, true);
          return;
        }
        // The adapter retries on its own socket. Give that a short window, then
        // stop it: an unreachable computer must not be dialled every few seconds.
        if (entry.everReady && entry.graceTimer === null) {
          entry.graceTimer = setTimeout(() => {
            entry.graceTimer = null;
            if (this.current(entry) && entry.adapter.state !== 'ready') this.fail(entry, false);
          }, WATCH_RECOVERY_GRACE_MS);
          unref(entry.graceTimer);
        }
      }),
      adapter.on('sessions', (sessions) => {
        if (!this.current(entry) || entry.adapter.state !== 'ready') return;
        entry.sessionRevision += 1;
        // Before the first read is in place the event only marks that read stale.
        if (entry.live) this.host.sessions(connectionId, sessions);
      }),
      adapter.on('update', (update) => {
        if (!this.current(entry)) return;
        // It waits for the user now, and nobody but the user's own opening shows its request.
        if (update.type === 'pairing_required') {
          this.fail(entry, true);
          return;
        }
        if (entry.adapter.state === 'ready') {
          if (update.type === 'session_info_update') entry.sessionRevision += 1;
          if (entry.live) this.host.update(connectionId, update);
        }
        this.host.observed(connectionId, adapter, update);
      }),
    );
    return entry;
  }

  private read(entry: WatchEntry): Promise<void> {
    if (entry.reading) return entry.reading;
    const operation = this.performRead(entry, true).finally(() => {
      if (entry.reading === operation) entry.reading = null;
    });
    entry.reading = operation;
    return operation;
  }

  private async performRead(entry: WatchEntry, mayRetry: boolean): Promise<void> {
    if (!this.current(entry) || entry.adapter.state !== 'ready') return;
    const sessionRevision = entry.sessionRevision;
    const wasLive = entry.live;
    try {
      const [agents, sessions] = await Promise.all([
        readRosterAgents(entry.adapter),
        entry.adapter.listSessions(),
      ]);
      if (this.droppedBeforeFirstRead(entry)) return;
      if (!this.current(entry) || entry.adapter.state !== 'ready') return;
      // A live watcher already applied newer session events; one that is not
      // live yet takes this list and reads once more below.
      await this.host.snapshot(
        entry.connectionId,
        entry.adapter,
        agents,
        !entry.live || entry.sessionRevision === sessionRevision ? sessions : undefined,
      );
      if (this.droppedBeforeFirstRead(entry)) return;
      if (!this.current(entry) || entry.adapter.state !== 'ready') return;
      if (entry.graceTimer !== null) {
        clearTimeout(entry.graceTimer);
        entry.graceTimer = null;
      }
      entry.everReady = true;
      this.unblock(entry.connectionId);
      this.setLive(entry, true);
      if (this.foreground) this.startRefresh(entry);
      if (!wasLive && entry.sessionRevision !== sessionRevision && mayRetry) {
        await this.performRead(entry, false);
      }
    } catch (error) {
      if (!this.current(entry)) return;
      if (error instanceof SessionCatalogSupersededError && mayRetry) {
        await this.performRead(entry, false);
        return;
      }
      // A first read that fails never becomes a live source; the connection is
      // tried again later. A watcher that was already live keeps its rows only
      // while its socket still answers: a list that fails on a dead socket must
      // not leave the computer looking online.
      if (!entry.everReady) this.fail(entry, requiresConnectionAction(error));
      else if (requiresConnectionAction(error)) this.fail(entry, true);
      else void this.verify(entry, 'backoff');
    }
  }

  /**
   * A socket that dropped while its first read was still being applied has no
   * live rows to protect and no recovery window: stop it and retry later,
   * instead of leaving the adapter to dial on its own without limit.
   */
  private droppedBeforeFirstRead(entry: WatchEntry): boolean {
    if (!this.current(entry) || entry.everReady || entry.adapter.state === 'ready') return false;
    this.fail(entry, false);
    return true;
  }

  /**
   * Asks a watcher's socket whether it still answers. After a trip away or a
   * network change (`reopen`) a healthy one reads again and a dead one is
   * replaced at once; after a failed list (`backoff`) a healthy one waits for
   * its next refresh and a dead one is retried on the failure schedule.
   */
  private async verify(entry: WatchEntry, mode: 'reopen' | 'backoff'): Promise<void> {
    if (entry.verifying || !this.current(entry) || entry.adapter.state !== 'ready') return;
    entry.verifying = true;
    let healthy = false;
    try {
      healthy = await entry.adapter.probe(WATCH_FOREGROUND_PROBE_TIMEOUT_MS);
    } catch {
      healthy = false;
    }
    entry.verifying = false;
    if (!this.current(entry) || !this.foreground) return;
    if (healthy) {
      if (mode === 'reopen' && entry.adapter.state === 'ready') void this.read(entry);
      return;
    }
    if (mode === 'backoff') this.fail(entry, false);
    else this.retireEntry(entry);
    this.host.changed();
  }

  private startRefresh(entry: WatchEntry): void {
    if (entry.refreshTimer !== null) return;
    entry.refreshTimer = setInterval(() => {
      if (this.current(entry) && entry.adapter.state === 'ready') void this.read(entry);
    }, WATCH_REFRESH_INTERVAL_MS);
    unref(entry.refreshTimer);
  }

  private stopRefresh(entry: WatchEntry): void {
    if (entry.refreshTimer === null) return;
    clearInterval(entry.refreshTimer);
    entry.refreshTimer = null;
  }

  private setLive(entry: WatchEntry, live: boolean): void {
    if (entry.live === live) return;
    entry.live = live;
    if (!live) this.host.lost(entry.connectionId);
    this.host.changed();
  }

  private fail(entry: WatchEntry, needsUser: boolean): void {
    const { connectionId } = entry;
    this.retireEntry(entry);
    this.block(connectionId, needsUser);
  }

  private block(connectionId: string, needsUser: boolean): void {
    const previous = this.blocked.get(connectionId);
    const delay = needsUser
      ? Number.POSITIVE_INFINITY
      : Math.min(WATCH_RETRY_MAX_MS, previous ? previous.delay * 2 : WATCH_RETRY_MIN_MS);
    this.blocked.set(connectionId, { until: this.host.now() + delay, delay });
    this.clearRetryTimer(connectionId);
    if (!Number.isFinite(delay)) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(connectionId);
      this.host.changed();
    }, delay);
    unref(timer);
    this.retryTimers.set(connectionId, timer);
  }

  private unblock(connectionId: string): void {
    this.blocked.delete(connectionId);
    this.clearRetryTimer(connectionId);
  }

  private clearRetryTimer(connectionId: string): void {
    const timer = this.retryTimers.get(connectionId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.retryTimers.delete(connectionId);
  }

  private detach(entry: WatchEntry): void {
    this.stopRefresh(entry);
    if (entry.graceTimer !== null) clearTimeout(entry.graceTimer);
    entry.graceTimer = null;
    for (const unsubscribe of entry.unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // A watcher owns nothing the user can see; a failed cleanup stays quiet.
      }
    }
  }

  private retireEntry(entry: WatchEntry): void {
    if (!this.current(entry)) return;
    this.entries.delete(entry.connectionId);
    this.detach(entry);
    dispose(entry.adapter);
    if (entry.live) {
      entry.live = false;
      this.host.lost(entry.connectionId);
      this.host.changed();
    }
  }
}

function dispose(adapter: AgentAdapter): void {
  try {
    const disposable = adapter as AgentAdapter & { dispose?: () => void };
    if (typeof disposable.dispose === 'function') disposable.dispose();
    else adapter.disconnect();
  } catch {
    try {
      adapter.disconnect();
    } catch {
      // Nothing else to release.
    }
  }
}

function unref(timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>): void {
  (timer as unknown as { unref?: () => void }).unref?.();
}
