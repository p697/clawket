import { ANSWER_MS } from './limits';
import { readObject } from './text';

export type Platform = 'ios' | 'android';

/** Whose key is needed: Apple has one host for apps from the store and one for development builds. */
export type Service = 'ios' | 'sandbox' | 'android';

/** What Apple or Google made of one notification. `denied`: they do not accept this relay's own key. */
export type Verdict = 'sent' | 'gone' | 'retry' | 'refused' | 'denied';

/** The access both want to see beside a notification, or why there is none. `after` is in seconds. */
export type Grant = { token: string } | { token?: undefined; why: 'denied' | 'retry'; after?: number };

/** A new grant with the time it may be used, and the time before which no other one is asked for. */
export type NewGrant = { token: string; ms: number; firmMs: number } | Exclude<Grant, { token: string }>;

export interface Answer {
  /** 0 when there was none. */
  status: number;
  body: Record<string, unknown>;
  after?: number;
}

/** Another try may work: no answer, too many, or a fault on their side. */
export const isBusy = (status: number): boolean => status === 0 || status === 429 || status >= 500;

/** The real host, unless this relay runs on loopback, where a test may have its own. */
export const originOf = (real: string, test: string | undefined, local: boolean): string => (local && test) || real;

/**
 * One request to Apple or Google. Its error stays here, because it can quote the address, which holds
 * a phone's token. Once there is a status it counts, even when the rest of the answer is cut off.
 */
export async function ask(url: string, init: RequestInit): Promise<Answer> {
  try {
    const response = await fetch(url, { ...init, method: 'POST', signal: AbortSignal.timeout(ANSWER_MS) });
    const after = secondsOf(response.headers.get('retry-after'));
    const body = readObject(await response.text().catch(() => '')) ?? {};
    return { status: response.status, body, ...(after === undefined ? {} : { after }) };
  } catch {
    return { status: 0, body: {} };
  }
}

/** `Retry-After` is a number of seconds or a date. */
function secondsOf(given: string | null): number | undefined {
  if (!given) return undefined;
  const seconds = /^\d+$/.test(given) ? Number(given) : Math.ceil((Date.parse(given) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) ? Math.max(0, seconds) : undefined;
}
