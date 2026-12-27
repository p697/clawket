import type { BackendKind, ConnectionDescriptor } from '@clawket/agent-protocol';
import type { ConnectionRuntimeSnapshot } from '../index';
import { resolveConnectedThreadTarget } from '../session-scope';

export type ChatDestination = Readonly<{ connectionId: string; backendKind: BackendKind }>;

export function online(snapshot: ConnectionRuntimeSnapshot, { connectionId, backendKind }: ChatDestination) {
  if (snapshot.pausedConnectionIds?.includes(connectionId)
      || !snapshot.connections.some(connection => connection.id === connectionId && connection.backendKind === backendKind)) return false;
  if (snapshot.activeConnectionId !== connectionId) {
    return snapshot.watchedConnections?.some(row => row.connectionId === connectionId) ?? false;
  }
  return snapshot.activeState === 'ready' && !snapshot.switching
    && !snapshot.recovering && !snapshot.recoveryFailed && !snapshot.activePairingRequired
    && !(snapshot.error?.connectionId === connectionId && snapshot.error.operation === 'connect');
}

export function readyForChat(snapshot: ConnectionRuntimeSnapshot, target: ChatDestination) {
  return snapshot.activeConnectionId === target.connectionId && online(snapshot, target);
}

// Adding the first connection selects it and waits for reconciliation. When
// that exact adapter is already ready, selecting it again rereads the secure
// store and publishes the same roster. Still probe it before leaving setup.
export function firstAdapterReady(snapshot: ConnectionRuntimeSnapshot, saved: ConnectionDescriptor) {
  const adapter = snapshot.activeAdapter;
  return snapshot.initialized && snapshot.connections.length === 1 && !snapshot.error
    && readyForChat(snapshot, { connectionId: saved.id, backendKind: saved.backendKind })
    && adapter?.state === 'ready' && adapter.connection.id === saved.id
    && adapter.connection.backendKind === saved.backendKind && adapter.connection.transportKind === saved.transportKind;
}

// The same destination as the onboarding route, if discovery has already finished.
// Never wait for the catalog, load a remote portrait, or name someone from a previous pairing.
export function liveRecipient(snapshot: ConnectionRuntimeSnapshot, { connectionId, backendKind }: ChatDestination) {
  const group = snapshot.roster.find(row => row.connection.id === connectionId);
  if (group?.source !== 'live' || group.connection.backendKind !== backendKind) return;
  const agents = group.agents.map(row => row.agent);
  const target = resolveConnectedThreadTarget(backendKind, agents);
  const matches = agents.filter(agent => agent.agentId === target.agentId);
  const agent = matches[0];
  if (matches.length !== 1 || agent.connectionId !== connectionId || !agent.name.trim()) return;
  return { ...target, name: agent.name.trim(), emoji: agent.emoji };
}
