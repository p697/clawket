import { HUMAN_SESSION_KINDS, sessionActivityAt, type SessionDescriptor } from '@clawket/agent-protocol';
import type { RosterConnectionGroup, WatchedConnection } from '../../connection';
import { isFreeConversation } from '../../utils/session-preview';
import { sessionTitle, type RosterDisplayRow, type RosterModelOptions } from './model';

export type InboxTab = 'chats' | 'needs' | 'working' | 'updates' | 'agents';
export type Inbox = Readonly<Record<Exclude<InboxTab, 'agents'>, readonly RosterDisplayRow[]>>;

type InboxOptions = Pick<RosterModelOptions, 'runActivities' | 'canAccessAgent' | 'pinnedSessionKeys'> & Readonly<{
  readyConnectionId: string | null;
  fullHistory: boolean;
  manualSessions?: ReadonlyArray<Pick<SessionDescriptor, 'connectionId' | 'agentId' | 'key'>>;
  /** What the active connection's backend can ask for. */
  questions: boolean;
  approvals: boolean;
  nativeBranch: boolean;
  /** Connections live beside the active one, each with what its own backend can ask for. */
  watched?: ReadonlyArray<WatchedConnection>;
}>;

type RequestSupport = Pick<InboxOptions, 'questions' | 'approvals' | 'nativeBranch'>;

function actionable(session: SessionDescriptor, options: RequestSupport): boolean {
  if (session.canContinue === false
    || (options.nativeBranch && session.source === 'native' && session.canContinue !== true)) return false;
  return (session.attention === 'input' && options.questions)
    || (session.attention === 'approval' && options.approvals);
}

/** A view of the existing roster, never a reason to activate an adapter or acknowledge a message. */
export function buildInbox(groups: readonly RosterConnectionGroup[], options: InboxOptions): Inbox {
  const chats: RosterDisplayRow[] = [];
  const seen = new Set<string>();
  const watched = new Map(options.watched?.map(item => [item.connectionId, item]));
  const activityKey = (connectionId: string, sessionKey: string) => JSON.stringify([connectionId, sessionKey]);
  const activities = new Map(options.runActivities
    ?.filter(item => item.connectionId === options.readyConnectionId || watched.has(item.connectionId))
    .map(item => [activityKey(item.connectionId, item.sessionKey), item.phase]));
  for (const { connection, agents, source, syncedAt } of groups) {
    // A watched connection is as current as the active one; it only has no adapter to act through.
    const support = source === 'watch' ? watched.get(connection.id) : undefined;
    const cached = support ? false : source !== 'live' || options.readyConnectionId !== connection.id;
    for (const { agent, sessions, unreadSessionKeys } of agents) {
      const unread = new Set(cached ? [] : unreadSessionKeys);
      const pins = new Set(options.pinnedSessionKeys?.[`${connection.id}:${agent.agentId}`]);
      const locked = options.canAccessAgent?.(connection.id, agent.agentId) === false;
      for (const session of sessions) {
        if (!session.key || session.archived || !HUMAN_SESSION_KINDS.has(session.kind)
          || session.connectionId !== connection.id || session.agentId !== agent.agentId) continue;
        const key = 'chat:' + JSON.stringify([connection.id, agent.agentId, session.key]);
        if (seen.has(key)) continue;
        seen.add(key);
        const activity = cached ? undefined : activities.get(activityKey(connection.id, session.key));
        const request = session.attention === 'input' || session.attention === 'approval';
        const attention = !cached && !locked && actionable(session, support ?? options)
          && (options.fullHistory || isFreeConversation({ ...agent, sessionKey: session.key, kind: session.kind })
            || options.manualSessions?.some(item => item.connectionId === connection.id
              && item.agentId === agent.agentId && item.key === session.key))
          ? session.attention : null;
        const primary = session.key === agent.mainSessionKey && agent.entryMode !== 'sessions';
        const title = primary ? agent.name : sessionTitle(session);
        const context = [...new Set([
          session.project?.name?.trim() || (!primary ? agent.name : ''),
          connection.label.trim() || agent.name,
        ].filter(Boolean))].join(' · ');
        chats.push({
          key, kind: 'conversation', connectionId: connection.id, backendKind: connection.backendKind,
          agentId: agent.agentId, sessionKey: session.key, sessionKind: session.kind,
          name: title || session.key, avatarName: agent.name, emoji: agent.emoji, avatarUrl: agent.avatarUrl,
          context, connectionLabel: connection.label.trim(),
          sessionPinned: session.allowedActions.pin && pins.has(session.key),
          preview: session.preview, lastActivityAt: sessionActivityAt(session),
          syncedAt: cached ? syncedAt : null, unreadCount: !locked && unread.has(session.key) ? 1 : 0,
          attention, activity, working: !cached && !request && !locked && (Boolean(activity) || session.hasActiveRun),
          cached, locked, agentPinned: false,
        });
      }
    }
  }
  chats.sort((a, b) => Number(Boolean(b.sessionPinned)) - Number(Boolean(a.sessionPinned))
    || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0) || a.key.localeCompare(b.key));
  const needs = chats.filter(item => Boolean(item.attention));
  const working = chats.filter(item => item.working);
  // Show one entry per changed chat. Never count an approval as new solely because it is pending.
  const updates = chats.filter(item => item.unreadCount > 0)
    .sort((a, b) => Number(Boolean(b.attention)) - Number(Boolean(a.attention)));
  return { chats, needs, working, updates };
}

export type InboxAgent = Readonly<{
  key: string;
  row: RosterDisplayRow;
  unread: boolean;
}>;

export function inboxAgentKey(row: RosterDisplayRow): string {
  return JSON.stringify([row.connectionId, row.agentId]);
}

/** Preserve positions during live activity, even when the most recent chat changes. */
export function inboxAgents(inbox: Inbox): InboxAgent[] {
  const byAgent = new Map<string, InboxAgent>();
  for (const row of inbox.chats) {
    const key = inboxAgentKey(row);
    const current = byAgent.get(key);
    if (!current || (!current.unread && row.unreadCount > 0)) {
      byAgent.set(key, { key, row, unread: row.unreadCount > 0 });
    }
  }
  return Array.from(byAgent.values()).sort((a, b) =>
    (a.row.avatarName ?? '').localeCompare(b.row.avatarName ?? '') || a.key.localeCompare(b.key));
}

export function scopeInbox(inbox: Inbox, key: string | null): Inbox {
  if (key === null) return inbox;
  const belongs = (row: RosterDisplayRow) => inboxAgentKey(row) === key;
  // Actionable requests are independent of read state, product filters and the selected tab.
  return {
    chats: inbox.chats.filter(belongs),
    working: inbox.working.filter(belongs),
    updates: inbox.updates.filter(belongs),
    needs: inbox.needs,
  };
}
