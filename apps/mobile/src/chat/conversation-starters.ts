import type { Translate } from '@clawket/inbox';

/** Invite the first message only when this conversation takes it directly. */
export function emptyConversationNotice(t: Translate, canWrite: boolean, queueOnly: boolean): string | null {
  return canWrite && !queueOnly ? null : t('No messages yet', { ns: 'chat' });
}

/** A suggestion is input for the existing composer, never a send action. */
export function conversationStarters(t: Translate) {
  return {
    hint: t('Pick a suggestion to edit before sending.', { ns: 'chat' }),
    messages: [
      t('What can you help me with?', { ns: 'chat' }),
      t('Help me make a plan', { ns: 'chat' }),
    ],
  };
}

/** Each client checks the conversation's live write access. Even whitespace
 * belongs to the person typing, and an outstanding delivery owns its draft. */
export function canFillStarter(draft: {
  text: string;
  hasAttachments: boolean;
  pendingDelivery: boolean;
}): boolean {
  return !draft.text && !draft.hasAttachments && !draft.pendingDelivery;
}
