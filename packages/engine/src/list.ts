import {
  agentFace, innerKey, Refused, splitInner, spoken, standOf, stripAppDirectives,
  type AgentId, type Ask, type Item, type Live, type Place, type Project, type Text,
} from '@clawket/inbox';
import type { Backend, Row } from './backend';
import { Lane } from './lane';
import type { Aside } from './patience';
import { covers, type Receiver, type Target } from './permissions';
import type { State } from './store/state';
import { oneLine, Verdicts } from './verdicts';

/** The project of a folder. Undefined where it belongs to none, such as one for loose conversations. */
export interface Places {
  of(folder: string): (Omit<Project, 'at'> & { root: string }) | undefined;
}

/** What else a row depends on. */
export interface Now {
  live(key: string): Live | undefined;
  asks(key: string): Ask[];
  queued(key: string): number;
}

/** A conversation and everything that is known about where it comes from. */
export interface Found {
  key: string;
  session: string;
  row: Row;
  lane: Lane;
}

const WINDOW = 500;
const EACH_AGENT = 300;
const PAGE = 100;
/** How far back, and how many of them, the ends of conversations are read. */
const JUDGED_DAYS = 14;
const JUDGED = 120;
const DAY = 86_400_000;
const JUST_FAILED = 60_000;
const LINE_EVERY = 1_000;
const MOST_PROJECTS = 60;

/** Rows that are others now. Undefined: there is none any more. */
export type Changes = ReadonlyMap<string, Item | undefined>;

export const gone = (): Refused => new Refused({ say: 'route.gone' });

/** Every conversation of every Agent, as rows of one inbox. */
export class List {
  readonly lanes: ReadonlyMap<AgentId, Lane>;
  readonly verdicts = new Verdicts();
  private readonly items = new Map<string, Item>();
  /** When the line of a row went out last. */
  private readonly lines = new Map<string, number>();
  /** Rows whose line waits for its second. */
  private readonly late = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(
    backends: readonly Backend[],
    private readonly state: State,
    private readonly places: Places,
    private readonly now: Now,
    private readonly told: (changes: Changes) => void,
    failed: (agent: AgentId, error: unknown) => void,
    private readonly aside: Aside,
  ) {
    this.lanes = new Map(backends.map((backend) => [
      backend.agent, new Lane(backend, () => this.publish(), (error) => failed(backend.agent, error)),
    ]));
  }

  /** Reads the list of each Agent, and how the newest conversations ended. */
  async refresh(agents: Iterable<AgentId> = this.lanes.keys()): Promise<void> {
    await Promise.all([...agents].map(async (agent) => {
      const lane = this.lanes.get(agent);
      if (!lane) return;
      await lane.refresh();
      this.aside('judge', this.judge(lane));
    }));
  }

  private async judge(lane: Lane): Promise<void> {
    if (lane.backend.seat.state !== 'ready') return;
    const oldest = Date.now() - JUDGED_DAYS * DAY;
    const newest = [...this.items.values()].filter(({ at }) => at > oldest).sort((a, b) => b.at - a.at).slice(0, JUDGED);
    const wanted = newest.filter(({ agent }) => agent === lane.backend.agent).flatMap(({ key }) => {
      const found = this.find(key);
      // Hidden since the rows were derived last.
      if (!found) return [];
      const { row, session } = found;
      return row.running || this.now.live(key) || lane.isFresh(session) ? [] : [{ key, session, at: lane.timeOf(row) }];
    });
    await this.verdicts.read(lane.backend, wanted, (key) => this.publish(key));
  }

  /** False while the first list of an Agent that can answer is still to come. */
  get isListed(): boolean {
    return this.shownLanes().every(({ backend, isListed }) => isListed || backend.seat.state !== 'ready');
  }

  private shownLanes(): Lane[] {
    return [...this.lanes.values()].filter(({ backend }) => !this.state.now.hidden.includes(backend.agent));
  }

  /** Whoever it is for. Only the hub itself may ask like this. */
  find(key: string): Found | undefined {
    const parts = typeof key === 'string' ? splitInner(key) : undefined;
    const lane = parts && this.lanes.get(parts.agent);
    const row = lane?.rows.get(parts!.session);
    if (!row || !lane || this.isHidden(lane, row)) return;
    const through = this.state.now.removed[key];
    if (through !== undefined && !row.main && lane.timeOf(row) <= through && !row.running && !row.asking
      && !this.now.live(key) && !this.now.asks(key).length && !this.now.queued(key)) return;
    return { key, session: row.session, row, lane };
  }

  /** What lies outside the scope of a device does not exist for it. */
  open(viewer: Receiver, key: string): Found {
    const found = this.find(key);
    if (found && covers(viewer.scope, targetOf(found))) return found;
    const unread = found ? undefined : this.unread(key);
    throw unread && covers(viewer.scope, { agent: unread.agent, any: true }) ? unread.why : gone();
  }

  /** While the list of its Agent has not been read, nobody can say whether a conversation exists. This says why. */
  unread(key: string): { agent: AgentId; why: Refused } | undefined {
    const agent = typeof key === 'string' ? splitInner(key)?.agent : undefined;
    const lane = agent === undefined ? undefined : this.lanes.get(agent);
    return !lane || lane.isRead || this.find(key) ? undefined : { agent: lane.backend.agent, why: whyUnread(lane) };
  }

  /** The same for a project. Any Agent can have worked in it, so every list counts. */
  unreadProjects(agent: AgentId): Refused | undefined {
    const unread = this.shownLanes().filter(({ isRead }) => !isRead);
    const lane = unread.find(({ backend }) => backend.agent === agent) ?? unread.find(({ backend }) => backend.seat.state === 'ready');
    return lane && whyUnread(lane);
  }

  /** The user has hidden its Agent, or another Agent lists it. */
  private isHidden(lane: Lane, { of }: Row): boolean {
    const { hidden } = this.state.now;
    if (hidden.includes(lane.backend.agent)) return true;
    const other = of && this.lanes.get(of);
    return !!other && other.backend.seat.state !== 'absent' && !hidden.includes(other.backend.agent);
  }

  item(key: string): Item | undefined {
    return this.items.get(key);
  }

  /** The window every page gets, newest first. `more`: there are older ones. */
  window(viewer: Receiver): { items: Item[]; more?: true } {
    const { items, isWhole } = this.newest(viewer);
    return { items, ...(isWhole ? {} : { more: true as const }) };
  }

  private newest(viewer: Receiver): { items: Item[]; isWhole: boolean } {
    const all = this.sorted(viewer, (item) => !item.archived && !item.parent || item.mine);
    const count = new Map<AgentId, number>();
    const items = all.filter((item, at) => {
      const ofAgent = (count.get(item.agent) ?? 0) + 1;
      count.set(item.agent, ofAgent);
      return at < WINDOW || ofAgent <= EACH_AGENT || item.pinned || item.mine || item.main;
    });
    return { items, isWhole: items.length === all.length };
  }

  private sorted(viewer: Receiver, fits: (item: Item) => boolean): Item[] {
    // Thousands of rows lie in a few folders, and each decision follows the links on the disk.
    const decided = new Map<string, boolean>();
    const isIn = (key: string): boolean => {
      const found = this.find(key);
      if (!found) return false;
      const target = targetOf(found);
      const place = JSON.stringify([target.agent, target.folder]);
      if (!decided.has(place)) decided.set(place, covers(viewer.scope, target));
      return decided.get(place)!;
    };
    return [...this.items.values()].filter((item) => fits(item) && isIn(item.key)).sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : 1));
  }

  /** Scope is applied before selecting a batch or asking an Agent for matches. */
  searchable(viewer: Receiver, agent?: AgentId, key?: string): Item[] {
    return this.sorted(viewer, item => (key === undefined || item.key === key) && (agent === undefined || item.agent === agent));
  }

  /** The rows the window leaves out. The cursor is the last row of the page before. */
  page(viewer: Receiver, of: 'older' | 'archived' | 'children', { agent, cursor, key }: { agent?: AgentId; cursor?: string; key?: string }): { items: Item[]; cursor?: string } {
    if (of === 'children') {
      if (!key) throw gone();
      this.open(viewer, key);
    }
    const shown = new Set(of === 'older' ? this.newest(viewer).items.map((item) => item.key) : []);
    const rows = this.sorted(viewer, (item) => (agent === undefined || item.agent === agent)
      && (of === 'children' ? item.parent === key : of === 'archived' ? item.archived === true : !item.archived && !item.parent && !shown.has(item.key)));
    const after = /^(\d+):(.+)$/s.exec(cursor ?? '');
    const from = after ? rows.findIndex((item) => item.at < Number(after[1]) || (item.at === Number(after[1]) && item.key > after[2]!)) : 0;
    if (from < 0) return { items: [] };
    const items = rows.slice(from, from + PAGE);
    const last = items.at(-1);
    return { items, ...(last && rows.length > from + PAGE ? { cursor: `${last.at}:${last.key}` } : {}) };
  }

  /** Projects are shared: a folder counts for every Agent once someone has talked in it, the last one used first. */
  projects(viewer: Receiver, agent: AgentId): (Project & { root: string })[] {
    const backend = this.lanes.get(agent)?.backend;
    if (backend?.seat.place !== 'project') return [];
    const used = new Map<string, Project & { root: string }>();
    const use = (folder: string, at: number): void => {
      const place = this.places.of(folder);
      // The device's scope for the Agent it wants to start, whoever has worked in that folder.
      if (!place || !covers(viewer.scope, { agent, folder: place.root })) return;
      used.set(place.id, { ...place, at: Math.max(at, used.get(place.id)?.at ?? 0) });
    };
    for (const lane of this.lanes.values()) for (const row of lane.rows.values()) if (row.folder) use(row.folder, lane.timeOf(row));
    const only = backend.folders?.();
    for (const folder of only ?? []) use(folder, 0);
    const allowed = only && new Set(only.flatMap((folder) => this.places.of(folder)?.id ?? []));
    return [...used.values()].filter(({ id }) => !allowed || allowed.has(id)).sort((a, b) => b.at - a.at).slice(0, MOST_PROJECTS);
  }

  /** Where a project is, also one that is too old to be shown. */
  root(agent: AgentId, id: string): string | undefined {
    const backend = this.lanes.get(agent)?.backend;
    if (backend?.seat.place !== 'project') return undefined;
    const used = [...this.lanes.values()].flatMap(({ rows }) => [...rows.values()].flatMap(({ folder }) => folder ?? []));
    for (const folder of new Set(backend.folders?.() ?? used)) {
      const place = this.places.of(folder);
      if (place?.id === id) return place.root;
    }
    return undefined;
  }

  /** The folder a command names by its project. What lies outside the scope of the device does not exist for it. */
  folder(viewer: Receiver, agent: AgentId, id: string): string {
    const root = this.root(agent, id);
    if (root !== undefined && covers(viewer.scope, { agent, folder: root })) return root;
    throw this.unreadProjects(agent) ?? new Refused({ say: 'error.projectGone' });
  }

  /** Derives rows again and tells which are others now. A line alone goes out once a second. */
  publish(only?: string): Item | undefined {
    const keys = only === undefined ? this.keys() : [only];
    const changes = new Map<string, Item | undefined>();
    const now = Date.now();
    for (const key of keys) {
      const before = this.items.get(key);
      const item = this.derive(key);
      if (JSON.stringify(item) === JSON.stringify(before)) continue;
      const due = (this.lines.get(key) ?? 0) + LINE_EVERY;
      if (item && before && due > now && JSON.stringify({ ...before, line: item.line }) === JSON.stringify(item)) {
        this.wait(key, due - now);
        continue;
      }
      this.lines.set(key, now);
      changes.set(key, item);
      if (item) this.items.set(key, item);
      else this.drop(key);
    }
    if (only === undefined) {
      const there = new Set(keys);
      for (const key of [...this.items.keys()].filter((known) => !there.has(known))) {
        changes.set(key, undefined);
        this.drop(key);
      }
    }
    if (changes.size > 0) this.told(changes);
    return only === undefined ? undefined : this.items.get(only);
  }

  private wait(key: string, ms: number): void {
    this.late.add(key);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const late = [...this.late];
      this.late.clear();
      for (const one of late) this.publish(one);
    }, ms);
  }

  private drop(key: string): void {
    for (const known of [this.items, this.lines]) known.delete(key);
  }

  private keys(): string[] {
    return [...this.lanes].flatMap(([agent, lane]) =>
      [...lane.rows.values()].filter((row) => !this.isHidden(lane, row)).map(({ session }) => innerKey(agent, session)));
  }

  private derive(key: string): Item | undefined {
    const found = this.find(key);
    if (!found) return undefined;
    const { lane, row } = found;
    const { agent } = lane.backend;
    const { archived, failed, pins, put, read, since } = this.state.now;
    const live = this.now.live(key);
    const at = Math.max(lane.timeOf(row), live?.startedAt ?? 0);
    const failure = failed[key];
    const running = live || row.running;
    const asks = this.now.asks(key);
    const queued = this.now.queued(key);
    const holder = row.holding.holder;
    const seat = lane.backend.seat;
    const may = (row.may ?? seat.may).filter(action => seat.may.includes(action) && (action !== 'reset'
      || (lane.backend.reset && !row.archived && !row.job && !row.parent && !row.shared)));
    if (!row.archived && !row.main && !row.job && !row.parent) may.push('archive', 'remove');
    const item: Item = {
      key,
      agent,
      title: titleOf(row),
      place: this.placeOf(lane, row),
      at,
      pinned: pins.includes(key),
      ...standOf({
        at,
        since,
        read: read[key] ?? 0,
        put: put[key] ?? 0,
        ask: asks.find(({ type }) => type === 'question') ?? asks[0],
        asking: row.asking,
        // Its history is written a moment after the end of the run.
        ...(failure && !running && failure.at >= at - JUST_FAILED ? { failed: { line: failure.line } } : {}),
        ...(running ? { running: { line: live?.doing ?? workingIn(holder, live) } } : {}),
        verdict: this.verdicts.get(key),
        preview: row.preview && oneLine(stripAppDirectives(row.preview)),
        ...(row.job || row.shared ? { quiet: true as const } : {}),
      }),
      ...(row.main ? { main: true as const } : {}),
      ...(row.job ? { job: true as const } : {}),
      ...(row.via ? { via: row.via } : {}),
      ...(row.opens ? { opens: row.opens } : {}),
      ...(queued ? { queued } : {}),
      ...(row.archived || archived.includes(key) ? { archived: true as const } : {}),
      ...(row.parent ? { parent: innerKey(agent, row.parent) } : {}),
      may,
      ...(may.includes('remove') && { removeKind: 'hide' as const }),
    };
    if (item.mine && !row.archived && item.archived) {
      this.state.set({ archived: archived.filter(one => one !== key) });
      delete item.archived;
    }
    return item;
  }

  private placeOf(lane: Lane, { folder, person }: Row): Place {
    if (person) {
      const member = lane.backend.seat.members?.find(({ id }) => id === person);
      return { kind: 'person', id: person, name: member?.name ?? person, ...(member?.icon ? { icon: member.icon } : {}) };
    }
    const project = folder ? this.places.of(folder) : undefined;
    if (!project) return { kind: 'none' };
    const { icon, id, name, repo } = project;
    return { kind: 'project', id, name, ...(icon ? { icon } : {}), ...(repo ? { repo } : {}) };
  }

  /** For `Host.counts`: how many conversations had something in the last days, and how many of them wait for the user. */
  counts(): { day: number; three: number; week: number; all: number; mine: [number, number, number] } {
    const items = [...this.items.values()].filter(({ archived, parent }) => !archived && !parent);
    const within = (days: number, rows = items) => rows.filter(({ at }) => at > Date.now() - days * DAY).length;
    const waiting = items.filter(({ job, state, via }) => !job && !via && (state === 'ask' || state === 'stuck'));
    return { day: within(1), three: within(3), week: within(7), all: items.length, mine: [within(1, waiting), within(3, waiting), within(7, waiting)] };
  }

  stop(): void {
    clearTimeout(this.timer);
  }
}

/** Without a folder it belongs to no project, so only a grant of the whole Agent reaches it. */
export const targetOf = ({ lane, row }: Found): Target => ({ agent: lane.backend.agent, ...(row.folder ? { folder: row.folder } : {}) });

function whyUnread({ backend: { agent, seat: { note: why, state } } }: Lane): Refused {
  return new Refused(state === 'ready' ? { say: 'error.noAnswer' } : { say: 'route.offline', with: { agent: agentFace(agent).name, why } });
}

function titleOf({ title }: Row): Text {
  if (typeof title !== 'string') return title;
  return oneLine(spoken(title) || title) || { say: 'name.untitled' };
}

function workingIn(holder: Row['holding']['holder'], live: Live | undefined): Text {
  const app = typeof holder === 'object' ? holder.app : undefined;
  if (live && !live.there) return { say: 'doing.thinking' };
  return app ? { say: 'doing.inApp', with: { app } } : { say: 'doing.other' };
}
