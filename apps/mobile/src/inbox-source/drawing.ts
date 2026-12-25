import type { BackendKind, Capabilities, ChatMessage } from '@clawket/agent-protocol';
import { Refused, toTurns, type Conv, type Live, type Turn } from '@clawket/inbox';

import { takesMessage } from '../chat/inbox-rows';
import type { Accepted } from './accepted';
import { lastTwo, startIn, waitingIn } from './conv-parts';
import type { Conversation } from './conversation';
import type { LiveRuns } from './live';
import type { Row, Rows } from './rows';
import type { Transcript } from './transcript';

export interface DrawingDeps {
  connectionId: string;
  backend: BackendKind;
  asOf: () => number;
  capabilities: () => Capabilities;
  table: Rows;
  accepted: Accepted;
  isReceived: (nonce: string) => boolean;
  live: LiveRuns;
}

/** A conversation as the page gets it, from its messages, its run and its row. */
export class Drawing {
  constructor(private readonly deps: DrawingDeps) {}

  /** `open`: the one on screen, which may have a run. */
  conv(key: string, transcript: Transcript, open?: Conversation): Conv {
    const { asOf, connectionId, isReceived, table } = this.deps;
    const row = table.find(key);
    if (!row) throw new Refused({ say: 'route.gone' });
    const { cursor, messages } = transcript;
    const live = open && this.live(row, open);
    const { asks, route } = table.standing(row);
    const preview = row.level === 'preview';
    // A preview does not get the run, so whatever the history has of its words stays in the turns.
    const turns = this.turns(row.session, messages, cursor !== undefined, live !== undefined || row.running || asks.length > 0, preview ? undefined : live);
    return {
      key,
      item: row.item,
      turns: preview ? lastTwo(turns) : turns,
      ...(cursor && !preview ? { cursor } : {}),
      ...(live && !preview ? { live } : {}),
      asks,
      route,
      ...waitingIn(connectionId, row.session, transcript.unsure, isReceived),
      asOf: asOf(),
    };
  }

  live(row: Row, open: Conversation): Live | undefined {
    const live = this.deps.live.read(row.session) ?? open.ending;
    if (!live && !row.running) return undefined;
    const elsewhere = row.descriptor && !takesMessage(row.descriptor, this.deps.capabilities().sessionBranch === true);
    return {
      // Only the list says that something runs, and no more than that.
      ...(live ?? {
        runId: '',
        text: '',
        startedAt: open.transcript.messages.findLast(({ role }) => role === 'user')?.timestampMs ?? open.openedAt,
        doing: { say: 'doing.thinking' },
        steps: 0,
        said: [],
      }),
      ...(elsewhere ? { there: true as const } : {}),
    };
  }

  /**
   * What `conv` has before the message that was the first one. `joined`: a turn began before the page the client
   * has, so its two halves are one now and the client's half is not right any more.
   */
  before(conv: Conv, session: string, messages: readonly ChatMessage[], first?: string): { conv: Conv; joined: boolean } {
    const at = messages.findIndex(({ id }) => id === first);
    if (at < 0) return { conv, joined: false };
    const known = this.turns(session, messages.slice(at), true, false);
    const older = conv.turns.length - known.length;
    const joined = conv.turns[older]?.id !== known[0]?.id;
    return { conv: { ...conv, turns: conv.turns.slice(0, joined ? older + 1 : older) }, joined };
  }

  /** With what was accepted and is not in the history yet. */
  private turns(session: string, told: readonly ChatMessage[], older: boolean, live: boolean, run?: Live): Turn[] {
    const { ahead, messages } = this.deps.accepted.read(session, told);
    const writing = run && { text: run.text, startedAt: startIn(messages, run.startedAt) };
    return [...toTurns(messages, { agent: this.deps.backend, live, older, ...(writing ? { writing } : {}) }).turns, ...ahead];
  }
}
