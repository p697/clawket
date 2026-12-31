import type { BackendKind, ConnectionState } from '@clawket/agent-protocol';
import type { OnboardingConnectionPhase, OnboardingStatus, PairableBackendKind } from './model';
import { resolvePairingFailure, type PairingFailure, type PairingMethodKind } from './pairing-failure';

export type OnboardingRouteOperation = Readonly<{
  active: boolean;
  phase: OnboardingConnectionPhase;
  /** Connection created by this pairing, once it exists; null before then. */
  targetConnectionId?: string | null;
  method: PairingMethodKind;
  failure?: PairingFailure;
}>;

export function normalizePairableBackendKind(
  backendKind: BackendKind | null | undefined,
): PairableBackendKind {
  const normalized: Readonly<Record<BackendKind, PairableBackendKind>> = {
    openclaw: 'openclaw',
    hermes: 'hermes',
    'local-model': 'local-model',
    pi: 'pi',
    codex: 'codex',
    'claude-code': 'claude-code',
    'deepseek-harness': 'deepseek-harness',
  };
  return normalized[backendKind ?? 'openclaw'];
}

export function resolveOnboardingRouteStatus(input: {
  activeConnectionId?: string | null;
  activeState: ConnectionState;
  runtimeError?: unknown;
  operation: OnboardingRouteOperation;
}): OnboardingStatus {
  if (input.operation.failure) return { kind: 'error', failure: input.operation.failure };
  if (!input.operation.active) return { kind: 'idle' };

  // Runtime state only describes the connection this pairing created. Before
  // it exists, or when a modal "add connection" is opened while an unrelated
  // existing connection is offline, the pairing form must stay clean.
  const pairedConnectionActive = Boolean(input.operation.targetConnectionId)
    && input.activeConnectionId === input.operation.targetConnectionId;
  if (!pairedConnectionActive) {
    return { kind: 'connecting', phase: input.operation.phase };
  }
  if (input.activeState === 'offline' || input.activeState === 'reconnecting') {
    return { kind: 'offline' };
  }
  if (input.activeState === 'error' && input.runtimeError) {
    // The code already worked, so what the new connection reports is never about the code.
    const failure = resolvePairingFailure(input.runtimeError, input.operation.method);
    const answered = failure.kind === 'network' || failure.kind === 'computer' || failure.kind === 'busy';
    return { kind: 'error', failure: answered ? failure : { ...failure, kind: 'server' } };
  }
  return {
    kind: 'connecting',
    phase: input.activeState === 'ready' ? 'ready' : input.operation.phase,
  };
}
