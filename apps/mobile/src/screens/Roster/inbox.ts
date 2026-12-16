import { getGatewayBackendDescriptor, HUMAN_SESSION_KINDS, sessionActivityAt, type SessionDescriptor } from '@clawket/agent-protocol';
import type { ConnectionRuntimeSnapshot, RosterConnectionGroup, WatchedConnection } from '../../connection';
import { conversationSourceNames, isFreeConversation } from '../../utils/session-preview';
import { recipientLabels } from '../../chat/recipientLabels';
import { sessionProjectLabels } from '../../chat/projectLabels';
import { quoteSource } from '../../chat/messageQuote';
import { requestKind } from '../../chat/inbox-status';
import { numberedAgent, rosterAgentKey, rosterAgentNumbers } from '../../chat/rosterLabels';
import { sessionTitle, type RosterDisplayRow, type RosterModelOptions } from './model';

export type InboxTab = 'chats' | 'needs' | 'working' | 'updates' | 'agents' | 'drafts';
export type Inbox = Readonly<Record<Exclude<InboxTab, 'agents' | 'drafts'>, readonly RosterDisplayRow[]>>;

type InboxOptions = Pick<RosterModelOptions, 'runActivities' | 'canAccessAgent' | 'pinnedSessionKeys'> & Readonly<{
  readyConnectionId: string | null;
  fullHistory: boolean;
  manualSessions?: ReadonlyArray<Pick<SessionDescriptor, 'connectionId' | 'agentId' | 'key'>>;
  /** What the active connection's backend can ask for. */
  chat?: boolean;
  questions: boolean;
  approvals: boolean;
  nativeBranch: boolean;
  /** Connections live beside the active one, each with what its own backend can ask for. */
  watched?: ReadonlyArray<WatchedConnection>;
}>;

type RequestSupport = Pick<InboxOptions, 'questions' | 'approvals' | 'nativeBranch'>;

function canContinue(session: SessionDescriptor, options: RequestSupport): boolean {
  return session.canContinue !== false
    && (!options.nativeBranch || session.source !== 'native' || session.canContinue === true);
}

function actionable(session: SessionDescriptor, options: RequestSupport): boolean {
  return (session.attention === 'input' && options.questions)
    || (session.attention === 'approval' && options.approvals);
}

export function inboxSources(runtime: ConnectionRuntimeSnapshot) {
  const readyConnectionId = runtime.activeState === 'ready' && !runtime.recovering
    && !runtime.recoveryFailed && !runtime.switching ? runtime.activeConnectionId : null;
  const adapter = runtime.activeAdapter;
  const capabilities = adapter?.capabilities;
  return {
    readyConnectionId,
    chat: Boolean(readyConnectionId && adapter?.state === 'ready' && adapter.connection?.id === readyConnectionId
      && !runtime.activePairingRequired && !runtime.pausedConnectionIds?.includes(readyConnectionId)
      && capabilities?.chat === true),
    nativeBranch: capabilities?.sessionBranch === true,
    questions: capabilities?.agentQuestions === true,
    approvals: capabilities?.execApproval === true,
    watched: runtime.watchedConnections,
  };
}

const inboxChatKey = (connectionId: string, agentId: string, key: string) =>
  'chat:' + JSON.stringify([connectionId, agentId, key]);

type InboxOwner = RosterConnectionGroup['agents'][number];

function inboxChat(connectionId: string, agent: InboxOwner['agent'], session: SessionDescriptor) {
  if (!session.key || session.archived || !HUMAN_SESSION_KINDS.has(session.kind)
    || session.connectionId !== connectionId || session.agentId !== agent.agentId) return;
  const primary = session.key === agent.mainSessionKey && agent.entryMode !== 'sessions';
  const title = primary ? agent.name : sessionTitle(session);
  return { key: inboxChatKey(connectionId, agent.agentId, session.key), primary, name: title || session.key };
}

type RecipientTitle = Pick<RosterDisplayRow, 'name' | 'sessionKey' | 'backendKind'>;

/** Number the safe names a picker can actually show. A path and a route key
 * can both stand for the same product, even if their raw titles differ. */
export const inboxRecipientTitle = (row: RecipientTitle) =>
  quoteSource(row.name, row.sessionKey, getGatewayBackendDescriptor(row.backendKind).label);

/** The Agent is already disambiguated by its own number. Only its other chats
 * can change this suffix. Avoid rebuilding the inbox on live status updates. */
export function inboxSessionNumber(connection: RosterConnectionGroup['connection'], owner: InboxOwner, sessionKey: string) {
  if (owner.sessions.length < 2) return;
  const rows = new Map<string, RecipientTitle & { key: string }>();
  for (const session of owner.sessions) {
    const chat = inboxChat(connection.id, owner.agent, session);
    if (chat && !rows.has(session.key)) rows.set(session.key, { ...chat, sessionKey: session.key, backendKind: connection.backendKind });
  }
  const current = rows.get(sessionKey);
  if (!current) return;
  return recipientLabels([...rows.values()], inboxRecipientTitle, () => '', row => row.key).get(current)?.ordinal;
}

/** A view of the existing roster, never a reason to activate an adapter or acknowledge a message. */
export function buildInbox(groups: readonly RosterConnectionGroup[], options: InboxOptions): Inbox {
  const rows: RosterDisplayRow[] = [];
  const agentNumber = rosterAgentNumbers(groups);
  const seen = new Set<string>();
  const watched = new Map(options.watched?.map(item => [item.connectionId, item]));
  const manual = !options.fullHistory && options.manualSessions?.length
    ? new Set(options.manualSessions.map(item => inboxChatKey(item.connectionId, item.agentId, item.key))) : undefined;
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
      const allowed = options.canAccessAgent?.(connection.id, agent.agentId);
      const locked = allowed === false;
      const projects = !locked && agent.connectionId === connection.id
        ? sessionProjectLabels(agent, sessions) : undefined;
      for (const session of sessions) {
        const chat = inboxChat(connection.id, agent, session);
        if (!chat || seen.has(chat.key)) continue;
        const { key, primary, name } = chat;
        seen.add(key);
        const activity = cached ? undefined : activities.get(activityKey(connection.id, session.key));
        const request = requestKind(session.attention);
        const live = !cached && !locked && canContinue(session, support ?? options)
          && (options.fullHistory || manual?.has(key) === true
            || isFreeConversation({ entryMode: agent.entryMode, mainSessionKey: agent.mainSessionKey,
              sessionKey: session.key, kind: session.kind }));
        const attention = live && actionable(session, support ?? options) ? session.attention : null;
        const canCompose = live && allowed === true && agent.connectionId === connection.id
          && (support ?? options).chat === true;
        const sourceNames = conversationSourceNames({
          project: session.project && (projects?.get(session.project.id)?.text ?? session.project.name),
          agent: agent.name, connection: connection.label, showAgent: !primary,
        });
        rows.push({
          key, kind: 'conversation', connectionId: connection.id, backendKind: connection.backendKind,
          agentId: agent.agentId, sessionKey: session.key, sessionKind: session.kind,
          name, avatarName: agent.name, emoji: agent.emoji, avatarUrl: agent.avatarUrl,
          agentNumber: agentNumber(connection.id, agent.agentId),
          sourceNames, connectionLabel: connection.label.trim(),
          sessionPinned: session.allowedActions.pin && pins.has(session.key),
          preview: session.preview, lastActivityAt: sessionActivityAt(session),
          syncedAt: cached ? syncedAt : null, unreadCount: !locked && unread.has(session.key) ? 1 : 0,
          attention, activity, working: !cached && !request && !locked && (Boolean(activity) || session.hasActiveRun),
          cached, locked, canCompose, agentPinned: false,
        });
      }
    }
  }
  // Label before filtering: Unread, Drafts and the Companion must agree with All.
  const labels = recipientLabels(rows, inboxRecipientTitle, inboxAgentName, row => row.key);
  const chats = rows.map(row => {
    const label = labels.get(row);
    const recipient = [
      label?.ordinal && '#' + label.ordinal,
      row.name === row.avatarName && !label?.ordinal ? row.agentNumber && '#' + row.agentNumber : label?.text,
    ].filter(Boolean).join(' · ');
    return recipient ? { ...row, recipient, recipientOrdinal: label?.ordinal } : row;
  });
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
  return rosterAgentKey(row.connectionId, row.agentId);
}

export function inboxAgentName(row: RosterDisplayRow): string {
  return numberedAgent(row.avatarName || row.name, row.agentNumber);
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
