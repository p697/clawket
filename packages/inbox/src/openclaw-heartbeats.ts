import type { SessionHistory } from '@clawket/agent-protocol';

type Heartbeat = { sessionKey?: string; endedAt?: number };

/** The connection forgets them all when it drops, so only heartbeats that never ended add up. */
const MAX_HEARTBEATS = 64;

/**
 * The heartbeats of one connection. OpenClaw counts them as active runs in its
 * session list and its history, usually without naming the run, while only the
 * live events say what they are.
 */
export class OpenClawHeartbeats {
  private readonly known = new Map<string, Heartbeat>();
  /** By conversation, the active run the history last reported: its ID, or null when it had none. */
  private readonly reported = new Map<string, string | null>();

  /** True when the history already passed this heartbeat off as a run, once for each. */
  public observe(runId: string, sessionKey: string | undefined, ended: boolean): boolean {
    let heartbeat = this.known.get(runId);
    const isNew = !heartbeat;
    if (!heartbeat) {
      heartbeat = { sessionKey };
      this.known.set(runId, heartbeat);
      if (this.known.size > MAX_HEARTBEATS) this.known.delete(this.known.keys().next().value!);
    }
    if (ended) heartbeat.endedAt ??= Date.now();
    if (!isNew || !sessionKey) return false;
    const run = this.reported.get(sessionKey);
    if (run === undefined || (run !== null && run !== runId)) return false;
    this.reported.delete(sessionKey);
    return true;
  }

  /** Whether a heartbeat was running in this conversation at any time since `askedAt`. */
  public explains(sessionKey: string, askedAt: number): boolean {
    return [...this.known.values()].some((heartbeat) => (
      heartbeat.sessionKey === sessionKey && (heartbeat.endedAt ?? askedAt) >= askedAt
    ));
  }

  /** The history without a heartbeat for an active run. `askedAt` is when it was requested. */
  public correct(history: SessionHistory, askedAt: number): SessionHistory {
    const runId = history.activeRun?.runId;
    if (history.hasActiveRun && (runId ? this.known.has(runId) : this.explains(history.key, askedAt))) {
      const { activeRun: _heartbeat, ...rest } = history;
      return { ...rest, hasActiveRun: false };
    }
    if (history.hasActiveRun) this.reported.set(history.key, runId ?? null);
    else this.reported.delete(history.key);
    return history;
  }

  public clear(): void {
    this.known.clear();
    this.reported.clear();
  }
}
