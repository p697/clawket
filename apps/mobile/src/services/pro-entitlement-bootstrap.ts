import type { ConnectionDescriptor } from '@clawket/agent-protocol';

import type { RosterConnectionGroup } from '../connection/registry/roster-cache';
import type { CachedSessionMeta } from './chat-cache';

export type ProEntitlementBootstrapInput = Readonly<{
  connections: ReadonlyArray<ConnectionDescriptor>;
  roster: ReadonlyArray<RosterConnectionGroup>;
}>;

/**
 * Detects legacy OpenClaw use that needs the one-time 3.0 grace period.
 * Hermes deliberately does not use agent-id heuristics: its sole descriptor
 * is always the main agent, even when its cached id is not literally `main`.
 */
export function nonMainAgentSessionFilter({
  connections,
  roster,
}: ProEntitlementBootstrapInput) {
  const connectionsById = new Map(connections.map((connection) => [connection.id, connection]));
  const agentsByScope = new Map(roster.flatMap((group) => group.agents.map(({ agent }) => (
    [`${group.connection.id}:${agent.agentId}`, agent] as const
  ))));

  return (session: CachedSessionMeta) => {
    const connection = connectionsById.get(session.gatewayConfigId);
    if (connection?.backendKind !== 'openclaw') return false;
    const descriptor = agentsByScope.get(`${connection.id}:${session.agentId}`);
    if (descriptor) return !descriptor.isMain;
    return typeof session.agentId === 'string' && session.agentId.trim() !== 'main';
  };
}
