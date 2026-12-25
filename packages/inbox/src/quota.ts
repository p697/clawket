/* What is left of a plan. */
import type { Quota, Seat } from './types';

/**
 * The tightest limit of an Agent. One for a single model does not count, it would make the whole Agent look used
 * up. Neither does one that has started over since it was read: Claude's comes with a reply and is never asked for.
 */
export function tight({ state, quota }: Pick<Seat, 'state' | 'quota'>, now: number): Quota | undefined {
  if (state !== 'ready') return undefined;
  return quota
    ?.filter(({ only, resets }) => !only && (resets === undefined || resets > now))
    .reduce<Quota | undefined>((least, next) => (!least || next.left < least.left ? next : least), undefined);
}

/**
 * Equal for Agents that share one account, so that two computers show it once. Claude tells no account, and what is
 * left comes with a reply: there the newest `Quota.asOf` counts, whichever computer has it. Undefined: nobody knows.
 */
export function accountKey({ account, id, quota }: Pick<Seat, 'account' | 'id' | 'quota'>): string | undefined {
  if (account !== undefined) return `${id} ${account}`;
  return quota?.some(({ asOf }) => asOf !== undefined) ? id : undefined;
}

export const low = (quota: Quota): boolean => quota.left < 20;
