/*
 * What Clawket's own sources write into a history as `system` rows. The sentence is the wire format:
 * released bridges and the phone's gateway mapping send it, and every client recognizes it by its text.
 */

import type { Say, Text } from './say';

/** OpenClaw transcript boundaries, normalized by the phone's `mapGatewayHistoryMessage`. */
const TRANSCRIPT_BOUNDARIES: ReadonlySet<string> = new Set(['Session reset', 'Context compacted']);

/**
 * A transcript boundary is part of the conversation: unlike other system
 * notices it is cached with the messages, so it paints with them on entry.
 */
export function isTranscriptBoundaryNotice(message: Readonly<{ role: string; text: string }>): boolean {
  return message.role === 'system' && TRANSCRIPT_BOUNDARIES.has(message.text);
}

/** The reply that ended badly, one sentence for each reason. The 3.x clients translate the same sentences. */
const FAILURES: ReadonlyMap<string, string> = new Map([
  ['Sign in to DeepSeek Harness or configure its API key on your computer, then resend this message.', 'stop.signIn'],
  ['Claude Code on your computer needs to sign in. Run claude auth login in a terminal there; Claude Desktop’s sign-in isn’t shared with other apps.', 'stop.signIn'],
  ['Model authentication failed. Sign in again on your computer.', 'stop.modelSignIn'],
  ['The model account has insufficient credits or quota.', 'stop.usage'],
  ['The model is rate limited. Try again shortly.', 'stop.modelBusy'],
  ['This model is unavailable in the current Codex runtime. Choose another model or update Codex on your computer.', 'error.modelGone'],
  ["The agent couldn't complete this reply. Please try again.", 'stop.error'],
]);

/** Why the reply before this row ended, when the row is one of the sentences above. `agent` is what the Agent is called. */
export function failureOf(row: Readonly<{ role: string; text: string }>, agent: Text): Say | undefined {
  const say = row.role === 'system' ? FAILURES.get(row.text) : undefined;
  return say ? { say, ...(say === 'stop.signIn' ? { with: { agent } } : {}) } : undefined;
}
