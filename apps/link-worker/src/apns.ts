import type { Env } from './env';
import { signJwt } from './jwt';
import type { Notice } from './notice';
import { originOf, type NewGrant, type Verdict } from './provider';

type ForApple = Extract<Notice, { platform: 'ios' }>;

const MINUTE = 60_000;
const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' } as const;
/** What the phone shows when it cannot open `c`: a phrase of `packages/inbox`, which the app carries in its languages. */
const FALLBACK = 'notify.other';

type ApnsHost = keyof typeof HOSTS;

const signerOf = (env: Env, host: ApnsHost): { key?: string; id?: string } =>
  host === 'sandbox' ? { key: env.APNS_SANDBOX_KEY, id: env.APNS_SANDBOX_KEY_ID } : { key: env.APNS_KEY, id: env.APNS_KEY_ID };

/** Whether this relay can notify an iPhone whose app belongs to this host. */
export function hasApns(env: Env, host: ApnsHost): boolean {
  const { id, key } = signerOf(env, host);
  return Boolean(key && id && env.APNS_TEAM && env.APNS_TOPIC);
}

/** Apple takes a token for an hour, and minds a new one more often than every 20 minutes. */
export async function apnsGrant(env: Env, host: ApnsHost): Promise<NewGrant> {
  const { id, key = '' } = signerOf(env, host);
  const claims = { iss: env.APNS_TEAM, iat: Math.floor(Date.now() / 1000) };
  const token = await signJwt('ES256', { kid: id }, claims, key);
  return token ? { token, ms: 40 * MINUTE, firmMs: 20 * MINUTE } : { why: 'denied' };
}

export function apnsRequest(env: Env, notice: ForApple, grant: string, local: boolean): [url: string, init: RequestInit] {
  const { token, kid, c, badge, sound, loud, thread, same, keep, tidy } = notice;
  const count = badge === undefined ? {} : { badge };
  const aps = tidy
    ? { ...count, 'content-available': 1 }
    : {
        alert: { 'loc-key': FALLBACK }, 'mutable-content': 1, ...count, ...(sound ? { sound: 'default' } : {}),
        'interruption-level': loud ? 'active' : 'passive', 'thread-id': thread,
      };
  return [`${originOf(HOSTS[notice.env], env.APNS_HOST, local)}/3/device/${token}`, {
    body: JSON.stringify({ aps, kid, c }),
    headers: {
      authorization: `bearer ${grant}`,
      'apns-topic': env.APNS_TOPIC ?? '',
      // Apple may drop one whose type does not fit. A badge is something to see.
      'apns-push-type': tidy && badge === undefined ? 'background' : 'alert',
      'apns-priority': loud && !tidy ? '10' : '5',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + keep),
      'apns-collapse-id': same,
    },
  }];
}

export function apnsVerdict(status: number, { reason }: Record<string, unknown>): Verdict {
  if (status === 200) return 'sent';
  if (status === 410 || reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic') return 'gone';
  return status === 401 || status === 403 ? 'denied' : 'refused';
}
