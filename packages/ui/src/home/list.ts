// What the list shows, and in which order. Pure, so that it can be tested without a page.
import type { AgentId, Item, Text } from '@clawket/inbox';
import type { Row } from '../store/merge';
import type { SeatRow } from '../store/state';

export type Tab = 'mine' | 'working' | 'all';
const DAY = 24 * 60 * 60_000;

/** Rows that belong together. The words above them are the page's. */
export interface Group {
  kind: 'mine' | 'working' | 'assistants' | 'pinned' | 'day' | 'done';
  /** Which one, for a day. */
  day?: string;
  rows: readonly Row[];
}

const pinnedFirst = (rows: readonly Row[]): Row[] => rows.toSorted((a, b) => Number(b.item.pinned) - Number(a.item.pinned));
/** A schedule is never the user's turn, unless its last run failed. Its source says that. */
const isDone = ({ host, item, key }: Row, now: number, openKey?: string): boolean =>
  item.state === 'done' && !item.put && !item.job && item.at > host.since && (item.unread || key === openKey || item.at > now - DAY);

/** `rows` are the newest first. `openKey` stays where it is while it is being read. */
export function groupsOf(rows: readonly Row[], tab: Tab, { now, openKey, waited, dayOf }: {
  now: number;
  openKey?: string;
  /** Rows that waited for the user when their computer was last heard. */
  waited: ReadonlySet<string>;
  dayOf: (at: number) => string;
}): Group[] {
  if (tab === 'working') return [{ kind: 'working', rows: pinnedFirst(rows.filter(({ item }) => item.state === 'run')) }];
  if (tab === 'mine') {
    const isMine = ({ item, key }: Row) => item.mine || waited.has(key);
    return [
      { kind: 'mine', rows: pinnedFirst(rows.filter(isMine)) },
      { kind: 'done', rows: rows.filter((row) => !isMine(row) && isDone(row, now, openKey)) },
    ];
  }
  // Assistants stand on top like the contacts of a messenger, before what the user has pinned.
  return [
    { kind: 'assistants', rows: pinnedFirst(rows.filter(({ item }) => item.main)) },
    { kind: 'pinned', rows: rows.filter(({ item }) => item.pinned && !item.main) },
    ...byDay(rows.filter(({ item }) => !item.main && !item.pinned), dayOf),
  ];
}

export function byDay(rows: readonly Row[], dayOf: (at: number) => string): Group[] {
  const days: { kind: 'day'; day: string; rows: Row[] }[] = [];
  for (const row of rows) {
    const day = dayOf(row.item.at);
    const last = days.at(-1);
    if (last?.day === day) last.rows.push(row);
    else days.push({ kind: 'day', day, rows: [row] });
  }
  return days;
}

/** The first `most` rows of all groups together. */
export function firstOf(groups: readonly Group[], most: number): Group[] {
  let left = most;
  return groups.flatMap((group) => {
    const rows = group.rows.slice(0, Math.max(0, left));
    left -= rows.length;
    return rows.length ? [{ ...group, rows }] : [];
  });
}

const ASSISTANTS: readonly AgentId[] = ['openclaw', 'hermes', 'local-model'];
/** People who only talk to assistants start on All. Undefined while no Agent is ready, so that nobody can tell. */
export function onlyAssistants(seats: readonly SeatRow[]): boolean | undefined {
  const ready = seats.filter(({ seat }) => seat.state === 'ready');
  return ready.length ? ready.every(({ seat }) => ASSISTANTS.includes(seat.id)) : undefined;
}

/** Every word stands somewhere in what the row shows. A locked row shows nothing to search. */
export function matches({ agentName, item, level }: Row, words: string, say: (text?: Text) => string): boolean {
  if (level === 'locked') return false;
  const { line, place, title, via } = item;
  const text = [say(title), say(line), place.kind === 'none' ? '' : place.name, say(via?.name), say(agentName)].join(' ').toLocaleLowerCase();
  return words.toLocaleLowerCase().split(/\s+/).every((word) => text.includes(word));
}

/** One entry for each product, in the order of the computers. Nothing to choose from is nothing to show. */
export function agentsOf(rows: readonly Row[], seats: readonly SeatRow[]): AgentId[] {
  const used = new Set(rows.map(({ item }) => item.agent));
  const all = [...new Set([...seats.map(({ seat }) => seat.id), ...used])].filter((agent) => used.has(agent));
  return all.length > 1 ? all : [];
}

const nameOf = ({ place }: Item): string | undefined => (place.kind === 'none' ? undefined : place.name);
/** Names of projects and assistants that stand on more than one computer. Only there a row has to say which one. */
export function sharedNames(rows: readonly Row[]): ReadonlySet<string> {
  const where = new Map<string, string>();
  const shared = new Set<string>();
  for (const { item, source } of rows) {
    const name = nameOf(item);
    if (name === undefined) continue;
    if ((where.get(name) ?? source.id) !== source.id) shared.add(name);
    where.set(name, source.id);
  }
  return shared;
}
