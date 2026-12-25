import { BURST_BYTES, BYTES_PER_MS, FRAME_COST, PUSHES } from './limits';

/** What is left of an allowance, and when that was true. */
export interface Budget {
  left: number;
  at: number;
}

export const fullBudget = (now: number): Budget => ({ left: BURST_BYTES, at: now });

/** The budget after one more frame, or nothing when the frame does not fit. `refills` is false for a stranger. */
export function spend(budget: Budget, bytes: number, now: number, refills = true): Budget | undefined {
  const gained = refills ? Math.max(0, now - budget.at) * BYTES_PER_MS : 0;
  const left = Math.min(BURST_BYTES, budget.left + gained) - bytes - FRAME_COST;
  return left < 0 ? undefined : { left, at: Math.max(budget.at, now) };
}

/** What a room may still send as notifications after one more, or nothing when it has to wait. */
export function onePush(budget: Budget | undefined, now: number): Budget | undefined {
  const { left, at } = budget ?? { left: PUSHES.burst, at: now };
  const ready = Math.min(PUSHES.burst, left + Math.max(0, now - at) / PUSHES.ms);
  return ready < 1 ? undefined : { left: ready - 1, at: Math.max(at, now) };
}

export interface Rule {
  limit: number;
  ms: number;
}

/** A count that starts again some time after its first use. */
export interface Span {
  n: number;
  until: number;
}

/** The span after one more use, or nothing when its limit is reached. */
export function oneMore(span: Span | undefined, { limit, ms }: Rule, now: number): Span | undefined {
  if (!span || now >= span.until) return { n: 1, until: now + ms };
  return span.n < limit ? { n: span.n + 1, until: span.until } : undefined;
}
