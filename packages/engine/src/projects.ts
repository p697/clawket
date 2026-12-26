import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Places } from './list';

const canonical = (folder: string): string => {
  try { return realpathSync.native(folder); } catch { return resolve(folder); }
};

function smallFile(path: string): string {
  const info = lstatSync(path);
  return info.isFile() && info.size < 4096 ? readFileSync(path, 'utf8').trim() : '';
}

/** Require Git's reciprocal pointer. A .git file supplied by a project cannot name an unrelated folder. */
function projectRoot(folder: string): string {
  try {
    const marker = join(folder, '.git');
    const target = /^gitdir:\s*(.+)$/.exec(smallFile(marker))?.[1];
    if (!target) return folder;
    const checkout = resolve(folder, target);
    const worktrees = dirname(checkout);
    const repository = dirname(worktrees);
    if (basename(worktrees) !== 'worktrees' || basename(repository) !== '.git') return folder;
    const back = smallFile(join(checkout, 'gitdir'));
    if (!back || canonical(resolve(checkout, back)) !== canonical(marker)) return folder;
    return canonical(dirname(repository));
  } catch { return folder; }
}

/** Folders remain the authority for access. Projects only group the rows. */
export class Projects implements Places {
  private readonly loose: string[];
  private readonly known = new Map<string, { at: number; project: ReturnType<Places['of']> }>();

  constructor(private readonly user: string, loose: string) {
    this.loose = [loose, join(user, 'Clawket', 'Chats'), join(user, 'Documents', 'Clawket', 'Chats'), join(user, 'Documents', 'Codex')].map(canonical);
  }

  of(folder: string): ReturnType<Places['of']> {
    if (!isAbsolute(folder)) return;
    const now = Date.now();
    const cached = this.known.get(folder);
    if (cached && now - cached.at < 60_000) return cached.project;
    const root = projectRoot(canonical(folder));
    const group = root === this.user || this.loose.some(dir => {
      const path = relative(dir, root);
      return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
    });
    const project = group ? undefined : {
      id: createHash('sha256').update(root).digest('hex').slice(0, 16), path: root, root, name: basename(root) || root,
    };
    if (this.known.size >= 10000) this.known.clear();
    this.known.set(folder, { at: now, project });
    return project;
  }
}
