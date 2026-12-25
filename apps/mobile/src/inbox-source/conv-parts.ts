import type { ChatMessage } from '@clawket/agent-protocol';
import type { Queued, Turn, Unsure } from '@clawket/inbox';

import { getMessageQueueStore, messageQueueScopeKey } from '../chat/messageQueue';
import { knowsSend, unsureSends } from '../chat/send-ledger';
import type { UiMessage } from '../types/chat';

const MOST_UNSURE = 20;
/** How far this phone's clock may be ahead of the computer's. */
const CLOCK_SLACK_MS = 15_000;

/** What an account without Pro may read: the last two messages, and nothing of the work. */
export function lastTwo(turns: readonly Turn[]): Turn[] {
  const shown: Turn[] = [];
  let left = 2;
  for (const { id, me, reply } of [...turns].reverse()) {
    if (!left) break;
    const said = reply.slice(-left);
    left -= said.length;
    const asked = left ? me : undefined;
    if (asked) left -= 1;
    if (said.length || asked) shown.unshift({ id, reply: said, ...(asked ? { me: asked } : {}) });
  }
  return shown;
}

/**
 * When a run began, by the clock of the history. This phone notes the start by its own, and what the run wrote
 * must not look older than the run. So a prompt from just before it is the one it answers.
 */
export function startIn(messages: readonly ChatMessage[], startedAt: number): number {
  const asked = messages.findLast(({ role }) => role === 'user')?.timestampMs ?? 0;
  return asked < startedAt && startedAt - asked <= CLOCK_SLACK_MS ? asked : startedAt;
}

/**
 * What the user sent that is not in the history: the native Thread keeps both lists, and they are the same here.
 * `saved`: what may never have arrived as the saved copy has it. The ledger knows better, but not of old sends.
 */
export function waitingIn(connectionId: string, session: string, saved: readonly UiMessage[]): { queued: Queued[]; unsure: Unsure[] } {
  const scope = messageQueueScopeKey(connectionId, session);
  const { held, items, sendingId } = getMessageQueueStore().read(scope);
  const old = saved
    .map(({ id, idempotencyKey, text, timestampMs }): Unsure => ({ nonce: idempotencyKey ?? id, text, at: timestampMs ?? 0 }))
    .filter(({ nonce }) => !knowsSend(scope, nonce) && !items.some((item) => item.nonce === nonce));
  const known = unsureSends(scope).map(({ createdAt, id, nonce, text }): Unsure => ({ nonce: nonce ?? id, text, at: createdAt }));
  return {
    queued: items.map(({ createdAt, id, nonce, text }) => (
      { nonce: nonce ?? id, text, at: createdAt, state: id === sendingId ? 'sending' : held ? 'held' : 'waiting' })),
    unsure: [...old, ...known].sort((a, b) => a.at - b.at).slice(-MOST_UNSURE),
  };
}
