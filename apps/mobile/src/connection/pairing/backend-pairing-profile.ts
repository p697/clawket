import {
  AdapterError,
  type BackendKind,
} from '@clawket/agent-protocol';
import { analyticsEvents, type SecurePairingOutcomeReason } from '../../services/analytics/events';
import { startConnectionDiagnostic } from '../../services/connection-diagnostics';
import { PairingValidationError, type PairingValidationReason } from './pairing-validation';
import {
  assessRelayEnvironmentSelection,
  getOfficialHermesRegistryUrl,
  getOfficialRelayRegistryUrl,
  isEnvironmentIndependentRegistry,
  OFFICIAL_LOCAL_MODEL_PREVIEW_REGISTRY_URL,
  OFFICIAL_PI_REGISTRY_URL,
  OFFICIAL_CLAUDE_CODE_REGISTRY_URL,
  OFFICIAL_CLAUDE_CODE_PREVIEW_REGISTRY_URL,
  OFFICIAL_CODEX_REGISTRY_URL,
  OFFICIAL_CODEX_PREVIEW_REGISTRY_URL,
  OFFICIAL_DEEPSEEK_HARNESS_REGISTRY_URL,
  OFFICIAL_DEEPSEEK_HARNESS_PREVIEW_REGISTRY_URL,
  resolveOfficialRelayEnvironment,
} from '../../services/relay-environment';
import { parsePairingLink } from '../../services/pairing-session';
import type { RelayServiceEnvironment } from '../../types';
import { HermesRelayPairingService } from '../registry/hermes-relay-pairing';
import {
  savePairedConnection,
  type PairingConnectionRuntime,
} from './save-paired-connection';
import {
  assessPairingPayload,
  claimRelayPairing,
  type GatewayScanPayload,
  type PairingPayloadAssessment,
} from './gateway-scan-flow';

export type PairingBackendKind = Extract<BackendKind, 'openclaw' | 'hermes' | 'local-model' | 'pi' | 'codex' | 'claude-code' | 'deepseek-harness'>;

export type BackendPairingResult = Readonly<{
  backendKind: PairingBackendKind;
  connectionId: string;
}>;

type BackendPairingContext = Readonly<{
  backendKind: PairingBackendKind;
  environment: RelayServiceEnvironment;
  debugMode: boolean;
  runtime: PairingConnectionRuntime;
}>;

type BackendPairingInput = BackendPairingContext & Readonly<{
  secureInvitation: Readonly<{
    connectCode(input: {
      serverUrl: string;
      pairingCode: string;
      expectedBackendKind: PairingBackendKind;
      /** Omitted for the environment-independent local-model Registry. */
      environment?: RelayServiceEnvironment;
      inPlace: true;
    }): Promise<boolean>;
    connectLink(url: string, expectation: {
      expectedBackendKind: PairingBackendKind;
      environment?: RelayServiceEnvironment;
      inPlace: true;
    }): Promise<boolean>;
  }>;
}>;

export type BackendCodePairingInput = BackendPairingInput & Readonly<{
  pairingCode: string;
}>;

export type BackendLinkPairingInput = BackendPairingInput & Readonly<{
  url: string;
}>;

export type BackendPairingPayload = GatewayScanPayload;

export type BackendPayloadPairingInput = BackendPairingContext & Readonly<{
  payload: BackendPairingPayload;
  scannerDismissed?: Promise<void>;
  syncCurrent?: () => boolean;
  /** Registry which supplied a decrypted invitation, when applicable. */
  sourceServerUrl?: string;
}>;

type BackendPairingProfile = Readonly<{
  connectCode(input: BackendCodePairingInput): Promise<BackendPairingResult | null>;
  connectLink(input: BackendLinkPairingInput): Promise<BackendPairingResult | null>;
  reportsCodeOutcome: boolean;
}>;

const BACKEND_PAIRING_PROFILES: Readonly<Record<PairingBackendKind, BackendPairingProfile>> = {
  'claude-code': {
    reportsCodeOutcome: false,
    async connectCode(input) {
      const connected = await input.secureInvitation.connectCode({ serverUrl: input.environment === 'preview' ? OFFICIAL_CLAUDE_CODE_PREVIEW_REGISTRY_URL : OFFICIAL_CLAUDE_CODE_REGISTRY_URL, pairingCode: input.pairingCode, expectedBackendKind: 'claude-code', environment: input.environment, inPlace: true });
      return connected ? requireExpectedActiveConnection('claude-code', input.runtime) : null;
    },
    async connectLink(input) {
      const connected = await input.secureInvitation.connectLink(input.url, { expectedBackendKind: 'claude-code', environment: input.environment, inPlace: true });
      return connected ? requireExpectedActiveConnection('claude-code', input.runtime) : null;
    },
  },
  codex: {
    reportsCodeOutcome: false,
    async connectCode(input) {
      const connected = await input.secureInvitation.connectCode({ serverUrl: input.environment === 'preview' ? OFFICIAL_CODEX_PREVIEW_REGISTRY_URL : OFFICIAL_CODEX_REGISTRY_URL, pairingCode: input.pairingCode, expectedBackendKind: 'codex', environment: input.environment, inPlace: true });
      return connected ? requireExpectedActiveConnection('codex', input.runtime) : null;
    },
    async connectLink(input) {
      const connected = await input.secureInvitation.connectLink(input.url, { expectedBackendKind: 'codex', environment: input.environment, inPlace: true });
      return connected ? requireExpectedActiveConnection('codex', input.runtime) : null;
    },
  },
  'deepseek-harness': {
    reportsCodeOutcome: false,
    async connectCode(input) {
      const connected = await input.secureInvitation.connectCode({ serverUrl: input.environment === 'preview' ? OFFICIAL_DEEPSEEK_HARNESS_PREVIEW_REGISTRY_URL : OFFICIAL_DEEPSEEK_HARNESS_REGISTRY_URL, pairingCode: input.pairingCode, expectedBackendKind: 'deepseek-harness', environment: input.environment, inPlace: true });
      return connected ? requireExpectedActiveConnection('deepseek-harness', input.runtime) : null;
    },
    async connectLink(input) {
      const connected = await input.secureInvitation.connectLink(input.url, { expectedBackendKind: 'deepseek-harness', environment: input.environment, inPlace: true });
      return connected ? requireExpectedActiveConnection('deepseek-harness', input.runtime) : null;
    },
  },
  pi: {
    reportsCodeOutcome: false,
    async connectCode(input) {
      const connected = await input.secureInvitation.connectCode({ serverUrl: OFFICIAL_PI_REGISTRY_URL, pairingCode: input.pairingCode, expectedBackendKind: 'pi', inPlace: true });
      return connected ? requireExpectedActiveConnection('pi', input.runtime) : null;
    },
    async connectLink(input) {
      const connected = await input.secureInvitation.connectLink(input.url, { expectedBackendKind: 'pi', inPlace: true });
      return connected ? requireExpectedActiveConnection('pi', input.runtime) : null;
    },
  },
  // Local model has one dedicated Registry and no Production twin, so pairing
  // ignores the selected environment and Debug Mode (owner decision 2026-09-19).
  'local-model': {
    reportsCodeOutcome: false,
    async connectCode(input) {
      const connected = await input.secureInvitation.connectCode({
        serverUrl: OFFICIAL_LOCAL_MODEL_PREVIEW_REGISTRY_URL, pairingCode: input.pairingCode,
        expectedBackendKind: 'local-model', inPlace: true,
      });
      return connected ? requireExpectedActiveConnection('local-model', input.runtime) : null;
    },
    async connectLink(input) {
      const descriptor = parsePairingLink(input.url);
      if (!descriptor || !isEnvironmentIndependentRegistry(descriptor.serverUrl)) {
        throw new AdapterError('unsupported', 'Local model pairing requires the local model Registry');
      }
      const connected = await input.secureInvitation.connectLink(input.url, { expectedBackendKind: 'local-model', inPlace: true });
      return connected ? requireExpectedActiveConnection('local-model', input.runtime) : null;
    },
  },
  openclaw: {
    reportsCodeOutcome: false,
    async connectCode(input) {
      const connected = await input.secureInvitation.connectCode({
        serverUrl: getOfficialRelayRegistryUrl(input.environment),
        pairingCode: input.pairingCode,
        expectedBackendKind: input.backendKind,
        environment: input.environment,
        inPlace: true,
      });
      // The user declined. Every failure is thrown to this page, which shows it in place.
      if (!connected) return null;
      return requireExpectedActiveConnection('openclaw', input.runtime);
    },
    async connectLink(input) {
      const descriptor = parsePairingLink(input.url);
      if (!descriptor) {
        throw new AdapterError('pairing_expired', 'OpenClaw pairing link is invalid or expired.');
      }
      if (assessRelayEnvironmentSelection({
        serverUrl: descriptor.serverUrl,
        selectedEnvironment: input.environment,
        debugMode: input.debugMode,
      })) {
        throw new AdapterError('unsupported', 'Pairing link belongs to another service environment.');
      }
      const connected = await input.secureInvitation.connectLink(input.url, {
        expectedBackendKind: input.backendKind,
        environment: input.environment,
        inPlace: true,
      });
      if (!connected) return null;
      return requireExpectedActiveConnection('openclaw', input.runtime);
    },
  },
  hermes: {
    reportsCodeOutcome: true,
    async connectCode(input) {
      const serverUrl = getOfficialHermesRegistryUrl(input.environment);
      const claimed = await HermesRelayPairingService.claimCode({
        serverUrl,
        pairingCode: input.pairingCode,
      });
      const saved = await savePairedConnection({
        runtime: input.runtime,
        payload: {
          url: claimed.relayUrl,
          backendKind: 'hermes',
          transportKind: 'relay',
          mode: 'hermes',
          relay: {
            serverUrl,
            gatewayId: claimed.bridgeId,
            clientToken: claimed.clientToken,
            relayUrl: claimed.relayUrl,
            displayName: claimed.displayName ?? undefined,
          },
        },
        debugMode: input.debugMode,
        source: 'pairing_code',
      });
      return requireExpectedConnection('hermes', saved.connection);
    },
    async connectLink(input) {
      const connected = await input.secureInvitation.connectLink(input.url, { expectedBackendKind: 'hermes', environment: input.environment, inPlace: true });
      return connected ? requireExpectedActiveConnection('hermes', input.runtime) : null;
    },
  },
};

/** The fixed analytics category of a rejected code claim, from its typed code only; never the error text. */
function codeClaimFailureReason(error: unknown): SecurePairingOutcomeReason {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  switch (code) {
    case 'pairing_expired':
    case 'pairing_required':
      return 'expired';
    case 'rate_limited':
      return 'rate_limited';
    case 'network':
    case 'timeout':
      return 'network';
    case 'unsupported':
      return 'invalid_invitation';
    default:
      return 'unknown';
  }
}

export async function connectBackendPairingCode(
  input: BackendCodePairingInput,
): Promise<BackendPairingResult | null> {
  const profile = BACKEND_PAIRING_PROFILES[input.backendKind];
  try {
    const result = await profile.connectCode(input);
    if (profile.reportsCodeOutcome) {
      analyticsEvents.gatewaySecurePairingFinished({
        method: 'code',
        environment: input.environment,
        connected: true,
        reason: 'connected',
      });
    }
    return result;
  } catch (error) {
    if (profile.reportsCodeOutcome) {
      analyticsEvents.gatewaySecurePairingFinished({
        method: 'code',
        environment: input.environment,
        connected: false,
        reason: codeClaimFailureReason(error),
      });
    }
    throw error;
  }
}

export function connectBackendPairingLink(
  input: BackendLinkPairingInput,
): Promise<BackendPairingResult | null> {
  return BACKEND_PAIRING_PROFILES[input.backendKind].connectLink(input);
}

const relayClaimInFlightRef: {
  current: Map<string, Promise<GatewayScanPayload>>;
} = { current: new Map() };

/**
 * Validates, claims, re-validates, saves, and activates a QR payload through
 * one connection-layer path. No caller can persist a mismatched backend or an
 * official Relay payload from the wrong selected environment.
 */
export async function connectBackendPairingPayload(
  input: BackendPayloadPairingInput,
): Promise<BackendPairingResult> {
  let resolved: GatewayScanPayload;
  try {
    assertAcceptedPayload(input, input.payload, 'pair_payload');
    resolved = input.payload.relay?.accessCode
      ? await claimRelayPairing(input.payload, relayClaimInFlightRef)
      : input.payload;
    assertAcceptedPayload(input, resolved, 'pair_claim_result');
  } finally {
    // Saving can navigate immediately. Errors also need the scanner out of the way.
    if (input.scannerDismissed) await input.scannerDismissed;
  }
  const saved = await savePairedConnection({
    runtime: input.runtime,
    payload: resolved,
    debugMode: input.debugMode,
    source: 'pairing_qr',
    ...(input.syncCurrent && { syncCurrent: input.syncCurrent }),
  });
  try {
    return requireExpectedConnection(input.backendKind, saved.connection);
  } catch (error) {
    recordValidationFailure(input, 'pair_saved_connection', 'saved_connection_mismatch');
    throw error;
  }
}

function assertAcceptedPayload(
  input: BackendPayloadPairingInput,
  payload: GatewayScanPayload,
  phase: 'pair_payload' | 'pair_claim_result',
): void {
  const assessment = assessPairingPayload({
    payload,
    expectedBackendKind: input.backendKind,
    selectedEnvironment: input.environment,
    debugMode: input.debugMode,
    ...(input.sourceServerUrl ? { sourceServerUrl: input.sourceServerUrl } : {}),
  });
  if (assessment.kind === 'accepted') return;
  recordValidationFailure(input, phase, assessment.reason, assessment.backendKind ?? 'unknown', payload);
  throw new PairingValidationError(assessment.reason, pairingPayloadRejectionMessage(assessment));
}

function recordValidationFailure(
  input: BackendPayloadPairingInput,
  phase: 'pair_payload' | 'pair_claim_result' | 'pair_saved_connection',
  reason: PairingValidationReason,
  detectedBackend?: PairingBackendKind | 'unknown',
  payload: GatewayScanPayload = input.payload,
): void {
  startConnectionDiagnostic({
    backend: input.backendKind,
    transport: payload?.transportKind ?? (payload?.relay ? 'relay' : 'custom'),
    operation: 'pair_validation',
    environment: input.environment,
    ...(detectedBackend ? { detected_backend: detectedBackend } : {}),
    ...(payload?.relay ? {
      detected_environment: resolveOfficialRelayEnvironment(payload.relay.serverUrl) ?? 'custom',
    } : {}),
  }).finish({ outcome: 'error', phase, code: `pairing_${reason}` });
}

function pairingPayloadRejectionMessage(
  assessment: Extract<PairingPayloadAssessment, { kind: 'rejected' }>,
): string {
  switch (assessment.reason) {
    case 'backend_mismatch':
      return 'Pairing payload belongs to another backend.';
    case 'preview_requires_debug_mode':
      return 'Enable Debug Mode before pairing with Preview.';
    case 'official_environment_mismatch':
      return 'Pairing payload belongs to another service environment.';
    case 'invalid_backend':
      return 'Pairing payload has invalid backend metadata.';
  }
}

function requireExpectedActiveConnection(
  backendKind: PairingBackendKind,
  runtime: PairingConnectionRuntime,
): BackendPairingResult {
  const snapshot = runtime.getSnapshot();
  const connection = snapshot.connections.find(
    (candidate) => candidate.id === snapshot.activeConnectionId,
  );
  return requireExpectedConnection(backendKind, connection);
}

function requireExpectedConnection(
  backendKind: PairingBackendKind,
  connection: Readonly<{ id: string; backendKind: BackendKind }> | null | undefined,
): BackendPairingResult {
  if (!connection || connection.backendKind !== backendKind) {
    throw new PairingValidationError('saved_connection_mismatch', 'Pairing did not create the expected backend connection.');
  }
  return { backendKind, connectionId: connection.id };
}
