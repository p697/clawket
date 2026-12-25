// What became of messages nobody can tell but their source. It is asked until it has said how each of them ended.
import type { Fate } from '@clawket/inbox';
import { type OutboxParts, whyOf } from './outbox';
import type { Held } from './sources';

const ASK_AGAIN = 5_000;
/** The most nonces of one `fate`. */
const MOST = 50;

interface Asked {
  /** Its source is still at them. */
  started: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
}

export class Fates {
  private readonly asked = new Map<string, Asked>();

  /** `take` gets what a source says of one, and returns whether it is worth asking again. */
  constructor(private readonly ask: OutboxParts['ask'], private readonly take: (nonce: string, fate: Fate) => boolean) {}

  /** Asks about these now, and later once more about every one that has not ended by then. */
  async inquire(source: Held, nonces: readonly string[]): Promise<void> {
    const { epoch, source: { id } } = source;
    const asked = this.asked.get(id) ?? { started: new Set() };
    this.asked.set(id, asked);
    for (let at = 0; at < nonces.length; at += MOST) {
      const some = nonces.slice(at, at + MOST);
      let fates: Record<string, Fate>;
      try {
        fates = await this.ask(id, 'fate', { nonces: some });
      } catch (error) {
        // A source that does not know the question cannot tell. Otherwise it is asked again.
        const isUnknown = whyOf(error).say === 'error.unsupported';
        fates = isUnknown ? {} : Object.fromEntries(some.map((nonce) => [nonce, { state: 'started' }]));
      }
      // The next `hello` asks itself.
      if (source.isRemoved || !source.isLive || source.epoch !== epoch) return;
      for (const nonce of some) {
        if (this.take(nonce, Object.hasOwn(fates, nonce) ? fates[nonce]! : { state: 'unknown' })) asked.started.add(nonce);
        else asked.started.delete(nonce);
      }
    }
    clearTimeout(asked.timer);
    if (asked.started.size) asked.timer = setTimeout(() => void this.inquire(source, [...asked.started]), ASK_AGAIN);
  }

  /** Nothing that was asked of this source counts any more. */
  forget(source: string): void {
    clearTimeout(this.asked.get(source)?.timer);
    this.asked.delete(source);
  }

  stop(): void {
    for (const { timer } of this.asked.values()) clearTimeout(timer);
  }
}
