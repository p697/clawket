import { agentIdFromSessionKey } from '../chat/agentActivity';
import type { ConnectionRuntimeSnapshot, RosterConnectionGroup } from '../connection';

export type SessionOwner = Readonly<{ connectionId: string; agentId: string; sessionKey: string }>;

/**
 * The connections that list the conversation a link names, at most one entry for each.
 *
 * A link carries only the key, and two computers can use the same one, so the
 * caller opens it for exactly one owner and never picks among several. A key that
 * no connection lists has no owner, even if it names an Agent this phone knows:
 * the conversation may be deleted, or belong to a computer that was removed.
 */
export function findSessionOwners(roster: ReadonlyArray<RosterConnectionGroup>, key: string): SessionOwner[] {
  return roster.flatMap((group) => listedOwner(group, key));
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
