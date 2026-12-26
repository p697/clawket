import type { BackendKind, ConnectionDescriptor, SessionUpdate } from '@clawket/agent-protocol';
import {
  Refused,
  type Access,
  type Bytes,
  type Command,
  type DownWhy,
  type Host,
  type Params,
  type Result,
  type Source,
  type SourceEvent,
} from '@clawket/inbox';

import { getMessageQueueStore } from '../chat/messageQueue';
import type { ConnectionStanding, ObservedUpdate } from '../connection';
import { CONNECTION_RECOVERY_GRACE_MS } from '../connection/recovery-window';
import { Asks } from './asks';
import { SavedConnection, type SourceCoordinator } from './connection';
import { contain } from './contain';
import { Conversations } from './conversations';
import { whyDown } from './down';
import { find } from './find';
import { actionsOf, hostOf } from './host';
import { sourceIdOf } from './ids';
import { Listing } from './listing';
import { LiveRuns } from './live';
import type { Judge } from './outcomes';
import { Publisher } from './publisher';
import { Rows } from './rows';
import { Writing, type WriteTools } from './writing';

/** What is the same for every source and changes while they run. */
export interface Around {
  access: Access;
  /** False only while the device itself says that it has no network. */
  online: boolean;
}

export interface SourceDeps {
  coordinator: SourceCoordinator;
  around: () => Around;
  now: () => number;
  /** The conversation on screen is this connection's, or no longer. `user`: just opened, so it may connect. */
  look: (on: boolean, by: 'user' | 'page') => void;
  /** Reads the last reply of a conversation. Without it a finished conversation is only read or unread. */
  judge?: Judge;
  writing: WriteTools;
}

/** What a row shows of a run, which is less than the conversation does. */
const LASTING = new Set<SessionUpdate['type']>([
  'approval_requested', 'approval_resolved', 'history_reconciled', 'run_finished', 'run_started', 'tool_call', 'tool_call_update',
]);

type Handlers = { [C in Command]?: (params: Params<C>) => Promise<Result<C>> };

/**
 * One saved 3.x connection as an inbox. It opens no connection of its own: it draws what the coordinator
 * keeps, whether the connection is in use or only watched.
 */
export class PhoneSource implements Source {
  readonly kind = 'connection';
  readonly id: string;

  private readonly listeners = new Set<(event: SourceEvent) => void>();
  private readonly agent: BackendKind;
  private readonly connection: SavedConnection;
  private readonly asks: Asks;
  private readonly live: LiveRuns;
  private readonly listing: Listing;
  private readonly conversations: Conversations;
  private readonly writing: Writing;
  private readonly pairRequests = new Set<string>();
  private readonly publisher: Publisher;
  private readonly handlers: Handlers;

  private fingerprint?: string;
  private unobserve?: () => void;
  private unqueue?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  /** Of the socket the page has been told about. */
  private generation: number | null = null;
  /** The same, but coming back to the app does not end it. */
  private shownOn: number | null = null;
  /** Of the socket whose events are kept here. */
  private heardOn: number | null = null;
  private why?: DownWhy;
  private downSince = 0;
  /** Only the user can change that it is down. */
  private blocked = false;
  private inFront = true;

  constructor(connection: ConnectionDescriptor, private readonly deps: SourceDeps) {
    this.id = sourceIdOf(connection.id);
    this.agent = connection.backendKind;
    const saved = this.connection = new SavedConnection(connection, deps.coordinator);
    const { now } = deps;
    const group = () => saved.group;
    const capabilities = () => saved.capabilities;
    const access = () => this.deps.around().access;
    this.live = new LiveRuns(this.agent, now, () => saved.running);
    this.asks = new Asks({ reader: () => deps.coordinator.readerOf(saved.id), group, now, changed: () => this.moved() });
    const up = () => this.generation !== null;
    const inUse = () => saved.inUse;
    const may = () => actionsOf(saved.capabilities, this.commands());
    const shared = { connectionId: saved.id, now, up, group, capabilities, access, inUse, may, agentName: () => saved.agentName, asks: this.asks, live: this.live };
    this.listing = new Listing({
      ...shared,
      source: this.id,
      connection,
      judge: deps.judge,
      changed: () => this.publisher.touch(),
    });
    this.publisher = new Publisher({
      source: this.id,
      connection: saved,
      listing: this.listing,
      now,
      up,
      inFront: () => this.inFront,
      host: () => this.readHost(),
      emit: (event) => this.emit(event),
    });
    const rows = new Rows({ ...shared, source: this.id, rows: () => this.publisher.rows(), taken: (session) => this.writing.taken.has(session), unconfirmed: (session) => this.writing.isUnconfirmed(session) });
    this.writing = new Writing({
      ...shared,
      ...deps.writing,
      backend: this.agent,
      connection: saved,
      listing: this.listing,
      rows,
      // In the background a new socket is not taken over, and what is known came over the one before.
      up: () => up() && saved.generation === this.generation,
      conversations: () => this.conversations,
      failed: (session, why) => {
        this.listing.unsent(session, why);
        this.publisher.touch();
      },
      moved: () => this.moved(),
      emit: (event) => this.emit(event),
    });
    this.conversations = new Conversations({
      ...shared,
      backend: this.agent,
      asOf: () => this.publisher.asOf(),
      blocked: () => this.blocked,
      table: rows,
      accepted: this.writing.accepted,
      isReceived: (nonce) => this.writing.isReceived(nonce),
      heard: (session, messages, page, askedAt) => {
        this.writing.told(session, messages, page, askedAt);
        // Its last run may be over without its end having been heard.
        if (!page.hasActiveRun) this.moved();
      },
      generation: () => saved.generation,
      look: deps.look,
      emit: (event) => this.emit(event),
    });
    this.handlers = {
      list: async ({ of, cursor, agent }) => {
        if (of === 'archived' && may().includes('archive')) {
          if (!up()) throw new Refused({ say: 'error.offline' });
          const page = agent && agent !== this.agent ? { items: [] } : rows.archived(cursor);
          return { ...page, asOf: this.publisher.asOf() };
        }
        if (of !== 'older') throw new Refused({ say: 'error.unsupported' });
        return this.publisher.older(cursor);
      },
      conv: (params) => this.conversations.conv(params),
      find: (params) => find({ backend: this.agent, connectionId: saved.id, connection: saved, rows }, params),
      ...this.writing.handlers,
    };
  }

  on(event: (e: SourceEvent) => void): () => void {
    this.listeners.add(event);
    return () => this.listeners.delete(event);
  }

  start(): void {
    if (this.unobserve) return;
    this.unobserve = this.deps.coordinator.observe(this.connection.id, (event) => contain(() => this.observed(event)));
    this.unqueue = getMessageQueueStore().subscribe(() => contain(() => {
      this.publisher.touch();
      this.conversations.tell();
      this.writing.look();
    }));
    this.writing.start();
    this.downSince = this.deps.now();
    this.sync();
    void this.load();
  }

  stop(): void {
    this.unobserve?.();
    this.unqueue?.();
    this.unobserve = undefined;
    this.publisher.stop();
    this.conversations.stop();
    this.writing.stop();
    this.asks.clear();
    this.live.clear();
    clearTimeout(this.timer);
    this.generation = null;
    this.why = undefined;
  }

  front(on: boolean): void {
    if (this.inFront === on) return;
    this.inFront = on;
    this.conversations.front(on);
    if (!on || !this.unobserve) return;
    // Nothing was sent meanwhile, and the sockets may have been closed: say everything again.
    this.generation = null;
    this.why = undefined;
    this.downSince = this.deps.now();
    this.sync();
  }

  /** `opened`: the user has just opened it. A restored page and the repetitions connect nothing. */
  view(key?: string, opened?: boolean): void {
    contain(() => this.conversations.view(key, opened ? 'user' : 'page'));
  }

  async ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>> {
    const handler = this.handlers[name];
    if (!handler) throw new Refused({ say: 'error.unsupported' });
    return handler(params);
  }

  async bytes(): Promise<Bytes> {
    throw new Refused({ say: 'file.other' });
  }

  /** Looks at the connection again. Called after every change of the registry, a socket or the surroundings. */
  sync(): void {
    if (!this.unobserve) return;
    contain(() => {
      if (this.inFront) return this.look();
      // Nothing is told, but a message that waits still goes, and by what is known now.
      this.publisher.spoil();
      this.writing.look();
    });
  }

  private look(): void {
    const { coordinator } = this.deps;
    const { id } = this.connection;
    this.publisher.spoil();
    const standing = coordinator.standingOf(id);
    const { generation, group } = this.connection;
    if (group) void this.listing.loadPins(group);
    // While a connection moves between in use and watched its socket stays, and so do its rows.
    if (standing === 'open' && generation !== null && (this.connection.listed || generation === this.generation)) {
      if (generation === this.generation) {
        this.asks.follow();
        this.conversations.follow();
        this.writing.look();
        this.publisher.touch();
      } else if (this.listing.since !== undefined) this.rise(generation);
      return;
    }
    this.fall(standing, generation);
  }

  private rise(generation: number): void {
    clearTimeout(this.timer);
    const gap = generation !== this.shownOn;
    this.generation = this.shownOn = generation;
    this.why = undefined;
    this.hear(generation);
    // Nobody knows what waits now. The lists say it again.
    if (gap) this.asks.connected();
    this.publisher.spoil();
    const { transportKind } = this.connection.descriptor;
    this.emit({ t: 'up', way: transportKind === 'relay' || transportKind === 'cloudflare' ? 'far' : 'near' });
    this.publisher.greet(true);
    this.conversations.connected(gap);
    this.writing.look();
  }

  private fall(standing: ConnectionStanding, generation: number | null): void {
    const { now } = this.deps;
    const blocked = standing !== 'open' && standing !== 'starting';
    if (this.generation !== null || (this.blocked && !blocked)) this.downSince = now();
    this.blocked = blocked;
    this.generation = this.shownOn = null;
    this.pairRequests.clear();
    this.hear(null);
    this.asks.clear();
    const left = this.downSince + CONNECTION_RECOVERY_GRACE_MS - now();
    const why = whyDown(standing, {
      early: left > 0,
      isOld: this.connection.descriptor.bridgeOutdated === true,
      online: this.deps.around().online,
      isOpen: generation !== null,
    });
    clearTimeout(this.timer);
    if (why === 'starting') this.timer = setTimeout(() => this.sync(), left);
    // Saved rows first, so that the page has something to draw them from.
    else if (!this.publisher.greeted && why !== 'removed') {
      if (this.listing.since === undefined) return;
      this.publisher.greet(false);
    }
    if (why !== this.why) {
      this.why = why;
      this.emit({ t: 'down', why });
    }
    if (this.publisher.greeted) this.publisher.touch();
  }

  private emit(event: SourceEvent): void {
    // The page sleeps in the background. Only what may become a notification is told.
    if (!this.inFront && event.t !== 'done' && event.t !== 'asks') return;
    for (const listener of [...this.listeners]) listener(event);
  }

  private readHost(): Host {
    const { bridgeVersion, capabilities, descriptor, group } = this.connection;
    return hostOf({
      agent: this.agent,
      name: descriptor.label,
      down: this.generation === null ? this.why ?? 'starting' : undefined,
      capabilities,
      commands: this.commands(),
      parity: false,
      group,
      // Without a list from its computer, now or saved, it is not known yet what it has.
      ready: (group?.syncedAt ?? 0) > 0,
      version: bridgeVersion,
      fingerprint: this.fingerprint,
      since: this.listing.since ?? 0,
      pairRequests: this.pairRequests.size,
    });
  }

  private commands(): Set<Command> {
    return new Set(Object.keys(this.handlers) as Command[]);
  }

  /** What a message waits for may be gone: a request, or a run. */
  private moved(): void {
    this.publisher.touch();
    contain(() => {
      this.conversations.follow();
      this.writing.look();
    });
  }

  /** What still runs over a new socket nobody knows, until something is heard of it or the history says so. */
  private hear(generation: number | null): void {
    if (generation === this.heardOn) return;
    this.heardOn = generation;
    this.live.clear();
    this.writing.taken.gap();
  }

  private observed({ generation, update }: ObservedUpdate): void {
    this.hear(generation);
    if (update.type === 'approval_requested' && update.approval.kind === 'pair') this.pairRequests.add(update.approval.id);
    else if (update.type === 'approval_resolved') this.pairRequests.delete(update.approvalId);
    if (!this.asks.observe(update) && 'sessionKey' in update && update.sessionKey) {
      this.said(this.connection.rowKey(update.sessionKey), update);
    }
    if (LASTING.has(update.type) || update.type === 'error') this.publisher.touch();
  }

  private said(session: string, update: SessionUpdate): void {
    if (update.type === 'error') {
      // No end: a Bridge says so also while the run goes on. Where it ends the run, `run_finished` follows.
      this.listing.troubled(session, update);
      return;
    }
    if (update.type === 'run_finished' && this.live.isOver(session, update.runId)) return;
    const streamed = this.live.textOf(session);
    if (update.type === 'run_started') this.listing.started(session);
    const verdict = update.type === 'run_finished' ? this.listing.finished(session, update, streamed) : undefined;
    if (LASTING.has(update.type)) this.publisher.spoil();
    this.writing.hear(session, update);
    this.conversations.observe(session, update);
    if (update.type === 'run_finished') this.writing.finished(session, update);
    if (LASTING.has(update.type)) this.conversations.follow();
    if (verdict) this.conversations.done(session, verdict.state, verdict.line);
  }

  private async load(): Promise<void> {
    const [fingerprint] = await Promise.all([
      this.deps.coordinator.fingerprintOf(this.connection.id).catch(() => undefined),
      this.listing.load(),
    ]);
    this.fingerprint = fingerprint;
    this.sync();
    await this.listing.remember();
  }
}
