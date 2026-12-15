import type { SessionDescriptor } from '@clawket/agent-protocol';
import type { Translate } from './turn-model';

type Attention = SessionDescriptor['attention'];

// Neither a send receipt nor a failed step is a question for the user.
export function requestKind(value: Attention) {
  return value === 'input' || value === 'approval' ? value : undefined;
}

export function needsReview(value: Attention) {
  return value === 'error' || value === 'cron_failed';
}

export function waitingLabels(t: Translate) {
  return {
    input: t('Waiting for your answer', { ns: 'common' }),
    approval: t('Waiting for your approval', { ns: 'chat' }),
  };
}
