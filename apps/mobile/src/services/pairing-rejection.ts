import type { BackendKind } from '@clawket/agent-protocol';
import { OFFICIAL_RELAY_SERVICES } from '../../../../packages/bridge-core/src/official-relay';

/** Why a Registry turned a pairing code or link away. `other_backend` names the Agent the code belongs to. */
export type PairingRejection = Readonly<{
  reason: 'not_found' | 'expired' | 'used' | 'other_backend';
  backendKind?: BackendKind;
}>;

const REASONS: ReadonlySet<unknown> = new Set<PairingRejection['reason']>(['not_found', 'expired', 'used', 'other_backend']);

/**
 * Reads the optional `reason` a Registry adds to its unchanged error code. Registries deployed before
 * it send only the code: two of those codes are specific enough to say why, and every other failure
 * stays unexplained rather than guessed.
 */
export function readPairingRejection(body: unknown): PairingRejection | undefined {
  const error = record(record(body)?.error);
  const source = [error, record(body)].find((value) => REASONS.has(value?.reason));
  if (source) {
    const reason = source.reason as PairingRejection['reason'];
    if (reason !== 'other_backend') return { reason };
    const service = OFFICIAL_RELAY_SERVICES.find((item) => item.backend === source.backend);
    return service ? { reason, backendKind: service.backend } : undefined;
  }
  if (error?.code === 'ACCESS_CODE_EXPIRED') return { reason: 'expired' };
  if (error?.code === 'ACCESS_CODE_REQUIRED') return { reason: 'used' };
  return undefined;
}

/** The rejection an error carries, whichever claim path threw it. */
export function pairingRejectionOf(error: unknown): PairingRejection | undefined {
  return error instanceof Error ? (error as Error & { rejection?: PairingRejection }).rejection : undefined;
}

/** Attaches why the Registry refused, keeping the error's own type and message. */
export function withPairingRejection<T extends Error>(error: T, body: unknown): T {
  const rejection = readPairingRejection(body);
  return rejection ? Object.assign(error, { rejection }) : error;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}
