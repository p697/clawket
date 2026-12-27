// One list out of what every source has. Pure: the store keeps the time and decides who stands in for whom.
import {
  type Access, agentFace, type Host, type Item, type Level, levelOf, type Me, sameConversation, splitKey, type Source, type Text,
} from '@clawket/inbox';
import type { SourceView } from './sources';

/** A row of the list, and where it came from. */
export interface Row {
  /** `source/agent:session` */
  key: string;
  source: Source;
  host: Host;
  me?: Me;
  item: Item;
  /** Product name. */
  agentName: Text;
  level: Level;
  /** Its source cannot be asked, and said this last at that time. Drawn plain. */
  asOf?: number;
  /**
   * So many messages to this conversation wait at the linked computer, which cannot be asked. Another one over
   * this row may overtake them, so it is sent only after a question.
   */
  elsewhere?: number;
}
export interface Counts {
  /** Wait for the user. The title, the badge and the window say the same number. */
  mine: number;
  working: number;
}

/** Without what goes out of date: it is not known whether it still works or waits. */
export const rest = (item: Item): Item =>
  ({ ...item, mine: false, need: undefined, ask: undefined, ...(['run', 'ask', 'allow'].includes(item.state) && { state: 'idle' }) });

/** Title and time are all a locked row tells. */
const locked = ({ agent, at, key, main, pinned, place, title }: Item): Item =>
  ({ agent, at, key, main, pinned, place, title, state: 'idle', line: '', mine: false, unread: false, may: [] });

export function rowOf(view: SourceView, access: Access, item: Item): Row | undefined {
  const { asOf, host, leftover, me, phase, source } = view;
  if (!host) return undefined;
  const level = levelOf(access, item);
  const isMemory = phase === 'old' || leftover.has(item.key);
  const known = level === 'locked' ? locked(item) : isMemory ? rest(item) : item;
  return {
    // A saved line can belong to a conversation that will be locked when access resolves.
    key: item.key, source, host, me, item: access.loading ? { ...known, line: '' } : known, level,
    agentName: host.agents.find(({ id }) => id === item.agent)?.name ?? agentFace(item.agent).name,
    ...((phase !== 'live' || isMemory) && { asOf }),
  };
}

/** Sub-agents and what was put away stand on pages of their own, unless they need the user. */
const isListed = ({ archived, mine, parent }: Item): boolean => (!archived && !parent) || mine;

const kept = new WeakMap<SourceView, { access: Access; rows: Row[] }>();
function rowsOf(view: SourceView, access: Access): Row[] {
  const had = kept.get(view);
  if (had?.access === access) return had.rows;
  const rows = view.items.filter(isListed).flatMap((item) => rowOf(view, access, item) ?? []);
  kept.set(view, { access, rows });
  return rows;
}

/** The rows of `others` that are the same conversation as one of `rows`, both ways. */
function twinsOf(old: SourceView, links: readonly SourceView[]): [old: Item, linked: Item][] {
  const { host } = old;
  if (host?.fp === undefined) return [];
  return links.flatMap((link): [Item, Item][] => {
    const { host: other } = link;
    if (!other?.replaces?.some(({ fp }) => fp === host.fp)) return [];
    // `sameConversation` decides. This only finds what is worth asking it.
    const near = new Map<string, Item[]>();
    const add = (name: string | undefined, item: Item) => name !== undefined && near.set(name, [...(near.get(name) ?? []), item]);
    for (const item of link.items) {
      add(splitKey(item.key)?.session, item);
      for (const was of item.was ?? []) add(was.slice(was.indexOf('/') + 1), item);
    }
    return old.items.flatMap((item): [Item, Item][] => {
      const twin = near.get(splitKey(item.key)?.session ?? '')?.find((one) => sameConversation({ host, item }, { host: other, item: one }));
      return twin ? [[item, twin]] : [];
    });
  });
}

const pairs = new WeakMap<SourceView, { links: readonly SourceView[]; twins: [Item, Item][] }>();
/** Conversations that a 3.x connection and a linked computer both have. */
export function twins(views: readonly SourceView[]): [old: Item, linked: Item][] {
  const links = views.filter(({ kind }) => kind !== 'connection');
  return views.filter(({ kind }) => kind === 'connection').flatMap((view) => {
    const had = pairs.get(view);
    if (had && had.links.length === links.length && had.links.every((link, index) => link === links[index])) return had.twins;
    const found = twinsOf(view, links);
    pairs.set(view, { links, twins: found });
    return found;
  });
}

const rank = { locked: 0, preview: 1, open: 2 };
export const losesAccess = (access: Access, old: Item, linked: Item) =>
  rank[levelOf(access, old)] > rank[levelOf(access, linked)];

/**
 * `views`: the sources that are shown, so without a 3.x connection a link stands in for. `openKey` and a 3.x row
 * with messages that are not settled stay in the list, whatever else is the same conversation.
 */
export function merge(
  views: readonly SourceView[], access: Access, unsettled: ReadonlyMap<string, number> = new Map(), openKey?: string,
): Row[] {
  const phases = new Map(views.map(({ id, phase }) => [id, phase]));
  const isLive = ({ key }: Item) => phases.get(splitKey(key)!.source) === 'live';
  const hidden = new Set<string>();
  const elsewhere = new Map<string, number>();
  for (const [old, linked] of twins(views)) {
    // The computer itself says more than the connection to one of its Agents, as long as it can be asked.
    if (losesAccess(access, old, linked) || (isLive(old) && !isLive(linked))) {
      const waiting = unsettled.get(linked.key);
      if (waiting) elsewhere.set(old.key, waiting);
      if (linked.key !== openKey) hidden.add(linked.key);
      else if (!unsettled.has(old.key)) hidden.add(old.key);
    } else if (old.key !== openKey && !unsettled.has(old.key)) hidden.add(old.key);
    else if (linked.key !== openKey && !unsettled.has(linked.key)) hidden.add(linked.key);
  }
  return views
    .flatMap((view) => rowsOf(view, access))
    .filter(({ key }) => !hidden.has(key))
    .map((row) => (elsewhere.has(row.key) ? { ...row, elsewhere: elsewhere.get(row.key) } : row))
    .sort((a, b) => b.item.at - a.item.at || (a.key < b.key ? -1 : 1));
}

export const countsOf = (rows: readonly Row[]): Counts => ({
  mine: rows.filter(({ item }) => item.mine).length,
  working: rows.filter(({ item }) => item.state === 'run').length,
});
