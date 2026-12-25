import { itemKey, innerKey, scopedId, type Access } from '@clawket/inbox';

import type { RosterConnectionGroup } from '../connection';
import type { ManualSessionEntry } from '../services/manual-sessions';
import { canUseAgent, canUseConnection, isGraceActive, type Entitlement } from '../utils/pro';
import { hasAssistants, sourceIdOf } from './ids';

export interface AccessInputs {
  /** The subscription or the free connection is not known yet. */
  loading: boolean;
  entitlement: Entitlement;
  canAdd: boolean;
  /** When the free connection may be changed again. */
  nextSwitch?: number;
  roster: readonly RosterConnectionGroup[];
  /** Conversations made in the app stay open. */
  manualSessions: readonly ManualSessionEntry[];
}

/** What this account may open, from the same functions as the 3.x interface. */
export function accessOf({ loading, entitlement, canAdd, nextSwitch, roster, manualSessions }: AccessInputs): Access {
  const grace = isGraceActive(entitlement);
  const full = entitlement.isPro || grace;
  return {
    ...(loading ? { loading: true as const } : {}),
    full,
    ...(grace && !entitlement.isPro ? { graceUntil: entitlement.graceUntil! } : {}),
    ...(nextSwitch === undefined ? {} : { nextSwitch }),
    canAdd,
    rules: full ? [] : roster.flatMap((group) => rulesOf(group, entitlement, manualSessions)),
  };
}

function rulesOf(
  { connection, agents }: RosterConnectionGroup,
  entitlement: Entitlement,
  manualSessions: readonly ManualSessionEntry[],
): Access['rules'] {
  if (!canUseConnection(connection, entitlement)) return [];
  const source = sourceIdOf(connection.id);
  // A coding Agent has no main conversation to keep free, so all of its conversations are.
  if (!hasAssistants(connection.backendKind)) return [{ source, level: 'open' }];
  return agents.filter(({ agent }) => canUseAgent(agent, connection, entitlement)).flatMap(({ agent }) => {
    const person = scopedId(source, agent.agentId);
    const keys = manualSessions
      .filter((entry) => entry.connectionId === connection.id && entry.agentId === agent.agentId)
      .map(({ key }) => itemKey(source, innerKey(connection.backendKind, key)));
    return [
      { source, person, main: true as const, level: 'open' as const },
      ...(keys.length ? [{ source, person, keys, level: 'open' as const }] : []),
      { source, person, level: 'preview' as const },
    ];
  });
}
