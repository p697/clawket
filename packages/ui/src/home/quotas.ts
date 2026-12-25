import { accountKey, type AgentId, type Quota, type Text, tight } from '@clawket/inbox';
import type { SeatRow } from '../store/state';

/** What is left of one account, whichever computers use it. */
export interface Account {
  key: string;
  agent: AgentId;
  name: Text;
  /** Only where the product has more than one account. */
  computer?: string;
  quota: readonly Quota[];
  /** The tightest limit. */
  least?: Quota;
  /** Its computer cannot be asked, and said this last at that time. */
  heard?: number;
}

/** When this was true: with the last reply, now, or when the computer was last heard. */
function timeOf({ seat, source }: SeatRow): number {
  const now = source.phase === 'live' ? Infinity : source.asOf;
  return Math.max(...seat.quota!.map(({ asOf }) => asOf ?? now));
}

/** In the order of the computers. */
export function accountsOf(seats: readonly SeatRow[], now: number): Account[] {
  const all = new Map<string, SeatRow>();
  for (const row of seats) {
    const { id, seat } = row;
    if (seat.state !== 'ready' || !seat.quota?.length) continue;
    const key = accountKey(seat) ?? id;
    const had = all.get(key);
    if (!had || timeOf(row) > timeOf(had)) all.set(key, row);
  }
  const rows = [...all];
  return rows.map(([key, { seat, source }]) => ({
    key, agent: seat.id, name: seat.name, quota: seat.quota!, least: tight(seat, now),
    ...(rows.filter(([, other]) => other.seat.id === seat.id).length > 1 && { computer: source.host?.name }),
    ...(source.phase === 'old' && { heard: source.asOf }),
  }));
}

/** The tightest limit of a product over all its accounts. */
export function leastOf(accounts: readonly Account[], agent: AgentId): Quota | undefined {
  return accounts.filter((account) => account.agent === agent).map(({ least }) => least)
    .reduce((low, next) => (!low || (next && next.left < low.left) ? next : low), undefined);
}
