import { resolveCapabilities, type Capabilities, type ConnectionDescriptor } from '@clawket/agent-protocol';
import {
  failureOf,
  innerKey,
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
  type Text,
} from '@clawket/inbox';

import { isSavedCopy, readyConnectionOf } from '../chat/inbox-rows';
import type {
  ConnectionCoordinator,
  ConnectionRuntimeSnapshot,
  ConnectionStanding,
  ObservedUpdate,
  RosterConnectionGroup,
} from '../connection';
import { CONNECTION_RECOVERY_GRACE_MS } from '../connection/recovery-window';
import { ChatCacheService } from '../services/chat-cache';
import { InboxMarks, type PutMarks } from '../services/inbox-marks';
import { SessionPreferencesService, type AgentRosterPreferences } from '../services/session-preferences';
import { contain } from './contain';
import { actionsOf, hostOf, meOf } from './host';
import { sourceIdOf } from './ids';
import { ItemTable, type ListInputs } from './items';
import { ListFeed } from './list';
import { Outcomes, type Judge } from './outcomes';
import { Pace } from './pace';

const LIST_EVERY_MS = 250;

export type SourceCoordinator = Pick<
  ConnectionCoordinator,
  'fingerprintOf' | 'generationOf' | 'getSnapshot' | 'observe' | 'readerOf' | 'standingOf'
>;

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
  /** Reads the last reply of a conversation. Without it a finished conversation is only read or unread. */
  judge?: Judge;
}

type Handlers = { [C in Command]?: (params: Params<C>) => Promise<Result<C>> };

/** Read once from this phone's storage, before the first `hello`. */
type Stored = { since: number; put: PutMarks; fingerprint?: string };

/**
 * One saved 3.x connection as an inbox. It opens no connection of its own: it draws what the coordinator
 * keeps, whether the connection is in use or only watched.
 */
export class PhoneSource implements Source {
  readonly kind = 'connection';
  readonly id: string;

  private readonly listeners = new Set<(event: SourceEvent) => void>();
  private readonly table = new ItemTable();
  private readonly feed = new ListFeed();
  private readonly outcomes: Outcomes;
  private readonly pins = new Map<string, AgentRosterPreferences>();
  private readonly pairRequests = new Set<string>();
  private readonly pace: Pace;
  private readonly handlers: Handlers = {
    list: async ({ of, cursor }) => {
      if (of !== 'older') throw new Refused({ say: 'error.unsupported' });
      return { ...this.feed.older(cursor), asOf: this.asOf() };
    },
  };

  private stored?: Stored;
  private unobserve?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private again?: ReturnType<typeof setTimeout>;
  /** Of the socket the page has been told about. */
  private generation: number | null = null;
  private why?: DownWhy;
  private downSince = 0;
  /** Only the user can change that it is down. */
  private blocked = false;
  /** The page has rows to draw, current or saved. */
  private greeted = false;
  private host = '';
  private inFront = true;
  private last = 0;

  constructor(private readonly connection: ConnectionDescriptor, private readonly deps: SourceDeps) {
    this.id = sourceIdOf(connection.id);
    this.outcomes = new Outcomes(deps.judge);
    this.pace = new Pace(LIST_EVERY_MS, deps.now, () => contain(() => this.publish()));
  }

  on(event: (e: SourceEvent) => void): () => void {
    this.listeners.add(event);
    return () => this.listeners.delete(event);
  }

  start(): void {
    if (this.unobserve) return;
    this.unobserve = this.deps.coordinator.observe(this.connection.id, (event) => contain(() => this.observed(event)));
    this.downSince = this.deps.now();
    this.sync();
    void this.load();
  }

  stop(): void {
    this.unobserve?.();
    this.unobserve = undefined;
    this.pace.cancel();
    clearTimeout(this.timer);
    clearTimeout(this.again);
    this.generation = null;
    this.why = undefined;
    this.greeted = false;
  }

  front(on: boolean): void {
    if (this.inFront === on) return;
    this.inFront = on;
    if (!on || !this.unobserve) return;
    // Nothing was sent meanwhile, and the sockets may have been closed: say everything again.
    this.generation = null;
    this.why = undefined;
    this.downSince = this.deps.now();
    this.sync();
  }

  view(): void {}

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
    if (this.unobserve && this.inFront) contain(() => this.look());
  }

  private look(): void {
    const { coordinator } = this.deps;
    const { id } = this.connection;
    const standing = coordinator.standingOf(id);
    const generation = coordinator.generationOf(id);
    const group = this.group();
    if (group) void this.loadPins(group);
    // While a connection moves between in use and watched its socket stays, and so do its rows.
    if (standing === 'open' && generation !== null && (this.listed() || generation === this.generation)) {
      if (generation === this.generation) this.pace.ask();
      else if (this.stored) this.rise(generation);
      return;
    }
    this.fall(standing, generation);
  }

  private rise(generation: number): void {
    clearTimeout(this.timer);
    this.generation = generation;
    this.why = undefined;
    this.emit({ t: 'up', way: this.connection.transportKind === 'relay' || this.connection.transportKind === 'cloudflare' ? 'far' : 'near' });
    this.greet(true);
  }

  private fall(standing: ConnectionStanding, generation: number | null): void {
    const { now } = this.deps;
    const blocked = standing !== 'open' && standing !== 'starting';
    if (this.generation !== null || (this.blocked && !blocked)) this.downSince = now();
    this.blocked = blocked;
    this.generation = null;
    this.pairRequests.clear();
    const left = this.downSince + CONNECTION_RECOVERY_GRACE_MS - now();
    const why = this.whyDown(standing, generation, left > 0);
    clearTimeout(this.timer);
    if (why === 'starting') this.timer = setTimeout(() => this.sync(), left);
    // Saved rows first, so that the page has something to draw them from.
    else if (!this.greeted && why !== 'removed') {
      if (!this.stored) return;
      this.greet(false);
    }
    if (why !== this.why) {
      this.why = why;
      this.emit({ t: 'down', why });
    }
    if (this.greeted) this.pace.ask();
  }

  private whyDown(standing: ConnectionStanding, generation: number | null, early: boolean): DownWhy {
    switch (standing) {
      case 'removed':
      case 'paused':
        return standing;
      case 'needs-user':
        return 'needs-you';
      case 'locked':
        return 'unwatched';
      default:
    }
    if (early) return 'starting';
    if (this.descriptor().bridgeOutdated) return 'old-computer';
    if (!this.deps.around().online) return 'net';
    return generation === null && standing === 'open' ? 'unwatched' : 'away';
  }

  private snapshot(): ConnectionRuntimeSnapshot {
    return this.deps.coordinator.getSnapshot();
  }

  /** As the registry has it now: name and Bridge change while the source runs. */
  private descriptor(): ConnectionDescriptor {
    return this.snapshot().connections.find(({ id }) => id === this.connection.id) ?? this.connection;
  }

  private group(): RosterConnectionGroup | undefined {
    return this.snapshot().roster.find(({ connection }) => connection.id === this.connection.id);
  }

  /** Its rows are what the computer has now, not a saved copy. */
  private listed(): boolean {
    const runtime = this.snapshot();
    const { id } = this.connection;
    const group = this.group();
    return group !== undefined && !isSavedCopy(group.source, {
      ready: readyConnectionOf(runtime) === id,
      watched: runtime.watchedConnections?.some(({ connectionId }) => connectionId === id) === true,
    });
  }

  private emit(event: SourceEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  private asOf(): number {
    this.last = Math.max(this.last + 1, this.deps.now());
    return this.last;
  }

  /** `now`: the rows are current. Otherwise they are saved ones, which only name conversations. */
  private greet(now: boolean): void {
    this.greeted = true;
    this.pace.cancel();
    const host = this.readHost();
    this.host = JSON.stringify(host);
    const window = this.feed.hello(this.table.read(this.inputs(now)));
    this.emit({ t: 'hello', host, me: meOf(this.id), ...window, asOf: this.asOf() });
  }

  private publish(): void {
    if (!this.greeted || !this.inFront) return;
    const host = this.readHost();
    const text = JSON.stringify(host);
    if (text !== this.host) {
      this.host = text;
      this.emit({ t: 'host', host });
    }
    const current = this.generation !== null;
    const { events, again } = this.feed.change(this.table.read(this.inputs(current)), {
      asOf: () => this.asOf(),
      archived: this.archived(),
      complete: current && this.listed(),
      now: this.deps.now(),
    });
    events.forEach((event) => this.emit(event));
    clearTimeout(this.again);
    if (again !== undefined) this.again = setTimeout(() => this.pace.ask(), again);
  }

  private archived(): Set<string> {
    const { backendKind } = this.connection;
    return new Set(this.group()?.agents.flatMap(({ sessions }) => sessions
      .filter(({ archived }) => archived)
      .map(({ key }) => innerKey(backendKind, key))));
  }

  private capabilities(): Capabilities {
    return this.deps.coordinator.readerOf(this.connection.id)?.capabilities ?? resolveCapabilities(this.connection.backendKind);
  }

  private readHost(): Host {
    const { backendKind, id } = this.connection;
    const group = this.group();
    return hostOf({
      agent: backendKind,
      name: this.descriptor().label,
      down: this.generation === null ? this.why ?? 'starting' : undefined,
      capabilities: this.capabilities(),
      commands: new Set(Object.keys(this.handlers) as Command[]),
      parity: false,
      group,
      ready: group !== undefined,
      version: this.snapshot().connectionDetails[id]?.bridgeVersion ?? undefined,
      fingerprint: this.stored?.fingerprint,
      since: this.stored?.since ?? 0,
      pairRequests: this.pairRequests.size,
    });
  }

  private inputs(current: boolean): ListInputs {
    const { backendKind, id } = this.connection;
    const capabilities = this.capabilities();
    const { ended, failed, saidAt, verdicts } = this.outcomes;
    return {
      source: this.id,
      agent: backendKind,
      group: this.group(),
      current,
      support: {
        questions: capabilities.agentQuestions === true,
        approvals: capabilities.execApproval,
        branches: capabilities.sessionBranch === true,
      },
      may: actionsOf(capabilities, new Set(Object.keys(this.handlers) as Command[])),
      pins: this.pins,
      put: this.stored?.put ?? {},
      since: this.stored?.since ?? 0,
      access: this.deps.around().access,
      asks: new Map(),
      runs: new Map(this.snapshot().runActivities
        ?.filter(({ connectionId }) => connectionId === id)
        .map(({ sessionKey }): [string, Text | undefined] => [sessionKey, undefined])),
      ended,
      failed,
      verdicts,
      saidAt,
      queued: () => 0,
    };
  }

  private observed({ update }: ObservedUpdate): void {
    switch (update.type) {
      case 'run_started':
        this.outcomes.started(update.sessionKey);
        break;
      case 'run_finished': {
        const { message, sessionKey, stopReason, terminalMessage } = update;
        const failure = stopReason === 'error'
          ? (terminalMessage && failureOf(terminalMessage, this.connection.label)) ?? { say: 'stop.error' }
          : undefined;
        this.outcomes.finished(sessionKey, this.deps.now(), { reply: message?.content, failure });
        break;
      }
      case 'approval_requested':
        if (update.approval.kind === 'pair') this.pairRequests.add(update.approval.id);
        break;
      case 'approval_resolved':
        this.pairRequests.delete(update.approvalId);
        break;
      default:
        return;
    }
    this.pace.ask();
  }

  private async load(): Promise<void> {
    const { id } = this.connection;
    const { coordinator, now } = this.deps;
    const [since, put, fingerprint] = await Promise.all([
      InboxMarks.since(now()),
      InboxMarks.read(id),
      coordinator.fingerprintOf(id).catch(() => undefined),
    ]);
    this.stored = { since, put, fingerprint };
    this.sync();
    // All saved conversations are read for it, so nothing waits for it.
    this.outcomes.remember(await ChatCacheService.latestReplies(id).catch(() => []));
    this.pace.ask();
  }

  /** Pins of an assistant are read when it first appears. */
  private async loadPins(group: RosterConnectionGroup): Promise<void> {
    const missing = group.agents.map(({ agent }) => agent.agentId).filter((agentId) => !this.pins.has(agentId));
    if (!missing.length) return;
    for (const agentId of missing) this.pins.set(agentId, { agentPinned: false, pinnedSessionKeys: [] });
    await Promise.all(missing.map(async (agentId) => {
      this.pins.set(agentId, await SessionPreferencesService.getAgentPreferences(this.connection.id, agentId));
    }));
    this.pace.ask();
  }
}
