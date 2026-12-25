import {
  COMMANDS, Refused, isCommand,
  type AgentId, type Command, type Conv, type Fate, type Host, type Item, type Params, type Result, type Seat, type Source, type SourceEvent,
} from '@clawket/inbox';
import type { Answer } from '@clawket/link';
import { RANGE_BYTES } from '@clawket/link/limits';
import { UNKNOWN, barred, covers, may, type Bar, type Deed, type Receiver, type Target } from './permissions';
import { isJson, type Json } from './store/files';

/** One receiver's view of the hub: the same calls every `Source` has. */
export interface Attached extends Pick<Source, 'ask' | 'bytes' | 'view' | 'front'> {
  close(): void;
}

/**
 * What the link area uses of the hub. The hub may build its windows for the scope of `by`, so that a device with one
 * project gets the newest of that. It need not hide anything: the gate decides on all of it again.
 */
export interface Hub {
  /** `on` gets `hello` first, and may get it before this returns. */
  attach(by: Receiver, on: (event: SourceEvent) => void): Attached;
  /**
   * Where something is: any conversation the hub has handed out, listed or not, a project or assistant
   * (`Seat.place`), and a file by its `ref`. For a device with a limited scope, undefined is `gone`.
   */
  conversation(key: string): Target | undefined;
  project(agent: AgentId, id: string): Target | undefined;
  file(ref: string): Target | undefined;
}

/** What the link area itself knows and does. */
export interface LinkSide {
  /** Its part of `Host`, as `who` may see it. */
  host(who: Receiver): Pick<Host, 'devices' | 'away' | 'lan' | 'reach'>;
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

const BARS: Record<Bar, Extract<Answer, { ok: false }>> = {
  owner: { ok: false, code: 'forbidden', error: { say: 'error.ownerOnly' } },
  view: { ok: false, code: 'forbidden', error: { say: 'error.viewOnly' } },
  gone: { ok: false, code: 'gone', error: { say: 'route.gone' } },
};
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
  private host: Host | undefined;
  /** Settles with the first `hello`. */
  private readonly greeted: Promise<void>;
  private greet = (): void => {};
  /** The last `Host` that went out. An unchanged one does not go out again. */
  private said = '';
  /** What this receiver knows about. Nothing says `gone` of a conversation it has never seen. */
  private readonly shown = new Set<string>();
  private viewed: string | undefined;
  private isFront = false;
  private isClosed = false;

  constructor(private readonly use: GateUse) {
    this.greeted = new Promise((done) => { this.greet = done; });
  }

  /** Starts, or starts over with a new `hello` because the rights have changed. */
  open(): void {
    this.attached?.close();
    this.attached = undefined;
    this.host = undefined;
    this.shown.clear();
    const who = this.use.who();
    if (!who || this.isClosed) return;
    let isCurrent = true;
    const attached = this.use.hub.attach(who, (event) => { if (isCurrent) this.heard(event); });
    // A `hello` that is too much for a slow line ends it, and with it this gate, before the hub has returned.
    if (this.isClosed) return attached.close();
    this.attached = {
      ask: (name, params) => attached.ask(name, params),
      bytes: (ref, part) => attached.bytes(ref, part),
      view: (key) => attached.view(key),
      front: (on) => attached.front(on),
      close: () => { isCurrent = false; attached.close(); },
    };
    if (this.isFront) attached.front(true);
    if (this.viewed !== undefined) this.view(this.viewed);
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
    const who = this.use.who();
    const sees = who && key !== undefined && may(who, 'conv', this.use.hub.conversation(key) ?? UNKNOWN);
    this.attached?.view(sees ? key : undefined);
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
    const bar = this.bar(name, params);
    if (bar) return bar;
    const who = this.use.who();
    const { attached } = this;
    if (!who || !attached) return BARS.gone;
    if (name === 'bytes') {
      const read = await attached.bytes(String(params.ref), partOf(params));
      return this.bar(name, params) ?? { ok: true, ...read };
    }
    if (COMMANDS[name].link && who.owner) return UNSUPPORTED;
    const result = await (this.use.link.ask(who, name, params) ?? attached.ask(name, params as Params<Command>));
    if (name === 'leave') return { ok: true, json: result };
    if (name === 'away' || name === 'lan') await this.greeted;
    // Rights can change while an Agent is read. What was carried out is reported as it happened.
    const now = this.use.who();
    if (!now) return BARS.gone;
    return (COMMANDS[name].who === 'read' && this.bar(name, params)) || { ok: true, json: this.result(now, name, params, result) };
  }

  /** The answer that stops a command here, if one does. */
  private bar(name: Command | 'bytes', params: Json): Extract<Answer, { ok: false }> | undefined {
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
    const seen = this.event(who, event);
    if (!seen) return;
    if (seen.t === 'host' || seen.t === 'hello') {
      const before = this.said;
      this.said = JSON.stringify(seen.host);
      if (seen.t === 'host' && this.said === before) return;
    }
    this.use.send(seen);
    if (event.t !== 'hello') return;
    this.greet();
    if (who.owner) for (const missed of this.use.link.waiting()) this.use.send(missed);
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
        return this.sees(who, event.t, event.key) ? { ...event, route: this.route(who, event.route) } : undefined;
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
        return this.host && this.hostFor(who, this.host);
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
    if (who.scope !== 'all') this.shown.add(item.key);
    else if (who.write) return item;
    const { parent, ...rest } = item;
    return {
      ...rest,
      ...(parent !== undefined && this.sees(who, 'conv', parent) && { parent }),
      ...(!who.write && { may: [] }),
    };
  }

  private conv(who: Receiver, conv: Conv): Conv {
    return { ...conv, item: this.item(who, conv.item), route: this.route(who, conv.route) };
  }

  private route(who: Receiver, route: Conv['route']): Conv['route'] {
    return who.write ? route : { how: 'no', why: { say: 'error.viewOnly' } };
  }

  private hostFor(who: Receiver, host: Host): Host {
    const { counts, replaces, agents, away: _away, lan: _lan, reach: _reach, ...rest } = host;
    const from = this.use.link.cameFrom(who);
    return {
      ...rest,
      agents: agents.filter(({ id }) => covers(who.scope, { agent: id, any: true })).map((seat) => seatFor(who, seat)),
      ...(who.owner && counts && { counts }),
      // A pairing for one project replaces only what the device had through it, not another one of the whole Agent.
      ...(replaces && { replaces: replaces.filter(({ agent, fp }) => covers(who.scope, { agent }) || (covers(who.scope, { agent, any: true }) && from.includes(fp))) }),
      ...this.use.link.host(who),
    };
  }
}

/** An assistant belongs to the whole Agent, not to one of its projects. */
function seatFor(who: Receiver, { members, ...seat }: Seat): Seat {
  return { ...seat, ...(members && covers(who.scope, { agent: seat.id }) && { members }), ...(!who.write && { may: [] }) };
}

function partOf({ at, n, small }: Json): { at: number; n: number } | 'small' {
  if (small === true) return 'small';
  const count = (value: unknown, otherwise: number): number => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : otherwise);
  return { at: count(at, 0), n: Math.min(count(n, RANGE_BYTES), RANGE_BYTES) };
}

/** A refusal says that nothing happened. Any other error proves nothing. */
function answerOf(error: unknown): Answer | undefined {
  if (!(error instanceof Refused) || error.why.say === 'error.uncertain') return undefined;
  const { say } = error.why;
  return { ok: false, code: say === 'error.unsupported' ? 'unsupported' : say === 'error.offline' ? 'offline' : 'refused', error: error.why };
}
