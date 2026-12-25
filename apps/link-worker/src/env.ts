import type { Limiter } from './limiter';
import type { Room } from './room';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  LIMITS: DurableObjectNamespace<Limiter>;
  /** How often one address may ask for a socket of one room. The numbers are in the Wrangler templates. */
  UPGRADES: RateLimit;
  /** What `observe.ts` counts. */
  COUNTS: AnalyticsEngineDataset;
}
