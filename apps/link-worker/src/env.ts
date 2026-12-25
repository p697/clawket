import type { Limiter } from './limiter';
import type { Room } from './room';
import type { Signer } from './signer';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  LIMITS: DurableObjectNamespace<Limiter>;
  /** Signs in at Apple and at Google. */
  SIGNER: DurableObjectNamespace<Signer>;
  /** How often one address may ask for a socket of one room. The numbers are in the Wrangler templates. */
  UPGRADES: RateLimit;
  /** What `observe.ts` counts. */
  COUNTS: AnalyticsEngineDataset;
  /** The text of Apple's `.p8` file, its id, the team and the app. Without all four no iPhone is notified. */
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM?: string;
  APNS_TOPIC?: string;
  /** The JSON file of a Google service account. Without it no Android phone is notified. */
  FCM_SERVICE_ACCOUNT?: string;
  /** A test's own Apple and Google, as `http://host:port`. Only a relay that was dialled on loopback uses them. */
  APNS_HOST?: string;
  FCM_HOST?: string;
  OAUTH_HOST?: string;
}
