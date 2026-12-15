import type { Translate } from '../../chat/turn-model';

/** The welcome demo uses only these sample messages, never a live conversation. */
export function sampleTask(t: Translate) {
  return {
    title: t('Demo · No file access', { ns: 'config' }),
    hint: t('Try sending this sample task. No agent will start.', { ns: 'config' }),
    task: t('Organize these sample screenshots.', { ns: 'config' }),
    send: t('Send sample task', { ns: 'config' }),
    question: t('Move the 12 sample screenshots into a new folder?', { ns: 'config' }),
    result: t('Done. All 12 sample screenshots are in one folder.', { ns: 'config' }),
  };
}
