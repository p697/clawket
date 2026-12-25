import type { Translate } from '@clawket/inbox';

/** Shared labels distinguish writing a draft from submitting it. */
export function draftCopy(t: Translate) {
  return {
    label: t('Draft', { ns: 'chat' }),
    filter: t('Drafts', { ns: 'chat' }),
    resume: t('Continue writing', { ns: 'chat' }),
    composeOriginal: t('Write a message…', { ns: 'chat' }),
  };
}
