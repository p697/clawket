import type { Limiter } from './limiter';
import type { Room } from './room';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  LIMITS: DurableObjectNamespace<Limiter>;
}
