import type { Queued, Turn, Unsure } from '@clawket/inbox';

import { getMessageQueueStore, messageQueueScopeKey } from '../chat/messageQueue';
import { unsureSends } from '../chat/send-ledger';

const MOST_UNSURE = 20;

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

/** What the user sent that is not in the history: the native Thread keeps both lists, and they are the same here. */
export function waitingIn(connectionId: string, session: string): { queued: Queued[]; unsure: Unsure[] } {
  const scope = messageQueueScopeKey(connectionId, session);
  const { held, items, sendingId } = getMessageQueueStore().read(scope);
  return {
    queued: items.map(({ createdAt, id, nonce, text }) => (
      { nonce: nonce ?? id, text, at: createdAt, state: id === sendingId ? 'sending' : held ? 'held' : 'waiting' })),
    unsure: unsureSends(scope).slice(-MOST_UNSURE).map(({ createdAt, id, nonce, text }) => ({ nonce: nonce ?? id, text, at: createdAt })),
  };
}
