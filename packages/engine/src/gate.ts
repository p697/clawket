import {
  COMMANDS, Refused, isCommand, splitInner,
  type AgentId, type Bytes, type Command, type Conv, type Fate, type Host, type Item, type Params, type Result, type Seat, type Source, type SourceEvent,
} from '@clawket/inbox';
import type { Answer } from '@clawket/link';
import { RANGE_BYTES } from '@clawket/link/limits';
import { UNKNOWN, barred, covers, may, type Bar, type Deed, type Receiver, type Target } from './permissions';
import { isJson, type Json } from './store/files';

/** One receiver that listens. */
export interface Attached extends Pick<Source, 'view' | 'front'> {
  close(): void;
}

/**
 * What the link area uses of the hub. The hub builds its windows for the scope of `by`, so that a device with one
 * project gets the newest of that. It need not hide anything: the gate decides on all of it again.
 */
export interface Hub {
  /** The engine is about to end. Nothing new begins. */
  readonly isClosing: boolean;
  endpoint?(agent: string): string | undefined;
  match?(agent: string, project: string | undefined, moves: { key: string; nativeId: string }[]): string[] | undefined;
  alerts?(by: Receiver): {
    items: Item[]; fresh(key: string): boolean; elsewhere?(key: string): boolean; run?(key: string): string | undefined;
  } | undefined;
  detail?(key: string): import('./letter').Detail | undefined;
  /** `on` gets `hello` first, and may get it before this returns. Nobody is in front before `front` says so. */
  attach(by: Receiver, on: (event: SourceEvent) => void): Attached;
  /** Both reject as those of a `Source` do. */
  ask<C extends Command>(by: Receiver, name: C, params: Params<C>): Promise<Result<C>>;
  bytes(ref: string, part: Part): Promise<Bytes>;
  host(): Host;
  /**
   * Settles when the first list of its Agent has been read, or after a while. Then this is why nobody can say yet
   * whether the conversation exists.
   */
  known(key: string): Promise<Refused | undefined>;
  /** The same for a project. It tells nothing about one that `by` may not see. */
  knownProject(by: Receiver, agent: AgentId, id: string): Promise<Refused | undefined>;
  /**
   * Where something is: any conversation the hub has handed out, listed or not, a project or assistant
   * (`Seat.place`), and a file by its `ref`. For a device with a limited scope, undefined is `gone`.
   */
  conversation(key: string): Target | undefined;
  project(agent: AgentId, id: string): Target | undefined;
  file(ref: string): Target | undefined;
}

export type Part = { at: number; n: number } | 'small';

/** What the link area itself knows and does. */
export interface LinkSide {
  /** Its part of `Host`, as `who` may see it. */
  history?(who: Receiver): { replaces: { agent: string; fp: string }[]; was: Map<string, string[]>; tracked: boolean };
  canPush?(who: Receiver): boolean;
  host(who: Receiver): Pick<Host, 'devices' | 'away' | 'lan' | 'reach' | 'replaces'>;
  /** Fingerprints of the 3.x pairings `who` joined through. */
  cameFrom(who: Receiver): readonly string[];
  /** Undefined: the command is for the hub. */
  ask(who: Receiver, name: Command, params: Json): Promise<unknown> | undefined;
  /** What an owner who comes now has missed. */
  waiting(): readonly SourceEvent[];
}

export interface GateUse {
  hub: Hub;
  link: LinkSide;
  /** Asked for each command and each event, so a changed right counts at once. Undefined: it has none any more. */
  who(): Receiver | undefined;
  send(event: SourceEvent): void;
}

/** The parameters that name something. Anything but text could mean one thing here and another in the hub. */
const NAMING = ['key', 'agent', 'place', 'project', 'from', 'ref'] as const;
type Naming = Partial<Record<(typeof NAMING)[number], string>>;

/** A device gives up after 60 seconds. What takes longer goes on here, but no longer holds one of its places. */
const PATIENCE = 120_000;

type Refusal = Extract<Answer, { ok: false }>;
const BARS: Record<Bar, Refusal> = {
  owner: { ok: false, code: 'forbidden', error: { say: 'error.ownerOnly' } },
  view: { ok: false, code: 'forbidden', error: { say: 'error.viewOnly' } },
  gone: { ok: false, code: 'gone', error: { say: 'route.gone' } },
};
const OFFLINE: Answer = { ok: false, code: 'offline', error: { say: 'error.offline' } };
const UNSUPPORTED: Answer = { ok: false, code: 'unsupported', error: { say: 'error.unsupported' } };
const FAILED: Answer = { ok: false, code: 'failed', error: { say: 'error.uncertain' } };
/** Reading a file changes nothing, so nothing about it is uncertain. */
const UNREAD: Answer = { ok: false, code: 'refused', error: { say: 'file.failed' } };

/**
 * Between one receiver and the hub. Every command and every event passes here, and `may` decides on each, whatever
 * the hub did before. It also builds what differs for each receiver: `Host`, `Me`, routes and actions.
 */
export class Gate {
  private attached: Attached | undefined;
  private was?: Map<string, string[]>;
  private host: Host | undefined;
  /** The last `Host` that went out. An unchanged one does not go out again. */
  private said = '';
  private scope = '';
  /** What this receiver knows about. Nothing says `gone` of a conversation it has never seen. */
  private readonly shown = new Set<string>();
  private viewed: string | undefined;
  /** What of that the hub has been told. */
  private followed: string | undefined;
  private isFront = false;
  private isClosed = false;

  constructor(private readonly use: GateUse) {}

  /** Starts, or starts over with a new `hello` because the rights have changed. */
  open(): void {
    this.attached?.close();
    this.attached = undefined;
    this.host = undefined;
    this.followed = undefined;
    this.shown.clear();
    const who = this.use.who();
    if (!who || this.isClosed) return;
    let isCurrent = true;
    const attached = this.use.hub.attach(who, (event) => { if (isCurrent) this.heard(event); });
    // A `hello` that is too much for a slow line ends it, and with it this gate, before the hub has returned.
    if (this.isClosed) return attached.close();
    this.attached = {
      view: (key) => attached.view(key),
      front: (on) => attached.front(on),
      close: () => { isCurrent = false; attached.close(); },
    };
    if (this.isFront) attached.front(true);
    this.follow();
  }

  close(): void {
    this.isClosed = true;
    this.attached?.close();
    this.attached = undefined;
  }

  front(on: boolean): void {
    this.isFront = on;
    this.attached?.front(on);
  }

  view(key?: string): void {
    this.viewed = key;
    this.follow(true);
  }

  /** The hub reads what is looked at, so it hears only of what may be seen. That can change while someone looks. */
  private follow(isAsked = false): void {
    const who = this.use.who();
    const now = who && this.viewed !== undefined && this.sees(who, 'conv', this.viewed) ? this.viewed : undefined;
    if (!this.attached || (now === this.followed && !isAsked)) return;
    this.followed = now;
    this.attached.view(now);
  }

  /** Something in the link's own part of `Host` is different now. */
  hostChanged(): void {
    if (this.host) this.heard({ t: 'host', host: this.host });
  }

  /** An event of the link area. */
  tell(event: SourceEvent): void {
    if (this.host) this.heard(event);
  }

  /** Always settles. */
  async request(name: string, params: unknown): Promise<Answer> {
    let timer: NodeJS.Timeout | undefined;
    const lost = name === 'bytes' ? UNREAD : FAILED;
    const late = new Promise<Answer>((done) => { timer = setTimeout(() => done(lost), PATIENCE).unref(); });
    try {
      return await Promise.race([this.carryOut(name, isJson(params) ? params : {}), late]);
    } catch (error) {
      return answerOf(error) ?? lost;
    } finally {
      clearTimeout(timer);
    }
  }

  private async carryOut(name: string, params: Json): Promise<Answer> {
    if (name !== 'bytes' && !isCommand(name)) return UNSUPPORTED;
    const { hub } = this.use;
    let bar = this.bar(name, params);
    if (bar?.code === 'gone') {
      const why = await this.unread(params);
      bar = this.bar(name, params);
      if (bar?.code === 'gone') return why ?? bar;
    }
    if (bar) return bar;
    const who = this.use.who();
    if (!who || this.isClosed) return BARS.gone;
    // A newer engine may ask again while this one ends.
    if (hub.isClosing && name !== 'retire') return OFFLINE;
    if (name === 'bytes') {
      const read = await hub.bytes(String(params.ref), partOf(params));
      return this.bar(name, params) ?? { ok: true, ...read };
    }
    if (COMMANDS[name].link && who.owner) return UNSUPPORTED;
    let result = await (this.use.link.ask(who, name, params) ?? hub.ask(who, name, params as Params<Command>));
    if (name === 'leave') return { ok: true, json: result };
    if (name === 'fate' && who.scope !== 'all') result = await this.fates(result as Result<'fate'>);
    // Rights can change while an Agent is read. What was carried out is reported as it happened.
    const still = this.use.who();
    if (!still) return BARS.gone;
    return ((COMMANDS[name].who === 'read' || name === 'permissions') && this.bar(name, params)) || { ok: true, json: this.result(still, name, params, result) };
  }

  /**
   * Right after a start a conversation is in no list yet, and no project is known, so nobody knows whether it is in
   * scope. Waits for that, and says why it is still not known. Only for an Agent that the device knows about.
   */
  private async unread({ key, from, agent, place, project }: Json): Promise<Refusal | undefined> {
    const { hub } = this.use;
    for (const named of [key, from]) {
      const why = typeof named === 'string' && (await this.wait(splitInner(named)?.agent, () => hub.known(named)));
      if (why) return why;
    }
    const inside = place ?? project;
    return typeof inside === 'string' ? this.wait(agent, (who, of) => hub.knownProject(who, of, inside)) : undefined;
  }

  private async wait(agent: unknown, known: (who: Receiver, agent: AgentId) => Promise<Refused | undefined>): Promise<Refusal | undefined> {
    const who = this.use.who();
    if (typeof agent !== 'string' || !who || !covers(who.scope, { agent, any: true })) return undefined;
    const why = await known(who, agent);
    return why && refusalOf(why);
  }

  /**
   * A page takes `unknown` for a message that may be lost, and sends it again. So while nobody knows whether its
   * conversation is in scope, the answer is the one after which the page asks again.
   */
  private async fates(fates: Result<'fate'>): Promise<Result<'fate'>> {
    return Object.fromEntries(await Promise.all(Object.entries(fates).map(async ([nonce, fate]): Promise<[string, Fate]> =>
      [nonce, (await this.unread({ key: fate.key })) ? { state: 'started' } : fate])));
  }

  /** The answer that stops a command here, if one does. */
  private bar(name: Command | 'bytes', params: Json): Refusal | undefined {
    const who = this.use.who();
    if (!who || NAMING.some((field) => params[field] !== undefined && typeof params[field] !== 'string')) return BARS.gone;
    const targets = name === 'bytes' ? [this.use.hub.file(String(params.ref)) ?? UNKNOWN] : this.targets(name, params);
    const bar = (targets.length > 0 ? targets : [undefined]).map((target) => barred(who, name, target, params)).find(Boolean);
    if (bar !== 'gone') return bar && BARS[bar];
    const say = name === 'bytes' ? 'file.gone' : params.key === undefined && params.from === undefined ? 'error.projectGone' : 'route.gone';
    return { ...BARS.gone, error: { say } };
  }

  /** Everything the parameters name. Each has to be in scope, or one that is could open a door to another. */
  private targets(name: Command, { key, agent, place, project, from }: Naming): Target[] {
    const { hub } = this.use;
    const found: (Target | undefined)[] = [];
    if (key !== undefined) found.push(hub.conversation(key));
    if (from !== undefined) found.push(hub.conversation(from));
    const inside = name === 'create' ? place : project;
    if (inside !== undefined) found.push(hub.project(agent ?? '', inside));
    // The pairing `manage` gives reaches the whole Agent, and so does a new conversation in no project.
    const isWhole = name === 'manage' || (name === 'create' && found.length === 0);
    if (agent !== undefined) found.push(isWhole ? { agent } : { agent, any: true });
    return found.map((target) => target ?? UNKNOWN);
  }

  // What this receiver sees of it

  private heard(event: SourceEvent): void {
    const who = this.use.who();
    // The way is the client's own to say, and before `hello` nothing else means anything.
    if (!who || event.t === 'up' || event.t === 'down' || (!this.host && event.t !== 'hello')) return;
    // A gateway may have reconnected to another destination since this viewer was attached.
    if (event.t === 'hello') this.scope = JSON.stringify(who.scope);
    if (event.t === 'host' && this.attached && JSON.stringify(who.scope) !== this.scope) return this.open();
    if (this.was && (event.t === 'items' || event.t === 'gone' ||
      (event.t === 'item' && (!this.was.size || this.was.has(event.item.key))))) this.hostChanged();
    const seen = this.event(who, event);
    if (seen && this.isNews(seen)) this.use.send(seen);
    if (event.t === 'items') this.dropLost(who);
    if (event.t === 'hello' && who.owner) for (const missed of this.use.link.waiting()) this.use.send(missed);
    if (event.t === 'item' || event.t === 'items' || event.t === 'gone') this.follow();
  }

  /** A window does not name what is no longer in it, and older rows that the receiver holds may have left its scope as well. */
  private dropLost(who: Receiver): void {
    for (const key of this.shown) {
      // One that is nowhere any more gets its own `gone` from the hub.
      if (!this.use.hub.conversation(key) || this.sees(who, 'item', key)) continue;
      this.shown.delete(key);
      this.use.send({ t: 'gone', key, why: 'scope' });
    }
  }

  private isNews(event: SourceEvent): boolean {
    if (event.t !== 'host' && event.t !== 'hello') return true;
    const before = this.said;
    this.said = JSON.stringify(event.host);
    return event.t === 'hello' || this.said !== before;
  }

  private event(who: Receiver, event: SourceEvent): SourceEvent | undefined {
    switch (event.t) {
      case 'hello': {
        this.host = event.host;
        const me = { id: who.id, owner: who.owner, write: who.write, ...(who.scope !== 'all' && { limited: true as const }) };
        return { ...event, host: this.hostFor(who, event.host), me, items: this.items(who, event.items) };
      }
      case 'host':
        this.host = event.host;
        return { ...event, host: this.hostFor(who, event.host) };
      case 'items':
        return { ...event, items: this.items(who, event.items) };
      case 'item':
        if (this.sees(who, event.t, event.item.key)) return { ...event, item: this.item(who, event.item) };
        return this.shown.delete(event.item.key) ? { t: 'gone', key: event.item.key, why: 'scope' } : undefined;
      case 'gone':
        return who.scope === 'all' || this.shown.delete(event.key) ? event : undefined;
      case 'conv':
        return this.sees(who, event.t, event.conv.key) ? { ...event, conv: this.conv(who, event.conv) } : undefined;
      case 'asks':
        return this.sees(who, event.t, event.key) ? {
          ...event, asks: this.asks(who, event.key, event.asks), route: this.route(who, event.route),
        } : undefined;
      case 'live': case 'done': case 'touch': case 'sent': case 'note':
        return this.sees(who, event.t, event.key) ? event : undefined;
      default:
        return may(who, event.t) ? event : undefined;
    }
  }

  private result(who: Receiver, name: Command, { agent }: Json, result: unknown): unknown {
    switch (name) {
      case 'conv':
        return this.conv(who, result as Conv);
      case 'list': {
        const found = result as Result<'list'>;
        return { ...found, items: this.items(who, found.items) };
      }
      case 'find': {
        const found = result as Result<'find'>;
        const hits = found.hits.filter(({ item }) => this.sees(who, 'item', item.key));
        return { ...found, hits: hits.map((hit) => ({ ...hit, item: this.item(who, hit.item) })) };
      }
      case 'projects':
        return (result as Result<'projects'>).filter(({ path }) => covers(who.scope, { agent: String(agent), folder: path }));
      case 'fate':
        return Object.fromEntries(Object.entries(result as Result<'fate'>).map(([nonce, fate]): [string, Fate] =>
          [nonce, fate.key === undefined || this.sees(who, 'conv', fate.key) ? fate : { state: 'unknown' }]));
      case 'setup':
        return this.hostFor(who, result as Host);
      case 'away': case 'lan':
        return this.hostFor(who, this.use.hub.host());
      default:
        return result;
    }
  }

  private sees(who: Receiver, name: Deed, key: string): boolean {
    return may(who, name, this.use.hub.conversation(key) ?? UNKNOWN);
  }

  private items(who: Receiver, items: readonly Item[]): Item[] {
    return items.filter((item) => this.sees(who, 'item', item.key)).map((item) => this.item(who, item));
  }

  private item(who: Receiver, item: Item): Item {
    const was = this.was?.get(item.key);
    if (was) item = { ...item, was };
    if (who.scope !== 'all') this.shown.add(item.key);
    else if (who.write) return item;
    const { parent, ...rest } = item;
    if (!who.write && 'removeKind' in rest) delete rest.removeKind;
    return {
      ...rest,
      ...(parent !== undefined && this.sees(who, 'conv', parent) && { parent }),
      ...(!who.write && { may: [] }),
    };
  }

  private conv(who: Receiver, conv: Conv): Conv {
    return { ...conv, item: this.item(who, conv.item), asks: this.asks(who, conv.key, conv.asks), route: this.route(who, conv.route) };
  }

  /** An upgraded device may send messages but lack the right to answer this Agent's requests. */
  private asks(who: Receiver, key: string, asks: Conv['asks']): Conv['asks'] {
    if (!asks.length || this.sees(who, 'answer', key)) return asks;
    return asks.map((ask) => ({ ...ask, viewOnly: true }));
  }

  private route(who: Receiver, route: Conv['route']): Conv['route'] {
    return who.write ? route : { how: 'no', why: { say: 'error.viewOnly' } };
  }

  private hostFor(who: Receiver, host: Host): Host {
    const { counts, replaces, agents, away: _away, lan: _lan, reach: _reach, ...rest } = host;
    const from = this.use.link.cameFrom(who);
    const history = from.length ? this.use.link.history?.(who) : undefined;
    this.was = history?.tracked ? history.was : undefined;
    const available = agents.filter(({ id }) => covers(who.scope, { agent: id, any: true })).map((seat) => seatFor(who, seat));
    const can = { ...host.can };
    if (!available.some(seat => seat.modes)) delete can.permissions;
    if (!available.some(seat => seat.may.includes('reset'))) delete can.reset;
    // Readers may list archived conversations. Only writable rows have an archive action.
    if (!who.write) delete can.remove;
    return {
      ...rest,
      agents: available,
      ...(who.owner && counts && { counts }),
      // A pairing for one project replaces only what the device had through it, not another one of the whole Agent.
      ...(replaces && { replaces: replaces.filter(({ agent, fp }) => covers(who.scope, { agent }) || (covers(who.scope, { agent, any: true }) && from.includes(fp))) }),
      ...this.use.link.host(who),
      ...(history && { replaces: history.replaces }),
      can: this.use.link.canPush?.(who) ? { ...can, push: true } : can,
    };
  }
}

/** An assistant belongs to the whole Agent, not to one of its projects. */
function seatFor(who: Receiver, { members, modes, ...seat }: Seat): Seat {
  return { ...seat, ...(who.write && modes && { modes }), ...(members && covers(who.scope, { agent: seat.id }) && { members }), ...(!who.write && { may: [] }) };
}

function partOf({ at, n, small }: Json): Part {
  if (small === true) return 'small';
  const count = (value: unknown, otherwise: number): number => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : otherwise);
  return { at: count(at, 0), n: Math.min(count(n, RANGE_BYTES), RANGE_BYTES) };
}

/** A refusal says that nothing happened. Any other error proves nothing. */
function answerOf(error: unknown): Answer | undefined {
  return error instanceof Refused && error.why.say !== 'error.uncertain' ? refusalOf(error) : undefined;
}

function refusalOf({ why }: Refused): Refusal {
  const { say } = why;
  return { ok: false, code: say === 'error.unsupported' ? 'unsupported' : say === 'error.offline' ? 'offline' : 'refused', error: why };
}
