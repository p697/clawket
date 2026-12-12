import type { AgentAdapter } from '@clawket/agent-protocol';
import type { ConnectionRuntimeSnapshot } from '../../connection';

export type QueueTarget = Readonly<{ connectionId: string; agentId: string; sessionKey: string }>;

/** Consult live ownership for both presentation and the last check immediately before a write. */
export function nativeQueueAdapter(
  snapshot: ConnectionRuntimeSnapshot, target: QueueTarget, operation: 'write' | 'receipt' = 'write',
): AgentAdapter | null {
  const adapter = snapshot.activeAdapter;
  if (!adapter || adapter.capabilities.sessionQueue !== true || adapter.state !== 'ready'
    || adapter.connection.id !== target.connectionId || snapshot.activeConnectionId !== target.connectionId
    || snapshot.activeState !== 'ready' || snapshot.recovering || snapshot.recoveryFailed || snapshot.switching) return null;
  const session = snapshot.roster.find(group => group.connection.id === target.connectionId && group.source === 'live')
    ?.agents.find(summary => summary.agent.agentId === target.agentId)
    ?.sessions.find(item => item.key === target.sessionKey && item.agentId === target.agentId && item.connectionId === target.connectionId);
  if (!session) return null;
  // Receipt reads need the same conversation and negotiated capability, not the old writer.
  if (operation === 'receipt') return adapter.getQueueReceipt ? adapter : null;
  return adapter.queuePrompt && session.source === 'native' && session.canContinue === false && session.continuationBlockedReason === 'in_use'
    && session.canQueue === true && !session.archived ? adapter : null;
}

// Keep uncertain submissions in process only, bound to their adapter lifetime. Returning to a chat
// mid-dispatch can inspect its receipt instead of presenting a second send. Never persist or replay.
type Unconfirmed = Readonly<{ id: string; text: string }>;
const submissions = new WeakMap<AgentAdapter, Map<string, Unconfirmed>>();
const scopeKey = (target: QueueTarget) => JSON.stringify([target.connectionId, target.agentId, target.sessionKey]);

export function unconfirmedQueue(adapter: AgentAdapter | null, target: QueueTarget): Unconfirmed | undefined {
  return adapter ? submissions.get(adapter)?.get(scopeKey(target)) : undefined;
}

export function rememberQueue(adapter: AgentAdapter, target: QueueTarget, pending: Unconfirmed): void {
  const entries = submissions.get(adapter) ?? new Map<string, Unconfirmed>();
  if (entries.size >= 16) entries.delete(entries.keys().next().value!);
  entries.set(scopeKey(target), pending);
  submissions.set(adapter, entries);
}

export function retireQueue(adapter: AgentAdapter, target: QueueTarget, id: string | null): void {
  if (id && unconfirmedQueue(adapter, target)?.id === id) submissions.get(adapter)?.delete(scopeKey(target));
}
