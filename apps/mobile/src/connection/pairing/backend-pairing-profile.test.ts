import type { PairingConnectionRuntime } from './save-paired-connection';
import { parseQRPayload } from './qrPayload';
import { resolvePairingValidationReason } from './pairing-validation';
import {
  connectBackendPairingCode,
  connectBackendPairingLink,
  connectBackendPairingPayload,
  type BackendPairingPayload,
} from './backend-pairing-profile';

const mockClaimCode = jest.fn();
const mockClaimRelayPairing = jest.fn();
const mockSavePairedConnection = jest.fn();
const mockPairingFinished = jest.fn();
const mockDiagnostic = jest.fn();

jest.mock('../registry/hermes-relay-pairing', () => ({
  HermesRelayPairingService: {
    claimCode: (...args: unknown[]) => mockClaimCode(...args),
  },
}));

jest.mock('./save-paired-connection', () => ({
  savePairedConnection: (...args: unknown[]) => mockSavePairedConnection(...args),
}));

jest.mock('./gateway-scan-flow', () => ({
  ...jest.requireActual('./gateway-scan-flow'),
  claimRelayPairing: (...args: unknown[]) => mockClaimRelayPairing(...args),
}));

jest.mock('../../services/analytics/events', () => ({
  analyticsEvents: {
    gatewaySecurePairingFinished: (...args: unknown[]) => mockPairingFinished(...args),
    connectionDiagnostic: (...args: unknown[]) => mockDiagnostic(...args),
  },
}));

function createRuntime(
  activeConnectionId: string | null = 'active-connection',
  backendKind: 'openclaw' | 'hermes' | 'local-model' | 'deepseek-harness' = 'openclaw',
) {
  return {
    getSnapshot: jest.fn(() => ({
      activeConnectionId,
      connections: activeConnectionId
        ? [{ id: activeConnectionId, backendKind }]
        : [],
    })),
    activate: jest.fn(),
    probeActive: jest.fn(),
    upsertConnection: jest.fn(),
  } as unknown as PairingConnectionRuntime;
}

function createSecureInvitation() {
  return {
    connectCode: jest.fn(async () => true),
    connectLink: jest.fn(async () => true),
  };
}

describe('backend pairing profiles', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockClaimCode.mockResolvedValue({
      bridgeId: 'hermes-bridge',
      relayUrl: 'wss://hermes-relay.example/ws',
      clientToken: 'hct_test',
      displayName: 'Hermes desktop',
      region: 'us',
    });
    mockSavePairedConnection.mockResolvedValue({
      connection: { id: 'hermes-connection', backendKind: 'hermes' },
      created: true,
      probeSucceeded: true,
    });
    mockClaimRelayPairing.mockImplementation(async (payload) => payload);
  });

  it('routes an OpenClaw code through the official environment profile', async () => {
    const runtime = createRuntime('openclaw-connection');
    const secureInvitation = createSecureInvitation();

    await expect(connectBackendPairingCode({
      backendKind: 'openclaw',
      environment: 'preview',
      debugMode: true,
      runtime,
      pairingCode: '123456',
      secureInvitation,
    })).resolves.toEqual({
      backendKind: 'openclaw',
      connectionId: 'openclaw-connection',
    });

    expect(secureInvitation.connectCode).toHaveBeenCalledWith({
      serverUrl: 'https://registry-preview.clawket.ai',
      pairingCode: '123456',
      expectedBackendKind: 'openclaw',
      environment: 'preview',
      inPlace: true,
    });
    expect(mockPairingFinished).not.toHaveBeenCalled();
  });

  it.each([
    ['production', 'https://deepseek-harness-registry.clawket.ai'],
    ['preview', 'https://deepseek-harness-registry-preview.clawket.ai'],
  ] as const)('routes a DeepSeek Harness code to its own %s Registry', async (environment, serverUrl) => {
    const runtime = createRuntime('deepseek-connection', 'deepseek-harness');
    const secureInvitation = createSecureInvitation();
    await expect(connectBackendPairingCode({
      backendKind: 'deepseek-harness', environment, debugMode: environment === 'preview', runtime, pairingCode: '123456', secureInvitation,
    })).resolves.toEqual({ backendKind: 'deepseek-harness', connectionId: 'deepseek-connection' });
    expect(secureInvitation.connectCode).toHaveBeenCalledWith({
      serverUrl, pairingCode: '123456', expectedBackendKind: 'deepseek-harness', environment, inPlace: true,
    });
  });

  it('pairs a local model code in Production without Debug Mode through its dedicated Registry', async () => {
    const runtime = createRuntime('local-model-connection', 'local-model');
    const secureInvitation = createSecureInvitation();

    await expect(connectBackendPairingCode({
      backendKind: 'local-model',
      environment: 'production',
      debugMode: false,
      runtime,
      pairingCode: '001234',
      secureInvitation,
    })).resolves.toEqual({
      backendKind: 'local-model',
      connectionId: 'local-model-connection',
    });

    // Neither the selected environment nor Debug Mode reaches the invitation: the Registry is fixed.
    expect(secureInvitation.connectCode).toHaveBeenCalledWith({
      serverUrl: 'https://local-model-registry.clawket.ai',
      pairingCode: '001234',
      expectedBackendKind: 'local-model',
      inPlace: true,
    });
    expect(mockPairingFinished).not.toHaveBeenCalled();
  });

  it('accepts a local model link only from the dedicated Registry, in any environment', async () => {
    const runtime = createRuntime('local-model-link-connection', 'local-model');
    const secureInvitation = createSecureInvitation();
    const url = `https://clawket-local-model-registry-preview.clawket.workers.dev/pair/ps_test#k=${'A'.repeat(43)}`;

    await expect(connectBackendPairingLink({
      backendKind: 'local-model',
      environment: 'production',
      debugMode: false,
      runtime,
      url,
      secureInvitation,
    })).resolves.toEqual({
      backendKind: 'local-model',
      connectionId: 'local-model-link-connection',
    });
    expect(secureInvitation.connectLink).toHaveBeenCalledWith(url, { expectedBackendKind: 'local-model', inPlace: true });

    // An OpenClaw Registry link cannot be smuggled in as a local model pairing.
    secureInvitation.connectLink.mockClear();
    await expect(connectBackendPairingLink({
      backendKind: 'local-model',
      environment: 'preview',
      debugMode: true,
      runtime,
      url: `https://clawket-registry-preview.clawket.workers.dev/pair/ps_test#k=${'A'.repeat(43)}`,
      secureInvitation,
    })).rejects.toMatchObject({ code: 'unsupported' });
    expect(secureInvitation.connectLink).not.toHaveBeenCalled();
  });

  it.each(['code', 'link'] as const)('does not invent an expiry after handled %s feedback or cancellation', async (method) => {
    const secureInvitation = createSecureInvitation();
    secureInvitation.connectCode.mockResolvedValue(false);
    secureInvitation.connectLink.mockResolvedValue(false);
    const input = {
      backendKind: 'openclaw' as const,
      environment: 'production' as const,
      debugMode: false,
      runtime: createRuntime(),
      secureInvitation,
    };
    const result = method === 'code'
      ? await connectBackendPairingCode({ ...input, pairingCode: '123456' })
      : await connectBackendPairingLink({ ...input, url: `https://registry.clawket.ai/pair/ps_test#k=${'A'.repeat(43)}` });
    expect(result).toBeNull();
    expect(mockSavePairedConnection).not.toHaveBeenCalled();
  });

  it('routes an accepted OpenClaw link through the secure invitation profile', async () => {
    const runtime = createRuntime('openclaw-link-connection');
    const secureInvitation = createSecureInvitation();
    const url = `https://registry.clawket.ai/pair/ps_test#k=${'A'.repeat(43)}`;

    await expect(connectBackendPairingLink({
      backendKind: 'openclaw',
      environment: 'production',
      debugMode: false,
      runtime,
      url,
      secureInvitation,
    })).resolves.toEqual({
      backendKind: 'openclaw',
      connectionId: 'openclaw-link-connection',
    });

    expect(secureInvitation.connectLink).toHaveBeenCalledWith(url, {
      expectedBackendKind: 'openclaw',
      environment: 'production',
      inPlace: true,
    });
  });

  it('claims and saves a Hermes code with isolated Relay metadata', async () => {
    const runtime = createRuntime();
    const secureInvitation = createSecureInvitation();

    await expect(connectBackendPairingCode({
      backendKind: 'hermes',
      environment: 'preview',
      debugMode: true,
      runtime,
      pairingCode: 'ABC234',
      secureInvitation,
    })).resolves.toEqual({
      backendKind: 'hermes',
      connectionId: 'hermes-connection',
    });

    const serverUrl = 'https://hermes-registry-preview.clawket.ai';
    expect(mockClaimCode).toHaveBeenCalledWith({
      serverUrl,
      pairingCode: 'ABC234',
    });
    expect(mockSavePairedConnection).toHaveBeenCalledWith({
      runtime,
      debugMode: true,
      source: 'pairing_code',
      payload: {
        url: 'wss://hermes-relay.example/ws',
        backendKind: 'hermes',
        transportKind: 'relay',
        mode: 'hermes',
        relay: {
          serverUrl,
          gatewayId: 'hermes-bridge',
          clientToken: 'hct_test',
          relayUrl: 'wss://hermes-relay.example/ws',
          displayName: 'Hermes desktop',
        },
      },
    });
    expect(mockPairingFinished).toHaveBeenCalledWith({
      method: 'code',
      environment: 'preview',
      connected: true,
      reason: 'connected',
    });
  });

  it('records a failed Hermes code without claiming success', async () => {
    mockClaimCode.mockRejectedValueOnce(new Error('Hermes Registry unavailable'));

    await expect(connectBackendPairingCode({
      backendKind: 'hermes',
      environment: 'production',
      debugMode: false,
      runtime: createRuntime(),
      pairingCode: 'ABC234',
      secureInvitation: createSecureInvitation(),
    })).rejects.toThrow('Hermes Registry unavailable');

    expect(mockSavePairedConnection).not.toHaveBeenCalled();
    expect(mockPairingFinished).toHaveBeenCalledTimes(1);
    expect(mockPairingFinished).toHaveBeenCalledWith({
      method: 'code',
      environment: 'production',
      connected: false,
      // An untyped Registry error stays uncategorised here; Onboarding reports its resolved code.
      reason: 'unknown',
    });

    mockClaimCode.mockRejectedValueOnce(Object.assign(new Error('synthetic'), { code: 'pairing_expired' }));
    await expect(connectBackendPairingCode({
      backendKind: 'hermes',
      environment: 'production',
      debugMode: false,
      runtime: createRuntime(),
      pairingCode: 'ABC234',
      secureInvitation: createSecureInvitation(),
    })).rejects.toThrow('synthetic');
    expect(mockPairingFinished).toHaveBeenLastCalledWith({
      method: 'code',
      environment: 'production',
      connected: false,
      reason: 'expired',
    });
  });

  it('opens a Hermes link through the secure invitation, bound to Hermes', async () => {
    const secureInvitation = createSecureInvitation();
    const url = `https://hermes-registry.clawket.ai/pair/ps_test#k=${'A'.repeat(43)}`;
    await expect(connectBackendPairingLink({
      backendKind: 'hermes', environment: 'production', debugMode: false, runtime: createRuntime('hermes-link', 'hermes'), url, secureInvitation,
    })).resolves.toEqual({ backendKind: 'hermes', connectionId: 'hermes-link' });
    expect(secureInvitation.connectLink).toHaveBeenCalledWith(url, { expectedBackendKind: 'hermes', environment: 'production', inPlace: true });
    expect(mockClaimCode).not.toHaveBeenCalled();
  });

  it('rejects mismatched and conflicting QR backends before claim or save', async () => {
    const openClawPayload: BackendPairingPayload = {
      url: 'wss://relay.example/ws',
      backendKind: 'openclaw',
      transportKind: 'relay',
      mode: 'relay',
      relay: {
        serverUrl: 'https://self-hosted.example',
        gatewayId: 'gateway-1',
        accessCode: 'secret',
      },
    };

    await expect(connectBackendPairingPayload({
      backendKind: 'hermes',
      environment: 'production',
      debugMode: false,
      runtime: createRuntime(),
      payload: openClawPayload,
    })).rejects.toMatchObject({ code: 'unsupported' });
    await expect(connectBackendPairingPayload({
      backendKind: 'openclaw',
      environment: 'production',
      debugMode: false,
      runtime: createRuntime(),
      payload: {
        ...openClawPayload,
        mode: 'hermes',
        hermes: { bridgeUrl: 'ws://127.0.0.1:8787' },
      },
    })).rejects.toMatchObject({ code: 'unsupported' });

    expect(mockClaimRelayPairing).not.toHaveBeenCalled();
    expect(mockSavePairedConnection).not.toHaveBeenCalled();
    expect(mockDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      backend: 'hermes', detected_backend: 'openclaw', operation: 'pair_validation',
      phase: 'pair_payload', code: 'pairing_backend_mismatch', evidence: 'local_validation',
      network: 'not_sampled',
    }));
    expect(mockDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      detected_backend: 'unknown', code: 'pairing_invalid_backend',
    }));
  });

  it('rejects an official QR from the wrong environment before claim or save', async () => {
    await expect(connectBackendPairingPayload({
      backendKind: 'openclaw',
      environment: 'production',
      debugMode: false,
      runtime: createRuntime(),
      payload: {
        url: 'wss://relay.example/ws',
        backendKind: 'openclaw',
        transportKind: 'relay',
        mode: 'relay',
        relay: {
          serverUrl: 'https://clawket-registry-preview.clawket.workers.dev',
          gatewayId: 'gateway-1',
          accessCode: 'secret',
        },
      },
    })).rejects.toMatchObject({ code: 'unsupported' });

    expect(mockClaimRelayPairing).not.toHaveBeenCalled();
    expect(mockSavePairedConnection).not.toHaveBeenCalled();
    expect(mockDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'pair_payload', code: 'pairing_preview_requires_debug_mode',
      environment: 'production', detected_environment: 'preview',
    }));
  });

  it('claims and re-validates a matching QR before saving through the runtime', async () => {
    const runtime = createRuntime('hermes-connection', 'hermes');
    const claimed: BackendPairingPayload = {
      url: 'wss://hermes-relay.example/ws',
      backendKind: 'hermes',
      transportKind: 'relay',
      mode: 'hermes',
      relay: {
        serverUrl: 'https://self-hosted.example',
        gatewayId: 'bridge-1',
        clientToken: 'client-token',
      },
    };
    mockClaimRelayPairing.mockResolvedValueOnce(claimed);

    let dismiss!: () => void;
    const scannerDismissed = new Promise<void>(resolve => { dismiss = resolve; });
    const pending = connectBackendPairingPayload({
      scannerDismissed,
      backendKind: 'hermes',
      environment: 'production',
      debugMode: false,
      runtime,
      payload: {
        ...claimed,
        url: '',
        relay: { ...claimed.relay!, accessCode: 'secret', clientToken: undefined },
      },
    });
    await Promise.resolve();
    expect(mockClaimRelayPairing).toHaveBeenCalledTimes(1);
    expect(mockSavePairedConnection).not.toHaveBeenCalled();
    dismiss();
    await expect(pending).resolves.toEqual({
      backendKind: 'hermes',
      connectionId: 'hermes-connection',
    });

    expect(mockClaimRelayPairing).toHaveBeenCalledTimes(1);
    expect(mockSavePairedConnection).toHaveBeenCalledWith({
      runtime,
      payload: claimed,
      debugMode: false,
      source: 'pairing_qr',
    });
  });

  it('defers a mismatched claim error until the scanner closes and never saves it', async () => {
    const claimed: BackendPairingPayload = {
      url: 'wss://relay.example/ws',
      backendKind: 'openclaw',
      transportKind: 'relay',
      mode: 'relay',
      relay: {
        serverUrl: 'https://self-hosted.example',
        gatewayId: 'gateway-1',
        clientToken: 'client-token',
      },
    };
    mockClaimRelayPairing.mockResolvedValueOnce(claimed);

    let dismiss!: () => void;
    const scannerDismissed = new Promise<void>(resolve => { dismiss = resolve; });
    const failed = jest.fn();
    const pending = connectBackendPairingPayload({
      scannerDismissed,
      backendKind: 'hermes',
      environment: 'production',
      debugMode: false,
      runtime: createRuntime(),
      payload: {
        url: '',
        backendKind: 'hermes',
        transportKind: 'relay',
        mode: 'hermes',
        relay: {
          serverUrl: 'https://self-hosted.example',
          gatewayId: 'gateway-1',
          accessCode: 'secret',
        },
      },
    }).catch(failed);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(failed).not.toHaveBeenCalled();
    dismiss();
    await pending;
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'unsupported' }));

    expect(mockClaimRelayPairing).toHaveBeenCalledTimes(1);
    expect(mockSavePairedConnection).not.toHaveBeenCalled();
    expect(mockDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      phase: 'pair_claim_result', code: 'pairing_backend_mismatch',
    }));
  });

  it.each(['openclaw', 'hermes', 'codex', 'claude-code', 'deepseek-harness', 'pi', 'local-model'] as const)(
    'accepts the first matching parsed %s QR without needing a warm saved connection', async (backendKind) => {
      const raw = backendKind === 'hermes'
        ? { version: 1, kind: 'clawket_hermes_pair', server: 'https://custom.example', bridgeId: 'bridge', accessCode: 'synthetic' }
        : { v: 2, k: 'cp', s: 'https://custom.example', g: 'gateway', a: 'synthetic', ...(backendKind === 'openclaw' ? {} : { b: backendKind }) };
      const payload = parseQRPayload(JSON.stringify(raw));
      expect(payload).not.toBeNull();
      mockSavePairedConnection.mockResolvedValueOnce({
        connection: { id: 'first-connection', backendKind }, created: true, probeSucceeded: true,
      });
      await expect(connectBackendPairingPayload({
        payload: payload!, backendKind, environment: 'production', debugMode: false,
        runtime: createRuntime(null),
      })).resolves.toEqual({ backendKind, connectionId: 'first-connection' });
      expect(mockClaimRelayPairing).toHaveBeenCalledTimes(1);
      expect(mockDiagnostic).not.toHaveBeenCalled();
    },
  );

  it('preserves a saved-connection mismatch as a local failure without logging the payload', async () => {
    const payload = parseQRPayload(JSON.stringify({ v: 2, k: 'cp', s: 'https://custom.example', g: 'gateway', a: 'private-code' }))!;
    let failure: unknown;
    try {
      await connectBackendPairingPayload({ payload, backendKind: 'openclaw', environment: 'production', debugMode: false, runtime: createRuntime(null) });
    } catch (error) { failure = error; }
    expect(resolvePairingValidationReason(failure)).toBe('saved_connection_mismatch');
    expect(mockDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ phase: 'pair_saved_connection', code: 'pairing_saved_connection_mismatch' }));
    expect(JSON.stringify(mockDiagnostic.mock.calls)).not.toContain('private-code');
    expect(JSON.stringify(mockDiagnostic.mock.calls)).not.toContain('https://custom.example');
  });

  it('reads only known typed validation failures, without matching private exception text', () => {
    expect(resolvePairingValidationReason({ code: 'unsupported', pairingReason: 'backend_mismatch' })).toBe('backend_mismatch');
    expect(resolvePairingValidationReason({ code: 'network', pairingReason: 'backend_mismatch' })).toBeUndefined();
    expect(resolvePairingValidationReason({ code: 'unsupported', pairingReason: 'private-token' })).toBeUndefined();
    expect(resolvePairingValidationReason(new Error('backend_mismatch private-token'))).toBeUndefined();
  });
});
