import type { analyticsEvents } from '../services/analytics/events';

/** The events the native Thread reports as well. None of them carries text of a message. */
export type SendReport = Pick<typeof analyticsEvents,
  | 'approvalResolved'
  | 'chatAbortTapped'
  | 'chatMessageQueued'
  | 'chatModelSelected'
  | 'chatQueueHeld'
  | 'chatQueuedMessageDelivered'
  | 'chatQueuedMessageEdited'
  | 'chatSendTapped'
  | 'nativeHolderRelease'>;
