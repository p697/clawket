import { agentIdFromSessionKey } from '../chat/agentActivity';
import type { ConnectionRuntimeSnapshot, RosterConnectionGroup } from '../connection';

export type SessionOwner = Readonly<{ connectionId: string; agentId: string; sessionKey: string }>;

/**
 * The connections that have the conversation a link names, at most one entry for each.
 *
 * A link carries only the key, and two computers can use the same one, so the
 * caller opens it for exactly one owner and never picks among several.
 */
export function findSessionOwners(roster: ReadonlyArray<RosterConnectionGroup>, key: string): SessionOwner[] {
  const listed = roster.flatMap((group) => listedOwner(group, key));
  const agentId = agentIdFromSessionKey(key);
  if (listed.length || !agentId) return listed;
  // OpenClaw lists its latest conversations only, but the key of an older one still names its Agent.
  // A Gateway whose Agents are not known yet might have it as well.
  const gateways = roster.filter(({ connection }) => connection.backendKind === 'openclaw');
  if (gateways.some(({ agents }) => agents.length === 0)) return [];
  return gateways
    .filter(({ agents }) => agents.some(({ agent }) => agent.agentId === agentId))
    .map(({ connection }) => ({ connectionId: connection.id, agentId, sessionKey: key }));
}

function listedOwner({ connection, agents }: RosterConnectionGroup, key: string): SessionOwner[] {
  const holders = agents.filter(({ agent, sessions }) => (
    agent.mainSessionKey === key || sessions.some((session) => session.key === key)
  ));
  const named = agentIdFromSessionKey(key);
  const holder = holders.find(({ agent }) => agent.agentId === named) ?? holders[0];
  if (holder) return [{ connectionId: connection.id, agentId: holder.agent.agentId, sessionKey: key }];
  // OpenClaw also calls the main conversation of its main Agent just `main`.
  const main = key === 'main' && connection.backendKind === 'openclaw'
    ? agents.find(({ agent }) => agent.isMain)?.agent
    : undefined;
  return main ? [{ connectionId: connection.id, agentId: main.agentId, sessionKey: main.mainSessionKey }] : [];
}

/** Whether the active connection is still on its way to listing its conversations. Every failure ends it. */
export function isRosterSettling({ activeConnectionId, activeState, error, pausedConnectionIds, roster }: Pick<
  ConnectionRuntimeSnapshot,
  'activeConnectionId' | 'activeState' | 'error' | 'pausedConnectionIds' | 'roster'
>): boolean {
  if (!activeConnectionId || error || pausedConnectionIds?.includes(activeConnectionId)) return false;
  if (activeState !== 'ready') return activeState === 'idle' || activeState === 'connecting' || activeState === 'handshaking';
  return roster.find(({ connection }) => connection.id === activeConnectionId)?.source !== 'live';
}
