import { apnsRequest, apnsVerdict, hasApns } from './apns';
import { onePush, type Budget } from './budget';
import type { Env } from './env';
import { accountOf, fcmRequest, fcmVerdict } from './fcm';
import { saltedKey } from './limiter';
import { PUSHES, PUSHES_PER_TOKEN } from './limits';
import { serviceOf, type Notice } from './notice';
import type { Count } from './observe';
import { ask, isBusy, type Service, type Verdict } from './provider';

/** What the computer hears. `gone`: forget this phone's token. `retry`: not before `after` seconds. */
interface Result {
  to: Exclude<Verdict, 'denied'>;
  after?: number;
}

/** How many notifications this room may still send. It is stored, or a computer could connect again for new ones. */
const LEFT = 'pushes';

/** Which phones this relay can notify. Without the secrets of one everything else works, and no such phone offers the switch. */
export const deliverable = (env: Env): Record<Service, boolean> => ({
  ios: hasApns(env, 'production'), sandbox: hasApns(env, 'sandbox'), android: accountOf(env) !== undefined,
});

/** Whether a relay that was dialled as `host` runs on the caller's own computer. */
export const isLoopback = (host: string): boolean => /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host);

/**
 * Passes one notification on. Only a computer that proved its room gets here, and only for a key
 * it named: that is one of a phone it recognises.
 */
export async function push(
  env: Env,
  storage: SyncKvStorage,
  { kids, local = false }: { kids?: string[]; local?: boolean },
  notice: Notice | undefined,
): Promise<Result & { what: Count }> {
  if (!notice || !deliverable(env)[serviceOf(notice)]) return { what: 'push.bad', to: 'refused' };
  // Named right after the computer is let in, so this one was too quick.
  if (!kids) return { what: 'push.early', to: 'retry' };
  if (!kids.includes(notice.kid)) return { what: 'push.bad', to: 'refused' };
  const now = Date.now();
  const left = onePush(storage.get<Budget>(LEFT), now);
  if (!left) return { what: 'push.limited', to: 'retry', after: PUSHES.ms / 1000 };
  storage.put(LEFT, left);
  try {
    const phone = env.LIMITS.getByName(`push|${await saltedKey(env.LIMITS, notice.token)}`);
    if (!(await phone.take(PUSHES_PER_TOKEN))) return { what: 'push.limited', to: 'retry', after: PUSHES_PER_TOKEN.ms / 1000 };
    const { verdict, after } = await deliver(env, notice, local);
    return {
      what: `${notice.platform}.${verdict}`,
      to: verdict === 'denied' ? 'refused' : verdict,
      ...(verdict === 'retry' && after !== undefined ? { after } : {}),
    };
  } catch {
    // Another object could not be reached, so nothing was sent.
    return { what: 'failed', to: 'retry' };
  }
}

/** Sends it, and once more only when the access had run out: then it was certainly not delivered. */
async function deliver(env: Env, notice: Notice, local: boolean): Promise<{ verdict: Verdict; after?: number }> {
  const service = serviceOf(notice);
  const signer = env.SIGNER.getByName(service);
  for (let refused: string | undefined; ;) {
    const grant = await signer.grant(service, local, refused);
    if (grant.token === undefined) return { verdict: grant.why, after: grant.after };
    if (grant.token === refused) return { verdict: 'denied' };
    const ios = notice.platform === 'ios';
    const { status, body, after } = await ask(...(ios ? apnsRequest(env, notice, grant.token, local) : fcmRequest(env, notice, grant.token, local)));
    const verdict = isBusy(status) ? 'retry' : (ios ? apnsVerdict : fcmVerdict)(status, body);
    if (verdict !== 'denied' || refused !== undefined) return { verdict, after };
    refused = grant.token;
  }
}
