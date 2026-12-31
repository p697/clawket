import { useSyncExternalStore } from 'react';

/**
 * What a connection attempt proved about the other side. Transports and
 * adapters only report facts; the screens read one answer from here.
 */
export type ReachabilityEvidence =
  /** The Relay says whether the computer holds its end of the connection. */
  | Readonly<{ kind: 'computer'; online: boolean; lastSeenAt?: number }>
  /** The computer answered that its assistant is not running. */
  | Readonly<{ kind: 'agent-stopped' }>
  /** The Relay took the socket, but nothing behind it answered in time. */
  | Readonly<{ kind: 'silent' }>
  | Readonly<{ kind: 'ready' }>;

export type Reachability = Readonly<{
  computer: 'online' | 'offline' | 'unknown';
  lastSeenAt: number | null;
  agentStopped: boolean;
}>;

/** Why this phone cannot talk to an assistant right now. `null` when it can. */
export type ConnectionOutage =
  | Readonly<{ kind: 'no-network' }>
  | Readonly<{ kind: 'computer-offline'; lastSeenAt: number | null }>
  | Readonly<{ kind: 'agent-stopped' }>
  | Readonly<{ kind: 'connecting' }>
  /** An older Relay or a direct address gave no evidence: say so, never guess. */
  | Readonly<{ kind: 'unreachable' }>;

const UNKNOWN: Reachability = Object.freeze({ computer: 'unknown', lastSeenAt: null, agentStopped: false });
const byConnection = new Map<string, Reachability>();
const listeners = new Set<() => void>();
let networkOffline = false;
let revision = 0;

function publish(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

export function reachabilityAfter(previous: Reachability, evidence: ReachabilityEvidence): Reachability {
  switch (evidence.kind) {
    // Evidence belongs to an outage. A later silence starts from what that outage proves.
    case 'ready': return UNKNOWN;
    case 'agent-stopped': return { computer: 'online', lastSeenAt: null, agentStopped: true };
    case 'silent': return previous.computer === 'online' ? { ...previous, agentStopped: true } : previous;
    case 'computer':
      if (evidence.online) return { computer: 'online', lastSeenAt: null, agentStopped: previous.agentStopped };
      // A refused request repeats what the presence frame already dated.
      return { computer: 'offline', lastSeenAt: evidence.lastSeenAt
        ?? (previous.computer === 'offline' ? previous.lastSeenAt : null), agentStopped: false };
  }
}

export function reportReachability(connectionId: string, evidence: ReachabilityEvidence): void {
  const previous = byConnection.get(connectionId) ?? UNKNOWN;
  const next = reachabilityAfter(previous, evidence);
  if (next.computer === previous.computer && next.lastSeenAt === previous.lastSeenAt
    && next.agentStopped === previous.agentStopped) return;
  byConnection.set(connectionId, Object.freeze(next));
  publish();
}

/** Bound to one connection record; the shape transports and gateway clients take. */
export function reachabilityReporter(connectionId: string): (evidence: ReachabilityEvidence) => void {
  return evidence => reportReachability(connectionId, evidence);
}

export function setNetworkOffline(offline: boolean): void {
  if (networkOffline === offline) return;
  networkOffline = offline;
  publish();
}

export function getReachability(connectionId: string | null | undefined): Reachability {
  return (connectionId ? byConnection.get(connectionId) : undefined) ?? UNKNOWN;
}

export function forgetReachability(connectionId: string): void {
  byConnection.delete(connectionId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useReachability(connectionId: string | null | undefined): Reachability {
  return useSyncExternalStore(subscribe, () => getReachability(connectionId), () => getReachability(connectionId));
}

/** Changes with any connection's evidence, for a screen that lists them all. */
export function useReachabilityRevision(): number {
  return useSyncExternalStore(subscribe, () => revision, () => revision);
}

export function useNetworkOffline(): boolean {
  return useSyncExternalStore(subscribe, () => networkOffline, () => networkOffline);
}

export function resolveConnectionOutage({ ready, trying, networkOffline: offline, reachability }: Readonly<{
  /** The adapter finished its handshake. */
  ready: boolean;
  /** A first attempt or a bounded recovery is still running. */
  trying: boolean;
  networkOffline: boolean;
  reachability: Reachability;
}>): ConnectionOutage | null {
  if (ready) return null;
  if (offline) return { kind: 'no-network' };
  if (reachability.computer === 'offline') return { kind: 'computer-offline', lastSeenAt: reachability.lastSeenAt };
  if (reachability.agentStopped) return { kind: 'agent-stopped' };
  return trying ? { kind: 'connecting' } : { kind: 'unreachable' };
}
