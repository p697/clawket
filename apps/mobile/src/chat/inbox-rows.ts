import { HUMAN_SESSION_KINDS, type AgentDescriptor, type SessionDescriptor } from '@clawket/agent-protocol';
import type { ConnectionRuntimeSnapshot, RosterConnectionGroup } from '../connection';

/** The connection in use, once its list is one to act on. */
export function readyConnectionOf(runtime: ConnectionRuntimeSnapshot): string | null {
  return runtime.activeState === 'ready' && !runtime.recovering && !runtime.recoveryFailed && !runtime.switching
    ? runtime.activeConnectionId : null;
}

/** Whether rows are a saved copy. A watched connection is as current as the one in use. */
export function isSavedCopy(
  source: RosterConnectionGroup['source'],
  { ready, watched }: { ready: boolean; watched: boolean },
): boolean {
  return source === 'watch' ? !watched : source !== 'live' || !ready;
}

/** Whether a message from this phone may go into the conversation. `branches`: the backend has `sessionBranch`. */
export function takesMessage(
  session: Pick<SessionDescriptor, 'canContinue' | 'source'>,
  branches: boolean,
): boolean {
  return session.canContinue !== false
    && (!branches || session.source !== 'native' || session.canContinue === true);
}

/** Another program holds this native conversation, and its own queue takes a message now. */
export function takesQueuedMessage(session: Pick<SessionDescriptor,
  'archived' | 'canContinue' | 'canQueue' | 'continuationBlockedReason' | 'project' | 'source'>): boolean {
  return isUsableNative(session) && session.canContinue === false
    && session.continuationBlockedReason === 'in_use' && session.canQueue === true;
}

/** A native conversation in the list of its Agent whose folder still exists. */
export function isUsableNative(session: Pick<SessionDescriptor, 'archived' | 'project' | 'source'>): boolean {
  return session.source === 'native' && !session.archived && session.project?.available !== false;
}

/** Whether the inbox lists it: a person takes part in it, and it belongs to this Agent of this connection. */
export function isInboxChat(connectionId: string, agent: AgentDescriptor, session: SessionDescriptor): boolean {
  return Boolean(session.key) && !session.archived && HUMAN_SESSION_KINDS.has(session.kind)
    && session.connectionId === connectionId && session.agentId === agent.agentId;
}

/** The standing conversation of an Agent that has one. It carries the Agent's name. */
export function isPrimaryChat(agent: AgentDescriptor, sessionKey: string): boolean {
  return sessionKey === agent.mainSessionKey && agent.entryMode !== 'sessions';
}

/**
 * The conversation's own title, as the Session Panel shows it. OpenClaw's `channel` names the
 * platform (`slack`), not the conversation, so `#channel` made every Slack conversation shown on
 * home read `#slack` (device review 2026-09-27); it stays only as the fallback for an untitled one.
 * The platform itself is the avatar badge.
 */
export function sessionTitle(session: SessionDescriptor): string {
  const title = session.title?.trim();
  if (title && title !== session.key) return title;
  const channel = session.channel?.trim();
  if (channel) return channel.startsWith('#') ? channel : `#${channel}`;
  return session.title;
}
