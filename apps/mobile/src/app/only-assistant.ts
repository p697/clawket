import type { ConnectionRuntimeSnapshot } from '../connection';
import { hasAssistants } from '../inbox-source/ids';
import type { RootStackParamList } from '../navigation/root-stack';

/** The conversation with the user's only assistant, when that is all this phone is connected to. */
export function onlyAssistant(
  { connections, roster }: Pick<ConnectionRuntimeSnapshot, 'connections' | 'roster'>,
  canAccess: (connectionId: string, agentId: string) => boolean,
): RootStackParamList['Thread'] | undefined {
  const [connection] = connections;
  if (!connection || connections.length > 1 || !hasAssistants(connection.backendKind)) return undefined;
  const group = roster.find((entry) => entry.connection.id === connection.id);
  const agent = group?.agents.length === 1 ? group.agents[0]?.agent : undefined;
  if (!agent || !canAccess(connection.id, agent.agentId)) return undefined;
  return {
    connectionId: connection.id, agentId: agent.agentId, sessionKey: agent.mainSessionKey, from: 'roster',
    ...(group?.source !== 'live' ? { cachedEntry: true } : {}),
  };
}
