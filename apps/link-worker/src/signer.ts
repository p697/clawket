import { DurableObject } from 'cloudflare:workers';
import { apnsGrant } from './apns';
import type { Env } from './env';
import { fcmGrant } from './fcm';
import { SIGN_IN_AGAIN_MS } from './limits';
import type { Grant, Platform } from './provider';
import { sha256, toBase64Url, utf8 } from './text';

interface Kept {
  token: string;
  /** The hash of the secrets it was made with. New ones count at once. */
  made: string;
  /** Until then it stays, even when it is said to be bad. */
  firm: number;
  until: number;
}

/** A sign-in that failed. It is stored as well, because the object may sleep before `until`. */
interface Failed {
  why: 'denied' | 'retry';
  made: string;
  until: number;
}

const wait = ({ why, until }: Failed): Grant => ({ why, after: Math.ceil((until - Date.now()) / 1000) });

/**
 * Signs in at Apple and at Google, one object for each and for all rooms together, because both
 * limit how often that may happen. It holds nothing about any notification.
 */
export class Signer extends DurableObject<Env> {
  #making?: Promise<Grant>;

  /** `refused` is the token that was just turned down. Whoever comes later with the same one gets its successor. */
  async grant(platform: Platform, local: boolean, refused?: string): Promise<Grant> {
    try {
      const { APNS_KEY, APNS_KEY_ID, APNS_TEAM, FCM_SERVICE_ACCOUNT } = this.env;
      const secrets = platform === 'ios' ? [APNS_KEY, APNS_KEY_ID, APNS_TEAM] : [FCM_SERVICE_ACCOUNT];
      const made = toBase64Url(await sha256(utf8(JSON.stringify(secrets))));
      const kept = this.ctx.storage.kv.get<Kept>('grant');
      if (kept?.made === made && Date.now() < (kept.token === refused ? kept.firm : kept.until)) return { token: kept.token };
      const failed = this.ctx.storage.kv.get<Failed>('failed');
      if (failed?.made === made && Date.now() < failed.until) return wait(failed);
      return await (this.#making ??= this.#make(platform, local, made).finally(() => (this.#making = undefined)));
    } catch {
      // The runtime would report an error that crosses to the room, and it could quote a key.
      return { why: 'retry' };
    }
  }

  async #make(platform: Platform, local: boolean, made: string): Promise<Grant> {
    const fresh = await (platform === 'ios' ? apnsGrant(this.env) : fcmGrant(this.env, local));
    const now = Date.now();
    if (fresh.token === undefined) {
      const { busy, most, denied } = SIGN_IN_AGAIN_MS;
      const pause = fresh.why === 'denied' ? denied : Math.min((fresh.after ?? 0) * 1000 || busy, most);
      const failed: Failed = { why: fresh.why, made, until: now + pause };
      this.ctx.storage.kv.put('failed', failed);
      return wait(failed);
    }
    this.ctx.storage.kv.put('grant', { token: fresh.token, made, firm: now + fresh.firmMs, until: now + fresh.ms } satisfies Kept);
    return { token: fresh.token };
  }
}
