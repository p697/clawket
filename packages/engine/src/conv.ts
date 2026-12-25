import { createHash } from 'node:crypto';
import { Refused, toTurns, type Conv, type Delivered, type Live, type Params, type SourceEvent, type Turn } from '@clawket/inbox';
import type { Accepted } from './accepted';
import type { Asks } from './asks';
import type { Page } from './backend';
import { itemFor, type Client } from './clients';
import type { Deliver } from './deliver';
import type { Found, List } from './list';
import type { Pages, Source } from './pages';
import { inTime, NoAnswer, type Aside } from './patience';
import type { Routes } from './route';
import type { Runs } from './runs';
import type { Viewer } from './scope';
import type { Shelf } from './shelf';
import type { Entry, Queue } from './store/queue';

/** Opening a conversation. One that takes longer is told, and comes in when it is there. */
const READ_LIMIT = 6_000;
/** An Agent writes the end of a reply into its history a moment after it has ended the run. */
const WRITTEN_AFTER = [0, 300, 700, 1_000, 1_000];
/** Changes that come together go out together. */
const GATHER = 30;
/** What a page got with an answer is remembered for a moment, because its `view` can come after it. */
const REMEMBERED = 20_000;

interface ConvParts {
  list: List;
  runs: Runs;
  asks: Asks;
  routes: Routes;
  accepted: Accepted;
  queue: Queue;
  deliver: Deliver;
  pages: Pages;
  shelf: Shelf;
  clients: ReadonlySet<Client>;
  /** The clock of this source, which always moves on. */
  tick(): number;
  sent(key: string, nonce: string, to: Delivered): void;
  aside: Aside;
}

/** What a conversation shows to everybody. */
interface Body {
  turns: Turn[];
  cursor?: string;
  asOf: number;
}

const sourceOf = ({ key, lane, session }: Found): Source => ({ key, session, backend: lane.backend });
const hash = (value: unknown): string => createHash('sha1').update(JSON.stringify(value)).digest('base64');
const lookOf = ({ queued, turns, unsure }: Conv): string => hash([turns, queued, unsure]);
const wayOf = ({ asks, route }: Pick<Conv, 'asks' | 'route'>): string => JSON.stringify([asks, route]);
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

/** Conversations as they are opened, and as they change while someone looks at them. */
export class Convs {
  /** Someone waits for an answer. */
  private waiting = 0;
  private askedAt = 0;
  private readonly answered = new Map<string, { look: string; until: number }>();
  /** Conversations on a screen that have been read since then, other than ahead of time. */
  private readonly opened = new Set<string>();
  private readonly reading = new Set<string>();
  private readonly ending = new Set<string>();
  private readonly due = new Map<string, NodeJS.Timeout>();
  private isStopped = false;

  constructor(private readonly parts: ConvParts) {}

  get isBusy(): boolean {
    return this.waiting > 0 || Date.now() - this.askedAt < 1_000;
  }

  /** `ahead`: the page reads it before anyone opens it. */
  async open(viewer: Viewer, { ahead, cursor, key }: Params<'conv'>): Promise<Conv> {
    const { list, pages, tick } = this.parts;
    const source = sourceOf(list.open(viewer, key));
    const asOf = tick();
    this.askedAt = Date.now();
    this.waiting += 1;
    const reading = cursor ? pages.older(source, cursor) : pages.latest(source, ahead ? { quiet: true } : {});
    try {
      const page = await inTime(READ_LIMIT, reading);
      const found = list.open(viewer, key);
      if (cursor) return this.dress(viewer, found, { ...this.read(found, page, false), asOf });
      const conv = this.dress(viewer, found, { ...this.read(found, page, true), asOf });
      this.remember(viewer, conv);
      return conv;
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      if (!cursor) reading.then(() => this.push(key), () => {});
      throw new Refused({ say: 'error.noAnswer' });
    } finally {
      this.waiting -= 1;
    }
  }

  private remember({ id }: Viewer, conv: Conv): void {
    const look = lookOf(conv);
    for (const client of this.parts.clients) if (client.viewer.id === id) client.got(conv.key, look);
    this.answered.set(`${conv.key} ${id}`, { look, until: Date.now() + REMEMBERED });
  }

  view(client: Client, key: string | undefined): void {
    const answered = key && this.answered.get(`${key} ${client.viewer.id}`);
    client.look(key, answered && answered.until > Date.now() ? answered.look : undefined);
    if (key) this.way(key);
  }

  private read(found: Found, page: Page, isNewest: boolean): Pick<Body, 'cursor' | 'turns'> {
    const { accepted, asks, queue, runs, sent, shelf } = this.parts;
    const { key, lane: { backend }, row } = found;
    const writing = runs.get(key);
    const isRunning = writing !== undefined || row.running === true;
    const { turns } = toTurns(page.messages, {
      agent: backend.agent,
      live: isNewest && (isRunning || asks.of(key).length > 0),
      ...(writing ? { writing } : {}),
      older: page.cursor !== undefined,
      files: (message) => shelf.carried(found, message),
      desk: shelf.desk(found),
      ...(backend.browser ? { browser: backend.browser } : {}),
    });
    const cursor = page.cursor === undefined ? {} : { cursor: page.cursor };
    if (!isNewest) return { turns, ...cursor };
    const marked = accepted.mark(key, turns, !isRunning);
    for (const lost of marked.lost) {
      queue.addUnsure(key, lost);
      sent(key, lost.nonce, 'unsure');
    }
    const shown = new Set(marked.turns.flatMap(({ me }) => (me?.nonce && !me.wait ? [me.nonce] : [])));
    const arrived = queue.unsure(key).filter(({ nonce }) => shown.has(nonce));
    if (arrived.length > 0) queue.arrived(key, shown);
    for (const { nonce } of arrived) sent(key, nonce, 'sent');
    return { turns: marked.turns, ...cursor };
  }

  /** The same for everybody, and then what differs between receivers. */
  private dress(viewer: Viewer, found: Found, { asOf, cursor, turns }: Body): Conv {
    const { deliver, list, queue, runs, shelf } = this.parts;
    const { key } = found;
    const live = runs.get(key);
    const shown = (entry: Entry) => {
      const { at, files, nonce, text } = entry;
      return { nonce, text, at, ...(files?.length ? { files: files.map((file) => shelf.shown(key, file)) } : {}) };
    };
    return {
      key,
      item: itemFor(viewer, list.item(key) ?? list.publish(key)!),
      turns,
      ...(cursor === undefined ? {} : { cursor }),
      ...(live ? { live } : {}),
      ...this.wayFor(viewer, found),
      queued: queue.of(key).filter((entry) => !entry.forgotten && deliver.shows(viewer, entry, found)).map((entry) => ({
        ...shown(entry),
        state: entry.state,
        ...(entry.state === 'held' && entry.held !== undefined && entry.held !== true ? { held: entry.held } : {}),
        ...(entry.by && entry.device !== viewer.id ? { by: entry.by } : {}),
        ...(entry.replaces ? { replaces: entry.replaces } : {}),
      })),
      unsure: queue.unsure(key).filter((entry) => deliver.shows(viewer, entry, found)).map((entry) => ({ ...shown(entry), received: true as const })),
      asOf,
    };
  }

  private wayFor(viewer: Viewer, found: Found): Pick<Conv, 'asks' | 'route'> {
    return { asks: this.parts.asks.of(found.key), route: this.parts.routes.of(viewer, found) };
  }

  private viewers(key: string): Client[] {
    const { clients, list } = this.parts;
    return [...clients].filter((client) => client.key === key && list.sees(client.viewer, key));
  }

  /** The requests and the route of a conversation, to whoever does not have them like this. `all`: also where it is not open. */
  way(key: string, all = false): void {
    const { clients, list } = this.parts;
    const found = list.find(key);
    if (!found) return;
    for (const client of all ? clients : this.viewers(key)) {
      if (!list.sees(client.viewer, key)) continue;
      const way = this.wayFor(client.viewer, found);
      const isNews = client.isNews(key, 'way', wayOf(way));
      if (isNews || (all && client.key !== key)) client.send({ t: 'asks', key, ...way });
    }
  }

  live(key: string, live: Live | undefined): void {
    const event: SourceEvent = { t: 'live', key, ...(live ? { live } : {}) };
    for (const client of this.viewers(key)) client.send(event);
  }

  /** The messages of a conversation are others now. */
  changed(key: string): void {
    this.way(key);
    if (this.due.has(key) || this.viewers(key).length === 0) return;
    this.due.set(key, setTimeout(() => {
      this.due.delete(key);
      if (!this.ending.has(key)) this.push(key);
    }, GATHER));
  }

  /** Who holds a conversation is told by the lists. */
  ways(): void {
    for (const key of this.viewed()) this.way(key);
  }

  private viewed(): Set<string> {
    return new Set([...this.parts.clients].flatMap(({ key }) => key ?? []));
  }

  /** Reads what is on a screen when something has happened in it. Each conversation for itself. */
  follow(): void {
    const { accepted, list, pages, routes, runs } = this.parts;
    const now = Date.now();
    for (const [id, { until }] of this.answered) if (until < now) this.answered.delete(id);
    const viewed = this.viewed();
    for (const key of [...this.opened]) if (!viewed.has(key)) this.opened.delete(key);
    for (const key of viewed) {
      const found = list.find(key);
      if (!found) continue;
      this.way(key);
      const live = runs.get(key);
      // During a run of ours its events say more than its history.
      if ((live && !live.there) || routes.busy.has(key) || this.ending.has(key) || this.reading.has(key)) continue;
      const isOpened = this.opened.has(key);
      if (!isOpened || !pages.isSettled(sourceOf(found)) || accepted.isWaiting(key)) this.push(key, !isOpened);
    }
  }

  /** Sends the conversation to those who look at it and do not have it like this. */
  private push(key: string, anew = false): void {
    // One that cannot be read is tried again with the next `follow`.
    this.parts.aside('conv', this.latest(key, anew).catch(() => undefined).then((body) => body && this.show(key, body)));
  }

  private async latest(key: string, anew: boolean): Promise<Body | undefined> {
    const { list, pages, tick } = this.parts;
    const before = list.find(key);
    if (!before || this.viewers(key).length === 0) return undefined;
    const asOf = tick();
    this.reading.add(key);
    try {
      const page = await pages.latest(sourceOf(before), { anew });
      if (anew) this.opened.add(key);
      const found = list.find(key);
      return found && !this.isStopped ? { ...this.read(found, page, true), asOf } : undefined;
    } finally {
      this.reading.delete(key);
    }
  }

  private show(key: string, body: Body): void {
    const found = this.parts.list.find(key);
    if (!found) return;
    for (const client of this.viewers(key)) {
      const conv = this.dress(client.viewer, found, body);
      if (!client.isNews(key, 'conv', lookOf(conv))) continue;
      client.isNews(key, 'way', wayOf(conv));
      client.send({ t: 'conv', conv });
    }
  }

  /** A run is over. Its live text stays on the screen until the history has it. */
  async end(key: string, words: string): Promise<void> {
    const { runs } = this.parts;
    this.ending.add(key);
    try {
      for (const [at, wait] of WRITTEN_AFTER.entries()) {
        await pause(wait);
        let isLost = false;
        const body = await this.latest(key, true).catch((error) => {
          isLost = error instanceof NoAnswer;
          return undefined;
        });
        const isWritten = !words || !!body?.turns.at(-1)?.reply.length || runs.get(key) !== undefined;
        if (body && (isWritten || at === WRITTEN_AFTER.length - 1)) this.show(key, body);
        // `follow` goes on with one that does not answer.
        if (isWritten || isLost || this.viewers(key).length === 0 || this.isStopped) break;
      }
    } finally {
      this.ending.delete(key);
    }
    if (!runs.get(key)) this.live(key, undefined);
  }

  stop(): void {
    this.isStopped = true;
    for (const timer of this.due.values()) clearTimeout(timer);
  }
}
