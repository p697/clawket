import { isSilentReplyText, type Say, type Text } from '@clawket/inbox';

import type { CachedReply } from '../services/chat-cache';
import type { Verdict } from './items';

/** Reads one complete reply. Never given a preview, which is cut and may be the user's own question. */
export type Judge = (reply: string) => { state: Verdict['state']; line: Text };

/** The time of a row still moves a little after a reply: the history is written, a summary follows. */
const SETTLES_WITHIN = 60_000;
/** A saved reply may be older than the row, so only one of the same moment speaks for it. */
const SAVED_WITHIN = 10_000;

/** How the last run of each conversation went, by session key. */
export class Outcomes {
  /** When a run was last seen to end. A list read before that still calls it active. */
  readonly ended = new Map<string, number>();
  readonly failed = new Map<string, Verdict>();
  readonly verdicts = new Map<string, Verdict>();
  /** The newest message known here, for a backend whose list tells no time. */
  readonly saidAt = new Map<string, number>();

  constructor(private readonly judge?: Judge) {}

  /** What the chat cache still knows from before. Anything seen since then is newer. */
  remember(replies: readonly CachedReply[]): void {
    for (const { sessionKey, at, reply } of replies) {
      if (this.saidAt.has(sessionKey)) continue;
      this.saidAt.set(sessionKey, at);
      this.weigh(sessionKey, reply, at + SAVED_WITHIN);
    }
  }

  started(session: string): void {
    this.failed.delete(session);
    this.verdicts.delete(session);
  }

  /** `reply` is the whole text; `failure` is why the run ended badly. */
  finished(session: string, at: number, { reply, failure }: { reply?: string; failure?: Text }): void {
    this.started(session);
    this.ended.set(session, at);
    this.saidAt.set(session, at);
    if (failure !== undefined) this.failed.set(session, { until: at + SETTLES_WITHIN, state: 'stuck', line: failure });
    else this.weigh(session, reply, at + SETTLES_WITHIN);
  }

  /** A message that waited could not go. Nobody may be looking at its conversation. */
  unsent(session: string, at: number, why: Say): void {
    this.failed.set(session, { until: at + SETTLES_WITHIN, state: 'stuck', line: { say: 'stop.queueFailed', with: { why } } });
  }

  private weigh(session: string, reply: string | undefined, until: number): void {
    if (!this.judge || !reply?.trim() || isSilentReplyText(reply)) return;
    this.verdicts.set(session, { until, ...this.judge(reply) });
  }
}
