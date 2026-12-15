import type { RosterConnectionGroup } from '../connection';
import { recipientLabels } from './recipientLabels';

export function rosterAgentKey(connectionId: string, agentId: string): string {
  return JSON.stringify([connectionId, agentId]);
}

/** Use the same visible Agent roster before filtering, sorting or picking a
 * conversation. A saved copy of the same Agent never takes another number. */
export function rosterAgentLabels(groups: readonly RosterConnectionGroup[]) {
  const names = new Map<string, string>();
  for (const { connection, agents } of groups) {
    for (const { agent } of agents) {
      if (agent.connectionId !== connection.id) continue;
      const key = rosterAgentKey(connection.id, agent.agentId);
      if (!names.has(key)) names.set(key, agent.name);
    }
  }
  const labels = recipientLabels([...names.keys()], key => names.get(key)!, () => '', key => key);
  return (connectionId: string, agentId: string) => {
    const key = rosterAgentKey(connectionId, agentId);
    const ordinal = labels.get(key)?.ordinal;
    return ordinal ? { name: names.get(key)!, ordinal } : undefined;
  };
}

export function rosterAgentNumbers(groups: readonly RosterConnectionGroup[]) {
  const labelFor = rosterAgentLabels(groups);
  return (connectionId: string, agentId: string) => labelFor(connectionId, agentId)?.ordinal;
}

export function numberedAgent(name: string, number?: number): string {
  return number ? `${name} #${number}` : name;
}
