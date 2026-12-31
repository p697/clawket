import type { BackendKind } from '@clawket/agent-protocol';
import type { LinkRef } from '@clawket/inbox';

import { hasAssistants, sourceIdOf } from '../inbox-source/ids';
import type { ComputerChats } from '../screens/Roster/home-model';
import type { PageStore } from './kept';

/**
 * What lies at the root. `home`: the assistants, with the page behind them. `chats`: only coding Agents, whose
 * page is the home. `list`: the page cannot run on this phone, so the native list has everything.
 */
export type Face = 'home' | 'chats' | 'list';
type Connection = Readonly<{ id: string; backendKind: BackendKind }>;

export function faceOf({ connections, demo, hasPage, remembered }: {
  /** Absent until the registry has been read. */
  connections?: readonly Connection[];
  demo: boolean;
  hasPage: boolean;
  /** From the last time, so that the first frame is right. */
  remembered?: Face;
}): Face | undefined {
  if (demo) return 'chats';
  if (!connections) return hasPage || remembered !== 'chats' ? remembered : undefined;
  const assistants = connections.filter(({ backendKind }) => hasAssistants(backendKind)).length;
  if (hasPage) return assistants ? 'home' : 'chats';
  return assistants && assistants === connections.length ? 'home' : 'list';
}

/** What the page has kept, without the Agents the shell shows itself. Absent when no computer has a coding Agent. */
export function computerChats({ connections, links, mine, prints, store }: {
  connections: readonly Connection[];
  links: readonly Pick<LinkRef, 'id'>[];
  /** What waits for the user, by the page. */
  mine: number;
  /** Fingerprints of the 3.x pairings, by source. Absent until they have been worked out. */
  prints?: ReadonlyMap<string, string>;
  store: Pick<PageStore, 'list'>;
}): ComputerChats | undefined {
  const coding = connections.filter(({ backendKind }) => !hasAssistants(backendKind));
  const native = nativePrints(connections, prints);
  const agents = new Set<string>();
  let isThere = coding.length > 0;
  let lastAt = 0;
  for (const { id } of links) {
    const list = store.list(id);
    // It was paired a moment ago. Its Agents come with its first list.
    if (!list) { isThere = true; continue; }
    const { items, host } = list;
    const seats = host.agents.map((seat) => seat.id).filter((agent) => !host.replaces?.some((one) => (
      one.agent === agent && (prints ? native.includes(one.fp) : hasAssistants(agent as BackendKind)))));
    for (const seat of seats) agents.add(seat);
    isThere ||= seats.length > 0;
    for (const { agent, at } of items) if (seats.includes(agent)) lastAt = Math.max(lastAt, at);
  }
  for (const { backendKind, id } of coding) {
    agents.add(backendKind);
    for (const { at } of store.list(sourceIdOf(id))?.items ?? []) lastAt = Math.max(lastAt, at);
  }
  return isThere ? { agents: [...agents], waiting: mine, lastAt: lastAt || null } : undefined;
}

/** The pairings with assistants. The page leaves the same Agents of a linked computer out. */
export function nativePrints(connections: readonly Connection[], prints: ReadonlyMap<string, string> | undefined): string[] {
  return connections.flatMap(({ backendKind, id }) => {
    const print = hasAssistants(backendKind) ? prints?.get(sourceIdOf(id)) : undefined;
    return print ? [print] : [];
  });
}
