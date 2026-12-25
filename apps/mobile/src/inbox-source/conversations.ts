import { sessionActivityAt, type BackendKind, type Capabilities, type SessionDescriptor, type SessionUpdate } from '@clawket/agent-protocol';
import {
  Refused,
  splitInner,
  toTurns,
  type Access,
  type Conv,
  type Item,
  type Level,
  type Live,
  type Route,
  type SourceEvent,
  type Text,
  type Turn,
} from '@clawket/inbox';

import { takesMessage } from '../chat/inbox-rows';
import type { RosterConnectionGroup } from '../connection';
import { resolveCronRunSessionKey } from '../connection/adapters/cron-run-content';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import type { Asks } from './asks';
import { lastTwo, startIn, waitingIn } from './conv-parts';
import { Conversation, type InUse } from './conversation';
import { levelIn, type ItemTable } from './items';
import type { LiveRuns } from './live';
import { Pace } from './pace';
import { routeFor } from './route';
import { Transcript, type CacheScope } from './transcript';

const LIVE_EVERY_MS = 60;
const VIEW_LEASE_MS = 20_000;

export interface ConversationsDeps {
  source: string;
  connectionId: string;
  backend: BackendKind;
  agentName: () => string;
  now: () => number;
  asOf: () => number;
  /** The page has been told that the connection is up. */
  up: () => boolean;
  /** Only the user can bring it back. */
  blocked: () => boolean;
  access: () => Access;
  capabilities: () => Capabilities;
  group: () => RosterConnectionGroup | undefined;
  /** The rows as they are now. */
  rows: () => ItemTable;
  asks: Asks;
  live: LiveRuns;
  inUse: () => InUse | null;
  generation: () => number | null;
  /** The conversation on screen is this connection's, or no longer. */
  look: (on: boolean, by: 'user' | 'page') => void;
  emit: (event: SourceEvent) => void;
}

/** A row, and what the connection has for it. */
interface Row {
  key: string;
  item: Item;
  level: Level;
  session: string;
  /** Absent for a standing conversation nobody has written to. */
  descriptor?: SessionDescriptor;
  running: boolean;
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
    const row = this.find(key);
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
    const row = this.find(key);
    if (!row) throw new Refused({ say: this.deps.up() ? 'route.gone' : 'error.offline' });
    if (row.level === 'locked') throw new Refused({ say: 'error.locked' });
    if (ahead) {
      const { key: name, scope } = this.scopeOf(row);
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
    if (this.inFront && this.opening !== undefined && this.find(this.opening)) this.view(this.opening, 'page');
    const { open } = this;
    const row = open && this.rowOf(open.session);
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
      else if (!update.history.hasActiveRun) live.end(session);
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
    const row = this.rowOf(session);
    if (!row || row.level === 'locked') return;
    this.deps.emit({ t: 'done', key: row.key, state, line: line ?? '' });
  }

  /** The whole conversation on screen, as it is now. */
  tell = (): void => {
    const row = this.open && this.rowOf(this.open.session);
    if (!this.open || !row || row.level === 'locked' || !this.deps.up()) return;
    this.livePace.cancel();
    if (this.open.transcript.messages.length || this.open.transcript.told) {
      this.deps.emit({ t: 'conv', conv: this.build(row.key, this.open.transcript, this.open) });
    }
  };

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
    const { key, scope } = this.scopeOf(row);
    this.level = row.level;
    this.wasRunning = row.running;
    this.wasInUse = inUse() !== null;
    this.open = new Conversation(row.session, key, scope, {
      now, live, inUse, generation,
      sparing: this.deps.backend === 'claude-code',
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
    const known = this.turnsOf(messages.slice(at), true, false);
    const older = conv.turns.length - known.length;
    if (conv.turns[older]?.id === known[0]?.id) return { ...conv, turns: conv.turns.slice(0, older) };
    // A turn began before the page the client has: its two halves are one now.
    this.tell();
    return { ...conv, turns: conv.turns.slice(0, older + 1) };
  }

  private turnsOf(messages: Transcript['messages'], older: boolean, live: boolean, run?: Live): Turn[] {
    const writing = run && { text: run.text, startedAt: startIn(messages, run.startedAt) };
    return toTurns(messages, { agent: this.deps.backend, live, older, ...(writing ? { writing } : {}) }).turns;
  }

  private build(key: string, transcript: Transcript, open?: Conversation): Conv {
    const row = this.find(key);
    if (!row) throw new Refused({ say: 'route.gone' });
    const { cursor, messages } = transcript;
    const live = open && this.liveOf(row, open);
    const { asks, route } = this.asksOf(row);
    const preview = row.level === 'preview';
    // A preview does not get the run, so whatever the history has of its words stays in the turns.
    const turns = this.turnsOf(messages, cursor !== undefined, live !== undefined || row.running || asks.length > 0, preview ? undefined : live);
    if (open) this.told.set(row.session, { asks: JSON.stringify(asks), route: JSON.stringify(route) });
    return {
      key,
      item: row.item,
      turns: preview ? lastTwo(turns) : turns,
      ...(cursor && !preview ? { cursor } : {}),
      ...(live && !preview ? { live } : {}),
      asks,
      route,
      ...waitingIn(this.deps.connectionId, row.session, transcript.unsure),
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

  private asksOf(row: Row): { asks: Conv['asks']; route: Route } {
    const { agentName, capabilities, connectionId, live, up } = this.deps;
    const asks = [...this.deps.asks.byRow().get(row.session) ?? []];
    return {
      asks,
      route: routeFor({
        agent: agentName(),
        up: up(),
        level: row.level,
        session: row.descriptor,
        capabilities: capabilities(),
        unconfirmed: runtimeSettingsStatus.requiresPermissions(connectionId, row.session),
        asked: asks.length > 0,
        runId: live.read(row.session)?.runId ?? (row.running ? '' : undefined),
        channel: row.item.via?.name,
      }),
    };
  }

  /** Of the one on screen also when only its route changed. Of the others only what they ask. */
  private tellAsks(): void {
    if (!this.deps.up()) return;
    const sessions = new Set([...this.deps.asks.byRow().keys(), ...this.told.keys(), ...(this.open ? [this.open.session] : [])]);
    for (const session of sessions) {
      const row = this.rowOf(session);
      if (!row || row.level === 'locked') continue;
      const { asks, route } = this.asksOf(row);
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
    const row = open && this.rowOf(open.session);
    if (!row || row.level !== 'open' || !this.deps.up()) return;
    const live = this.liveOf(row, open);
    this.deps.emit({ t: 'live', key: row.key, ...(live ? { live } : {}) });
  }

  private find(key: string): Row | undefined {
    const { access, group, rows, source } = this.deps;
    const table = rows();
    const session = splitInner(key)?.session;
    const known = session === undefined ? undefined : table.get(session);
    if (!known || known.item.key !== key) return undefined;
    const { item, running } = known;
    const sessions = group()?.agents.flatMap((agent) => agent.sessions) ?? [];
    return {
      key,
      item,
      level: levelIn(access(), source, item),
      session: session!,
      // A schedule without a conversation of its own has one for each run: the newest is shown.
      descriptor: sessions.find((candidate) => candidate.key === session) ?? sessions
        .filter((candidate) => resolveCronRunSessionKey(candidate.key) === session)
        .sort((a, b) => (sessionActivityAt(b) ?? 0) - (sessionActivityAt(a) ?? 0))[0],
      running,
    };
  }

  private rowOf(session: string): Row | undefined {
    const key = this.deps.rows().get(session)?.item.key;
    return key === undefined ? undefined : this.find(key);
  }

  private scopeOf({ descriptor, item, session }: Row): { key: string; scope: CacheScope } {
    const key = descriptor?.key ?? session;
    const agents = this.deps.group()?.agents ?? [];
    const agent = (agents.find(({ agent: { agentId } }) => agentId === descriptor?.agentId)
      ?? agents.find(({ agent: { mainSessionKey } }) => mainSessionKey === session))?.agent;
    return {
      key,
      scope: {
        gatewayConfigId: this.deps.connectionId,
        agentId: descriptor?.agentId ?? agent?.agentId ?? 'main',
        agentName: agent?.name,
        agentEmoji: agent?.emoji,
        sessionKey: key,
        ...(typeof item.title === 'string' ? { sessionLabel: item.title } : {}),
      },
    };
  }
}
