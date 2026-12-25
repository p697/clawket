// Commands to sources. What a source says while an answer is on its way may be newer than the answer, so it is
// applied at once and again after it: section 5 of docs/4.0/unified-architecture.md.
import type { Command, Params, Result, SourceEvent } from '@clawket/inbox';
import { paramsOut, resultIn } from './ids';
import type { Held } from './sources';

/** Events that carry the whole state of what they name. */
const SAYS_HOW: readonly SourceEvent['t'][] = ['asks', 'conv', 'done', 'gone', 'item', 'items', 'live', 'sent'];

/** An answer the page waits for, and what its source has said since. */
interface Request {
  held: Held;
  /** Absent: about the whole list. */
  key?: string;
  since: SourceEvent[];
}

const keyOf = (event: SourceEvent): string | undefined => {
  if (event.t === 'item') return event.item.key;
  if (event.t === 'conv') return event.conv.key;
  return 'key' in event ? event.key : undefined;
};

/** One command, with ids as the page has them. */
export async function askSource<C extends Command>({ source }: Held, name: C, params: Params<C>): Promise<Result<C>> {
  return resultIn(source.id, name, await source.ask(name, paramsOut(source.id, params)));
}

export class Requests {
  private readonly open = new Set<Request>();

  /** An event that is about to be applied. */
  heard(held: Held, event: SourceEvent): void {
    for (const request of this.open) {
      if (request.held !== held) continue;
      if (SAYS_HOW.includes(event.t) && (request.key === undefined || event.t === 'items' || keyOf(event) === request.key)) {
        request.since.push(event);
      }
    }
  }

  /**
   * `take` gets the answer and what to apply after it. An answer from before a gap says how it was then, and
   * nothing tells what it missed, so only one of the same `hello` counts. A source that was removed has none.
   */
  async follow<C extends 'conv' | 'list'>(
    held: Held, name: C, params: Params<C>, take: (result: Result<C>, since: readonly SourceEvent[]) => void,
  ): Promise<Result<C>> {
    const request: Request = { held, since: [], ...('key' in params && { key: params.key }) };
    const { epoch } = held;
    this.open.add(request);
    try {
      const result = await askSource(held, name, params);
      if (!held.isRemoved && held.epoch === epoch) take(result, request.since);
      return result;
    } finally {
      this.open.delete(request);
    }
  }
}
