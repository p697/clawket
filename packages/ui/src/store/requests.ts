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
  /** A conversation read may never finish on a lost connection. Release the reader at the gap. */
  end?: () => void;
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

  forget(held: Held): void {
    for (const request of this.open) {
      if (request.held !== held) continue;
      this.open.delete(request);
      request.end?.();
    }
  }

  /** An event that is about to be applied. */
  heard(held: Held, event: SourceEvent): void {
    if (event.t === 'down' || event.t === 'hello') return this.forget(held);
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
  ): Promise<Result<C> | undefined> {
    const request: Request = { held, since: [], ...(name === 'conv' && 'key' in params && { key: params.key }) };
    const gap = name === 'conv' ? new Promise<undefined>((done) => { request.end = () => done(undefined); }) : undefined;
    this.open.add(request);
    try {
      const asked = askSource(held, name, params);
      const result = gap ? await Promise.race([gap, asked]) : await asked;
      if (result !== undefined && this.open.has(request)) take(result, request.since);
      return result;
    } catch (error) {
      if (gap && !this.open.has(request)) return;
      throw error;
    } finally {
      this.open.delete(request);
    }
  }
}
