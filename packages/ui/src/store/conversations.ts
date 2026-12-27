// Conversations in memory: what was read, what came as an event, and what was kept from the last time.
import { type Conv, type KeptConv, Refused, type SourceEvent, type Text, type Turn, type UiHost } from '@clawket/inbox';
import { sourceOf } from './ids';
import type { Keep } from './keep';
import { rest } from './merge';
import type { Held } from './sources';

export interface Shown extends Conv {
  /** Its source has not confirmed it since the last `hello`: read only. */
  old?: true;
  /** Older turns exist, but were not kept. */
  cut?: true;
  /** Nothing is written any more, and the words stay in `live` until the history has them. */
  ended?: true;
  /** It no longer exists for this device. It stays readable while it is open. */
  gone?: 'removed' | 'scope';
  /** When it was on screen last. */
  seen: number;
  /** `Held.epoch` when it was read. */
  epoch: number;
}
export type Convs = Readonly<Record<string, Shown>>;

/** The most that stay in memory. */
export const MOST = 60;
const ENDS_WITHIN = 3_000;
const AHEAD = { first: 1_200, next: 300, most: 12 } as const;

interface ConversationsParts {
  host: UiHost;
  keep: Keep;
  held(key: string): Held | undefined;
  /** Reads one conversation, and applies what its source said meanwhile once `accept` has run. */
  read(key: string, options: { cursor?: string; ahead?: true }, accept: (conv: Conv) => void): Promise<void>;
  /** The one on screen. */
  viewed(): string | undefined;
  /** A queued read may outlive the view or its permission. */
  mayRefresh(key: string): boolean;
  /** Its account may, and it knows by now. */
  mayRead(key: string): boolean;
  /** The user takes this message back, and it is in the outbox for that time. */
  isLeaving(nonce: string): boolean;
  /** A page of it is on screen or came in: these messages are shown by it now. */
  accepted(conv: Shown): void;
  /** `isRow`: something changed that a row of the list says too. */
  changed(convs: Convs, errors: Readonly<Record<string, Text>>, isRow: boolean): void;
}

/** Turns that did not change stay the same objects, so nothing of them is drawn again. */
function same(had: readonly Turn[], now: readonly Turn[]): Turn[] {
  const known = new Map(had.map((turn) => [turn.id, turn]));
  return now.map((turn) => {
    const before = known.get(turn.id);
    return before && JSON.stringify(before) === JSON.stringify(turn) ? before : turn;
  });
}

/** A newest page behind the older ones that are open already. */
function join(had: Shown | undefined, conv: Conv): Pick<Shown, 'cursor' | 'cut' | 'turns'> {
  const { cursor, turns } = conv;
  const at = had && turns[0] ? had.turns.findIndex(({ id }) => id === turns[0]!.id) : -1;
  if (!had || at <= 0) return { turns: same(had?.turns ?? [], turns), cursor, cut: undefined };
  return {
    turns: [...had.turns.slice(0, at), ...same(had.turns, turns)],
    // Kept without its beginning, it goes on from the page of the source. What is there already is left out then.
    cursor: had.cursor ?? (had.cut ? cursor : undefined),
    cut: undefined,
  };
}

const without = <T extends { nonce: string }>(list: readonly T[], nonce: string): T[] => list.filter((one) => one.nonce !== nonce);
const isAnswered = (turns: readonly Turn[]): boolean => turns.at(-1)?.reply.some(({ gave }) => !gave) === true;

export class Conversations {
  private all: Convs = {};
  private errors: Readonly<Record<string, Text>> = {};
  private readonly loading = new Map<string, Promise<void>>();
  private readonly next = new Map<string, Promise<void>>();
  private readonly paging = new Set<string>();
  /** Time of the row when it was read last, and when that was last tried ahead. */
  private readonly readAt = new Map<string, number>();
  private readonly triedAt = new Map<string, number>();
  private readonly aheads = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly endings = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly parts: ConversationsParts) {
    const kept = parts.host.last?.conv;
    if (kept) this.all = { [kept.key]: shownFrom(kept) };
  }

  get = (key: string): Shown | undefined => this.all[key];
  now = (): Convs => this.all;

  /** Returns whether it was taken. What is older than what is shown is not. */
  accept(conv: Conv): boolean {
    const { key } = conv;
    const held = this.parts.held(key);
    const had = this.all[key];
    if (!held || (had && !had.old && had.epoch === held.epoch && conv.asOf < had.asOf)) return false;
    const { cursor, cut, turns } = join(had, conv);
    const isEnding = !conv.live && this.endings.has(key) && !isAnswered(turns);
    if (!isEnding) this.settle(key);
    const shown: Shown = {
      ...conv, turns, cursor, cut,
      queued: conv.queued.filter(({ nonce }) => !this.parts.isLeaving(nonce)),
      unsure: conv.unsure.filter(({ nonce }) => !this.parts.isLeaving(nonce)),
      epoch: held.epoch, seen: had?.seen ?? Date.now(),
      ...(!held.isLive && { old: true }),
      ...(isEnding && { live: had!.live, ended: true }),
    };
    this.readAt.set(key, conv.item.at);
    this.put(key, shown);
    this.keep(key);
    this.parts.accepted(shown);
    return true;
  }

  /** Takes what an event says about one conversation. `conv` is for `accept`. */
  take(event: SourceEvent): void {
    if (event.t === 'live') this.live(event.key, event.live);
    else if (event.t === 'asks') this.amend(event.key, { asks: event.asks, route: event.route });
    else if (event.t === 'item') this.amend(event.item.key, { item: event.item });
    // Also one that is only kept, or was let go.
    else if (event.t === 'gone') this.leave(event.key, event.why);
  }

  private live(key: string, live: Conv['live']): void {
    const had = this.all[key];
    if (!had) return;
    this.settle(key);
    if (live || !had.live?.text || isAnswered(had.turns)) return this.amend(key, { live, ended: undefined });
    // The history gets the words a moment later. They do not vanish for that moment.
    this.amend(key, { live: { ...had.live, doing: undefined }, ended: true });
    this.endings.set(key, setTimeout(() => {
      this.endings.delete(key);
      if (this.all[key]?.ended) this.amend(key, { live: undefined, ended: undefined });
    }, ENDS_WITHIN));
    if (key === this.parts.viewed() && this.parts.held(key)?.source.kind !== 'connection') void this.load(key);
  }

  /** Nothing of a source is current any more. */
  lapse(source: string, isOld: boolean): void {
    this.edit((key, conv) => {
      if (sourceOf(key) !== source) return conv;
      if (!isOld && key === this.parts.viewed()) return conv.old ? conv : { ...conv, old: true };
      return conv.old && !isOld ? conv : asMemory(conv);
    });
  }

  /** It no longer exists here. The one on screen stays readable until the user leaves it. */
  leave(key: string, why: 'removed' | 'scope'): void {
    this.parts.keep.conv(key, undefined);
    this.settle(key);
    const had = this.all[key];
    if (had && key === this.parts.viewed()) {
      this.put(key, { ...asMemory(had), gone: why, route: { how: 'no', why: { say: 'route.gone' } } });
    } else this.drop([key]);
  }

  /** They are gone for good. */
  drop(keys: readonly string[]): void {
    for (const key of keys) {
      this.readAt.delete(key);
      this.triedAt.delete(key);
    }
    this.unload(keys);
  }

  /** Out of memory. When they were read stays known, or reading ahead would bring them all back at once. */
  private unload(keys: readonly string[]): void {
    for (const key of keys) this.settle(key);
    this.edit((key, conv) => (keys.includes(key) ? undefined : conv));
    if (keys.some((key) => key in this.errors)) {
      this.errors = Object.fromEntries(Object.entries(this.errors).filter(([key]) => !keys.includes(key)));
      this.tell();
    }
  }

  /** All of one source, after it was removed. */
  forget(source: string): void {
    this.stopAhead(source);
    const known = [...Object.keys(this.all), ...Object.keys(this.errors), ...this.readAt.keys(), ...this.triedAt.keys()];
    for (const key of new Set(known)) if (sourceOf(key) === source) this.leave(key, 'removed');
  }

  /** What was kept of it, for the moment until its source has answered. */
  async bring(key: string): Promise<void> {
    if (this.all[key]) return;
    const kept = await this.parts.host.ask({ t: 'kept', key }).catch(() => null);
    if (kept?.key === key && !this.all[key] && this.parts.held(key)) this.put(key, shownFrom(kept));
  }

  /** It is on screen from now on. */
  opened(key: string): void {
    this.amend(key, { seen: Date.now() });
    this.fail(key);
  }

  /** Whether reading it has failed. */
  hasFailed = (key: string): boolean => key in this.errors;

  /** Reads the newest page. Whoever calls has made sure that it may be read: a 3.x one only after a tap. */
  load(key: string, isAhead = false): Promise<void> {
    const name = this.nameOf(key, isAhead);
    const running = this.loading.get(name);
    if (running) return running;
    const work = this.parts.read(key, isAhead ? { ahead: true } : {}, (conv) => {
      this.accept(conv);
      this.fail(key);
    }).catch((error: unknown) => {
      const had = this.all[key];
      if (!isAhead && name === this.nameOf(key) && this.parts.viewed() === key && (!had || had.old)) {
        this.fail(key, error instanceof Refused ? error.why : { say: 'error.other' });
      }
    }).finally(() => this.loading.delete(name));
    this.loading.set(name, work);
    return work;
  }

  /** It changed. An answer that is on its way may not know that yet. */
  reload(key: string): Promise<void> {
    const name = this.nameOf(key);
    const running = this.loading.get(name);
    if (!running) return this.load(key);
    const next = this.next.get(name) ?? running.then(() => {
      this.next.delete(name);
      if (this.stillOpen(key, name)) return this.load(key);
    });
    this.next.set(name, next);
    return next;
  }

  /** An answer that was asked for before a gap may never come, and does not hold up a new one. */
  private nameOf = (key: string, isAhead = false): string => `${this.parts.held(key)?.epoch} ${isAhead} ${key}`;

  private stillOpen(key: string, name: string): boolean {
    return name === this.nameOf(key) && this.parts.mayRefresh(key);
  }

  async older(key: string): Promise<void> {
    const name = this.nameOf(key);
    const current = () => this.stillOpen(key, name) && !this.all[key]?.old && this.parts.mayRead(key);
    if (this.paging.has(name)) return;
    this.paging.add(name);
    try {
      // A page can hold nothing new: a conversation that was kept has turns from before its first page.
      for (let isDone = false; !isDone && current();) {
        isDone = true;
        const cursor = this.all[key]?.cursor;
        if (cursor === undefined) return;
        await this.parts.read(key, { cursor }, (page) => {
          const now = this.all[key];
          // Drawn anew meanwhile: the page belongs before something that is no longer the beginning.
          if (!current() || !now || now.cursor !== cursor) return;
          const known = new Set(now.turns.map(({ id }) => id));
          const at = page.turns.findIndex(({ id }) => known.has(id));
          const turns = at < 0 ? page.turns : page.turns.slice(0, at);
          this.put(key, { ...now, turns: [...turns, ...now.turns], cursor: page.cursor });
          this.parts.accepted(this.all[key]!);
          isDone = turns.length > 0 || page.cursor === cursor;
        });
      }
    } catch (error) {
      if (current()) throw error;
    } finally {
      this.paging.delete(name);
    }
  }

  /**
   * Reads what the user is likely to open next, one at a time for each source. Never on a 3.x connection: a
   * conversation there is read only after a tap. `anew`: over a new connection, where the last answer may never come.
   */
  readAhead(source: Held, { anew = false, wait = AHEAD.first as number } = {}): void {
    const { id, kind } = source.source;
    if (anew) this.stopAhead(id);
    if (kind === 'connection' || this.aheads.has(id)) return;
    const timer = setTimeout(async () => {
      const next = source.isRemoved || !source.isLive || !source.host?.ready ? undefined : source.now().items
        .filter(({ mine, state, unread }) => mine || (unread && state === 'done'))
        .sort((a, b) => b.at - a.at)
        .slice(0, AHEAD.most)
        .find(({ at, key }) => key !== this.parts.viewed() && this.readAt.get(key) !== at && this.triedAt.get(key) !== at && this.parts.mayRead(key));
      if (next) {
        // One that cannot be read is not tried again before something happens in it.
        this.triedAt.set(next.key, next.at);
        await this.load(next.key, true);
        if (this.aheads.get(id) !== timer) return;
      }
      this.aheads.delete(id);
      if (next) this.readAhead(source, { wait: AHEAD.next });
    }, wait);
    this.aheads.set(id, timer);
  }

  private stopAhead(source: string): void {
    clearTimeout(this.aheads.get(source));
    this.aheads.delete(source);
  }

  /** The shell is short of memory. */
  trim(most = MOST): void {
    const keys = Object.values(this.all).sort((a, b) => b.seen - a.seen).map(({ key }) => key);
    const open = this.parts.viewed();
    if (keys.length > most) this.unload(keys.filter((key, index) => index >= most && key !== open));
  }

  stop(): void {
    for (const timer of [...this.aheads.values(), ...this.endings.values()]) clearTimeout(timer);
  }

  /** Shows a message no longer, neither now nor after a restart. */
  without(key: string, nonce: string): void {
    const conv = this.all[key];
    if (!conv) return;
    const [queued, unsure] = [without(conv.queued, nonce), without(conv.unsure, nonce)];
    if (queued.length === conv.queued.length && unsure.length === conv.unsure.length) return;
    this.amend(key, { queued, unsure });
    this.keep(key);
    this.parts.keep.flush(`conv/${key}`);
  }

  /** Changes what is shown of one that is in memory. */
  private amend(key: string, part: Partial<Shown>): void {
    const had = this.all[key];
    if (had) this.put(key, { ...had, ...part });
  }

  private settle(key: string): void {
    clearTimeout(this.endings.get(key));
    this.endings.delete(key);
  }

  private keep(key: string): void {
    const conv = this.all[key]!;
    if (conv.turns.length && !conv.gone) this.parts.keep.conv(key, { conv, seen: conv.seen, ...(conv.cut && { cut: true }) });
  }

  private fail(key: string, why?: Text): void {
    if (this.errors[key] === why) return;
    const { [key]: _, ...others } = this.errors;
    this.errors = why === undefined ? others : { ...others, [key]: why };
    this.tell();
  }

  private put(key: string, conv: Shown): void {
    const had = this.all[key];
    this.all = { ...this.all, [key]: conv };
    this.tell(had?.item !== conv.item || had.queued !== conv.queued || had.unsure !== conv.unsure);
    if (!had) this.trim();
  }

  private edit(change: (key: string, conv: Shown) => Shown | undefined): void {
    const before = Object.entries(this.all);
    const after = before.flatMap(([key, conv]): [string, Shown][] => {
      const next = change(key, conv);
      return next ? [[key, next]] : [];
    });
    if (after.length === before.length && after.every(([, conv], index) => conv === before[index]![1])) return;
    this.all = Object.fromEntries(after);
    this.tell(true);
  }

  private tell(isRow = false): void {
    this.parts.changed(this.all, this.errors, isRow);
  }
}

/** What was said and done, and what waits. Whether it still works or asks is not known. */
const asMemory = (conv: Shown): Shown => ({
  ...conv, item: rest(conv.item), asks: [],
  // Words that are there already stay.
  ...(conv.live?.text ? { live: { ...conv.live, doing: undefined }, ended: true } : { live: undefined }),
  route: { how: 'no', why: { say: 'error.offline' } }, old: true,
});

const shownFrom = ({ at, conv, cut, seen = at }: KeptConv): Shown => asMemory({ ...conv, cut, seen, epoch: 0 });
