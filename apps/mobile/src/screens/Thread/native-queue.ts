import type { AgentAdapter, QueueReceipt } from '@clawket/agent-protocol';
import { sameQueueOwner } from '../../chat/queue-owner';
import type { ConnectionRuntimeSnapshot } from '../../connection';

export type QueueTarget = Readonly<{
  connectionId: string; agentId: string; sessionKey: string;
  sessionId?: string; projectId?: string;
}>;

/** Consult live ownership for both presentation and the last check immediately before a write. */
export function nativeQueueAdapter(
  snapshot: ConnectionRuntimeSnapshot, target: QueueTarget, operation: 'write' | 'receipt' | 'draft' = 'write',
): AgentAdapter | null {
  const adapter = snapshot.activeAdapter;
  if (!adapter || adapter.capabilities.sessionQueue !== true || adapter.state !== 'ready'
    || adapter.connection.id !== target.connectionId || snapshot.activeConnectionId !== target.connectionId
    || snapshot.activeState !== 'ready' || snapshot.recovering || snapshot.recoveryFailed || snapshot.switching
    || snapshot.activePairingRequired || snapshot.pausedConnectionIds?.includes(target.connectionId)) return null;
  const matches = snapshot.roster.filter(group => group.connection.id === target.connectionId && group.source === 'live')
    .flatMap(group => group.agents.filter(summary =>
      summary.agent.agentId === target.agentId && summary.agent.connectionId === target.connectionId))
    .flatMap(summary => summary.sessions.filter(item =>
      item.key === target.sessionKey && item.agentId === target.agentId && item.connectionId === target.connectionId));
  const session = matches[0];
  if (matches.length !== 1 || !session || session.source !== 'native' || session.archived
    || session.sessionId !== target.sessionId || session.project?.id !== target.projectId
    || session.project?.available === false) return null;
  // The computer released the writer. Only the original, still accessible
  // native conversation may show its separate text-only draft.
  if (operation === 'draft') return adapter.capabilities.chat && session.canContinue === true ? adapter : null;
  // The same adapter may still read its receipt after the desktop releases the writer.
  if (operation === 'receipt') return adapter.getQueueReceipt ? adapter : null;
  return adapter.queuePrompt && session.canContinue === false && session.continuationBlockedReason === 'in_use'
    && session.canQueue === true ? adapter : null;
}

// Keep the submitted text, its key and any newer draft together under the
// original adapter. Never persist them or project them into a new connection.
type QueueInput = Readonly<{
  draft: string;
  pending?: Readonly<{ id: string; text: string }>;
  receipt?: QueueReceipt;
  rejectedText?: string;
  saving?: boolean;
}>;

let serial = 0;
class QueueEntry {
  readonly key = ++serial;
  private value: QueueInput = { draft: '' };
  private listeners = new Set<() => void>();
  constructor(private readonly onClose: (entry: QueueEntry) => void) {}
  read = () => this.value;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
      if (this.inactive) this.onClose(this);
    };
  };
  // A delayed tap, write or check owns only the snapshot that started it.
  replace(before: QueueInput, next: QueueInput) {
    if (before !== this.value) return false;
    this.value = next;
    for (const notify of this.listeners) notify();
    // The original screen may have closed during the write.
    if (this.inactive) this.onClose(this);
    return true;
  }
  get inactive() {
    return !this.listeners.size && !this.value.saving;
  }
  get empty() {
    return !this.value.draft && !this.value.pending && !this.value.rejectedText;
  }
}

const entries = new WeakMap<AgentAdapter, Map<string, QueueEntry>>();
const CLOSED_QUEUE_LIMIT = 16;
export const nativeQueueScope = (target: QueueTarget) =>
  JSON.stringify([target.connectionId, target.agentId, target.sessionKey, target.sessionId, target.projectId]);

export function unconfirmedQueue(adapter: AgentAdapter | null, target: QueueTarget) {
  return adapter ? entries.get(adapter)?.get(nativeQueueScope(target))?.read().pending : undefined;
}

export function hasQueueDraft(adapter: AgentAdapter | null, target: QueueTarget) {
  return Boolean(adapter && entries.get(adapter)?.get(nativeQueueScope(target))?.read().draft);
}

export function queueEntry(adapter: AgentAdapter, target: QueueTarget) {
  const source = nativeQueueScope(target);
  const owned = entries.get(adapter) ?? new Map<string, QueueEntry>();
  let entry = owned.get(source);
  if (!entry) {
    // Opening an empty form must not displace a receipt.
    if (owned.size >= CLOSED_QUEUE_LIMIT) {
      for (const [key, value] of owned) if (value.inactive && value.empty) owned.delete(key);
    }
    entry = new QueueEntry(closed => {
      if (owned.get(source) !== closed || closed.empty) return;
      // The limit applies when a draft or request goes idle, not when a
      // different conversation opens. Keep live forms and in-flight writes.
      owned.delete(source);
      owned.set(source, closed);
      if (owned.size <= CLOSED_QUEUE_LIMIT) return;
      const retained = [...owned].filter(([, value]) => value.inactive && !value.empty);
      for (const [key] of retained.slice(0, -CLOSED_QUEUE_LIMIT)) owned.delete(key);
    });
    owned.set(source, entry);
    entries.set(adapter, owned);
  } else if (entry.inactive) {
    // Revisiting a recent chat renews its place in the bounded working set.
    owned.delete(source);
    owned.set(source, entry);
  }
  return { epoch: adapter, source, entry };
}

export function ownsQueueEntry(
  owner: ReturnType<typeof queueEntry>, live: AgentAdapter | null, target: QueueTarget,
) {
  return live !== null && sameQueueOwner(owner, { epoch: live, source: nativeQueueScope(target) })
    && entries.get(live)?.get(owner.source) === owner.entry;
}
