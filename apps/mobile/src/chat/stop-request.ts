import type { Translate } from '@clawket/inbox';

/** One live conversation and run. Reconnection and a new run each get a fresh owner. */
export type StopRequest = Readonly<{ owner: object; pending: boolean }>;

/** A successful stop request can still leave the Agent working. */
export function stopNotice(request: StopRequest | undefined, owner: object | undefined, t: Translate) {
  if (!request || request.owner !== owner) return undefined;
  const label = request.pending
    ? t('Requesting stop…', { ns: 'chat' })
    : t('Stop requested', { ns: 'chat' });
  return {
    pending: request.pending,
    label,
    action: request.pending ? label : t('Request stop again', { ns: 'chat' }),
  };
}
