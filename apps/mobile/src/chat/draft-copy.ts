import type { Translate } from './turn-model';

/** The same name identifies a draft in a conversation, filter and search. */
export function draftCopy(t: Translate) {
  return {
    label: t('Draft', { ns: 'chat' }),
    filter: t('Drafts', { ns: 'chat' }),
    resume: t('Continue writing', { ns: 'chat' }),
  };
}
