// Commands to sources. What a source says while an answer is on its way may be newer than the answer, so it is
// applied at once and again after it: section 5 of docs/4.0/unified-architecture.md.
import type { Command, Params, Result, SourceEvent } from '@clawket/inbox';
import { paramsOut, resultIn } from './ids';
import type { Held } from './sources';

/** Events that carry the whole state of what they name: of a row, and of anything about one conversation. */
const OF_ROW: readonly SourceEvent['t'][] = ['done', 'gone', 'item'];
const OF_ONE: readonly SourceEvent['t'][] = [...OF_ROW, 'asks', 'conv', 'live', 'sent'];

/** An answer the page waits for, and what its source has said since. */
interface Request {
  held: Held;
  /** The conversation it is about. Absent: it is about rows. */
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
      const { key, since } = request;
      if (key === undefined) {
        if (event.t === 'items' || OF_ROW.includes(event.t)) since.push(event);
      } else if (event.t === 'items') {
        // Never applied again: it would take back what was said of all other rows since. Its own row of this one
        // is newer than what came before, and `asOf` protects it from the answer.
        if (event.asOf < held.asOf) continue;
        const isThere = event.items.some((item) => item.key === key);
        request.since = since.filter(({ t }) => !OF_ROW.includes(t) || (t === 'gone' && !isThere));
      } else if (keyOf(event) === key && OF_ONE.includes(event.t)) since.push(event);
    }
  }

  /**
   * `take` gets the answer and what to apply after it. An answer from before a gap says how it was then, and
   * nothing tells what it missed, so only one of the same `hello` counts. A source that was removed has none.
   */
  async follow<C extends 'conv' | 'list'>(
    held: Held, name: C, params: Params<C>, take: (result: Result<C>, since: readonly SourceEvent[]) => void,
  ): Promise<Result<C>> {
    const request: Request = { held, since: [], ...(name === 'conv' && 'key' in params && { key: params.key }) };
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
