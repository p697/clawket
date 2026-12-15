import type { AgentAdapter, AgentDescriptor } from '@clawket/agent-protocol';

// Connection-internal discovery. Callers of AgentAdapter.listAgents still get
// the fully resolved list. A roster can use routing data before optional labels.
export type RosterAgents = Readonly<{
  agents: AgentDescriptor[];
  identities?: Promise<AgentDescriptor[]>;
}>;

export function readRosterAgents(
  adapter: AgentAdapter & { listRosterAgents?: (refresh: boolean) => Promise<RosterAgents> },
  refresh = false,
): Promise<RosterAgents> {
  if ('listRosterAgents' in adapter && adapter.listRosterAgents) return adapter.listRosterAgents(refresh);
  return adapter.listAgents().then(agents => ({ agents }));
}
