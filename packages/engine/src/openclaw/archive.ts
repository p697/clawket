import type { Page } from '../backend';
import type { Json } from '../store/files';
import { idOf, isReset, messagesOf, placeOf } from './history';
import { json, list, text } from './read';

const PAGE = 120;
const AROUND = 50;
/** A message can be one that nobody sees, so the next one is asked for, but not without end. */
const MOST_TRIED = 6;
const LONGEST_CURSOR = 16_384;

/**
 * Where the next older page is. `offset`: further back in the part that the Gateway pages through. `before`: ahead of
 * this message, which a reset has cut off, by way of the first of `ids` that can be seen.
 */
type Place = { session: string; offset: number } | { session: string; before: string; ids: string[] };

/** For the page. It is checked like anything that comes from outside, and only fits the conversation it was made for. */
const written = (key: string, place: Place): string => Buffer.from(JSON.stringify({ key, ...place })).toString('base64url');

function read(key: string, cursor: string): Place | undefined {
  if (cursor.length > LONGEST_CURSOR) return undefined;
  let place: Json;
  try {
    place = json(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
  } catch {
    return undefined;
  }
  const { before, ids, key: own, offset, session } = place;
  if (own !== key || !text(session)) return undefined;
  if (Number.isSafeInteger(offset) && Number(offset) > 0) return { session: String(session), offset: Number(offset) };
  const known = list(ids).filter((id): id is string => text(id) !== undefined);
  return text(before) && known.length > 0 ? { session: String(session), before: String(before), ids: known } : undefined;
}

interface ArchiveParts {
  /** `chat.history`, tried again while the Gateway is busy with its files. */
  ask(params: object): Promise<Json>;
  /** The messages before this one, the newest first. Undefined when nobody can tell. */
  previous(at: { key: string; session: string; before: string }): Promise<string[] | undefined>;
}

/** The whole history of a conversation, page by page, also what came before the user reset it. */
export class Archive {
  constructor(private readonly parts: ArchiveParts) {}

  /** `answer`: the newest part, for whoever wants more of it than its messages. */
  async newest(key: string, isActive: (answer: Json) => boolean): Promise<{ page: Page; answer: Json }> {
    const answer = await this.parts.ask({ sessionKey: key, limit: PAGE });
    return { page: await this.window(key, answer, isActive(answer)), answer };
  }

  async older(key: string, cursor: string): Promise<Page> {
    const place = read(key, cursor);
    // One of another conversation, or written by nobody we know.
    if (!place) throw new Error('unknown cursor');
    if ('ids' in place) return this.before(key, place);
    const answer = await this.parts.ask({ sessionKey: key, sessionId: place.session, offset: place.offset, limit: PAGE });
    // Somebody reset it meanwhile, so the place means nothing any more. From the newest page on it all is found again.
    if (answer.sessionId !== place.session) throw new Error('another transcript');
    return this.window(key, answer, false);
  }

  /** The part of a history that the Gateway pages through: everything since the last reset. */
  private async window(key: string, answer: Json, isActive: boolean): Promise<Page> {
    const rows = list(answer.messages);
    const session = text(answer.sessionId);
    const reset = rows.findIndex(isReset);
    if (reset >= 0 && session) {
      // A reset keeps the last few messages and drops their steps. They stand whole in the part before it.
      const isKept = (row: unknown, index: number): boolean => index < reset && !(placeOf(row) > placeOf(rows[reset]));
      const cursor = await this.beyond(key, session, idOf(rows[reset]), rows.filter(isKept).map(idOf));
      const shown = cursor ? rows.filter((row, index) => !isKept(row, index)) : rows;
      return { messages: messagesOf(key, shown, isActive), ...(cursor ? { cursor } : {}) };
    }
    const offset = Number(answer.nextOffset);
    const hasMore = answer.hasMore === true && session && Number.isSafeInteger(offset) && offset > 0;
    return { messages: messagesOf(key, rows, isActive), ...(hasMore ? { cursor: written(key, { session, offset }) } : {}) };
  }

  /** Undefined where nothing came before, and where nobody can tell what did. */
  private async beyond(key: string, session: string, before: string | undefined, kept: readonly (string | undefined)[] = []): Promise<string | undefined> {
    if (!before) return undefined;
    // An id that the current part still shows would lead back into it.
    const ids = (await this.parts.previous({ key, session, before }))?.filter((id) => id !== before && !kept.includes(id));
    return ids?.length ? written(key, { session, before, ids }) : undefined;
  }

  private async before(key: string, { before, ids, session }: Extract<Place, { ids: string[] }>): Promise<Page> {
    for (const id of ids.slice(0, MOST_TRIED)) {
      const answer = await this.parts.ask({ sessionKey: key, sessionId: session, messageId: id, limit: AROUND });
      const said = [answer.sessionKey, answer.key].map(text);
      // An older Gateway leaves out what it does not know, and answers with the end of the conversation.
      if (answer.sessionId !== session || said.some((name) => name && name !== key)) throw new Error('another transcript');
      const rows = list(answer.messages);
      const overlap = rows.findIndex((row) => idOf(row) === before);
      const earlier = overlap < 0 ? rows : rows.slice(0, overlap);
      if (!earlier.some((row) => idOf(row) === id)) continue;
      const cursor = await this.beyond(key, session, earlier.map(idOf).find(Boolean));
      return { messages: messagesOf(key, earlier), ...(cursor ? { cursor } : {}) };
    }
    const left = ids.slice(MOST_TRIED);
    const cursor = left.length > 0 ? written(key, { session, before, ids: left }) : await this.beyond(key, session, ids.at(-1));
    return { messages: [], ...(cursor ? { cursor } : {}) };
  }
}
