import type { AgentAdapter, AgentDescriptor } from '@clawket/agent-protocol';

// Connection-internal discovery. Callers of AgentAdapter.listAgents still get
// the fully resolved list. A roster can use routing data before optional labels.
export type RosterAgents = Readonly<{
  agents: AgentDescriptor[];
  identities?: Promise<AgentDescriptor[]>;
}>;

export function hasRosterProfiles(
  adapter: AgentAdapter,
): adapter is AgentAdapter & { listRosterAgents(refresh: boolean): Promise<RosterAgents> } {
  return 'listRosterAgents' in adapter && typeof adapter.listRosterAgents === 'function';
}

export function readRosterAgents(adapter: AgentAdapter, refresh = false): Promise<RosterAgents> {
  if (hasRosterProfiles(adapter)) return adapter.listRosterAgents(refresh);
  return adapter.listAgents().then(agents => ({ agents }));
}
