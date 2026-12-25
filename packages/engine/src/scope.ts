import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { COMMANDS, Refused, type AgentId, type Command, type Params, type Scope } from '@clawket/inbox';

/** Who asks for something or listens: the owner at this computer, or a linked device. */
export interface Viewer {
  id: string;
  name: string;
  owner: boolean;
  write: boolean;
  scope: Scope;
}
/** What it is about. Without a folder it lies in none, so a device that is limited to folders does not see it. */
export interface Target {
  agent: AgentId;
  folder?: string;
}

const KEPT_FOR = 60_000;
const real = new Map<string, { path: string; until: number }>();

/** Where a folder really is. One that is gone keeps the place of its nearest parent that is there. */
function realFolder(folder: string): string {
  const known = real.get(folder);
  if (known && known.until > Date.now()) return known.path;
  const follow = (path: string): string => {
    try {
      return realpathSync.native(path);
    } catch {
      const parent = dirname(path);
      return parent === path ? path : join(follow(parent), basename(path));
    }
  };
  const path = follow(resolve(folder));
  if (real.size > 5000) real.clear();
  real.set(folder, { path, until: Date.now() + KEPT_FOR });
  return path;
}

const isInside = (folder: string, root: string): boolean =>
  folder === root || folder.startsWith(root.endsWith(sep) ? root : root + sep);

/** The one answer to whether a device may know that something exists. */
export function sees({ owner, scope }: Viewer, { agent, folder }: Target): boolean {
  if (owner || scope === 'all') return true;
  return scope.some((grant) => {
    if (grant.agent !== agent) return false;
    if (!grant.roots) return true;
    if (!folder) return false;
    const place = realFolder(folder);
    return grant.roots.some((root) => isInside(place, realFolder(root)));
  });
}

/** Whether it may see anything of an Agent at all. */
export const seesAgent = ({ owner, scope }: Viewer, agent: AgentId): boolean =>
  owner || scope === 'all' || scope.some((grant) => grant.agent === agent);

/** Throws unless a device of this kind may run the command. What the command is about is `sees`. */
export function allow<C extends Command>(viewer: Viewer, name: C, params: Params<C>): void {
  const { who } = COMMANDS[name];
  if (viewer.owner) return;
  if (who === 'owner') throw new Refused({ say: 'error.ownerOnly' });
  if (viewer.write) return;
  const { open, what } = params as { open?: unknown; what?: unknown };
  // Two rules that the table cannot say.
  const isExtra = (name === 'mark' && what !== 'read') || (name === 'models' && open !== undefined);
  if (who === 'write' || isExtra) throw new Refused({ say: 'error.viewOnly' });
}
