import { identity, isGateway, type Agent } from './model';
import { isMirror } from './inbox';

// Reuse the exact discovered scope. Never turn a project into device access,
// start an existing owner again, or pick a directory on the user's behalf.
export function startable(agents: Agent[]) {
  return agents.filter(a => !a.machine && !a.remoteGroup && a.installed && !a.connected &&
    !a.reconnecting && a.id !== 'pi' && (!a.issue || a.issue === 'stopped'));
}

export async function startLocal(agents: Agent[], start: (id: string) => Promise<unknown>) {
  for (const agent of startable(agents)) {
    // One owner at a time. A refusal is local to that Agent. The fresh
    // inventory, not the return value of start, determines what is usable.
    try { await start(agent.id); } catch { /* continue with independent owners */ }
  }
}

// A suggested, reviewable set of exact conversations. Never grant an
// entire history or use a fallback session for a missing direct contact.
export function webSelection(agents: Agent[]) {
  const scopes: string[] = [];
  for (const a of agents) {
    if (!a.connected || a.machine || a.remoteGroup || a.reconnecting || a.issue) continue;
    const rows = a.sessions.filter(t => t.id === a.id && !isMirror(t, a));
    const row = isGateway(a) ? rows.find(t => t.direct === 'main')
      : rows.sort((x, y) => y.updated - x.updated)[0];
    if (row) scopes.push(identity(row));
  }
  return scopes.length <= 12 ? scopes : [];
}
