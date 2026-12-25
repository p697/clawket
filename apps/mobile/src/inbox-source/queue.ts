import type { Say } from '@clawket/inbox';

import type { MessageQueueState, QueuedMessage } from '../chat/messageQueue';

/** A message with the name it keeps, in the queue, in the ledger and on the wire. */
export type Letter = QueuedMessage & { nonce: string };

/*
 * The Thread pauses and resumes its whole queue. The contract has every message wait or be held for itself. Both
 * work on one queue: these steps say of each message what `held` said of all, and leave the rest to it.
 */

function apart(state: MessageQueueState): MessageQueueState {
  if (!state.held) return state;
  return { ...state, held: false, items: state.items.map((item) => (item.held || item.id === state.sendingId ? item : { ...item, held: true })) };
}

export const isWaiting = (state: MessageQueueState, item: QueuedMessage): boolean =>
  !state.held && !item.held && item.id !== state.sendingId;

/** At the end, and nothing else is released by it. */
export function addWaiting(state: MessageQueueState, item: QueuedMessage): MessageQueueState {
  const now = apart(state);
  return { ...now, items: [...now.items, item] };
}

/** What waits now waits for the user. One on its way goes on, and one held before keeps its reason. */
export function holdWaiting(state: MessageQueueState, why?: Say): MessageQueueState {
  if (!state.items.some((item) => isWaiting(state, item))) return state;
  return { ...state, items: state.items.map((item) => (isWaiting(state, item) ? { ...item, held: why ?? true } : item)) };
}

/** It provably never reached the Agent. In its place, or first when it was not in the queue. */
export function putBack(state: MessageQueueState, item: QueuedMessage, why: Say): MessageQueueState {
  const now = apart(state);
  const held = { ...item, held: why };
  const isThere = now.items.some(({ id }) => id === item.id);
  return {
    ...now,
    items: isThere ? now.items.map((other) => (other.id === item.id ? held : other)) : [held, ...now.items],
    sendingId: now.sendingId === item.id ? null : now.sendingId,
  };
}

/** It goes out now, under the name it has on the wire. The same state when it may not. */
export function markSending(state: MessageQueueState, letter: Letter): MessageQueueState {
  const item = state.items.find(({ id }) => id === letter.id);
  if (!item || state.sendingId !== null || !isWaiting(state, item)) return state;
  return { ...state, items: state.items.map((other) => (other === item ? letter : other)), sendingId: letter.id };
}

/** Before the others that wait. They and what is held stay as they are. */
export function releaseOne(state: MessageQueueState, id: string): MessageQueueState {
  const now = apart(state);
  const target = now.items.find((item) => item.id === id);
  if (!target) return now;
  const { held: _, ...free } = target;
  const rest = now.items.filter((item) => item.id !== id);
  const first = rest.findIndex((item) => isWaiting(now, item));
  const at = first < 0 ? rest.length : first;
  return { ...now, items: [...rest.slice(0, at), free, ...rest.slice(at)] };
}

/** For a Thread that takes over: it resumes all or nothing, so one held message holds them all. */
export const pauseAll = (state: MessageQueueState): MessageQueueState =>
  (!state.held && state.items.some(({ held }) => held) ? { ...state, held: true } : state);
