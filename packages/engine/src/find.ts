import { literalMatches, matchedLine, MAX_CHAT_QUERY_LENGTH, toTurns, type Hit, type Item, type Params, type Result } from '@clawket/inbox';
import type { Backend } from './backend';
import type { List } from './list';
import type { Pages } from './pages';
import { inTime } from './patience';
import type { Receiver } from './permissions';

const SESSIONS = 200;
const PAGE = 50;
const LIMIT = 3_000;

/** Titles and pages the engine has already read. Only an Agent's own index may be asked for more. */
export async function find(list: List, pages: Pages, viewer: Receiver, { agent, key, text, cursor }: Params<'find'>): Promise<Result<'find'>> {
  if (key !== undefined) list.open(viewer, key);
  const query = typeof text === 'string' ? text.trim().slice(0, MAX_CHAT_QUERY_LENGTH) : '';
  if (!query) return { hits: [], partial: true };
  const matches = literalMatches(query);
  const rows = list.searchable(viewer, agent, key);
  const after = typeof cursor === 'string' && /^(\d+):(\d+)$/.exec(cursor);
  const start = after ? Number(after[1]) : 0;
  const offset = after ? Number(after[2]) : 0;
  const hits: Hit[] = [];
  const scans = new Map<Backend, Map<string, Item>>();
  const deadline = performance.now() + LIMIT;
  let next = start;
  for (const item of rows.slice(start, start + SESSIONS)) {
    if (performance.now() >= deadline) break;
    next++;
    const found = list.find(item.key);
    if (!found) continue;
    const { lane: { backend }, session } = found;
    if (!key && typeof item.title === 'string' && matches.first(item.title) >= 0) {
      hits.push({ item, at: item.at, text: typeof item.line === 'string' ? item.line : '' });
    }
    if (backend.find) {
      const scan = scans.get(backend) ?? new Map<string, Item>();
      scan.set(session, item);
      scans.set(backend, scan);
    }
    const cached = pages.current({ key: item.key, session, backend });
    if (!cached || !cached.messages.some(message => matches.first(message.text) >= 0)) continue;
    // Project the same visible conversation as the page. System prompts and hidden tool output stay out.
    const { turns } = toTurns(cached.messages, { agent: item.agent, older: !!cached.cursor });
    for (const { id, me, reply } of turns) {
      if (me) {
        const hit = matchedLine(matches, { role: 'user', text: me.text });
        if (hit.match) hits.push({ item, turn: id, at: me.at ?? item.at, text: hit.text });
      }
      for (const said of reply) {
        const hit = matchedLine(matches, { role: 'assistant', text: said.text });
        if (hit.match) hits.push({ item, turn: id, at: said.at ?? item.at, text: hit.text });
      }
    }
  }
  await Promise.all([...scans].map(async ([backend, sessions]) => {
    const left = Math.floor(deadline - performance.now());
    if (!backend.find || left <= 0) return;
    const answer = await inTime(left, backend.find(query, [...sessions.keys()])).catch(() => undefined);
    for (const hit of answer?.hits ?? []) {
      const item = sessions.get(hit.session);
      if (!item) continue;
      const line = matchedLine(matches, { role: hit.mine ? 'user' : 'assistant', text: hit.text });
      if (!line.match || hits.some(h => h.item.key === item.key && h.text === line.text)) continue;
      hits.push({ item, at: hit.at || item.at, text: line.text });
    }
  }));
  const ordered = hits.filter(hit => list.find(hit.item.key)).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const page = ordered.slice(offset, offset + PAGE);
  const more = ordered.length > offset + PAGE ? `${start}:${offset + PAGE}`
    : next < rows.length && next > start ? `${next}:0` : undefined;
  return { hits: page, ...(more ? { cursor: more } : {}), partial: true };
}
