import type { BackendKind } from '@clawket/agent-protocol';
import { connectionSource } from '@clawket/inbox';
import { digest } from '@clawket/link/fingerprint';

const known = new Map<string, string>();

/** The id of a 3.x connection's source. The page never sees the connection id itself. */
export function sourceIdOf(connectionId: string): string {
  const id = known.get(connectionId) ?? connectionSource(digest(connectionId));
  known.set(connectionId, id);
  return id;
}

/**
 * Its Agents are persons, each with a standing conversation. A coding Agent has only conversations, most
 * in projects. Pi's Bridge cannot be asked: it calls its first conversation the main one.
 */
export const hasAssistants = (backendKind: BackendKind): boolean =>
  backendKind === 'openclaw' || backendKind === 'hermes' || backendKind === 'local-model';
