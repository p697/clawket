import type { TFunction } from 'i18next';
import { formatThreadTimestamp } from '@clawket/inbox';
import type { ConnectionOutage } from './reachability';

type Copy = Readonly<{
  /** One word or two for a header or a row. */
  status: string;
  /** The same, with the time that makes it useful. */
  line: string;
  /** What the line adds to the status, for a place that already shows the status. */
  detail?: string;
  /** What to do, one step per line, in the order to try them. */
  steps: ReadonlyArray<string>;
}>;

/** The one wording of a lost connection, for every screen that states it. */
export function outageCopy(t: TFunction, outage: ConnectionOutage, { product, locale, now }: Readonly<{
  /** The assistant's product name, such as OpenClaw. */
  product: string;
  locale?: string;
  now?: number;
}>): Copy {
  switch (outage.kind) {
    case 'no-network': {
      const status = t('Phone is offline', { ns: 'common' });
      return { status, line: status, steps: [t('Turn on Wi-Fi or cellular data. Clawket continues by itself.', { ns: 'common' })] };
    }
    case 'computer-offline': {
      const status = t('Computer is offline', { ns: 'common' });
      const detail = outage.lastSeenAt === null ? undefined : t('Last seen {{time}}', { ns: 'common',
        time: formatThreadTimestamp(outage.lastSeenAt, locale, now, t('Yesterday', { ns: 'common', lng: locale })) });
      return {
        status,
        line: detail ? `${status} · ${detail}` : status,
        detail,
        steps: [
          t('Wake the computer and check that it is on the internet.', { ns: 'common' }),
          t('If it is awake, restart Clawket on it. If that does not help, pair again.', { ns: 'common' }),
          t('To stay reachable, stop it from going to sleep on its own.', { ns: 'common' }),
        ],
      };
    }
    case 'agent-stopped': {
      const status = t('{{product}} is not running', { ns: 'common', product });
      const line = t('The computer is on, but {{product}} is not running', { ns: 'common', product });
      return {
        status,
        line,
        detail: line,
        steps: [t('Open {{product}} on the computer. This page connects by itself.', { ns: 'common', product })],
      };
    }
    case 'connecting': {
      const status = t('Connecting', { ns: 'common' });
      return { status, line: status, steps: [] };
    }
    case 'unreachable': {
      const status = t('Could not reach the computer', { ns: 'common' });
      return {
        status,
        line: status,
        steps: [
          t('The computer may be off, asleep or without internet. Wake it and check.', { ns: 'common' }),
          t('If it is awake, restart Clawket on it. If that does not help, pair again.', { ns: 'common' }),
        ],
      };
    }
  }
}
