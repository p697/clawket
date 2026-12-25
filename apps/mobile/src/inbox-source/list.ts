import type { Item, SourceEvent } from '@clawket/inbox';

const WINDOW = 500;
const PAGE = 50;
/** More changed rows than this go out as one new window. */
const PATCHES = 50;
/** A row whose line is all that changes, such as during a run, goes out at most this often. */
const LINE_EVERY_MS = 1_000;
/** As many conversations as a backend lists at most. What falls off the end of such a list still exists. */
const LONGEST_LIST = 200;

const newestFirst = (a: Item, b: Item): number => b.at - a.at || (a.key < b.key ? -1 : 1);

type Window = { items: Item[]; more?: true };

function windowOf(rows: ReadonlyMap<string, Item>): Window {
  const items = [...rows.values()]
    .sort(newestFirst)
    .filter((item, index) => index < WINDOW || item.pinned || item.mine || item.main);
  return { items, ...(items.length < rows.size ? { more: true } : {}) };
}

/** What the page has of the list, and which events bring it up to date. */
export class ListFeed {
  /** By key, as last sent. */
  private readonly sent = new Map<string, Item>();
  /** Keys that went out with `list`. A new window does not take them away. */
  private readonly paged = new Set<string>();
  private readonly lineAt = new Map<string, number>();
  private rows: ReadonlyMap<string, Item> = new Map();

  /** Starts over: the page drops what it had. */
  hello(rows: ReadonlyMap<string, Item>): Window {
    this.paged.clear();
    this.lineAt.clear();
    return this.window(rows);
  }

  /**
   * The events for what changed, and in how many milliseconds to look again for a line that has to wait.
   * `complete`: the list is as the computer has it, so a missing conversation is gone. `archived`: those
   * still there, but put away.
   */
  change(
    rows: ReadonlyMap<string, Item>,
    { asOf, archived, complete, now }: {
      asOf: () => number;
      archived: ReadonlySet<string>;
      complete: boolean;
      now: number;
    },
  ): { events: SourceEvent[]; again?: number } {
    const events: SourceEvent[] = [];
    if (complete) events.push(...this.missing(rows, archived));
    let again: number | undefined;
    const known = [...this.sent].flatMap(([key, before]) => {
      const item = rows.get(key);
      const change = item && item !== before ? difference(before, item) : undefined;
      if (!item || !change) return [];
      const wait = change === 'line' ? (this.lineAt.get(key) ?? -Infinity) + LINE_EVERY_MS - now : 0;
      if (wait <= 0) return [{ item, change }];
      again = Math.min(again ?? wait, wait);
      return [];
    });
    const added = [...rows.keys()].some((key) => !this.sent.has(key)) ? windowOf(rows).items.filter(({ key }) => !this.sent.has(key)) : [];
    this.rows = rows;
    if (known.length + added.length > PATCHES) {
      return { events: [...events, { t: 'items', ...this.window(rows), asOf: asOf() }] };
    }
    for (const { item, change } of known) {
      if (change === 'line') this.lineAt.set(item.key, now);
      events.push(this.item(item));
    }
    events.push(...added.map((item) => this.item(item)));
    return { events, ...(again === undefined ? {} : { again }) };
  }

  /** The page of `list` after `cursor`, or the first one below the window. */
  older(cursor?: string): { items: Item[]; cursor?: string } {
    const all = [...this.rows.values()].sort(newestFirst);
    const at = cursor === undefined ? undefined : /^(\d+) (.+)$/s.exec(cursor);
    const after = at ? { at: Number(at[1]), key: at[2] } as Item : undefined;
    const below = all.filter((item) => after ? newestFirst(after, item) < 0 : !this.sent.has(item.key));
    const items = below.slice(0, PAGE);
    for (const item of items) {
      this.sent.set(item.key, item);
      this.paged.add(item.key);
    }
    const last = items.at(-1);
    return { items, ...(last && below.length > PAGE ? { cursor: `${last.at} ${last.key}` } : {}) };
  }

  private window(rows: ReadonlyMap<string, Item>): Window {
    this.rows = rows;
    const window = windowOf(rows);
    for (const key of [...this.sent.keys()]) if (!this.paged.has(key)) this.sent.delete(key);
    for (const item of window.items) this.sent.set(item.key, item);
    return window;
  }

  private item(item: Item): SourceEvent {
    this.sent.set(item.key, item);
    return { t: 'item', item };
  }

  private missing(rows: ReadonlyMap<string, Item>, archived: ReadonlySet<string>): SourceEvent[] {
    const oldest = rows.size < LONGEST_LIST ? -1 : Math.min(...[...rows.values()].flatMap(({ at, pinned }) => at && !pinned ? [at] : []));
    return [...this.sent].flatMap(([key, item]): SourceEvent[] => {
      if (rows.has(key) || item.archived) return [];
      if (archived.has(key)) return [this.item({ ...item, archived: true, mine: false, state: 'idle', line: '' })];
      if (item.at < oldest) return [];
      this.sent.delete(key);
      this.paged.delete(key);
      return [{ t: 'gone', key, why: 'removed' }];
    });
  }
}

function difference(before: Item, after: Item): 'line' | 'more' | undefined {
  const text = JSON.stringify(after);
  if (JSON.stringify(before) === text) return undefined;
  return JSON.stringify({ ...before, line: after.line }) === text ? 'line' : 'more';
}
