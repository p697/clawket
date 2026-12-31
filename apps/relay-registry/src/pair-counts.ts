import type { PairingFailureReason } from '@clawket/shared';
import type { RegistryBackend } from './backend-policy';

/**
 * The life of a one-time code, counted per backend. Codes that lapsed unclaimed
 * are `created - claimed - replaced`: nothing runs when KV drops a record.
 */
export type PairingCount = 'created' | 'claimed' | 'replaced' | 'failed';

/** Fixed words only. Analytics Engine adds the time; no code, computer, address or client is written. */
export function countPairing(
  counts: AnalyticsEngineDataset | undefined,
  backend: RegistryBackend,
  what: PairingCount,
  reason?: PairingFailureReason,
): void {
  try {
    counts?.writeDataPoint({
      indexes: [backend],
      blobs: [what, backend, what === 'failed' ? reason ?? 'unknown' : ''],
    });
  } catch { /* A lost count must never cost anyone a pairing. */ }
}
