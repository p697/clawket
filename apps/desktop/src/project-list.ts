import type { RecipientLabel } from '../../mobile/src/chat/recipientLabels';
import { projectLabels } from '../../mobile/src/chat/projectLabels';
import { listTitle, projectBasename } from './inbox';
import type { Agent, Project, Thread } from './model';

// Only the existing local Codex and Claude directory hashes share a scope.
// Peer projects belong to their own connection even on a matching hash.
export function projectKey(agent: Agent, id: string) {
  const shared = !agent.machine && ['codex', 'claude-code'].includes(agent.backend) && /^[a-f0-9]{32}$/.test(id);
  return JSON.stringify([shared ? 'local-directory' : agent.id, id]);
}

export type ProjectItem = {
  name: string;
  label: string;
  ordinal?: number;
  hint?: string;
  hintOrdinal?: number;
};

// The sidebar only knows projects with visible history. Extra choices from
// the selected Agent's create menu must never renumber those projects.
export function projectItems(
  visible: Thread[],
  lookup: (t: Thread) => Agent,
  conversations: ReadonlyMap<Thread, RecipientLabel>,
  creating?: Agent,
) {
  const items = new Map<string, ProjectItem>();
  const add = (agent: Agent, project: Project) => {
    const key = projectKey(agent, project.id);
    const name = [projectBasename(project.name) || '项目', agent.machine].filter(Boolean).join(' · ');
    if (!items.has(key)) items.set(key, { name, label: name });
    return items.get(key)!;
  };
  for (const t of visible) {
    if (!t.project) continue;
    const agent = lookup(t);
    const item = add(agent, t.project);
    if ((!creating || t.id === creating.id) && !item.hint) {
      const title = listTitle(t, agent).trim();
      if (title && !/[\\/]/.test(title)) {
        item.hint = title;
        item.hintOrdinal = conversations.get(t)?.ordinal;
      }
    }
  }
  const history = new Set(items.keys());
  if (creating) for (const project of creating.projects) add(creating, project);
  const labels = projectLabels(items, history);
  for (const [id, item] of items) {
    const label = labels.get(id)!;
    item.ordinal = label.ordinal;
    item.label = label.text;
    if (!item.ordinal) {
      delete item.hint;
      delete item.hintOrdinal;
    }
  }
  return items;
}
