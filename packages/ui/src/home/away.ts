// Computers that cannot be asked right now.
import type { Text } from '@clawket/inbox';
import type { SourceView } from '../store/sources';

/** They are not connected because that is what the user or the plan wants, so nothing is missing. */
const MEANT: readonly SourceView['why'][] = ['paused', 'unwatched'];

export const isLive = ({ phase }: SourceView): boolean => phase === 'live';
export const isOld = ({ phase }: SourceView): boolean => phase === 'old';
export const awayOf = (sources: readonly SourceView[]): SourceView[] => sources.filter((view) => !isLive(view) && !MEANT.includes(view.why));
/** What it said last needed the user. Its rows no longer say so once that is only a memory. */
export const waitedAt = (view: SourceView): string[] => (isOld(view) ? view.items.filter(({ mine }) => mine).map(({ key }) => key) : []);
/** When the oldest of what these have said was said. Absent where none of them has said anything. */
export function heardOf(sources: readonly SourceView[]): number | undefined {
  const times = sources.flatMap(({ asOf, items }) => (items.length ? asOf : []));
  return times.length ? Math.min(...times) : undefined;
}

/** Why one computer is not there. `online`: this device has a network. */
export function whyAway({ kind, host, why }: SourceView, online: boolean): Text {
  switch (why) {
    case 'away': return { say: 'down.away' };
    case 'net': return { say: online ? 'down.retrying' : 'down.net' };
    case 'old-app': return { say: 'down.oldApp' };
    case 'old-computer': return { say: 'down.oldComputer' };
    case 'needs-you': return { say: kind === 'connection' ? 'down.checkConnection' : 'down.needsYou' };
    case 'removed': return { say: 'down.removed' };
    case 'paused': return { say: 'down.paused' };
    case 'unwatched': return { say: 'down.unwatched' };
    default: return host ? { say: 'down.startingTo', with: { name: host.name } } : { say: 'down.starting' };
  }
}

/** Why there is none at all. Several say it only where it is the same for each. */
export function whyNone(sources: readonly SourceView[], online: boolean): Text | undefined {
  if (!sources.length || sources.some(isLive)) return undefined;
  if (!online) return { say: 'down.net' };
  const [first, ...others] = awayOf(sources);
  if (!first || !others.length) return whyAway(first ?? sources[0]!, online);
  if (others.every(({ why }) => why === first.why) && first.why !== undefined && first.why !== 'starting') return whyAway(first, online);
  return { say: [first, ...others].some(({ why }) => why === undefined || why === 'starting') ? 'down.starting' : 'down.retrying' };
}
