import type { Say } from '@clawket/inbox';
import type { PendingImage, UiMessage } from '../types/chat';
import type { ConversationClaim } from './conversation-owner';
import { getSendFiles, resetSendFiles, SendFiles } from './send-files';

/**
 * Per-session outbox for immediate local acceptance and messages composed while
 * the Agent is still working. Network preflight never blocks local feedback.
 *
 * Queued messages never leave the device until the session is idle again, so
 * the same model serves every backend without asking any
 * backend to accept a second prompt mid-run. The queue is held (paused) after a
 * stop, a reply failure, a failed delivery or a restart so nothing fires on its
 * own while the user is deciding what to do next. A message whose dispatch has
 * begun is no longer the queue's: `send-ledger.ts` says what became of it.
 */

export const MESSAGE_QUEUE_LIMIT = 10;

export type QueuedMessage = Readonly<{
  id: string;
  /** Its identity on the wire, the same however often it is held and released. */
  nonce?: string;
  text: string;
  images: ReadonlyArray<PendingImage>;
  createdAt: number;
  skill?: string;
  /**
   * Held by itself, and why, whatever `MessageQueueState.held` says. Only a 4.0
   * source does this; the Thread pauses and resumes its whole queue.
   */
  held?: Say | true;
  /** Nonces of the guidance the Agent gave back unread as this text. */
  replaces?: ReadonlyArray<string>;
}>;

export type MessageQueueState = Readonly<{
  items: ReadonlyArray<QueuedMessage>;
  /** Auto-delivery is paused until the user sends, promotes or removes items. */
  held: boolean;
  /** The item whose delivery preflight is in flight; it stays visible until history adopts it. */
  sendingId: string | null;
}>;

export const EMPTY_MESSAGE_QUEUE: MessageQueueState = Object.freeze({
  items: Object.freeze([]) as ReadonlyArray<QueuedMessage>,
  held: false,
  sendingId: null,
});

export function messageQueueScopeKey(connectionId: string, sessionKey: string): string {
  return `${connectionId}\u0000${sessionKey}`;
}

export function splitMessageQueueScopeKey(scopeKey: string | null): { connectionId: string; sessionKey: string } | null {
  const at = scopeKey?.indexOf('\u0000') ?? -1;
  return scopeKey && at > 0 ? { connectionId: scopeKey.slice(0, at), sessionKey: scopeKey.slice(at + 1) } : null;
}

/** OpenClaw recognizes the echo of a phone's message by this shape: see `gateway-history.ts`. */
export function createSendNonce(at: number, random: () => number = Math.random): string {
  return `${at}_${random().toString(36).slice(2, 10)}`;
}

/** Keeps the optimistic `usr_` prefix so history merge treats a delivered item like any local send. */
export function createQueuedMessageId(createdAt: number, random: () => number = Math.random): string {
  return `usr_${createdAt}_q${random().toString(36).slice(2, 8)}`;
}

export function canEnqueueMessage(state: MessageQueueState): boolean {
  return state.items.length < MESSAGE_QUEUE_LIMIT;
}

export function enqueueMessage(state: MessageQueueState, item: QueuedMessage): MessageQueueState {
  if (!canEnqueueMessage(state) || state.items.some((existing) => existing.id === item.id)) {
    return state;
  }
  // Composing again is the user's answer to a paused queue: resume delivery.
  return { items: [...state.items.map(freed), item], held: false, sendingId: state.sendingId };
}

export function removeQueuedMessage(state: MessageQueueState, id: string): MessageQueueState {
  if (!state.items.some((item) => item.id === id)) return state;
  const items = state.items.filter((item) => item.id !== id);
  return {
    items,
    held: items.length === 0 ? false : state.held,
    sendingId: state.sendingId === id ? null : state.sendingId,
  };
}

/**
 * Puts back a message that provably never left, first in line and held. It was
 * accepted before, so the limit for new messages cannot turn it away.
 */
export function returnQueuedMessage(state: MessageQueueState, item: QueuedMessage): MessageQueueState {
  return holdMessageQueue(state.items.some((existing) => existing.id === item.id)
    ? state : { ...state, items: [item, ...state.items] });
}

/** Moves one item to the head and resumes delivery ("Send now"). */
export function promoteQueuedMessage(state: MessageQueueState, id: string): MessageQueueState {
  const target = state.items.find((item) => item.id === id);
  if (!target) return state;
  const rest = state.items.filter((item) => item.id !== id);
  return { items: [target, ...rest].map(freed), held: false, sendingId: state.sendingId };
}

function freed(item: QueuedMessage): QueuedMessage {
  if (!item.held) return item;
  const { held: _, ...free } = item;
  return free;
}

export function holdMessageQueue(state: MessageQueueState): MessageQueueState {
  if (state.items.length === 0 || (state.held && state.sendingId === null)) return state;
  return { items: state.items, held: true, sendingId: null };
}

export function markQueuedMessageSending(
  state: MessageQueueState,
  id: string | null,
): MessageQueueState {
  if (state.sendingId === id) return state;
  if (id !== null && !state.items.some((item) => item.id === id)) return state;
  return { items: state.items, held: state.held, sendingId: id };
}

export function nextDeliverableMessage(state: MessageQueueState): QueuedMessage | null {
  if (state.held || state.sendingId !== null) return null;
  return state.items.find((item) => !item.held) ?? null;
}

export type QueuedDelivery = NonNullable<UiMessage['delivery']>;

export function queuedMessageDelivery(state: MessageQueueState, id: string): QueuedDelivery {
  if (state.sendingId === id) return 'sending';
  return state.held || state.items.some((item) => item.id === id && item.held) ? 'held' : 'queued';
}

type Listener = () => void;

/**
 * Module-level store so a queue survives leaving and re-entering a Thread and,
 * where `SendFiles` has a disk, the end of the process: then it comes back held.
 * Only the owner of a conversation takes messages out of it for delivery.
 */
export class MessageQueueStore {
  private readonly queues = new Map<string, MessageQueueState>();
  private readonly restored = new Set<string>();
  private readonly listeners = new Set<Listener>();

  constructor(private readonly files: SendFiles = new SendFiles()) {}

  read(scopeKey: string | null): MessageQueueState {
    if (!scopeKey) return EMPTY_MESSAGE_QUEUE;
    this.restore(scopeKey);
    return this.queues.get(scopeKey) ?? EMPTY_MESSAGE_QUEUE;
  }

  update(
    scopeKey: string | null,
    reducer: (state: MessageQueueState) => MessageQueueState,
  ): MessageQueueState {
    if (!scopeKey) return EMPTY_MESSAGE_QUEUE;
    const previous = this.read(scopeKey);
    const next = reducer(previous);
    if (next === previous) return previous;
    if (next.items.length === 0) this.queues.delete(scopeKey);
    else this.queues.set(scopeKey, next);
    if (next.items !== previous.items) this.keep(scopeKey, next.items);
    for (const listener of this.listeners) listener();
    return next;
  }

  /** The next message to deliver, marked as being sent. Nothing for anyone but the owner of the conversation. */
  take(claim: ConversationClaim): QueuedMessage | null {
    const next = claim.owns() ? nextDeliverableMessage(this.read(claim.scopeKey)) : null;
    if (next) this.update(claim.scopeKey, (state) => markQueuedMessageSending(state, next.id));
    return next;
  }

  /** Nothing goes out by itself because the app was started again. */
  private restore(scopeKey: string): void {
    const connectionId = splitMessageQueueScopeKey(scopeKey)?.connectionId;
    if (!connectionId || this.restored.has(connectionId)) return;
    this.restored.add(connectionId);
    for (const [sessionKey, items] of this.files.of(connectionId).queues) {
      this.queues.set(messageQueueScopeKey(connectionId, sessionKey), { items, held: true, sendingId: null });
    }
  }

  private keep(scopeKey: string, items: ReadonlyArray<QueuedMessage>): void {
    const scope = splitMessageQueueScopeKey(scopeKey);
    if (!scope) return;
    const { queues } = this.files.of(scope.connectionId);
    if (items.length === 0) queues.delete(scope.sessionKey);
    else queues.set(scope.sessionKey, items);
    this.files.save(scope.connectionId);
  }

  clearConnection(connectionId: string): void {
    const prefix = messageQueueScopeKey(connectionId, '');
    let changed = false;
    this.files.clear(connectionId);
    for (const key of [...this.queues.keys()]) {
      if (key.startsWith(prefix)) {
        this.queues.delete(key);
        changed = true;
      }
    }
    if (changed) for (const listener of this.listeners) listener();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

let defaultStore: MessageQueueStore | null = null;

export function getMessageQueueStore(): MessageQueueStore {
  if (!defaultStore) defaultStore = new MessageQueueStore(getSendFiles());
  return defaultStore;
}

/** Test seam so suites never share queued messages. */
export function resetMessageQueueStore(): void {
  defaultStore = null;
  resetSendFiles();
}
