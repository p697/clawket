/** In ticks: seconds in which the app was awake. */
const TICKS = {
  /** Between two pings while in front. */
  ping: 20,
  /** A request waits and nothing has come for so long: ask whether anybody is there. */
  doubt: 5,
} as const;

/**
 * What a slow line carries in a tick. What the system took is not across yet, and an answer to
 * a ping can only come after it. The most that is allowed for is a minute.
 */
const SLOW = { bytes: 20_000, ticks: 50 } as const;

/** Whether the other end is still there. It knows only what it is told, and counts only ticks. */
export class Pulse {
  #silence = 0;
  /** Set while an answer to a ping is expected. */
  #patience?: number;
  #sincePing = 0;
  /** Bytes given to the socket, bytes that have left it, and those that may still be on their way. */
  #put = 0;
  #gone = 0;
  #under = 0;

  put(bytes: number): void {
    this.#put += bytes;
    this.#under = Math.min(this.#under + bytes, SLOW.bytes * SLOW.ticks);
  }

  /** Something came that only the other end can have sent. */
  heard(): void {
    this.#silence = 0;
    this.#patience = undefined;
  }

  /** A ping goes out. After `patience` ticks of silence nobody is there. */
  asked(patience: number): void {
    if (this.#patience === undefined) this.#silence = 0;
    this.#patience = Math.min(this.#patience ?? patience, patience);
    this.#sincePing = 0;
  }

  /** The app was frozen, so the silence so far means nothing. */
  thaw(): void {
    this.#silence = 0;
  }

  /** What to do now: ask, or give up. `waiting` is what the socket has not sent yet. */
  tick(waiting: number, { front, busy }: { front: boolean; busy: boolean }): 'ask' | 'gone' | undefined {
    this.#sincePing += 1;
    this.#under = Math.max(0, this.#under - SLOW.bytes);
    if (this.#under === 0) this.#silence += 1;
    // While a long message is on its way out a ping waits behind it. That it goes out is a sign of life too.
    const gone = this.#put - waiting;
    if (waiting > 0 && gone > this.#gone) this.#silence = 0;
    this.#gone = gone;
    if (this.#patience !== undefined) return this.#silence >= this.#patience ? 'gone' : undefined;
    return (front && this.#sincePing >= TICKS.ping) || (busy && this.#silence >= TICKS.doubt) ? 'ask' : undefined;
  }
}
