import { claudeCommand } from './executable.js';
import { isFresh } from './freshness.js';
import { execFile } from 'node:child_process';

export type ClaudeOwner = {
  sessionId: string;
  cwd: string;
  pid?: number;
  status: 'busy' | 'idle' | 'waiting' | 'unknown';
};
export type ClaudeOwnerSnapshot = { known: true; owners: ClaudeOwner[] } | { known: false; owners: [] };

/** Malformed or incomplete native evidence never means that a session is free. */
export function parseClaudeOwners(value: unknown): ClaudeOwnerSnapshot {
  if (!Array.isArray(value) || value.length > 1_000) return { known: false, owners: [] };
  const owners: ClaudeOwner[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || typeof row.sessionId !== 'string' || !row.sessionId
      || typeof row.cwd !== 'string' || !row.cwd) return { known: false, owners: [] };
    owners.push({ sessionId: row.sessionId, cwd: row.cwd,
      ...(Number.isSafeInteger(row.pid) && row.pid > 0 ? { pid: row.pid } : {}),
      status: ['busy', 'idle', 'waiting'].includes(row.status) ? row.status : 'unknown' });
  }
  return { known: true, owners };
}

/**
 * How long lists and activity may reuse one roster. Just above the phone's 15-second activity timer, so its
 * 15- and 30-second timers, and those of every other phone, are answered by one process start.
 */
const SHARED_MS = 20_000;
/** A failed read says nothing, so it is asked again sooner, but not by every caller in turn. */
const FAILED_MS = 5_000;
/**
 * How long an opened conversation may be shown as held by a program that was at work. That program can move on to
 * another conversation without exiting, which no process check shows; a client beside a running one reads every 1.4 s.
 */
const AT_WORK_MS = 10_000;

/** Whether the process still exists. Only a definite "no such process" counts as gone. */
function gone(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

/** Official read-only CLI roster; does not inspect credentials or terminate any process. */
export class ClaudeOwners {
  private pending?: Promise<ClaudeOwnerSnapshot>;
  private last?: { startedAt: number; endedAt: number; value: ClaudeOwnerSnapshot };
  constructor(private readonly executable: string, private readonly clientVersion?: string) {}

  /** Asks Claude Code now. Sending, changing a model, adopting a conversation and reusing a process decide on this only. */
  snapshot(): Promise<ClaudeOwnerSnapshot> {
    if (this.pending) return this.pending;
    const startedAt = Date.now();
    const request = new Promise<ClaudeOwnerSnapshot>(resolve => {
      const invocation = claudeCommand(this.executable, ['agents', '--json', '--all'], this.clientVersion);
      execFile(invocation.command, invocation.args, {
        env: invocation.env, timeout: 8_000, maxBuffer: 1024 * 1024, encoding: 'utf8', windowsHide: true,
      }, (error, stdout) => {
        if (error) { resolve({ known: false, owners: [] }); return; }
        try { resolve(parseClaudeOwners(JSON.parse(stdout))); }
        catch { resolve({ known: false, owners: [] }); }
      });
    });
    const attempt: Promise<ClaudeOwnerSnapshot> = request.then(value => {
      if (this.pending === attempt) { this.pending = undefined; this.last = { startedAt, endedAt: Date.now(), value }; }
      return value;
    });
    this.pending = attempt;
    return attempt;
  }

  /** What lists and activity show: one short-lived answer for every phone. Never evidence that a conversation is free. */
  async shared(): Promise<ClaudeOwnerSnapshot> {
    const last = this.last;
    return last && isFresh(last.endedAt, last.value.known ? SHARED_MS : FAILED_MS) ? last.value : this.snapshot();
  }

  /**
   * What an opened conversation shows. The phone's "I've closed it on my computer" reads the conversation again,
   * so an answer that keeps the reader out is confirmed now, unless its holder was at work moments ago and still runs.
   */
  async shownFor(sessionId: string): Promise<ClaudeOwnerSnapshot> {
    const askedAt = Date.now(), shared = await this.shared(), last = this.last;
    if (last && last.startedAt >= askedAt) return shared;
    const holders = shared.owners.filter(owner => owner.sessionId === sessionId);
    if (shared.known && !holders.length) return shared;
    const atWork = shared.known && last && isFresh(last.endedAt, AT_WORK_MS)
      && holders.every(owner => ['busy', 'waiting'].includes(owner.status) && !gone(owner.pid));
    return atWork ? shared : this.snapshot();
  }

  /** This Bridge's own process changed state; an earlier or unfinished answer would describe it wrongly. */
  forget(): void { this.pending = undefined; this.last = undefined; }
}
