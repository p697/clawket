import type { SessionUpdate } from '@clawket/agent-protocol';

import type { LiveRuns } from './live';

/** A run nobody hears of holds up the next message no longer than this. */
const UNHEARD_LIMIT_MS = 30_000;
/** Before that a history without a run may only be one that does not know of it yet. */
const REGISTERED_WITHIN_MS = 5_000;

interface Hold {
  /** Known with the answer. Absent while the message is on its way. */
  runId?: string;
  at: number;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Conversations a message of this phone has just gone to. The Agent's own word that a run began takes a moment,
 * and until then the conversation must not look free: a second message would meet the first.
 */
export class Taken {
  private readonly holds = new Map<string, Hold>();
  /** The run that was heard to end well, for conversations where nothing has been sent and no other run seen since. */
  private readonly well = new Map<string, string>();

  constructor(
    private readonly live: LiveRuns,
    private readonly now: () => number,
    private readonly freed: (session: string) => void,
  ) {}

  has = (session: string): boolean => this.holds.has(session);

  hasEndedWell(session: string): boolean {
    return this.well.has(session);
  }

  /** Something runs there, whoever says so. Empty while its name is not known. The good end of another run is history. */
  met(session: string, runId: string): void {
    if (this.well.get(session) !== runId) this.well.delete(session);
  }

  /** The run of a message that was taken, while nothing else tells of it. */
  runId(session: string): string | undefined {
    return this.holds.get(session)?.runId;
  }

  /** The message is on its way. */
  begin(session: string): void {
    this.well.delete(session);
    this.holds.set(session, { at: this.now() });
  }

  /** The Agent took it. What this phone has heard of the run by now is worth more. */
  accepted(session: string, runId: string): void {
    if (this.live.read(session) || this.live.isOver(session, runId)) {
      this.free(session);
      return;
    }
    const timer = setTimeout(() => this.free(session), UNHEARD_LIMIT_MS);
    this.holds.set(session, { runId, at: this.now(), timer });
  }

  /** The answer is in. Without an acceptance nothing runs there because of it. */
  settled(session: string): void {
    if (this.holds.get(session)?.runId === undefined) this.free(session);
  }

  /** The computer does not know the run any more. */
  over(session: string, runId: string): void {
    if (this.holds.get(session)?.runId === runId) this.free(session);
  }

  private free(session: string): void {
    const hold = this.holds.get(session);
    if (!hold) return;
    clearTimeout(hold.timer);
    this.holds.delete(session);
    this.freed(session);
  }

  /** Called before `LiveRuns` takes the update over. */
  observe(session: string, update: SessionUpdate): void {
    if (update.type === 'run_started') this.well.delete(session);
    if (update.type === 'run_finished' && update.stopReason === 'end_turn') this.well.set(session, update.runId);
    const runId = this.holds.get(session)?.runId;
    if (runId === undefined) return;
    if (update.type === 'run_started' || (update.type === 'run_finished' && update.runId === runId)) this.free(session);
  }

  /** The history, asked for at `askedAt`, knows of no run. */
  idle(session: string, askedAt: number): void {
    const hold = this.holds.get(session);
    if (hold?.runId !== undefined && hold.at + REGISTERED_WITHIN_MS <= askedAt) this.free(session);
  }

  /** A new socket: only its list says what runs. A message whose answer is not in yet stays on its way. */
  gap(): void {
    this.well.clear();
    for (const [session, { runId, timer }] of this.holds) {
      if (runId === undefined) continue;
      clearTimeout(timer);
      this.holds.delete(session);
    }
  }

  clear(): void {
    this.gap();
    this.holds.clear();
  }
}
