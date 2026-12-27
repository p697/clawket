import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { engineHome, readFields } from './home';
import { lookout } from './loopback';
import { newOwner, releaseLock, takeLock } from './owner/lock';
import { VersionedFile, writeWhole } from './store/files';
import { VERSION } from './version';

export type Mode = 'on' | 'off' | 'stopped';

/** No side effects. Even a newer config can never override the explicit off marker. */
export function engineMode(home = engineHome()): Mode {
  if (existsSync(join(home, 'off'))) return 'off';
  const saved = readFields(join(home, 'config.json'));
  return saved?.enabled === true && saved.min === 1 ? 'on' : 'stopped';
}

/** The only settings also needed while the engine does not run. The service only reads them. */
export function setEngineMode(mode: Mode, home = engineHome()): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const marker = join(home, 'off');
  if (mode === 'off') writeWhole(marker, '');
  const file = new VersionedFile(join(home, 'config.json'), { v: 1, min: 1 }, data => typeof data.enabled === 'boolean');
  try { file.write({ enabled: mode === 'on' }); } finally { file.end(); }
  if (mode === 'on' && existsSync(marker)) unlinkSync(marker);
}

// Deliberately keep Agent history, CLI settings, unrelated files and any previous archives.
const RESET = /^(?:(?:identity|devices|state|queue|receipts|pi|hermes)\.json(?:\.bak)?(?:\.broken-[\d-]+)?|(?:owner|bridge)\.token|endpoint\.json|handover\.json|uploads|thumbs|claude-code|codex|deepseek-harness|openclaw)$/;

/** Keep the previous data together for recovery. Never move the folder itself or work without the owner lock. */
export async function archiveEngine(home = engineHome()): Promise<string> {
  if (engineMode(home) !== 'off') throw new Error('Turn the engine off first.');
  const me = await newOwner('terminal', VERSION);
  const { owner, isGone, reached } = await lookout(home)();
  if (reached || (owner && !isGone) || !await takeLock(home, me, owner)) throw new Error('The engine is still running.');
  try {
    const dir = mkdtempSync(join(home, 'reset-'));
    const entries = readdirSync(home).filter(name => RESET.test(name));
    const moved: string[] = [];
    try {
      for (const name of entries) {
        renameSync(join(home, name), join(dir, name));
        moved.push(name);
      }
    } catch (error) {
      for (const name of moved.reverse()) renameSync(join(dir, name), join(home, name));
      throw error;
    }
    return dir;
  } finally { await releaseLock(home, me); }
}
