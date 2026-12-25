import type { BackendKind } from '@clawket/agent-protocol';
import type { Hit, Params, Result } from '@clawket/inbox';

import { literalMatches, matchedLine, MAX_CHAT_QUERY_LENGTH } from '../chat/text-matches';
import { ChatCacheService } from '../services/chat-cache';
import type { SavedConnection } from './connection';
import { refuse } from './refusals';
import type { Rows } from './rows';

const PAGE = 50;

export interface FindDeps {
  backend: BackendKind;
  connectionId: string;
  connection: Pick<SavedConnection, 'rowKey'>;
  rows: Rows;
}

/** `id` names it for good, so that a page can go on after it. */
interface Found {
  id: string;
  at: number;
  hit: Hit;
}

const newestFirst = (a: Found, b: Found): number => b.at - a.at || (a.id < b.id ? -1 : 1);

function pageOf(found: Found[], cursor?: string): Result<'find'> {
  const after = cursor === undefined ? undefined : /^(\d+) (.+)$/s.exec(cursor);
  const all = found.sort(newestFirst);
  const rest = after ? all.filter((one) => newestFirst({ at: Number(after[1]), id: after[2]! } as Found, one) < 0) : all;
  const page = rest.slice(0, PAGE);
  const last = page.at(-1);
  return {
    hits: page.map(({ hit }) => hit),
    ...(last && rest.length > PAGE ? { cursor: `${last.at} ${last.id}` } : {}),
    // The computer has more than this phone has seen.
    partial: true,
  };
}

/**
 * Looks for words in what this phone has: the titles of the list and the saved messages. Of a conversation the
 * account may not open nothing is found, not even that there is something.
 */
export async function find({ backend, connection, connectionId, rows }: FindDeps, { agent, cursor, key, text }: Params<'find'>): Promise<Result<'find'>> {
  const only = key === undefined ? undefined : rows.find(key) ?? refuse({ say: 'route.gone' });
  if (only && only.level !== 'open') return refuse({ say: 'error.locked' });
  const query = typeof text === 'string' ? text.trim().slice(0, MAX_CHAT_QUERY_LENGTH) : '';
  if (!query || (agent !== undefined && agent !== backend)) return { hits: [], partial: true };
  const matches = literalMatches(query);
  const saved = await ChatCacheService.search(query, { gatewayConfigId: connectionId });
  // Whether the account may open a conversation is asked after the wait: it may be fewer by now.
  const found = new Map<string, Found>();
  if (!only) {
    for (const { item, level } of rows.all()) {
      const { at, line, title } = item;
      // A name of ours is no name of the conversation.
      if (level === 'locked' || typeof title !== 'string' || matches.first(title) < 0) continue;
      found.set(item.key, { id: item.key, at, hit: { item, at, text: typeof line === 'string' ? line : '' } });
    }
  }
  for (const { matches: messages, meta } of saved) {
    const row = rows.of(connection.rowKey(meta.sessionKey));
    if (row?.level !== 'open' || (only && row.key !== only.key)) continue;
    for (const message of messages) {
      if (message.role !== 'user' && message.role !== 'assistant') continue;
      const { match, text: line } = matchedLine(matches, message);
      if (!match) continue;
      const at = message.timestampMs ?? meta.lastMessageMs ?? meta.updatedAt;
      const id = `${row.key} ${message.historyMessageId ?? message.id}`;
      found.set(id, { id, at, hit: { item: row.item, at, text: line } });
    }
  }
  return pageOf([...found.values()], cursor);
}
