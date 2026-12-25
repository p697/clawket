import type { Env } from './env';
import { signJwt } from './jwt';
import type { Notice } from './notice';
import { ask, isBusy, originOf, type NewGrant, type Verdict } from './provider';
import { readObject } from './text';

type ForGoogle = Extract<Notice, { platform: 'android' }>;

const MINUTE = 60_000;
const OAUTH = 'https://oauth2.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

interface Account {
  project: string;
  email: string;
  key: string;
}

/** The Firebase project this relay may send for, or nothing when it has none. */
export function accountOf(env: Env): Account | undefined {
  const { project_id: project, client_email: email, private_key: key } = readObject(env.FCM_SERVICE_ACCOUNT ?? '') ?? {};
  if (typeof project !== 'string' || typeof email !== 'string' || typeof key !== 'string') return undefined;
  return project && email && key ? { project, email, key } : undefined;
}

/** Google gives access for an hour in exchange for a signed statement of who asks. */
export async function fcmGrant(env: Env, local: boolean): Promise<NewGrant> {
  const account = accountOf(env);
  if (!account) return { why: 'denied' };
  const iat = Math.floor(Date.now() / 1000);
  const claims = { iss: account.email, scope: SCOPE, aud: `${OAUTH}/token`, iat, exp: iat + 3600 };
  const assertion = await signJwt('RS256', {}, claims, account.key);
  if (!assertion) return { why: 'denied' };
  const { status, body, after } = await ask(`${originOf(OAUTH, env.OAUTH_HOST, local)}/token`, {
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const { access_token: token, expires_in: seconds } = body;
  if (status === 200 && typeof token === 'string' && typeof seconds === 'number') {
    return { token, ms: seconds * 1000 - 5 * MINUTE, firmMs: MINUTE };
  }
  return { why: status === 200 || isBusy(status) ? 'retry' : 'denied', ...(after === undefined ? {} : { after }) };
}

/**
 * Data only. Android itself would draw anything else, and it cannot open `c`. Google keeps no more
 * than four collapse keys for a phone that is off, so `same` goes to the app and not into one.
 */
export function fcmRequest(env: Env, notice: ForGoogle, grant: string, local: boolean): [url: string, init: RequestInit] {
  const { token, kid, c, badge, sound, loud, thread, same, keep, tidy } = notice;
  const flags = Object.fromEntries(Object.entries({ sound, loud, tidy }).filter(([, on]) => on).map(([name]) => [name, '1']));
  const data = { kid, c, thread, same, ...(badge === undefined ? {} : { badge: String(badge) }), ...flags };
  const project = encodeURIComponent(accountOf(env)?.project ?? '');
  return [`${originOf('https://fcm.googleapis.com', env.FCM_HOST, local)}/v1/projects/${project}/messages:send`, {
    body: JSON.stringify({ message: { token, data, android: { priority: tidy ? 'NORMAL' : 'HIGH', ttl: `${keep}s` } } }),
    headers: { authorization: `Bearer ${grant}`, 'content-type': 'application/json' },
  }];
}

export function fcmVerdict(status: number, body: Record<string, unknown>): Verdict {
  if (status === 200) return 'sent';
  const details = (body.error as { details?: unknown } | undefined)?.details;
  const codes = Array.isArray(details) ? details.map((detail: { errorCode?: unknown } | null) => detail?.errorCode) : [];
  if (codes.includes('UNREGISTERED') || codes.includes('SENDER_ID_MISMATCH')) return 'gone';
  return status === 401 || status === 403 ? 'denied' : 'refused';
}
