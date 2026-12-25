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

export const low = (quota: Quota): boolean => quota.left < 20;
