/* What is worth telling someone who is not looking. Notifications on the computer and on the phone share it. */
import type { Item } from './types';

/** It waits for the user, or it is finished. */
export type NewsKind = 'need' | 'done';
export interface News {
  item: Item;
  kind: NewsKind;
  /** The same for as long as it is about the same request or reply. */
  id: string;
}

/**
 * A channel rings by itself, and nobody waits for a schedule. There, only a request that stops the Agent counts,
 * and a scheduled run that failed.
 */
export function kindOf({ mine, ask, via, job, state, unread, put }: Item): NewsKind | undefined {
  if (mine && (ask || (!via && !job))) return 'need';
  if (job && state === 'stuck' && !put) return 'need';
  return state === 'done' && unread && !put && !via && !job ? 'done' : undefined;
}

/** The assistant that speaks in this row. Undefined for the work of a coding Agent, which goes by its product. */
export const speaker = ({ main, place, title }: Item): string | undefined =>
  place.kind === 'person' ? place.name : main && typeof title === 'string' ? title : undefined;

/** Words of an assistant in its standing conversation are a message like that of a person. Everything else that ends is only done. */
export const isMessage = ({ main }: Item): boolean => main === true;

/** The same for as long as it is about the same request or reply. */
export const newsId = ({ ask, at, state }: Item): string => ask ?? `${state}-${at}`;

interface Seen {
  state: Item['state'];
  at: number;
  ask?: string;
}
interface Told {
  kind: NewsKind;
  ask?: string;
  at: number;
  run?: string;
}

/** The time of a reply still moves a little after it: the history is written, a summary follows. */
const SETTLES_WITHIN = 60_000;

/**
 * Only what has just happened is news. Not what was there at the start, an old conversation that turned up or
 * other words for the same thing, and nothing is told twice.
 */
export class Watch {
  private readonly seen = new Map<string, Seen>();
  private readonly told = new Map<string, Told>();
  private since = 0;

  /** `near`: counts only what it saw running before. For a page, which cannot tell how fresh a verdict is. */
  constructor(private readonly near = false) {}

  /**
   * `fresh`: whether the state of this row was judged by its newest reply. A row that is not waits for the next call.
   * `run`: the last run that began there. A short one can begin and end between two calls, and its reply is another one.
   */
  feed(
    items: readonly Item[], now: number,
    fresh: (key: string) => boolean = () => true, run: (key: string) => string | undefined = () => undefined,
  ): News[] {
    const first = !this.since;
    if (first) this.since = now;
    return items.flatMap((item): News[] => {
      const { key, state, at, ask, put } = item;
      const moved = this.moved(item);
      if (!first && moved && state !== 'run' && !fresh(key)) return [];
      this.seen.set(key, { state, at, ask });
      if (state === 'run' || put) this.told.delete(key);
      const kind = first || !moved ? undefined : kindOf(item);
      if (!kind || this.known(item, kind, run(key))) return [];
      this.told.set(key, { kind, ask, at, run: run(key) });
      return [{ item, kind, id: newsId(item) }];
    });
  }

  private moved({ key, at, ask }: Item): boolean {
    const seen = this.seen.get(key);
    if (!seen) return !this.near && at > this.since;
    return seen.state === 'run' || (!this.near && at > seen.at) || (!!ask && ask !== seen.ask);
  }

  private known({ key, at, ask }: Item, kind: NewsKind, run?: string): boolean {
    const told = this.told.get(key);
    if (!told || told.kind !== kind || told.ask !== ask ||
      (!ask && (told.run !== run || at - told.at >= SETTLES_WITHIN))) return false;
    told.at = Math.max(told.at, at);
    return true;
  }
}
