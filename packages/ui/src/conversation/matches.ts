import {
  type Hit, literalMatches, matchExcerpt, type MatchExcerpt, MAX_CHAT_MATCHES, type Turn,
} from '@clawket/inbox';

export interface Match {
  id?: string;
  at?: number;
  reply?: string;
  fromEnd?: number;
  /** -1 for the opening, otherwise a top-level heading in this message. */
  chapter?: number;
  line: MatchExcerpt;
}

export function localMatches(turns: Turn[], term: string, limit = MAX_CHAT_MATCHES): Match[] {
  const found: Match[] = [];
  const find = literalMatches(term);
  for (let i = turns.length - 1; i >= 0 && found.length < limit; i--) {
    const { id, me, reply } = turns[i];
    if (!term) {
      const text = me?.text || reply.find((part) => part.text)?.text;
      if (text) found.push({ id, line: matchExcerpt(text, 0, 0) });
      continue;
    }
    const messages: { id?: string; text: string; at?: number }[] = [...reply].reverse();
    if (me) messages.push(me);
    for (const message of messages) {
      const { text, at } = message;
      if (!text) continue;
      const positions = find.latest(text, limit - found.length);
      for (const [fromEnd, index] of positions.reverse().entries()) {
        found.push({ id, line: matchExcerpt(text, index, term.length), at, reply: message.id, fromEnd });
      }
      if (found.length >= limit) break;
    }
  }
  return found;
}

export function sameResult(one: Match, other: Match) {
  if (one.id && other.id) return one.id === other.id;
  if (one.at && other.at && one.at !== other.at) return false;
  const [a, b] = [one, other].map(({ line }) => line.before.slice(-5) + line.hit + line.after.slice(0, 12));
  return a.includes(b) || b.includes(a);
}

/** A source sometimes searches earlier pages or only gives an excerpt, without an exact turn. */
export function earlierMatches(hits: Hit[], key: string, term: string, local: Match[]): Match[] {
  const find = literalMatches(term);
  const unseen: Match[] = [];
  for (const { item, at, turn, text } of hits) {
    if (item.key !== key) continue;
    const line = find.preview(text);
    if (!line) continue;
    const next = { id: turn, at, line };
    if (!local.some((local) => sameResult(local, next)) && !unseen.some((one) => sameResult(one, next))) unseen.push(next);
    if (local.length + unseen.length >= MAX_CHAT_MATCHES) break;
  }
  return unseen;
}
