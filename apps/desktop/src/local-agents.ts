import { identity, isGateway, type Agent } from './model';
import { isMirror } from './inbox';

// Reuse the exact discovered scope. Never turn a project into device access,
// start an existing owner again, or pick a directory on the user's behalf.
export function startable(agents: Agent[]) {
  return agents.filter(a => !a.machine && !a.remoteGroup && a.installed && !a.connected &&
    !a.reconnecting && a.id !== 'pi' && (!a.issue || a.issue === 'stopped'));
}

export type ManualStart = Pick<Agent, 'id' | 'backend'>;

export function needsFolder(a: Agent) {
  return a.backend === 'pi' && a.id === 'pi' && !a.project && !a.connected;
}

// Discovery can find local OpenClaw settings without finding a usable
// authentication method. It doesn't establish that a CLI is available.
export function needsGatewaySetup(a: Agent, issue = a.issue) {
  return a.backend === 'openclaw' && issue === 'sign_in_required' && a.installed &&
    !a.connected && !a.machine && !a.remoteGroup;
}

// Only remind people about steps visible at first setup. A refresh may
// resolve a step, but shouldn't add another product or revive a closed one.
export function manualStarts(agents: Agent[], original?: ManualStart[]) {
  const here = agents.filter(a => !a.machine && !a.remoteGroup);
  const hasPi = here.some(a => a.backend === 'pi' && a.connected);
  return here.filter(a => {
    if (!a.installed || a.connected || a.reconnecting || (needsFolder(a) && hasPi)) return false;
    if (original) return original.some(item => item.id === a.id && item.backend === a.backend);
    return needsFolder(a) || a.issue === 'sign_in_required' || a.issue === 'approval_required';
  });
}

export async function startLocal(agents: Agent[], start: (id: string) => Promise<unknown>) {
  const failures = new Map<string, unknown>();
  for (const agent of startable(agents)) {
    // One owner at a time. A refusal is local to that Agent. The fresh
    // inventory, not the return value of start, determines what is usable.
    try {
      await start(agent.id);
    } catch (error) {
      failures.set(agent.id, error);
    }
  }
  return failures;
}

// A single successful start must not obscure a refusal on another scope.
// Prefer the new inventory. A failed attempt can still report a more
// specific reason than a subsequent "stopped" inventory.
export function remainingStarts(
  requested: Agent[],
  fresh: Agent[],
  failures: Map<string, unknown>,
  code: (failure: unknown) => string | undefined,
) {
  const issues = new Map<string, string>();
  for (const a of requested) {
    const current = fresh.find(b => b.id === a.id && !b.machine && !b.remoteGroup);
    if (current?.connected && !current.issue) continue;
    const issue = current?.issue;
    issues.set(a.id, (issue && issue !== 'stopped' ? issue : code(failures.get(a.id))) || 'unavailable');
  }
  return issues;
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
