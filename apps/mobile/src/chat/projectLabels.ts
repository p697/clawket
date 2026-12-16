import { HUMAN_SESSION_KINDS, type ProjectDescriptor, type SessionDescriptor } from '@clawket/agent-protocol';
import { numberedLabel, recipientLabels, type RecipientLabel } from './recipientLabels';

/** The caller supplies a single authorized scope and its display names. A
 * folder visible only when creating a chat comes after folders with history.
 * Ordering uses private keys. Labels contain no key or directory path. */
export function projectLabels(items: ReadonlyMap<string, { name: string }>, history: ReadonlySet<string>) {
  const labels = recipientLabels([...items.keys()], id => items.get(id)!.name, () => '',
    id => (history.has(id) ? '0' : '1') + id);
  const result = new Map<string, RecipientLabel>();
  for (const [id, { name }] of items) {
    const ordinal = labels.get(id)?.ordinal;
    result.set(id, { text: numberedLabel(name, ordinal), ordinal });
  }
  return result;
}

type ProjectSession = Pick<SessionDescriptor, 'connectionId' | 'agentId' | 'kind' | 'archived' | 'project'>;

/** Phone pickers belong to the current Agent on one connection. Reuse the
 * roster before filtering or sorting. Only an open picker has extra choices. */
export function sessionProjectLabels(
  owner: Pick<ProjectSession, 'connectionId' | 'agentId'>,
  sessions: readonly ProjectSession[],
  choices: readonly ProjectDescriptor[] = [],
) {
  const items = new Map<string, ProjectDescriptor>();
  for (const session of sessions) {
    if (session.connectionId !== owner.connectionId || session.agentId !== owner.agentId
      || session.archived || !HUMAN_SESSION_KINDS.has(session.kind)) continue;
    if (session.project) items.set(session.project.id, session.project);
  }
  const history = new Set(items.keys());
  for (const project of choices) items.set(project.id, project);
  return projectLabels(items, history);
}
