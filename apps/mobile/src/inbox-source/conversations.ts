import type { BackendKind, Capabilities, ChatMessage, SessionHistory, SessionUpdate } from '@clawket/agent-protocol';
import {
  Refused,
  toTurns,
  type Conv,
  type Level,
  type Live,
  type SourceEvent,
  type Text,
  type Turn,
} from '@clawket/inbox';

import { takesMessage } from '../chat/inbox-rows';
import { ChatCacheService } from '../services/chat-cache';
import type { Accepted } from './accepted';
import type { Asks } from './asks';
import { lastTwo, startIn, waitingIn } from './conv-parts';
import { Conversation, type InUse } from './conversation';
import type { LiveRuns } from './live';
import { Pace } from './pace';
import type { Row, Rows } from './rows';
import { Transcript } from './transcript';

const LIVE_EVERY_MS = 60;
const VIEW_LEASE_MS = 20_000;

export interface ConversationsDeps {
  connectionId: string;
  backend: BackendKind;
  now: () => number;
  asOf: () => number;
  /** The page has been told that the connection is up. */
  up: () => boolean;
  /** Only the user can bring it back. */
  blocked: () => boolean;
  capabilities: () => Capabilities;
  table: Rows;
  accepted: Accepted;
  isReceived: (nonce: string) => boolean;
  /** The backend told a conversation, on screen or not. */
  heard: (session: string, messages: readonly ChatMessage[], page: SessionHistory, askedAt: number) => void;
  asks: Asks;
  live: LiveRuns;
  inUse: () => InUse | null;
  generation: () => number | null;
  /** The conversation on screen is this connection's, or no longer. */
  look: (on: boolean, by: 'user' | 'page') => void;
  emit: (event: SourceEvent) => void;
}

/** The conversations of one connection: the one on screen, and what every other one asks. */
export class Conversations {
  private open?: Conversation;
  /** Opened by the user before its row was here. The page goes on saying that it shows it. */
  private opening?: string;
  /** The conversation on screen is said to be of this connection. */
  private looking = false;
  private inFront = true;
  private lease?: ReturnType<typeof setTimeout>;
  private readonly livePace: Pace;
  /** What the page was last told, by session. */
  private readonly told = new Map<string, { asks: string; route: string }>();
  private level?: Level;
  private wasInUse = false;
  private wasRunning = false;

  constructor(private readonly deps: ConversationsDeps) {
    this.livePace = new Pace(LIVE_EVERY_MS, deps.now, () => this.tellLive());
  }

  /** `user`: the user has just opened it, so its connection may be opened as well. */
  view(key: string | undefined, from: 'user' | 'page'): void {
    if (from === 'user' || this.opening !== key) this.opening = from === 'user' ? key : undefined;
    if (key === undefined) {
      this.close();
      return;
    }
    const row = this.deps.table.find(key);
    if (row?.level === 'locked') return;
    const by = this.opening === key ? 'user' : 'page';
    if (!row) {
      if (by === 'user') this.expect(from);
      return;
    }
    this.opening = undefined;
    this.hold();
    this.look(by);
    if (this.open?.session !== row.session) this.show(row, by);
    else if (by === 'user') this.open.opened();
  }

  /** In the background the page cannot say that it still shows it. */
  front(on: boolean): void {
    this.inFront = on;
    if (on && (this.open || this.opening !== undefined)) this.hold();
    else clearTimeout(this.lease);
  }

  stop(): void {
    this.opening = undefined;
    this.close();
    this.told.clear();
  }

  async conv({ ahead, cursor, key }: { key: string; cursor?: string; ahead?: true }): Promise<Conv> {
    const row = this.deps.table.find(key);
    if (!row) throw new Refused({ say: this.deps.up() ? 'route.gone' : 'error.offline' });
    if (row.level === 'locked') throw new Refused({ say: 'error.locked' });
    if (ahead) {
      const { key: name, scope } = this.deps.table.scopeOf(row);
      const saved = new Transcript(name, scope);
      await saved.restore().catch(() => undefined);
      if (!saved.messages.length) throw new Refused({ say: 'error.notCached' });
      return this.build(key, saved);
    }
    // The page asks for what it shows, so this is a sign of life like `view`.
    if (this.open?.session !== row.session) this.view(key, 'page');
    const open = this.open!;
    if (cursor && row.level === 'open') return this.older(key, open, cursor);
    await open.restore();
    if (!open.transcript.messages.length && !open.transcript.told) {
      if (this.deps.blocked()) throw new Refused({ say: 'error.offline' });
      await open.first();
    }
    return this.build(key, open.transcript, open);
  }

  /** The page draws everything anew. `gap`: over a new socket, so whatever ran may be over. */
  connected(gap: boolean): void {
    this.told.clear();
    this.wasRunning = false;
    this.wasInUse = this.deps.inUse() !== null;
    if (this.open) {
      if (gap) this.open.ending = undefined;
      this.tell();
      if (gap) this.open.want();
      else this.open.trail();
    }
    this.follow();
  }

  /** After every change of the connection, its list or its requests. */
  follow(): void {
    this.tellAsks();
    if (this.inFront && this.opening !== undefined && this.deps.table.find(this.opening)) this.view(this.opening, 'page');
    const { open } = this;
    const row = open && this.deps.table.of(open.session);
    if (!row) return;
    // The account may read more of it now, or less.
    if (row.level !== this.level) this.tell();
    this.level = row.level;
    const inUse = this.deps.inUse() !== null;
    // Promoted: a watcher may have heard less of a run than the one in use does.
    if (inUse && !this.wasInUse) open.trail();
    this.wasInUse = inUse;
    // The list alone may say that a run is over which this phone never heard of.
    if (this.wasRunning && !row.running) open.over();
    this.wasRunning = row.running;
    open.resume();
  }

  /** `session`: the conversation that shows it. */
  observe(session: string, update: SessionUpdate): void {
    const { live } = this.deps;
    const open = this.open?.session === session ? this.open : undefined;
    if (update.type === 'history_reconciled') {
      if (open) open.hear(update.history);
      else {
        if (!update.history.hasActiveRun) live.idle(session);
        this.deps.heard(session, update.history.messages, update.history, Number.NEGATIVE_INFINITY);
      }
      return;
    }
    if (update.type === 'agent_message') {
      open?.trail();
      return;
    }
    const before = open && live.read(session);
    const streamed = live.textOf(session);
    const steps = live.stepsOf(session);
    if (!live.observe(session, update) || !open) return;
    if (update.type === 'run_finished') {
      this.wasRunning = false;
      open.finished(update, before, streamed, steps);
    } else {
      if (before?.runId !== live.read(session)?.runId) open.started();
      this.livePace.ask();
    }
  }

  /** What an ended run is worth telling someone who does not look. A sub-agent has no row, so its end is not told. */
  done(session: string, state: 'ask' | 'stuck' | 'done', line: Text | undefined): void {
    const row = this.deps.table.of(session);
    if (!row || row.level === 'locked') return;
    this.deps.emit({ t: 'done', key: row.key, state, line: line ?? '' });
  }

  /** The whole conversation on screen, as it is now. */
  tell = (): void => {
    const row = this.open && this.deps.table.of(this.open.session);
    if (!this.open || !row || row.level === 'locked' || !this.deps.up()) return;
    this.livePace.cancel();
    if (this.open.transcript.messages.length || this.open.transcript.told) {
      this.deps.emit({ t: 'conv', conv: this.build(row.key, this.open.transcript, this.open) });
    }
  };

  /** What the backend has told of the conversation on screen. */
  messagesOf(session: string): readonly ChatMessage[] | undefined {
    const transcript = this.open?.session === session ? this.open.transcript : undefined;
    return transcript?.told ? transcript.messages : undefined;
  }

  /** A message of this phone went there, or what is known of one has changed. */
  wrote(session: string): void {
    if (this.open?.session !== session) return;
    this.open.trail();
    this.tell();
  }

  /** The user let go of a message that may never have arrived. */
  async drop(session: string, nonce: string): Promise<void> {
    if (this.open?.session === session) await this.open.transcript.drop(nonce);
    const row = this.deps.table.of(session);
    if (!row) return;
    const { agentId, gatewayConfigId, sessionKey } = this.deps.table.scopeOf(row).scope;
    await ChatCacheService.dropUncertainMessage(gatewayConfigId, agentId, sessionKey, nonce);
  }

  /** The user opened what has no row. Another conversation is no longer on screen, and only the connection can bring this one. */
  private expect(from: 'user' | 'page'): void {
    this.leave();
    this.hold();
    if (!this.deps.up()) this.look(from);
  }

  private look(by: 'user' | 'page'): void {
    this.looking = true;
    this.deps.look(true, by);
  }

  private hold(): void {
    clearTimeout(this.lease);
    this.lease = setTimeout(() => {
      this.opening = undefined;
      this.close();
    }, VIEW_LEASE_MS);
  }

  private show(row: Row, by: 'user' | 'page'): void {
    this.open?.close();
    const { generation, inUse, live, now } = this.deps;
    const { key, scope } = this.deps.table.scopeOf(row);
    this.level = row.level;
    this.wasRunning = row.running;
    this.wasInUse = inUse() !== null;
    this.open = new Conversation(row.session, key, scope, {
      now, live, inUse, generation,
      sparing: this.deps.backend === 'claude-code',
      told: (page, askedAt) => {
        if (this.open?.session !== row.session) return;
        // Whatever ended is in there, so it is not read once more for that.
        if (!page.hasActiveRun) this.wasRunning = false;
        this.deps.heard(row.session, this.open.transcript.messages, page, askedAt);
      },
      changed: this.tell,
    }, by);
  }

  private close(): void {
    clearTimeout(this.lease);
    this.leave();
    if (!this.looking) return;
    this.looking = false;
    this.deps.look(false, 'page');
  }

  private leave(): void {
    this.livePace.cancel();
    this.open?.close();
    this.open = undefined;
  }

  private async older(key: string, open: Conversation, cursor: string): Promise<Conv> {
    const { transcript } = open;
    // The page may have been drawn anew, or something newer came: then it gets everything there is.
    if (cursor !== transcript.cursor) return this.build(key, transcript, open);
    const first = transcript.messages[0]?.id;
    await open.older();
    const conv = this.build(key, transcript, open);
    const { messages } = transcript;
    const at = messages.findIndex(({ id }) => id === first);
    if (at < 0) return conv;
    const known = this.turnsOf(open.session, messages.slice(at), true, false);
    const older = conv.turns.length - known.length;
    if (conv.turns[older]?.id === known[0]?.id) return { ...conv, turns: conv.turns.slice(0, older) };
    // A turn began before the page the client has: its two halves are one now.
    this.tell();
    return { ...conv, turns: conv.turns.slice(0, older + 1) };
  }

  /** With what was accepted and is not in the history yet. */
  private turnsOf(session: string, told: readonly ChatMessage[], older: boolean, live: boolean, run?: Live): Turn[] {
    const { ahead, messages } = this.deps.accepted.read(session, told);
    const writing = run && { text: run.text, startedAt: startIn(messages, run.startedAt) };
    return [...toTurns(messages, { agent: this.deps.backend, live, older, ...(writing ? { writing } : {}) }).turns, ...ahead];
  }

  private build(key: string, transcript: Transcript, open?: Conversation): Conv {
    const row = this.deps.table.find(key);
    if (!row) throw new Refused({ say: 'route.gone' });
    const { cursor, messages } = transcript;
    const live = open && this.liveOf(row, open);
    const { asks, route } = this.deps.table.standing(row);
    const preview = row.level === 'preview';
    // A preview does not get the run, so whatever the history has of its words stays in the turns.
    const turns = this.turnsOf(row.session, messages, cursor !== undefined, live !== undefined || row.running || asks.length > 0, preview ? undefined : live);
    if (open) this.told.set(row.session, { asks: JSON.stringify(asks), route: JSON.stringify(route) });
    return {
      key,
      item: row.item,
      turns: preview ? lastTwo(turns) : turns,
      ...(cursor && !preview ? { cursor } : {}),
      ...(live && !preview ? { live } : {}),
      asks,
      route,
      ...waitingIn(this.deps.connectionId, row.session, transcript.unsure, this.deps.isReceived),
      asOf: this.deps.asOf(),
    };
  }

  private liveOf(row: Row, open: Conversation): Live | undefined {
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

  /** Of the one on screen also when only its route changed. Of the others only what they ask. */
  private tellAsks(): void {
    if (!this.deps.up()) return;
    const sessions = new Set([...this.deps.asks.byRow().keys(), ...this.told.keys(), ...(this.open ? [this.open.session] : [])]);
    for (const session of sessions) {
      const row = this.deps.table.of(session);
      if (!row || row.level === 'locked') continue;
      const { asks, route } = this.deps.table.standing(row);
      const shown = this.open?.session === session;
      const now = { asks: JSON.stringify(asks), route: JSON.stringify(route) };
      const before = this.told.get(session);
      const same = before ? before.asks === now.asks : !asks.length;
      if (same && (!shown || !before || before.route === now.route)) continue;
      if (asks.length || shown) this.told.set(session, now);
      else this.told.delete(session);
      this.deps.emit({ t: 'asks', key: row.key, asks, route });
    }
  }

  private tellLive(): void {
    const { open } = this;
    const row = open && this.deps.table.of(open.session);
    if (!row || row.level !== 'open' || !this.deps.up()) return;
    const live = this.liveOf(row, open);
    this.deps.emit({ t: 'live', key: row.key, ...(live ? { live } : {}) });
  }
}
