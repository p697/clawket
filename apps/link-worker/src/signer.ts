import { DurableObject } from 'cloudflare:workers';
import { apnsGrant } from './apns';
import type { Env } from './env';
import { fcmGrant } from './fcm';
import { SIGN_IN_AGAIN_MS } from './limits';
import type { Grant, NewGrant, Service } from './provider';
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
 * Signs in at Apple's two hosts and at Google, one object for each and for all rooms together, because they
 * limit how often that may happen. It holds nothing about any notification.
 */
export class Signer extends DurableObject<Env> {
  #making?: Promise<Grant>;

  /** `refused` is the token that was just turned down. Whoever comes later with the same one gets its successor. */
  async grant(service: Service, local: boolean, refused?: string): Promise<Grant> {
    try {
      const { env } = this;
      const secrets = {
        ios: [env.APNS_KEY, env.APNS_KEY_ID, env.APNS_TEAM],
        sandbox: [env.APNS_SANDBOX_KEY, env.APNS_SANDBOX_KEY_ID, env.APNS_TEAM],
        android: [env.FCM_SERVICE_ACCOUNT],
      }[service];
      const made = toBase64Url(await sha256(utf8(JSON.stringify(secrets))));
      const kept = this.ctx.storage.kv.get<Kept>('grant');
      if (kept?.made === made && Date.now() < (kept.token === refused ? kept.firm : kept.until)) return { token: kept.token };
      const failed = this.ctx.storage.kv.get<Failed>('failed');
      if (failed?.made === made && Date.now() < failed.until) return wait(failed);
      return await (this.#making ??= this.#make(service, local, made).finally(() => (this.#making = undefined)));
    } catch {
      // The runtime would report an error that crosses to the room, and it could quote a key.
      return { why: 'retry' };
    }
  }

  #signIn(service: Service, local: boolean): Promise<NewGrant> {
    if (service === 'android') return fcmGrant(this.env, local);
    return apnsGrant(this.env, service === 'sandbox' ? 'sandbox' : 'production');
  }

  async #make(service: Service, local: boolean, made: string): Promise<Grant> {
    const fresh = await this.#signIn(service, local);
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
