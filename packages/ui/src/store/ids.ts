// The one place where the ids of a source get the form of the page (`source/id`), and where they lose it again.
// A source is not trusted to be well formed: a row or an Agent that cannot be named is left out, and the others stay.
import {
  type Command, type Conv, type Host, type Item, itemKey, type Params, type Result, scopedId, type Seat, type SourceEvent, splitInner, splitKey, type Turn,
} from '@clawket/inbox';

const scoped = (source: string, id: string): string => (id ? scopedId(source, id) : id);

function itemIn(source: string, item: Item): Item {
  const { key, parent, place } = item;
  return {
    ...item,
    key: itemKey(source, key),
    ...(parent !== undefined && { parent: splitInner(parent) && itemKey(source, parent) }),
    ...(place.kind !== 'none' && { place: { ...place, id: scoped(source, place.id) } }),
  };
}

/** Without the ones that cannot be named. */
function each<T>(all: readonly T[], enter: (one: T) => T): T[] {
  return all.flatMap((one) => {
    try {
      return [enter(one)];
    } catch {
      return [];
    }
  });
}
const itemsIn = (source: string, items: readonly Item[]): Item[] => each(items, (item) => itemIn(source, item));

function turnIn(source: string, turn: Turn): Turn {
  const { work } = turn;
  if (!work?.entries.some((entry) => 'steps' in entry && entry.steps.some(({ child }) => child))) return turn;
  const entries = work.entries.map((entry) => ('steps' in entry
    ? { steps: entry.steps.map(({ child, ...step }) => (child && splitInner(child) ? { ...step, child: itemKey(source, child) } : step)) }
    : entry));
  return { ...turn, work: { ...work, entries } };
}

const convIn = (source: string, conv: Conv): Conv => ({
  ...conv, key: itemKey(source, conv.key), item: itemIn(source, conv.item), turns: conv.turns.map((turn) => turnIn(source, turn)),
});

function seatIn(source: string, seat: Seat): Seat {
  // Its id stays as it is, but the page has to be able to name it.
  scopedId(source, seat.id);
  const { members } = seat;
  return members ? { ...seat, members: members.map((member) => ({ ...member, id: scoped(source, member.id) })) } : seat;
}
const hostIn = (source: string, host: Host): Host => ({ ...host, agents: each(host.agents, (seat) => seatIn(source, seat)) });

/** Throws where an event names a conversation that no key can be made of. */
export function eventIn(source: string, event: SourceEvent): SourceEvent {
  switch (event.t) {
    case 'hello':
      return { ...event, host: hostIn(source, event.host), items: itemsIn(source, event.items) };
    case 'host':
      return { ...event, host: hostIn(source, event.host) };
    case 'items':
      return { ...event, items: itemsIn(source, event.items) };
    case 'item':
      return { ...event, item: itemIn(source, event.item) };
    case 'conv':
      return { ...event, conv: convIn(source, event.conv) };
    case 'gone': case 'live': case 'asks': case 'done': case 'touch': case 'sent': case 'note':
      return { ...event, key: itemKey(source, event.key) };
    default:
      return event;
  }
}

type ResultsIn = { [C in Command]?: (source: string, result: Result<C>) => Result<C> };
const RESULTS: ResultsIn = {
  conv: convIn,
  list: (source, result) => ({ ...result, items: itemsIn(source, result.items) }),
  find: (source, result) => ({ ...result, hits: result.hits.map((hit) => ({ ...hit, item: itemIn(source, hit.item) })) }),
  projects: (source, projects) => projects.map((project) => ({ ...project, id: scoped(source, project.id) })),
  create: (source, { key, ...result }) => ({ ...result, ...(key !== undefined && { key: itemKey(source, key) }) }),
  fate: (source, fates) => Object.fromEntries(Object.entries(fates).map(([nonce, { key, ...fate }]) =>
    [nonce, { ...fate, ...(key !== undefined && { key: itemKey(source, key) }) }])),
  setup: hostIn, away: hostIn, lan: hostIn,
};
export function resultIn<C extends Command>(source: string, name: C, result: Result<C>): Result<C> {
  const enter = RESULTS[name] as ((source: string, result: Result<C>) => Result<C>) | undefined;
  return enter ? enter(source, result) : result;
}

/** Parameters that name something of a source. */
const NAMES = ['key', 'from', 'agent', 'place', 'project', 'looking'];

/** An id of another source stays as it is, so that the source refuses it instead of taking it for its own. */
export function paramsOut<C extends Command>(source: string, params: Params<C>): Params<C> {
  const prefix = `${source}/`;
  return Object.fromEntries(Object.entries(params).map(([name, value]) =>
    [name, NAMES.includes(name) && typeof value === 'string' && value.startsWith(prefix) ? value.slice(prefix.length) : value])) as Params<C>;
}

/** The source of a page key. */
export const sourceOf = (key: string): string | undefined => splitKey(key)?.source;
