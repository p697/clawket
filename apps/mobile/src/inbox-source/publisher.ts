import type { Host, Item, Result, SourceEvent } from '@clawket/inbox';

import type { SavedConnection } from './connection';
import { contain } from './contain';
import { meOf } from './host';
import { ListFeed } from './list';
import type { Listing } from './listing';
import { Pace } from './pace';

const LIST_EVERY_MS = 250;

export interface PublisherDeps {
  source: string;
  connection: SavedConnection;
  listing: Listing;
  now: () => number;
  /** The page has been told that the connection is up. */
  up: () => boolean;
  inFront: () => boolean;
  host: () => Host;
  emit: (event: SourceEvent) => void;
}

/** The rows and the host as the page has them, and when it hears of a change. */
export class Publisher {
  /** The page has rows to draw, current or saved. */
  greeted = false;
  private readonly feed = new ListFeed();
  private readonly pace: Pace;
  private host = '';
  private last = 0;
  /** Something a row comes from has changed since they were read. */
  private stale = true;
  private again?: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: PublisherDeps) {
    this.pace = new Pace(LIST_EVERY_MS, deps.now, () => contain(() => this.publish()));
  }

  stop(): void {
    this.pace.cancel();
    clearTimeout(this.again);
    this.greeted = false;
  }

  /** Later than any time told before. */
  asOf(): number {
    this.last = Math.max(this.last + 1, this.deps.now());
    return this.last;
  }

  /** The rows have to be read again before anyone goes by them. */
  spoil(): void {
    this.stale = true;
  }

  /** The page hears of it within a moment. */
  touch(): void {
    this.spoil();
    this.pace.ask();
  }

  /** The rows as they are at this moment. The page may hear of a change a little later. */
  rows(): Listing['table'] {
    if (this.stale) this.read(this.deps.up());
    return this.deps.listing.table;
  }

  older(cursor?: string): Result<'list'> {
    return { ...this.feed.older(cursor), asOf: this.asOf() };
  }

  /** `now`: the rows are current. Otherwise they are saved ones, which only name conversations. */
  greet(now: boolean): void {
    const { emit, host: readHost, source } = this.deps;
    this.greeted = true;
    this.pace.cancel();
    const host = readHost();
    this.host = JSON.stringify(host);
    const window = this.feed.hello(this.read(now));
    emit({ t: 'hello', host, me: meOf(source), ...window, asOf: this.listTime(now) });
  }

  /** Reopening or locally pinning a saved row is not a sync with the computer. */
  private listTime(current: boolean): number {
    if (current) return this.asOf();
    const saved = this.deps.connection.group?.syncedAt;
    return saved && saved > 0 ? Math.min(saved, this.deps.now()) : this.asOf();
  }

  private read(current: boolean): Map<string, Item> {
    this.stale = false;
    return this.deps.listing.read(current);
  }

  private publish(): void {
    const { connection, emit, host: readHost, inFront, now, up } = this.deps;
    if (!this.greeted || !inFront()) return;
    const host = readHost();
    const text = JSON.stringify(host);
    if (text !== this.host) {
      this.host = text;
      emit({ t: 'host', host });
    }
    const { events, again } = this.feed.change(this.read(up()), {
      asOf: () => this.listTime(up()),
      archived: connection.archived,
      complete: up() && connection.listed,
      now: now(),
    });
    events.forEach((event) => emit(event));
    clearTimeout(this.again);
    if (again !== undefined) this.again = setTimeout(() => this.pace.ask(), again);
  }
}
