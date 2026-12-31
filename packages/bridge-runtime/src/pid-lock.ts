import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { processStartedAt } from './process-start.js';

/**
 * Codex and Pi locks hold a bare PID, which released Bridges must stay able to read. The start time of
 * that process lies beside the lock, because after a power cut the number may belong to another program.
 */
const startPath = (lockPath: string) => `${lockPath}.start`;

/** Only for the process that has just created the lock. */
export function recordLockOwner(lockPath: string): void {
  const startedAt = processStartedAt(process.pid);
  try { if (startedAt) writeFileSync(startPath(lockPath), JSON.stringify({ pid: process.pid, startedAt }), { mode: 0o600 }); }
  catch { /* The lock itself holds; only a reused number would go unnoticed. */ }
}

export function forgetLockOwner(lockPath: string): void {
  try { rmSync(startPath(lockPath), { force: true }); } catch { /* It names a PID, so it proves nothing about a later owner. */ }
}

/**
 * Whether `pid` provably runs another program than the one that took the lock. False whenever that is
 * unknown, as for the lock of an older Bridge or on Windows. `startedAt` is the one a lock carries itself.
 */
export function lockOwnerReplaced(lockPath: string, pid: number, startedAt?: unknown): boolean {
  let recorded = startedAt;
  if (recorded === undefined) {
    try {
      const start = JSON.parse(readFileSync(startPath(lockPath), 'utf8')) as { pid?: unknown; startedAt?: unknown } | null;
      if (start?.pid === pid) recorded = start.startedAt;
    } catch { /* Nothing recorded. */ }
  }
  if (typeof recorded !== 'string') return false;
  const current = processStartedAt(pid);
  return current !== undefined && current !== recorded;
}
