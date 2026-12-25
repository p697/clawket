import { execFile, execFileSync } from 'node:child_process';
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

/** Unix milliseconds of a start time as `ps` writes it in UTC (`Thu Dec 24 10:37:38 2026`), exact to the second. */
export function startTime(text: unknown): number | undefined {
  const at = typeof text === 'string' && /^\w{3} \w{3} +\d/.test(text) ? Date.parse(`${text} UTC`) : NaN;
  return Number.isFinite(at) ? at : undefined;
}

/**
 * `startTime` of several processes from one `ps`. A process missing from the answer is gone or cannot be read
 * (Windows); nothing may be concluded from that.
 */
export function processStartTimes(pids: readonly number[]): Promise<Map<number, number>> {
  if (!pids.length || process.platform === 'win32') return Promise.resolve(new Map());
  return new Promise(resolve => {
    execFile('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], {
      env: { PATH: '/bin:/usr/bin', LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8', timeout: 2_000,
    }, (_error, stdout) => {
      const rows = String(stdout ?? '').split('\n').map(line => /^\s*(\d+)\s+(.+?)\s*$/.exec(line));
      resolve(new Map(rows.flatMap(row => { const at = startTime(row?.[2]); return at === undefined ? [] : [[Number(row![1]), at]]; })));
    });
  });
}
