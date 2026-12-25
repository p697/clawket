import type { AgentId } from '@clawket/inbox';
import type { Backend } from './backend';
import type { Client } from './clients';
import type { Asks } from './asks';
import type { Convs } from './conv';
import type { Deliver } from './deliver';
import type { List } from './list';
import type { Pages, Source } from './pages';
import type { Aside } from './patience';
import type { Runs } from './runs';
import type { State } from './store/state';

/** How often the lists are read: while someone looks, while a device waits for news, and otherwise. */
const EVERY = { front: 8_000, keen: 15_000, else: 40_000 };
const FOLLOW_EVERY = 1_500;
/** Without anybody for this long the engine reads nothing and closes the processes of the Agents. */
const SLEEP_AFTER = 10 * 60_000;
/** An Agent often says several times in a row that something has changed. */
const SOON = 400;
/** Read ahead of time: what waits for the user, what is pinned, and the newest of each Agent. */
const AHEAD = { pinned: 10, each: 14, all: 70 };

interface RoundsParts {
  backends: readonly Backend[];
  clients: ReadonlySet<Client>;
  state: State;
  list: List;
  runs: Runs;
  asks: Asks;
  convs: Convs;
  deliver: Deliver;
  pages: Pages;
  isKeen(): boolean;
  /** `Hub.turns`. */
  turns(): number;
  aside: Aside;
}

/** Everything the engine does without being asked. It reads files and memory, and contacts nobody. */
export class Rounds {
  private lastUse = Date.now();
  private isAsleep = false;
  private isStopped = false;
  private readAt = 0;
  private timer?: NodeJS.Timeout;
  private readonly soon = new Map<AgentId, NodeJS.Timeout>();

  constructor(private readonly parts: RoundsParts) {}

  start(): void {
    this.timer = setInterval(() => this.pass(), FOLLOW_EVERY);
  }

  private pass(): void {
    const { asks, clients, convs, isKeen, pages, turns } = this.parts;
    if (this.isAsleep) return;
    const now = Date.now();
    asks.expire();
    const isFront = [...clients].some((client) => client.isFront);
    if (clients.size > 0 || isKeen() || turns() > 0) this.lastUse = now;
    if (now - this.lastUse > SLEEP_AFTER) return this.sleep();
    convs.follow();
    const every = isFront ? EVERY.front : isKeen() ? EVERY.keen : EVERY.else;
    if (now - this.readAt < every) return;
    this.parts.aside('pass', this.refresh().then(() => (isFront ? pages.ahead(this.wanted()) : undefined)));
  }

  async refresh(agents: AgentId[] = this.parts.backends.map(({ agent }) => agent)): Promise<void> {
    const { convs, deliver, list, state } = this.parts;
    this.readAt = Date.now();
    await list.refresh(agents.filter((agent) => !state.now.hidden.includes(agent)));
    if (this.isStopped) return;
    deliver.look();
    convs.ways();
  }

  /** Something has changed there. */
  refreshSoon(agent: AgentId): void {
    if (this.soon.has(agent) || this.isStopped) return;
    this.soon.set(agent, setTimeout(() => {
      this.soon.delete(agent);
      const { readAt } = this;
      this.parts.aside('pass', this.refresh([agent]));
      // The other Agents keep their time.
      this.readAt = readAt;
    }, SOON));
  }

  private wanted(): Source[] {
    const { items } = this.parts.list.window({ id: '', name: '', owner: true, write: true, scope: 'all' });
    const each = new Map<AgentId, number>();
    const newest = items.filter(({ agent }) => {
      each.set(agent, (each.get(agent) ?? 0) + 1);
      return each.get(agent)! <= AHEAD.each;
    });
    const wanted = new Set([...items.filter(({ mine }) => mine), ...items.filter(({ pinned }) => pinned).slice(0, AHEAD.pinned), ...newest]);
    return [...wanted].slice(0, AHEAD.all).flatMap(({ key }): Source[] => {
      const found = this.parts.list.find(key);
      return found && !this.parts.runs.get(key) ? [{ key, session: found.session, backend: found.lane.backend }] : [];
    });
  }

  private sleep(): void {
    this.isAsleep = true;
    for (const backend of this.parts.backends) void backend.rest?.().catch(() => {});
  }

  /** Someone is there. */
  wake(): void {
    this.lastUse = Date.now();
    if (!this.isAsleep) return;
    this.isAsleep = false;
    this.parts.aside('pass', this.refresh());
  }

  stop(): void {
    this.isStopped = true;
    for (const timer of [this.timer, ...this.soon.values()]) clearTimeout(timer);
  }
}
