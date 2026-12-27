import { sessionActivityAt, type Capabilities, type SessionDescriptor } from '@clawket/agent-protocol';
import { innerKey, resolveCronRunSessionKey, splitInner, type Access, type Ask, type Item, type ItemAction, type Level, type Route } from '@clawket/inbox';

import type { RosterConnectionGroup } from '../connection';
import type { Asks } from './asks';
import { levelIn, type ItemTable } from './items';
import { pageOf } from './list';
import type { LiveRuns } from './live';
import { routeFor } from './route';
import type { CacheScope } from './transcript';

export interface RowsDeps {
  source: string;
  connectionId: string;
  agentName: () => string;
  /** The page has been told that the connection is up. */
  up: () => boolean;
  access: () => Access;
  capabilities: () => Capabilities;
  group: () => RosterConnectionGroup | undefined;
  /** The rows as they are now. */
  rows: () => ItemTable;
  /** What the Agent can have done to a conversation. A row says so where it can have less. */
  may: () => readonly ItemAction[];
  asks: Asks;
  live: LiveRuns;
  /** A message of this phone is on its way there, or was taken and its run has not been heard of. */
  taken: (session: string) => boolean;
  /** Nobody can tell with which settings a message would be answered. */
  unconfirmed: (session: string) => boolean;
}

/** A row, and what the connection has for it. */
export interface Row {
  key: string;
  item: Item;
  level: Level;
  session: string;
  /** Absent for a standing conversation nobody has written to. */
  descriptor?: SessionDescriptor;
  running: boolean;
}

/** From the key of a page to the conversation of the backend, and where a message for it would go. */
export class Rows {
  constructor(private readonly deps: RowsDeps) {}

  find(key: string): Row | undefined {
    const { access, group, rows, source } = this.deps;
    const table = rows();
    const session = splitInner(key)?.session;
    const known = session === undefined ? undefined : table.get(session);
    if (!known || known.item.key !== key) return undefined;
    const { item, running } = known;
    const sessions = group()?.agents.flatMap((agent) => agent.sessions) ?? [];
    return {
      key,
      item,
      level: levelIn(access(), source, item),
      session: session!,
      // A schedule without a conversation of its own has one for each run: the newest is shown.
      descriptor: sessions.find((candidate) => candidate.key === session) ?? sessions
        .filter((candidate) => resolveCronRunSessionKey(candidate.key) === session)
        .sort((a, b) => (sessionActivityAt(b) ?? 0) - (sessionActivityAt(a) ?? 0))[0],
      running,
    };
  }

  /** Read the latest descriptors, including rows archived before this page ever opened. */
  archived(cursor?: string) {
    const group = this.deps.group();
    if (!group) return { items: [] };
    const items: Item[] = [];
    const { backendKind } = group.connection;
    for (const { sessions } of group.agents) {
      for (const session of sessions) {
        if (!session.archived) continue;
        const row = this.archivedRow(backendKind, session);
        if (row.level === 'open' && this.may(row, 'archive')) items.push(row.item);
      }
    }
    return pageOf(items, cursor);
  }

  away(key: string): Row | undefined {
    const { agent, session } = splitInner(key) ?? {};
    const all = this.deps.group();
    if (!all || agent !== all.connection.backendKind) return undefined;
    const descriptor = all.agents.flatMap(({ sessions }) => sessions).find((known) => known.archived && known.key === session);
    return descriptor && this.archivedRow(agent, descriptor);
  }

  private archivedRow(agent: Item['agent'], descriptor: SessionDescriptor): Row {
    const { access, source, may } = this.deps;
    const key = innerKey(agent, descriptor.key);
    const running = descriptor.hasActiveRun === true;
    const item: Item = {
      key, agent, title: descriptor.title, place: { kind: 'none' }, at: sessionActivityAt(descriptor) ?? 0,
      pinned: false, unread: false, state: 'idle', line: '', mine: false, archived: true,
      may: !running && descriptor.allowedActions.archive === true && may().includes('archive') ? ['archive'] : [],
    };
    return { key, item, level: levelIn(access(), source, item), session: descriptor.key, descriptor, running };
  }

  may({ item }: Row, action: ItemAction): boolean {
    return (item.may ?? this.deps.may()).includes(action);
  }

  /** Every row, and what the account may do with it. */
  all(): Pick<Row, 'item' | 'level' | 'session'>[] {
    const { access, rows, source } = this.deps;
    return rows().all().map(([session, item]) => ({ session, item, level: levelIn(access(), source, item) }));
  }

  of(session: string): Row | undefined {
    const key = this.deps.rows().get(session)?.item.key;
    return key === undefined ? undefined : this.find(key);
  }

  /** `key`: how the backend names it. */
  scopeOf({ descriptor, item, session }: Row): { key: string; scope: CacheScope } {
    const key = descriptor?.key ?? session;
    const agents = this.deps.group()?.agents ?? [];
    const agent = (agents.find(({ agent: { agentId } }) => agentId === descriptor?.agentId)
      ?? agents.find(({ agent: { mainSessionKey } }) => mainSessionKey === session))?.agent;
    return {
      key,
      scope: {
        gatewayConfigId: this.deps.connectionId,
        agentId: descriptor?.agentId ?? agent?.agentId ?? 'main',
        agentName: agent?.name,
        agentEmoji: agent?.emoji,
        sessionKey: key,
        ...(typeof item.title === 'string' ? { sessionLabel: item.title } : {}),
      },
    };
  }

  /** The run a message or a stop would meet. Empty while it is only known that there is one. */
  runOf(row: Row): string | undefined {
    return this.runTold(row) ?? (this.deps.taken(row.session) ? '' : undefined);
  }

  /** The same, without a message of this phone whose run nobody has told of yet. */
  runTold({ running, session }: Row): string | undefined {
    return this.deps.live.read(session)?.runId ?? (running ? '' : undefined);
  }

  standing(row: Row): { asks: Ask[]; route: Route } {
    const { agentName, asks: pending, capabilities, unconfirmed, up } = this.deps;
    const asks = [...pending.byRow().get(row.session) ?? []];
    return {
      asks,
      route: routeFor({
        agent: agentName(),
        up: up(),
        level: row.level,
        session: row.descriptor,
        capabilities: capabilities(),
        unconfirmed: unconfirmed(row.session),
        asked: asks.length > 0,
        runId: this.runOf(row),
        channel: row.item.via?.name,
      }),
    };
  }
}
