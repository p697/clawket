import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * When a process started, exactly as the operating system reports it: an opaque
 * text that never changes while that process lives, so a different text under
 * the same number is another program. Undefined where it cannot be read quickly
 * (Windows) or at all; nothing may be concluded from that.
 */
export function processStartedAt(pid: number): string | undefined {
  try {
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // Field 22, counted after the command name: that is in parentheses and may contain spaces and parentheses.
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      return boot && /^\d+$/.test(ticks) ? `${boot}:${ticks}` : undefined;
    }
    if (process.platform === 'darwin') {
      // A fixed language and time zone, so every process writes the same text.
      const text = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
        env: { LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8', timeout: 2_000, stdio: ['ignore', 'pipe', 'ignore'],
      });
      return text.trim().replace(/\s+/g, ' ') || undefined;
    }
  } catch { /* Gone, or not readable. */ }
  return undefined;
}
