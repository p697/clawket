import type { Finds } from '../backend';
import { count, json, list, text } from './read';
import type { Wire } from './wire';

const LONGEST_QUERY = 256;
const MOST_SESSIONS = 200;
/** The most that a Gateway gives. */
const MOST_HITS = 25;

/** The Gateway's own search. It knows the words of a conversation, not those of its title. */
export async function search(wire: Pick<Wire, 'has' | 'request'>, query: string, sessions: readonly string[]): Promise<Finds> {
  const words = query.trim().slice(0, LONGEST_QUERY);
  if (!words || sessions.length === 0) return { hits: [] };
  // An older one has none, so nobody can say that there is nothing.
  if (!wire.has('sessions.search')) return { hits: [], partial: true };
  const asked = sessions.slice(0, MOST_SESSIONS);
  const answer = await wire.request('sessions.search', { sessionKeys: asked, query: words, limit: MOST_HITS });
  const found = list(answer.results).map(json);
  const hits = found.flatMap(({ messageId, role, sessionKey, snippet, timestamp }) => {
    const id = text(messageId);
    const said = text(snippet);
    const isKnown = typeof sessionKey === 'string' && asked.includes(sessionKey) && (role === 'user' || role === 'assistant');
    return id && said && isKnown ? [{ session: sessionKey, id, text: said, at: count(timestamp) ?? 0, mine: role === 'user' }] : [];
  });
  const isPartial = sessions.length > asked.length || found.length >= MOST_HITS || answer.truncated === true || answer.indexing === true
    || (count(answer.archivedTranscriptsExcluded) ?? 0) > 0;
  return { hits, ...(isPartial ? { partial: true } : {}) };
}
