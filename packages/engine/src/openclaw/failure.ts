import { describeReplyFailure, failureOf, type Say } from '@clawket/inbox';

/** One of our own sentences for the error of a model or its provider, whose words may name an account. */
export const sentenceFor = (error: unknown): string => describeReplyFailure(typeof error === 'string' ? error : '').summaryKey;

export const whyFailed = (error: unknown): Say =>
  failureOf({ role: 'system', text: sentenceFor(error) }, 'OpenClaw') ?? { say: 'stop.error' };
