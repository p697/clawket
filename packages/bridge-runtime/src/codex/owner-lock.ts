import { lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { forgetLockOwner, lockOwnerReplaced, recordLockOwner } from '../pid-lock.js';
import { isSameFile } from '../same-file.js';

/** Preserve the legacy PID file while serializing recovery of a dead writer. */
export function acquireCodexOwnerLock(path: string): () => void {
  const owner = String(process.pid);
  const create = () => writeFileSync(path, owner, { flag: 'wx', mode: 0o600 });
  try { create(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const recoveryPath = path + '.recovery', recovery = randomUUID();
    try { writeFileSync(recoveryPath, recovery, { flag: 'wx', mode: 0o600 }); }
    catch { throw new Error('Codex owner recovery is already in progress'); }
    try {
      const prior = lstatSync(path, { bigint: true });
      if (!prior.isFile() || prior.nlink !== 1n || prior.size > 32) throw new Error('Invalid Codex owner lock');
      const text = readFileSync(path, 'utf8');
      if (!/^[1-9]\d{0,9}$/.test(text)) throw new Error('Invalid Codex owner lock');
      try { process.kill(Number(text), 0); throw new Error('This Codex project is already managed by another Bridge'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH' && !lockOwnerReplaced(path, Number(text))) throw error; }
      const current = lstatSync(path, { bigint: true });
      if (!isSameFile(current, prior) || readFileSync(path, 'utf8') !== text) {
        throw new Error('Codex owner changed during recovery');
      }
      forgetLockOwner(path); unlinkSync(path); create();
    } finally {
      try { if (readFileSync(recoveryPath, 'utf8') === recovery) unlinkSync(recoveryPath); } catch { /* Fail closed. */ }
    }
  }
  recordLockOwner(path);
  const acquired = lstatSync(path, { bigint: true });
  return () => {
    try {
      const current = lstatSync(path, { bigint: true });
      if (isSameFile(current, acquired) && readFileSync(path, 'utf8') === owner) { forgetLockOwner(path); unlinkSync(path); }
    } catch { /* Never remove a replacement owner's lock. */ }
  };
}
