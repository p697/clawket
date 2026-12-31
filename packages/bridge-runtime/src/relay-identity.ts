import { createHash } from 'node:crypto';
import { hostname } from 'node:os';

const CONFIRM_REFUSALS = 5;
const CONFIRM_WINDOW_MS = 10 * 60_000;
const UNREGISTERED_RETRY_BASE_MS = 10 * 60_000;
const UNREGISTERED_RETRY_MAX_MS = 60 * 60_000;

/**
 * The Relay answers 404 when it does not know this registration. A deploy or a registration that
 * has not reached every region yet can say so briefly, so only refusals that repeat across
 * CONFIRM_WINDOW_MS count. After that the runtime asks rarely instead of every few seconds, and it
 * still recovers by itself if the registration returns.
 */
export class RelayRegistration {
  private refusals = 0;
  private firstRefusalAt = 0;
  private slowRetries = 0;
  private unregistered = false;

  constructor(private readonly backend: string, private readonly log: (line: string) => void,
    private readonly now: () => number = Date.now) {}

  /** The Relay recognized this registration: the socket opened, or it refused for another reason. */
  recognized(): void {
    this.refusals = 0; this.slowRetries = 0; this.unregistered = false;
  }

  upgradeRefused(status: number): void {
    if (status !== 404) {
      // 5xx and 429 come from the service, not from a lookup, so they prove nothing either way.
      if (status < 500 && status !== 429) this.recognized();
      return;
    }
    if (this.refusals++ === 0) this.firstRefusalAt = this.now();
    if (this.unregistered || this.refusals < CONFIRM_REFUSALS || this.now() - this.firstRefusalAt < CONFIRM_WINDOW_MS) return;
    this.unregistered = true;
    this.log(`${this.backend} pairing is no longer registered with Clawket Relay; phones cannot connect. `
      + `Run "clawket pair --backend ${this.backend}" on this computer to pair again. Checking rarely until then.`);
  }

  retryDelayMs(normalDelayMs: number): number {
    if (!this.unregistered) return normalDelayMs;
    return Math.min(UNREGISTERED_RETRY_MAX_MS, UNREGISTERED_RETRY_BASE_MS * 2 ** Math.min(this.slowRetries++, 4));
  }
}

/**
 * The Relay reserves an owner for 20 seconds after it disconnects and admits only the same instance
 * id. A new random id per process made every restart wait that long, so derive it from the pairing
 * and this computer. The runtime's owner lock already prevents two local owners.
 */
export function relayOwnerInstanceId(gatewayId: string, host = hostname()): string {
  return createHash('sha256').update(`${gatewayId}\n${host}`).digest('hex').slice(0, 32);
}
