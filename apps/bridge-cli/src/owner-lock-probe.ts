import { lstatSync, readFileSync } from 'node:fs';
import { lockOwnerReplaced } from '@clawket/bridge-runtime';

/** Called only after ECONNREFUSED. The runtime rechecks/acquires the lock itself. */
export function ownerLockBlocksStart(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024) return true;
    const owner = lockOwner(readFileSync(path, 'utf8'));
    if (!owner) return true;
    try { process.kill(owner.pid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; }
    return !lockOwnerReplaced(path, owner.pid, owner.startedAt);
  } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

/** Codex and Pi record a bare PID; the others record `{ pid, nonce, startedAt? }`. Anything else is malformed. */
function lockOwner(text: string): { pid: number; startedAt?: unknown } | null {
  if (/^[1-9]\d{0,9}$/.test(text)) return { pid: Number(text) };
  if (!text.startsWith('{')) return null;
  try {
    const { pid, startedAt } = JSON.parse(text);
    return Number.isSafeInteger(pid) && pid > 0 ? { pid, startedAt } : null;
  } catch { return null; }
}
