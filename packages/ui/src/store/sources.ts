// What the page has of one source: whether it can be asked, what it said about itself, and its rows.
import type { DownWhy, Host, Item, Kept, Me, Params, Source, SourceEvent, UiHost, Way } from '@clawket/inbox';

/**
 * live: everything is current.
 * starting: not yet, or no longer for less than 20 s, and it may come back by itself. Its rows keep their place and their state.
 * old: for longer. What it said last is only a memory.
 */
export type Phase = 'starting' | 'live' | 'old';
export const PATIENCE = 20_000;
/** A source that is down for one of these does not come back by itself, so nobody waits for it. */
export const STAYS_DOWN: readonly DownWhy[] = ['needs-you', 'old-app', 'old-computer', 'paused', 'removed', 'unwatched'];

/** Sources there are, whether the page has them already or not. */
export const announced = ({ links, sources }: UiHost): string[] => [...sources, ...links].map(({ id }) => id);

/** One source as components see it. A new object after every change. */
export interface SourceView {
  readonly id: string;
  readonly kind: Source['kind'];
  readonly source: Source;
  readonly phase: Phase;
  /** It has been live since the page started, so what is known of it is more than what was kept. */
  readonly wasLive: boolean;
  /** While it is up. */
  readonly way?: Way;
  /** While it is down. */
  readonly why?: DownWhy;
  readonly host?: Host;
  readonly me?: Me;
  readonly items: readonly Item[];
  /** Its Agents the shell shows itself, which `host` and `items` leave out. */
  readonly omits: ReadonlySet<string>;
  /** With them. What is kept says so of every Agent: the shell matches its pairings by it. */
  readonly whole?: Host;
  /** Rows from before, until an engine that has just started has read everything. */
  readonly leftover: ReadonlySet<string>;
  /** The time of its clock at which `items` was said. */
  readonly asOf: number;
  /** Older conversations exist, `list` brings them. */
  readonly more: boolean;
  /** Another one after every `hello`, which drops the rows that came with `list`. */
  readonly epoch: number;
  readonly update?: Omit<Extract<SourceEvent, { t: 'update' }>, 't'>;
}

interface Row {
  item: Item;
  /** When its source said so. An event has no time and counts as the newest. */
  asOf: number;
  /** It came with `list`, so a new window does not take it away. */
  paged?: true;
  leftover?: true;
}
type Marked = Params<'mark'>['what'];
interface Mark {
  what: Marked;
  at: number;
}
const MARKS: { readonly [W in Marked]: Partial<Item> } = {
  read: { unread: false }, put: { mine: false, unread: false, put: true }, back: { put: undefined }, pin: { pinned: true }, unpin: { pinned: false },
};
/** A newer reply is never dismissed unseen. */
const markedWith = (item: Item, { what, at }: Mark): Item =>
  (item.at <= at || what === 'pin' || what === 'unpin' ? { ...item, ...MARKS[what] } : item);

let epochs = 0;

export class Held {
  host?: Host;
  me?: Me;
  way?: Way;
  why?: DownWhy;
  /** Another one after every `hello` of any source: only within one can times be compared, and answers awaited. */
  epoch = ++epochs;
  /** Since when nothing has been current. */
  downAt?: number = Date.now();
  /** Since when it has been up, for the links that stand in for a 3.x connection. */
  upAt?: number;
  private wasLive = false;
  private wasOld = false;
  /** It is no longer one of the sources. Whatever it still answers is dropped. */
  isRemoved = false;
  update?: SourceView['update'];
  asOf = 0;
  private more = false;
  private readonly rows = new Map<string, Row>();
  private readonly marks = new Map<string, Mark[]>();
  private view?: SourceView;

  /** `native`: pairings the shell shows itself. Their Agents are left out of this computer. */
  constructor(readonly source: Source, kept?: Kept['lists'][string], private native: readonly string[] = []) {
    if (!kept) return;
    this.host = kept.host;
    this.me = kept.me;
    this.asOf = kept.asOf;
    for (const item of kept.items) this.rows.set(item.key, { item, asOf: kept.asOf });
  }

  get isLive(): boolean {
    return this.downAt === undefined;
  }

  get phase(): Phase {
    if (this.downAt === undefined) return 'live';
    const staysDown = this.why !== undefined && STAYS_DOWN.includes(this.why);
    return staysDown || Date.now() - this.downAt >= PATIENCE ? 'old' : 'starting';
  }

  item(key: string): Item | undefined {
    const item = this.rows.get(key)?.item;
    return item && (this.marks.get(key) ?? []).reduce(markedWith, item);
  }

  leaveOut(native: readonly string[]): void {
    this.native = native;
    this.view = undefined;
  }

  now(): SourceView {
    const { asOf, epoch, me, phase, source, update, wasLive, way, why } = this;
    if (this.view?.phase === phase) return this.view;
    const omits = new Set(this.host?.replaces?.flatMap(({ agent, fp }) => (this.native.includes(fp) ? [agent] : [])));
    const host = this.host && omits.size ? { ...this.host, agents: this.host.agents.filter(({ id }) => !omits.has(id)) } : this.host;
    this.view = {
      id: source.id, kind: source.kind, source, phase, wasLive, way, why, host, me, asOf, epoch, update, omits, whole: this.host,
      items: [...this.rows.keys()].map((key) => this.item(key)!).filter(({ agent }) => !omits.has(agent)),
      leftover: new Set([...this.rows].flatMap(([key, { leftover }]) => (leftover ? [key] : []))),
      more: this.more,
    };
    return this.view;
  }

  /** Takes what an event says about the source and its rows. */
  take(event: SourceEvent): void {
    this.view = undefined;
    switch (event.t) {
      case 'up':
        this.way = event.way;
        this.upAt ??= Date.now();
        this.why = undefined;
        return;
      case 'down':
        this.fall(event.why);
        return;
      case 'hello':
        this.epoch = ++epochs;
        this.me = event.me;
        this.window(event, { isNew: true, isReading: !event.host.ready });
        this.hostIs(event.host);
        // Rows that a source saved itself come before `down`, and without `up`. They are no news.
        if (this.way === undefined) return;
        this.downAt = undefined;
        this.wasLive = true;
        return;
      case 'host':
        this.hostIs(event.host);
        return;
      case 'items':
        if (event.asOf >= this.asOf) this.window(event);
        return;
      case 'item':
        this.rows.set(event.item.key, { asOf: this.asOf, ...this.rows.get(event.item.key), item: event.item, leftover: undefined });
        return;
      case 'gone':
        this.rows.delete(event.key);
        return;
      case 'done':
        this.amend(event.key, { state: event.state, line: event.line });
        return;
      case 'update':
        this.update = { state: event.state, why: event.why };
        return;
      default:
    }
  }

  fall(why: DownWhy): void {
    this.view = undefined;
    this.downAt ??= Date.now();
    this.way = this.upAt = undefined;
    this.why = why;
  }

  /**
   * The page was off the screen. A phone may have frozen it, and time that passed there says nothing about a
   * connection: what was not old before has its 20 s from the return on.
   */
  sleep(isAsleep: boolean): void {
    if (isAsleep) this.wasOld = this.phase === 'old';
    else if (!this.isLive && !this.wasOld) this.downAt = Date.now();
    this.view = undefined;
  }

  /** Rows of an answer. What the source has said since is applied by the caller afterwards. */
  page(items: readonly Item[], asOf: number): void {
    this.view = undefined;
    for (const item of items) {
      const had = this.rows.get(item.key);
      if (!had) this.rows.set(item.key, { item, asOf, paged: true });
      else if (asOf >= had.asOf) this.rows.set(item.key, { ...had, item, asOf, leftover: undefined });
    }
  }

  /** The row of a conversation that was read. One that is not in the list does not get there by being read. */
  refresh(item: Item, asOf: number): void {
    if (this.rows.has(item.key)) this.page([item], asOf);
  }

  /** Shows a mark before the source has confirmed it. Returns how it ended. */
  mark(key: string, what: Marked, at: number): (isDone: boolean) => void {
    const mark = { what, at };
    this.view = undefined;
    this.marks.set(key, [...(this.marks.get(key) ?? []), mark]);
    return (isDone) => {
      this.view = undefined;
      const left = (this.marks.get(key) ?? []).filter((one) => one !== mark);
      if (left.length) this.marks.set(key, left);
      else this.marks.delete(key);
      const row = this.rows.get(key);
      if (isDone && row) row.item = markedWith(row.item, mark);
    };
  }

  private hostIs(host: Host): void {
    this.host = host;
    if (!host.ready) return;
    for (const [key, { leftover }] of this.rows) if (leftover) this.rows.delete(key);
  }

  private amend(key: string, part: Partial<Item>): void {
    const row = this.rows.get(key);
    if (row) row.item = { ...row.item, ...part };
  }

  /** `isReading`: the source has just started, so what is missing may only not have been read yet. */
  private window(
    { asOf, items, more }: { asOf: number; items: readonly Item[]; more?: true },
    { isNew = false, isReading = false } = {},
  ): void {
    const before = [...this.rows];
    this.rows.clear();
    for (const item of items) this.rows.set(item.key, { item, asOf });
    for (const [key, row] of before) {
      if (this.rows.has(key)) continue;
      if (isReading) this.rows.set(key, { ...row, paged: undefined, leftover: true });
      else if (!isNew && (row.paged || row.leftover)) this.rows.set(key, row);
    }
    this.asOf = asOf;
    this.more = more === true;
  }
}
