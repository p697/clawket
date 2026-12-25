import type { Json } from '../store/files';
import { count, json, list, text } from './read';
import { GatewayError, type Wire } from './wire';

const PAGE = 500;
/** More than anybody has, so that an answer that goes round in circles ends. */
const MOST_PAGES = 200;
const LIMIT = 45_000;
const WORDS = { includeLastMessage: true, includeDerivedTitles: true };

/** The ways to ask for everything, the newest first. An older Gateway refuses parameters that it does not know. */
const WAYS: readonly (readonly Json[])[] = [
  [{ ...WORDS, archived: 'all' }],
  [WORDS, { ...WORDS, archived: true }],
  [WORDS],
  [{}],
];

const isUnknown = (error: unknown): boolean => error instanceof GatewayError && error.code === 'INVALID_REQUEST';

/** Reads the whole list of one connection, archived conversations included. */
export class SessionReader {
  private way = 0;
  /** An older Gateway lists everything at once and knows no `limit`. */
  private pages = true;

  constructor(private readonly wire: Pick<Wire, 'request'>) {}

  /** Another Gateway may answer now. */
  reset(): void {
    this.way = 0;
    this.pages = true;
  }

  /** Rejects when it is not whole. */
  async read(): Promise<Json[]> {
    for (;;) {
      try {
        const parts: Json[][] = [];
        for (const params of WAYS[this.way]!) parts.push(await this.part(params));
        return [...new Map(parts.flat().map((row) => [row.key, row])).values()];
      } catch (error) {
        if (!isUnknown(error)) throw error;
        if (this.way < WAYS.length - 1) this.way += 1;
        else if (this.pages) [this.way, this.pages] = [1, false];
        else throw error;
      }
    }
  }

  /** Rows move while the pages are read, because the newest come first. So the number of them has to fit. */
  private async part(params: Json): Promise<Json[]> {
    for (let left = 2; left > 0; left -= 1) {
      const rows = new Map<string, Json>();
      let total: number | undefined;
      let offset: number | undefined = 0;
      for (let page = 0; offset !== undefined && page < MOST_PAGES; page += 1) {
        const answer = await this.wire.request('sessions.list', { ...params, ...(this.pages ? { limit: PAGE, ...(offset ? { offset } : {}) } : {}) }, LIMIT);
        const listed = list(answer.sessions).map(json);
        // Cut off at the limit without a word about it.
        if (this.pages && answer.hasMore === undefined && listed.length >= PAGE) {
          this.pages = false;
          return this.part(params);
        }
        for (const row of listed) if (text(row.key)) rows.set(String(row.key), row);
        total = count(answer.totalCount);
        const next: number = count(answer.nextOffset) ?? offset + listed.length;
        offset = answer.hasMore === true && next > offset ? next : undefined;
        // Told that there is more, but not where.
        if (answer.hasMore === true && offset === undefined) throw new Error('the list does not go on');
      }
      if (offset === undefined && (total === undefined || rows.size >= total)) return [...rows.values()];
    }
    throw new Error('the list is not whole');
  }
}
