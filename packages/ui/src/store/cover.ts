// Which 3.x connections a linked computer stands in for right now. `nextCover` of packages/inbox decides; this keeps
// the time, tells the shell, and carries over what the user has marked and written.
import { type Access, type Cover, levelOf, type Draft, type Item, nextCover, type Params, type UiHost } from '@clawket/inbox';
import { losesAccess, twins } from './merge';
import type { Prefs } from './prefs';
import type { Held } from './sources';

interface CoverParts {
  host: UiHost;
  access(): Access;
  prefs: Prefs;
  held(): readonly Held[];
  /** It has unsettled messages, or one of its conversations is open. */
  isBusy(held: Held): boolean;
  mark(key: string, what: Params<'mark'>['what'], at: number): void;
  draft(key: string): Draft | undefined;
  setDraft(key: string, draft: Draft): void;
  changed(): void;
}

export class Covers {
  private readonly covers = new Map<string, Cover>();
  /** Shown again, and its rows do not know yet what was read meanwhile. */
  private readonly returned = new Map<string, string>();
  private readonly told = new Map<string, string>();
  /** Drafts of 3.x conversations that went over. They stay where they are, and do not go over again. */
  private readonly carried = new Map<string, Draft | undefined>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly parts: CoverParts) {}

  /** The link that stands in for a source. */
  by = (source: string): string | undefined => this.covers.get(source)?.by;

  /** Called after everything that may change it. */
  look(): void {
    const { changed, isBusy } = this.parts;
    const all = this.parts.held();
    const now = Date.now();
    const links = all.filter(({ source }) => source.kind !== 'connection');
    const health = links.map(({ host, isLive, source: { id }, upAt }) => ({ id, up: upAt, host: isLive ? host : undefined }));
    const access = this.parts.access();
    let again = Infinity;
    let isChanged = false;
    for (const old of all) {
      const { id, kind } = old.source;
      if (kind !== 'connection') continue;
      const before = this.covers.get(id) ?? this.last(id);
      const { again: next = Infinity, ...candidate } = nextCover(before, { fp: old.host?.fp, busy: isBusy(old) }, health, now);
      const replacement = links.find(link => link.source.id === candidate.by);
      // A replacement grant and its free-slot mapping can arrive on different ticks.
      // Never take away a conversation while the new source still shows it as locked.
      const cover: Cover = replacement && !this.keepsAccess(access, old, replacement) ? {} : candidate;
      again = Math.min(again, next);
      this.covers.set(id, cover);
      if (cover.by === before.by) continue;
      isChanged = true;
      this.returned.delete(id);
      if (cover.by !== undefined) this.carry(old, links.find(({ source }) => source.id === cover.by)!);
      else if (before.by !== undefined) this.returned.set(id, before.by);
      this.parts.prefs.set(`covered/${id}`, cover.by ?? '');
    }
    this.tell(links);
    for (const [id, link] of this.returned) this.markRead(id, link);
    clearTimeout(this.timer);
    if (again < Infinity) this.timer = setTimeout(() => this.look(), Math.max(0, again - now));
    if (isChanged) changed();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  forget(source: string): void {
    this.covers.delete(source);
    this.returned.delete(source);
    if (this.told.delete(source)) this.parts.host.send({ t: 'link/state', id: source, up: false, agents: [], covered: [] });
  }

  /** A new start is a short drop like any other, so the list does not jump then either. */
  private last(source: string): Cover {
    const by = this.parts.prefs.get(`covered/${source}`);
    return by ? { by } : {};
  }

  private keepsAccess(access: Access, old: Held, link: Held) {
    if (access.loading) return false;
    const paired = new Map(this.pairsOf(old, link).map(([a, b]) => [a.key, b]));
    return old.now().items.every(row => {
      const to = paired.get(row.key);
      if (to) return !losesAccess(access, row, to);
      if (levelOf(access, row) === 'locked') return true;
      // The first page can be smaller than the old list. Never strand local work behind a missing alias.
      if (!access.full || link.now().more || !paired.size) return false;
      return !row.pinned && !row.unread && !row.mine && row.state !== 'run' && !this.parts.draft(row.key);
    });
  }

  private pairsOf(old: Held | undefined, link: Held | undefined): [old: Item, linked: Item][] {
    return old && link ? twins([old.now(), link.now()]) : [];
  }

  /** Once for each connection, or a pin taken away on the computer would come back with every start. */
  private carry(old: Held, link: Held): void {
    const { draft: draftOf, host, mark, prefs, setDraft } = this.parts;
    const isFirst = prefs.get(`covered/${old.source.id}`) === undefined;
    const pairs = this.pairsOf(old, link);
    for (const [{ key }, to] of pairs) {
      const draft = draftOf(key);
      const last = this.carried.has(key) || isFirst ? this.carried.get(key) : host.last?.drafts[key];
      // Also what was written while the link was away.
      if (draft && draft !== last && !draftOf(to.key)) setDraft(to.key, draft);
      this.carried.set(key, draft);
    }
    if (!isFirst) return;
    for (const [from, to] of pairs) {
      if (from.pinned && !to.pinned) mark(to.key, 'pin', to.at);
      if (from.at < to.at) continue;
      if (from.put && !to.put) mark(to.key, 'put', to.at);
      else if (!from.unread && to.unread) mark(to.key, 'read', to.at);
    }
  }

  /** What was read over the link is read here too. The connection may need a moment to come up again. */
  private markRead(source: string, linkId: string): void {
    const all = this.parts.held();
    const old = all.find((one) => one.source.id === source);
    if (!old?.isLive) return;
    this.returned.delete(source);
    for (const [item, linked] of this.pairsOf(old, all.find((one) => one.source.id === linkId))) {
      if (item.unread && !linked.unread && item.at <= linked.at) this.parts.mark(item.key, 'read', item.at);
    }
  }

  /** The shell stops watching what is covered, so it has to know how the links are. */
  private tell(links: readonly Held[]): void {
    for (const { host, isLive, source: { id, kind } } of links) {
      if (kind !== 'link') continue;
      const agents = isLive && host ? host.agents.filter(({ state }) => state === 'ready').map((seat) => seat.id) : [];
      const covered = [...this.covers].flatMap(([source, cover]) =>
        cover.by === id && cover.lost === undefined ? [source] : []);
      const state = JSON.stringify([isLive, agents, covered]);
      if (this.told.get(id) === state) continue;
      this.told.set(id, state);
      this.parts.host.send({ t: 'link/state', id, up: isLive, agents, covered });
    }
  }
}
