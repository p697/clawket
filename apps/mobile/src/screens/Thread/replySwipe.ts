import type { UserMessageStatus } from '../../chat/messageDelivery';
import type { UiMessage } from '../../types/chat';

// Deliberately directional. Keep the leading-edge system gesture, vertical
// timeline drags, pinch, tables and code scrolling independent of quoting.
export const REPLY_SWIPE = {
  edge: 24, activate: 15, drift: 10, distance: 56, maximum: 76, cancelY: 32,
} as const;

export function canSwipeToReply(message: UiMessage, status: UserMessageStatus | null): boolean {
  if ((message.role !== 'assistant' && message.role !== 'user') || message.approval || message.toolName
    || message.streaming || message.delivery || message.sendUncertain || !message.text.trim()) return false;
  if (status && status !== 'sent' && status !== 'delivered') return false;
  if (message.imageUris?.length || message.fileAttachments?.length || message.artifactAttachments?.length) return false;
  // Rich blocks may own a horizontal scroll view. Leave their entire row
  // to the reader and keep Quote available through the long-press menu.
  return message.role !== 'assistant'
    || !/```|~~~|^(?: {4}|\t)\S|^ {0,3}(?:\|[ \t]*)?:?-+:?[ \t]*\|/m.test(message.text);
}

export function replyDrag(x: number, rtl: boolean): number {
  'worklet';
  const distance = Math.max(0, rtl ? x : -x);
  if (distance <= REPLY_SWIPE.distance) return distance;
  return Math.min(REPLY_SWIPE.maximum, REPLY_SWIPE.distance + (distance - REPLY_SWIPE.distance) / 5);
}

export function replyReady(distance: number, y: number, pointers: number) {
  'worklet';
  return distance >= REPLY_SWIPE.distance && Math.abs(y) <= REPLY_SWIPE.cancelY && pointers <= 1;
}
