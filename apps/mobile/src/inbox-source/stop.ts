import type { BackendKind, Capabilities, SessionHistory } from '@clawket/agent-protocol';

import { takesMessage } from '../chat/inbox-rows';
import type { SourceBroker } from './broker';
import type { InUse } from './conversation';
import type { LiveRuns } from './live';
import type { Post } from './post';
import type { QueueRunner } from './queue-runner';
import { JUST_FINISHED, refuse, UNCERTAIN, whyRunRefused } from './refusals';
import type { SendReport } from './report';
import type { Rows } from './rows';
import type { Taken } from './taken';

/** The last event of a run can get lost. Then only its history knows that it is over. */
const LOOK_AGAIN_MS = 5_000;
/** Its newest messages. What is asked for is whether something still runs. */
const NEWEST = 12;

export interface StopDeps {
  backend: BackendKind;
  connectionId: string;
  broker: Pick<SourceBroker, 'withActive'>;
  capabilities: () => Capabilities;
  inUse: () => InUse | null;
  live: LiveRuns;
  post: Post;
  rows: Rows;
  runner: QueueRunner;
  taken: Taken;
  told: (session: string, history: SessionHistory) => void;
  /** A conversation is free that did not look so. */
  moved: () => void;
  report: SendReport;
}

/** Stops the run in progress, and what waits does not go out by itself after it. */
export class Stop {
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: StopDeps) {}

  async stop({ key }: { key: string }): Promise<Record<string, never>> {
    const { backend, broker, capabilities, connectionId, post, report, rows, runner } = this.deps;
    const { descriptor, session } = post.row(key);
    const names = post.names(post.row(key));
    if (descriptor && !takesMessage(descriptor, capabilities().sessionBranch === true)) {
      return refuse({ say: 'error.runsIn', with: { app: names.app } });
    }
    report.chatAbortTapped({ backend });
    runner.hold(session, 'abort');
    // Its run has no name before the answer is in, and a stop without one could meet nothing yet.
    if (!this.runOf(key)) await post.settled(session);
    const stopped = await broker.withActive(connectionId, async (loan) => {
      const runId = this.runOf(key) ?? refuse(JUST_FINISHED);
      const stopping = loan.adapter.cancel(rows.scopeOf(post.row(key)).key, runId || undefined);
      loan.written();
      await stopping.catch((error: unknown) => {
        const why = whyRunRefused(error, names) ?? UNCERTAIN;
        if (why === JUST_FINISHED) this.over(session, runId);
        return refuse(why);
      });
      return runId;
    }, { errand: 'urgent' });
    this.lookAgain(session, stopped);
    return {};
  }

  clear(): void {
    this.timers.forEach(clearTimeout);
    this.timers.clear();
  }

  /** The computer knows of no such run any more, so its end got lost. */
  private over(session: string, runId: string): void {
    const { live, moved, taken } = this.deps;
    if (runId) live.end(session, runId);
    else live.idle(session);
    taken.over(session, runId);
    moved();
  }

  /** Empty while the run is known without a name. */
  private runOf(key: string): string | undefined {
    const { post, rows, taken } = this.deps;
    const row = post.row(key);
    return rows.runOf(row) || taken.runId(row.session) || rows.runOf(row);
  }

  private lookAgain(session: string, runId: string): void {
    // Every read may start the program of this Agent.
    if (this.deps.backend === 'claude-code') return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.look(session, runId).catch(() => undefined);
    }, LOOK_AGAIN_MS);
    this.timers.add(timer);
  }

  private async look(session: string, runId: string): Promise<void> {
    const { inUse, live, rows, told } = this.deps;
    const isShown = () => {
      const now = live.read(session)?.runId;
      return now !== undefined && (!runId || now === runId);
    };
    const row = rows.of(session);
    const { adapter } = inUse() ?? {};
    if (!row || !adapter || !isShown()) return;
    const history = await adapter.loadSession(rows.scopeOf(row).key, { limit: NEWEST });
    if (history.hasActiveRun === false && isShown()) told(session, history);
  }
}
