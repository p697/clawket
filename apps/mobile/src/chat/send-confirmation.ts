import type { Translate } from '@clawket/inbox';

/** A computer can record the request without confirming that the Agent ran it. */
export function unconfirmedSendCopy(t: Translate, recorded = false) {
  return recorded ? {
    label: t('Computer received it · Progress unknown', { ns: 'chat' }),
    detail: t('Your computer received this message. It’s unclear whether the Agent started working on it. Check progress before sending again.', { ns: 'chat' }),
  } : {
    label: t('Send unconfirmed', { ns: 'chat' }),
    detail: t('This message may have arrived. Check the chat before sending it again.', { ns: 'chat' }),
  };
}
