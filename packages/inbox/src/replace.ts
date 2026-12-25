/**
 * When a linked computer stands in for a 3.x connection to the same computer. Only the page runs this,
 * because only the page knows how the links are.
 */
import { splitKey } from './key';
import type { Host, Item } from './types';

const COVER_AFTER = 5_000;
const UNCOVER_AFTER = 20_000;

/** A link as it is now. */
export interface LinkHealth {
  id: string;
  /** Since when it has been up. Absent while it is down. */
  up?: number;
  /** From its latest `hello` or `host`. Absent until the first one after it came up. */
  host?: Pick<Host, 'agents' | 'replaces'>;
}

/** What to remember of one 3.x source until the next look. */
export interface Cover {
  /** The link that stands in for it. Absent: the 3.x source is shown. */
  by?: string;
  /** Since when that link cannot. */
  lost?: number;
}

/** The link is up, covers this 3.x pairing, and the Agent behind it can be used there. */
function standsIn(link: LinkHealth, fp: string): boolean {
  const agent = link.host?.replaces?.find((entry) => entry.fp === fp)?.agent;
  return (
    link.up !== undefined &&
    link.host?.agents.some((seat) => seat.id === agent && seat.state === 'ready') === true
  );
}

/**
 * Hides a 3.x source once a link has been up for 5 s and stands in for it, and shows it again when that
 * link has not done so for 20 s, so a short drop never makes the list jump. `busy`: the source has queued,
 * held or unsure messages, or one of its conversations is open. `again`: look once more at that time, even
 * if nothing else happens.
 */
export function nextCover(
  before: Cover,
  old: { fp?: string; busy: boolean },
  links: readonly LinkHealth[],
  now: number,
): Cover & { again?: number } {
  const { fp, busy } = old;
  const { by, lost = now } = before;
  if (fp === undefined || busy) return {};

  const ready = links.filter((link) => standsIn(link, fp));
  const cover =
    ready.find((link) => link.id === by) ??
    ready.find((link) => link.up !== undefined && now - link.up >= COVER_AFTER);
  if (cover) return { by: cover.id };

  const waits = ready.map((link) => (link.up ?? now) + COVER_AFTER);
  // A removed link never returns, so nothing waits for it.
  if (by !== undefined && links.some((link) => link.id === by) && now - lost < UNCOVER_AFTER) {
    return { by, lost, again: Math.min(lost + UNCOVER_AFTER, ...waits) };
  }
  return waits.length > 0 ? { again: Math.min(...waits) } : {};
}

/**
 * Whether a row of a 3.x source and a row of a link, both with page keys, are one conversation. Pins, read
 * marks, drafts, favorites, notification routing and duplicate removal all follow this. The session itself
 * is equal where both sides use the Agent's own key, as with OpenClaw.
 */
export function sameConversation(
  old: { host: Pick<Host, 'fp'>; item: Item },
  linked: { host: Pick<Host, 'replaces'>; item: Item },
): boolean {
  const { fp } = old.host;
  const { agent } = old.item;
  const covered = linked.host.replaces?.some((entry) => entry.fp === fp && entry.agent === agent);
  if (fp === undefined || !covered || linked.item.agent !== agent) return false;

  const session = splitKey(old.item.key)?.session;
  if (session === undefined) return false;
  return (
    linked.item.was?.includes(`${fp}/${session}`) === true || splitKey(linked.item.key)?.session === session
  );
}
