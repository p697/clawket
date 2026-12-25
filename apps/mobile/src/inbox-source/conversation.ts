import type { AgentAdapter, SessionHistory, SessionUpdate } from '@clawket/agent-protocol';
import { isSilentReplyText, Refused, type Live } from '@clawket/inbox';

import { mapAdapterSessionUpdate } from '../chat/adapterUpdates';
import {
  POST_STREAM_HISTORY_REFRESH_DELAY_MS,
  RUN_WATCHDOG_IDLE_MS,
  RUN_WATCHDOG_PROBE_INTERVAL_MS,
  RUN_WATCHDOG_RECONNECT_MS,
} from '../chat/constants';
import { hasVisibleStreamText } from '../chat/streamText';
import { recoverAdapterConnection } from '../connection/adapter-recovery';
import { onSessionReset } from '../connection/session-reset';
import type { UiMessage } from '../types/chat';
import { contain } from './contain';
import type { LiveRuns } from './live';
import { Transcript, type CacheScope } from './transcript';

/** Reads nobody asked for, such as after a message from elsewhere: one per second. */
const TRAIL_EVERY_MS = 1_000;
/** Without a saved copy a conversation has nothing to show until its first page is here. */
const FIRST_PAGE_LIMIT_MS = 20_000;

/** The connection in use. A watcher is never lent, because it never reads a conversation. */
export interface InUse {
  adapter: AgentAdapter;
  generation: number;
}

export interface ConversationDeps {
  now: () => number;
  live: LiveRuns;
  inUse: () => InUse | null;
  /** Of the present socket, in use or watched. */
  generation: () => number | null;
  /** Every read may start the Agent's program, so only the user's opening, a gap and the end of a run are worth one. */
  sparing: boolean;
  /** The backend told it, asked at `askedAt`. It may know what became of a message. */
  told: (page: SessionHistory, askedAt: number) => void;
  /** Something else is to be shown. */
  changed: () => void;
}

type Finished = Extract<SessionUpdate, { type: 'run_finished' }>;

/** The end of the reply as far as it is known here. A run that was stopped or failed has only what was streamed. */
function lastWords(update: Finished, streamed: string | undefined, now: () => number): UiMessage | undefined {
  const change = mapAdapterSessionUpdate(update, { now });
  const message = change.type === 'run_finished' ? change.finalMessage : undefined;
  const stopped = update.stopReason === 'cancelled';
  if (message && !stopped && update.stopReason !== 'error') return isSilentReplyText(message.text) ? undefined : message;
  if (!streamed || !hasVisibleStreamText(streamed) || isSilentReplyText(streamed)) return undefined;
  // The native Thread names what a stop cut off differently, and takes the longer text from the history then.
  return { id: `${stopped ? 'abort' : 'final'}_${update.runId}`, role: 'assistant', text: streamed, timestampMs: now() };
}

/** The conversation on screen: when it is read, and what is known of it. */
export class Conversation {
  readonly transcript: Transcript;
  readonly openedAt: number;
  /** A run that is over is shown until the history tells it. */
  ending?: Live;

  /** False while it is only a restored page of a sparing backend: then it shows what is saved. */
  private allowed: boolean;
  /** The end of the last run was heard, and the history is read for it. */
  private ended = false;
  private due?: number;
  private timer?: ReturnType<typeof setTimeout>;
  private quiet?: ReturnType<typeof setTimeout>;
  /** The socket a page is asked over. An answer over an earlier one may never come. */
  private reading: number | null = null;
  private readAt = Number.NEGATIVE_INFINITY;
  private closed = false;
  private restored?: Promise<void>;
  private readonly waiting = new Set<{ resolve: () => void; reject: (why: Refused) => void }>();
  private resets?: { adapter: AgentAdapter; end: () => void };

  /** `session` is the one its row goes by, `key` how the backend names it. */
  constructor(
    readonly session: string,
    private readonly key: string,
    private readonly scope: CacheScope,
    private readonly deps: ConversationDeps,
    by: 'user' | 'page',
  ) {
    this.allowed = !deps.sparing || by === 'user';
    this.openedAt = deps.now();
    this.transcript = new Transcript(key, scope);
    this.want();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.quiet);
    this.resets?.end();
    this.refuse('error.notCached');
  }

  /** The user opened what a restored page may already show. */
  opened(): void {
    this.allowed = true;
    if (this.readAt === Number.NEGATIVE_INFINITY) this.want();
  }

  /** What this phone kept of it. Read once. */
  restore(): Promise<void> {
    this.restored ??= this.transcript.restore().then(() => {
      // A page that was here first went out without them.
      if (!this.closed && this.transcript.told && this.transcript.unsure.length) this.deps.changed();
    }, () => undefined);
    return this.restored;
  }

  /** Resolves with the first page. */
  first(): Promise<void> {
    if (this.transcript.told) return Promise.resolve();
    if (!this.allowed) return Promise.reject(new Refused({ say: 'error.notCached' }));
    // An earlier try may have failed. The user asks again.
    if (this.reading === null) this.want();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => waiter.reject(new Refused({ say: 'error.offline' })), FIRST_PAGE_LIMIT_MS);
      const settle = <T>(end: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        this.waiting.delete(waiter);
        end(value);
      };
      const waiter = { resolve: settle<void>(resolve), reject: settle<Refused>(reject) };
      this.waiting.add(waiter);
    });
  }

  /** Reads it again after `wait` milliseconds, or as soon as the connection is in use. */
  want(wait = 0): void {
    const at = this.deps.now() + wait;
    if (this.closed || !this.allowed || (this.due !== undefined && this.due <= at)) return;
    this.due = at;
    this.resume();
  }

  /** Reads what is due, if it can be read now. */
  resume(): void {
    clearTimeout(this.timer);
    if (this.due === undefined || this.closed || (this.reading !== null && this.reading === this.deps.generation())) return;
    const wait = this.due - this.deps.now();
    if (wait > 0) {
      this.timer = setTimeout(() => contain(() => this.resume()), wait);
      return;
    }
    const inUse = this.deps.inUse();
    if (!inUse) return;
    this.due = undefined;
    void this.read(inUse);
  }

  /** Something was said that no run here told. */
  trail(): void {
    if (!this.deps.sparing) this.want(Math.max(0, this.readAt + TRAIL_EVERY_MS - this.deps.now()));
  }

  /** `live` and what was streamed: how the run looked at its end. */
  finished(update: Finished, live: Live | undefined, streamed: string | undefined, steps: readonly UiMessage[]): void {
    this.transcript.finished(lastWords(update, streamed, this.deps.now), steps);
    this.ending = live;
    this.allowed = this.ended = true;
    this.want(POST_STREAM_HISTORY_REFRESH_DELAY_MS);
  }

  /** The list says that nothing runs any more. It may have been late to say that something did. */
  over(): void {
    if (!this.deps.sparing || !this.ended) this.want();
  }

  /** Another run began. */
  started(): void {
    this.ending = undefined;
    this.ended = false;
    this.watch();
    this.trail();
  }

  /** The backend told its history without being asked. */
  hear(history: SessionHistory): void {
    // Nobody asked, so it can be older than what was sent a moment ago.
    if (this.transcript.hear(history)) this.accepted(history, this.deps.now(), Number.NEGATIVE_INFINITY);
    else this.trail();
  }

  async older(): Promise<void> {
    const inUse = this.deps.inUse();
    const { cursor } = this.transcript;
    if (!inUse && !cursor?.startsWith('saved:')) throw new Refused({ say: 'error.offline' });
    try {
      await this.transcript.older(inUse ? this.lend(inUse.adapter) : undefined, () => this.closed || (!!inUse && this.deps.generation() !== inUse.generation));
    } catch {
      throw new Refused({ say: 'error.other' });
    }
  }

  private async read({ adapter, generation }: InUse): Promise<void> {
    const { deps } = this;
    const askedAt = deps.now();
    const stale = () => this.closed || deps.generation() !== generation;
    const settled = () => {
      if (this.reading === generation) this.reading = null;
    };
    this.reading = generation;
    this.readAt = askedAt;
    this.followResets(adapter);
    try {
      const page = await this.transcript.read(this.lend(adapter), stale);
      settled();
      if (page) this.accepted(page, askedAt);
      // Something newer came meanwhile, or the socket was lost and `want` has been called for the new one.
      else if (!stale()) this.trail();
    } catch {
      settled();
      // Another connection was taken into use between two requests. Goes on when this one is back.
      if (!stale() && deps.inUse()?.adapter !== adapter) this.want();
      else if (!stale()) this.failed(adapter);
    }
    this.resume();
  }

  /** One page can take several requests, and only the connection in use may send them. */
  private lend(adapter: AgentAdapter): Pick<AgentAdapter, 'loadSession'> {
    return {
      loadSession: async (key, options) => {
        if (this.deps.inUse()?.adapter !== adapter) throw new Error('Not in use');
        return adapter.loadSession(key, options);
      },
    };
  }

  private accepted(page: SessionHistory, askedAt: number, knownAt = askedAt): void {
    const { live } = this.deps;
    // What a run said since it was asked is newer than what the history says about it.
    if (page.hasActiveRun) {
      live.adopt(this.session, page);
      if (live.heardAt(this.session) < askedAt) live.confirm(this.session);
    } else if (live.heardAt(this.session) <= askedAt) live.idle(this.session);
    if (this.due === undefined) this.ending = undefined;
    for (const { resolve } of [...this.waiting]) resolve();
    this.watch();
    void this.restore();
    if (!page.hasActiveRun) void this.transcript.save().catch(() => undefined);
    this.deps.told(page, knownAt);
    this.deps.changed();
  }

  private failed(adapter: AgentAdapter): void {
    const { live, now } = this.deps;
    this.refuse('error.offline');
    if (this.ending) {
      // Its last words are known all the same.
      this.ending = undefined;
      this.deps.changed();
    }
    const quietFor = now() - live.heardAt(this.session);
    if (live.read(this.session) && !this.deps.sparing && quietFor >= RUN_WATCHDOG_RECONNECT_MS && this.deps.inUse()?.adapter === adapter) {
      void recoverAdapterConnection(adapter).catch(() => undefined);
    }
    this.watch(RUN_WATCHDOG_PROBE_INTERVAL_MS);
  }

  /** A run that gives no sign for a while may be over: its last event can get lost. */
  private watch(least = 0): void {
    clearTimeout(this.quiet);
    const { live, now, sparing } = this.deps;
    if (this.closed || sparing || !live.read(this.session)) return;
    const wait = Math.max(least, live.heardAt(this.session) + RUN_WATCHDOG_IDLE_MS - now());
    this.quiet = setTimeout(() => contain(() => {
      if (now() - live.heardAt(this.session) < RUN_WATCHDOG_IDLE_MS) this.watch();
      else if (live.read(this.session)) this.want();
    }), wait);
  }

  private refuse(say: string): void {
    for (const { reject } of [...this.waiting]) reject(new Refused({ say }));
  }

  /** A native page can give the conversation a new history under the same key. */
  private followResets(adapter: AgentAdapter): void {
    if (this.resets?.adapter === adapter) return;
    this.resets?.end();
    const end = onSessionReset(adapter, ({ agentId, key }) => (key !== this.key || agentId !== this.scope.agentId ? null : {
      isCurrent: () => !this.closed,
      retire: () => {
        this.transcript.forget();
        this.ending = undefined;
        this.deps.live.idle(this.session);
      },
      reload: () => {
        // It is empty now. Reading that from Claude Code would start Claude for nothing.
        if (this.deps.sparing) this.hear({ key: this.key, messages: [], hasActiveRun: false });
        else this.want();
        this.deps.changed();
      },
    }));
    this.resets = { adapter, end };
  }
}
