import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { AppState, Keyboard } from 'react-native';
import type { PendingImage } from '../types/chat';
import { canEnqueueMessage, promoteQueuedMessage, type QueuedMessage } from './messageQueue';
import type { ChatMessageQueue } from './useChatMessageQueue';

type Draft = Pick<QueuedMessage, 'text' | 'images'>;
type Trigger = { draft: Draft } | { id: string };
export type QueueReview = Readonly<{
  rows: readonly (Draft & { paused: boolean })[];
  cancel(): void;
  confirm(): void;
}>;
type Request = QueueReview & { valid(): boolean; expire(): void };
type Context = {
  owner: object;
  queue: ChatMessageQueue;
  sending: boolean;
  run: RefObject<string | null>;
  input: string;
  revision: RefObject<number>;
  images: readonly PendingImage[];
  ready: () => boolean;
};

/** Inspect an existing local queue without releasing it. A new idle send goes
 * first. A busy conversation appends. Send now promotes the selected item. */
export function useQueueReview(context: Context) {
  const live = useRef(context);
  live.current = context;
  const current = useRef<Request | null>(null);
  const [expired, setExpired] = useState<object | null>(null);
  const [request, setRequest] = useState<Request | null>(null);
  useLayoutEffect(() => () => { current.current = null; }, []);
  useLayoutEffect(() => {
    if (request && !request.valid()) request.expire();
  });
  useLayoutEffect(() => {
    if (!request) return;
    const listener = AppState.addEventListener('change', state => {
      if (state !== 'active') request.expire();
    });
    return () => listener.remove();
  }, [request]);

  const reviewBeforeResume = useCallback((trigger: Trigger, accept: () => void) => {
    if (current.current) return true;
    const initial = live.current;
    setExpired(null);
    const queue = initial.queue.readCurrent();
    if (!queue.held || !queue.items.length || ('id' in trigger && queue.items.length === 1)) return false;
    if ('draft' in trigger && !canEnqueueMessage(queue)) return true;
    if (!initial.ready()) { setExpired(initial.owner); return true; }
    const ready = 'id' in trigger ? promoteQueuedMessage(queue, trigger.id).items : queue.items;
    const rows = ready.map(({ text, images }) => ({ text, images, paused: true }));
    if ('draft' in trigger) {
      const addition = { ...trigger.draft, paused: false };
      if (initial.sending) rows.push(addition);
      else rows.unshift(addition);
    }
    const revision = initial.revision.current;
    const run = initial.run.current;
    const valid = () => {
      const now = live.current;
      return AppState.currentState !== 'background' && AppState.currentState !== 'inactive'
        && initial.owner === now.owner && initial.sending === now.sending && run === now.run.current
        && queue === now.queue.readCurrent() && revision === now.revision.current && initial.images === now.images
        && (!('draft' in trigger) || trigger.draft.text === now.input.trim())
        && initial.ready() && now.ready();
    };
    const cancel = () => {
      if (current.current !== ticket) return;
      current.current = null;
      setRequest(null);
    };
    const ticket: Request = {
      rows, valid, cancel,
      expire() {
        if (current.current !== ticket) return;
        cancel();
        if (live.current.owner === initial.owner) setExpired(initial.owner);
      },
      confirm() {
        if (current.current !== ticket) return;
        if (!valid()) return ticket.expire();
        cancel();
        accept();
      },
    };
    current.current = ticket;
    setRequest(ticket);
    Keyboard.dismiss();
    return true;
  }, []);

  return {
    queueReview: request?.valid() ? request : null,
    reviewExpired: expired === context.owner,
    dismissReviewNotice: () => setExpired(null),
    reviewBeforeResume,
  };
}
