import type { AdapterErrorCode, BackendKind } from '@clawket/agent-protocol';
import { resolvePairingValidationReason } from '../../connection';
import { pairingRejectionOf } from '../../services/pairing-rejection';
import { PairingSessionError } from '../../services/pairing-session';

/** How a pairing was started; decides what its failure offers next. */
export type PairingMethodKind = 'code' | 'scan' | 'link';

/**
 * Why a pairing ended without a connection, in the few categories a person can act on.
 * `unrecognized`: the Registry did not say why, so the page says only what is known.
 * `no_code`: a pasted text held neither a link nor a code; nothing was sent.
 */
export type PairingFailureKind =
  | 'not_found' | 'expired' | 'used' | 'other_backend' | 'unrecognized'
  | 'no_code' | 'broken_link' | 'wrong_qr'
  | 'computer' | 'network' | 'busy' | 'server'
  | 'preview' | 'environment' | 'not_saved';

export type PairingFailure = Readonly<{
  kind: PairingFailureKind;
  method: PairingMethodKind;
  /** The Agent the code really belongs to, when the Registry named it. */
  backendKind?: BackendKind;
}>;

export function resolvePairingFailure(error: unknown, method: PairingMethodKind): PairingFailure {
  const rejection = pairingRejectionOf(error);
  if (rejection) return { kind: rejection.reason, method, ...(rejection.backendKind ? { backendKind: rejection.backendKind } : {}) };
  const kind = failureKind(error);
  // A link or QR carries its own Agent, so an unexplained refusal can only mean that it is spent.
  return { kind: kind === 'unrecognized' && method !== 'code' ? 'expired' : kind, method };
}

function failureKind(error: unknown): PairingFailureKind {
  switch (resolvePairingValidationReason(error)) {
    case 'preview_requires_debug_mode': return 'preview';
    case 'official_environment_mismatch': return 'environment';
    case 'saved_connection_mismatch': return 'not_saved';
    case 'invalid_backend': case 'backend_mismatch': return 'wrong_qr';
    case undefined: break;
  }
  if (error instanceof PairingSessionError) {
    switch (error.code) {
      case 'PAIRING_NETWORK_ERROR': return 'network';
      case 'PAIRING_CODE_RATE_LIMITED': return 'busy';
      case 'INVALID_PAIRING_CODE': return 'not_found';
      case 'PAIRING_SESSION_EXPIRED': return 'expired';
      case 'PAIRING_SESSION_NOT_FOUND': return 'unrecognized';
      case 'PAIRING_HANDSHAKE_TIMEOUT': case 'PAIRING_HANDSHAKE_FAILED': case 'PAIRING_HANDSHAKE_REJECTED': return 'computer';
      case 'INVALID_PAIRING_LINK': case 'INVALID_PAIRING_SECRET': case 'PAIRING_DECRYPT_FAILED': case 'UNTRUSTED_PAIRING_SERVER': return 'broken_link';
      default: return 'server';
    }
  }
  switch (resolveOnboardingAdapterError(error)) {
    case 'pairing_expired': case 'pairing_required': case 'unauthorized': return 'unrecognized';
    case 'network': case 'timeout': return 'network';
    case 'rate_limited': return 'busy';
    case 'bridge_offline': case 'gateway_offline': return 'computer';
    default: return 'server';
  }
}

const ADAPTER_ERROR_CODES = new Set<AdapterErrorCode>([
  'unauthorized',
  'pairing_required',
  'pairing_expired',
  'bridge_offline',
  'gateway_offline',
  'network',
  'timeout',
  'rate_limited',
  'frame_too_large',
  'unsupported',
  'server',
]);

export function resolveOnboardingAdapterError(error: unknown): AdapterErrorCode {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && ADAPTER_ERROR_CODES.has(code as AdapterErrorCode)) {
      return code as AdapterErrorCode;
    }
  }

  const message = error instanceof Error
    ? error.message.toLowerCase()
    : String(error ?? '').toLowerCase();
  if (/\brate[\s_-]*limit|\btoo many\b|\b429\b/u.test(message)) return 'rate_limited';
  if (message.includes('timeout') || message.includes('timed out')) return 'timeout';
  if (message.includes('expired') || message.includes('already been used') || message.includes('invalid')) {
    return 'pairing_expired';
  }
  if (message.includes('unauthorized') || message.includes('sign-in')) return 'unauthorized';
  if (message.includes('bridge')) return 'bridge_offline';
  if (message.includes('network') || message.includes('fetch') || message.includes('reach')) return 'network';
  if (message.includes('too large') || message.includes('frame_too_large')) return 'frame_too_large';
  if (message.includes('unsupported') || message.includes('not supported')) return 'unsupported';
  return 'server';
}
