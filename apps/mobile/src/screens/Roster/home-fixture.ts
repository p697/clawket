import type { Item } from '@clawket/inbox';

import type { RosterDisplayRow } from './model';

/** Test data only. */
export const homeRow = (id: string, fields: Partial<RosterDisplayRow> = {}): RosterDisplayRow => ({
  key: id, kind: 'agent', connectionId: 'desk', backendKind: 'openclaw', agentId: id, sessionKey: `agent:${id}:main`, name: id,
  preview: `${id} said`, lastActivityAt: 1_000, syncedAt: 1_000, attention: null, unreadCount: 0, working: false, cached: false, locked: false,
  agentPinned: false, ...fields,
});

export const homeItem = (id: string, fields: Partial<Item> = {}, session = `agent:${id}:main`): Item => ({
  key: `openclaw:${session}`, agent: 'openclaw', title: id, line: `${id} asks`, at: 1_000, state: 'idle', mine: false, pinned: false, unread: false,
  place: { kind: 'person', id, name: id }, ...fields,
});
