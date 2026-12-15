import type { Inbox } from './inbox';
import { needsReview } from '../../chat/inbox-status';
import type { RosterDisplayRow } from './model';

/**
 * The Companion as the Agents' butler (owner decision 2026-12-14): one glance
 * at what every connected computer is doing. It only reads rows the home screen
 * already shows; it never asks a backend anything and never acts.
 */
export type ButlerMood = 'needs_you' | 'trouble' | 'working' | 'quiet';

export type ButlerFact = Readonly<{
  kind: Exclude<ButlerMood, 'quiet'>;
  count: number;
  /** The first row of this kind: what a tap opens when it is the only one. */
  row: RosterDisplayRow;
}>;

export type Butler = Readonly<{
  /** The most pressing thing; `quiet` when there is nothing to report. */
  mood: ButlerMood;
  /** At most two things to say, most pressing first. */
  facts: ReadonlyArray<ButlerFact>;
}>;

const QUIET: Butler = Object.freeze({ mood: 'quiet', facts: Object.freeze([]) });

function scope(row: RosterDisplayRow): string {
  return JSON.stringify([row.connectionId, row.agentId]);
}

/**
 * Someone waiting for the user comes first, then a failure, then work in
 * progress. Requests and work come from the inbox, which already applies
 * access, backend support and freshness; failures come from the Agent rows,
 * whose attention is only kept for rows that are current and usable.
 */
export function buildButler(
  inbox: Pick<Inbox, 'needs' | 'working'>,
  rows: ReadonlyArray<RosterDisplayRow>,
  /** Whether the phone is connected to this computer right now; a failure it only remembers is not news. */
  connected: (connectionId: string) => boolean = () => true,
): Butler {
  const waiting = new Set(inbox.needs.map(scope));
  const troubled = new Map<string, RosterDisplayRow>();
  for (const row of rows) {
    if (row.locked || row.cached || !connected(row.connectionId)) continue;
    if (!needsReview(row.attention)) continue;
    const key = scope(row);
    // An Agent that is also waiting for the user is reported once, as waiting.
    if (!waiting.has(key) && !troubled.has(key)) troubled.set(key, row);
  }
  const trouble = [...troubled.values()];
  const facts: ButlerFact[] = [];
  if (inbox.needs[0]) facts.push({ kind: 'needs_you', count: inbox.needs.length, row: inbox.needs[0] });
  if (trouble[0]) facts.push({ kind: 'trouble', count: trouble.length, row: trouble[0] });
  if (inbox.working[0]) facts.push({ kind: 'working', count: inbox.working.length, row: inbox.working[0] });
  if (!facts.length) return QUIET;
  return { mood: facts[0]!.kind, facts: facts.slice(0, 2) };
}
