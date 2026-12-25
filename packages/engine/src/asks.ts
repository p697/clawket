import { Refused, type Ask, type Params, type Result } from '@clawket/inbox';
import type { List } from './list';
import { inTime } from './patience';
import type { Receiver } from './permissions';
import { idOf } from './send';
import { handled, type Receipts } from './store/receipts';

const ANSWER_LIMIT = 30_000;

/** Questions and approvals that wait for the user, by conversation. */
export class Asks {
  private readonly open = new Map<string, Ask[]>();

  /** `changed`: the requests of a conversation are others now. */
  constructor(private readonly changed: (key: string) => void) {}

  of(key: string): Ask[] {
    const now = Date.now();
    return (this.open.get(key) ?? []).filter(({ until }) => until === undefined || until > now);
  }

  /** The one that can be answered. Whatever is settled or has run out has been handled. */
  find(key: string, id: string): Ask {
    const ask = this.of(key).find((open) => open.id === id);
    if (!ask) throw handled();
    return ask;
  }

  add(key: string, ask: Ask): void {
    const others = (this.open.get(key) ?? []).filter(({ id }) => id !== ask.id);
    this.put(key, [...others, ask]);
  }

  settle(id: string): void {
    for (const [key, asks] of this.open) {
      if (asks.some((ask) => ask.id === id)) this.put(key, asks.filter((ask) => ask.id !== id));
    }
  }

  /** Its run is over, so nobody waits for the answers. True when there was one. The caller tells it. */
  end(key: string): boolean {
    return this.open.delete(key);
  }

  /** Lets go of those whose time has run out. */
  expire(): void {
    for (const [key, asks] of this.open) {
      const left = this.of(key);
      if (left.length < asks.length) this.put(key, left);
    }
  }

  private put(key: string, asks: Ask[]): void {
    if (asks.length > 0) this.open.set(key, asks);
    else this.open.delete(key);
    this.changed(key);
  }
}

/** What goes to the Agent. An answer the request does not offer never reaches it. */
function replyTo(ask: Ask, { answers, dismiss, pick }: Params<'answer'>): Pick<Params<'answer'>, 'answers' | 'dismiss' | 'pick'> {
  if (ask.type === 'approval') {
    if (pick && ask.picks.includes(pick)) return { pick };
  } else if (dismiss || answers) return dismiss ? { dismiss } : { answers };
  throw new Refused({ say: 'error.unsupported' });
}

/** The command `answer`. */
export function answerAsk(
  { asks, list, receipts }: { asks: Asks; list: List; receipts: Receipts },
  viewer: Receiver,
  params: Params<'answer'>,
): Promise<Result<'answer'>> {
  const { id, key } = params;
  const { lane: { backend }, session } = list.open(viewer, key);
  return receipts.once<Result<'answer'>>(idOf(viewer, params.nonce), {
    key,
    work: async (mark) => {
      const reply = replyTo(asks.find(key, id), params);
      mark();
      await inTime(ANSWER_LIMIT, backend.answer(session, id, reply));
      asks.settle(id);
      return {};
    },
    // While it is open no answer has arrived. Once it is not, nobody can tell whose answer did.
    proof: async () => {
      asks.find(key, id);
      return undefined;
    },
  });
}
