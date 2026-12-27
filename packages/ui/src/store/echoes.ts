// The messages of this device that no conversation shows yet, as they are drawn and as they are kept.
import { type Conv, type Echo, splitScoped, type UiHost } from '@clawket/inbox';
import { sourceOf } from './ids';
import type { Keep } from './keep';

/** So long a source remembers a nonce. What it delivered before that is in its history. */
const REMEMBERED = 24 * 60 * 60_000;

export const sourceOfEcho = ({ create, key }: Echo): string | undefined =>
  (key !== undefined ? sourceOf(key) : create && splitScoped(create.agent)?.source);
export const isDelivered = ({ state, to }: Echo): boolean => state === 'sent' && (to === 'sent' || to === 'steered');
/** It is with the Agent, or with the program that holds the conversation. Another one like it would be a second message. */
export const isHandedOver = ({ state, to }: Echo): boolean => state === 'sent' && to !== 'waiting';
/** The source of the message has its text, so it is safe with it. */
export const isUnsettled = ({ state }: Echo): boolean => state !== 'sent';

export class Echoes {
  private all: readonly Echo[];

  constructor(host: UiHost, private readonly keep: Keep, private readonly changed: (echoes: readonly Echo[]) => void) {
    const now = Date.now();
    this.all = (host.last?.outbox ?? []).filter((echo) => !isDelivered(echo) || now - echo.at < REMEMBERED);
  }

  now = (): readonly Echo[] => this.all;
  find = (nonce: string): Echo | undefined => this.all.find((echo) => echo.nonce === nonce);
  of = (source: string | undefined): Echo[] => this.all.filter((echo) => sourceOfEcho(echo) === source);

  add(echo: Echo): boolean {
    return this.set([...this.all, echo], true);
  }

  /** Nothing where it is no longer there. */
  put(echo: Echo): void {
    const had = this.find(echo.nonce);
    if (had && JSON.stringify(had) !== JSON.stringify(echo)) this.set(this.all.map((one) => (one === had ? echo : one)));
  }

  drop(nonces: readonly string[]): void {
    this.set(this.all.filter(({ nonce }) => !nonces.includes(nonce)));
  }

  private set(all: readonly Echo[], adding = false): boolean {
    if (!this.keep.outbox(all, adding)) return false;
    this.all = all;
    this.changed(all);
    return true;
  }
}

/** Every message a conversation shows, wherever it stands in it. */
export const shownBy = ({ queued, turns, unsure }: Conv): Set<string> => new Set([
  ...turns.flatMap(({ me }) => me?.nonce ?? []),
  ...queued.flatMap(({ nonce, replaces = [] }) => [nonce, ...replaces]),
  ...unsure.map(({ nonce }) => nonce),
]);
