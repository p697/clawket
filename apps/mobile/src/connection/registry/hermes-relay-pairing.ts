import { canonicalizeOfficialRelayUrl } from '../../../../../packages/bridge-core/src/official-relay';
import { withPairingRejection } from '../../services/pairing-rejection';
import { resolveOfficialRelayEnvironment } from '../../services/relay-environment';
import { pairingRequest } from '../../services/pairing-request';

type HermesPairClaimResponse = {
  bridgeId?: string;
  relayUrl?: string;
  clientToken?: string;
  displayName?: string | null;
  region?: string;
  error?: { code?: string; message?: string };
};

export type HermesRelayPairingClaimResult = {
  bridgeId: string;
  relayUrl: string;
  clientToken: string;
  displayName: string | null;
  region: string | null;
};

export const HermesRelayPairingService = {
  async claim(input: {
    serverUrl: string;
    bridgeId: string;
    accessCode: string;
    clientLabel?: string | null;
  }): Promise<HermesRelayPairingClaimResult> {
    return claimHermesRelay('/v1/hermes/pair/claim', input.serverUrl, {
      bridgeId: input.bridgeId,
      accessCode: input.accessCode,
      clientLabel: input.clientLabel ?? null,
    });
  },

  async claimCode(input: {
    serverUrl: string;
    pairingCode: string;
    clientLabel?: string | null;
  }): Promise<HermesRelayPairingClaimResult> {
    return claimHermesRelay('/v1/hermes/pair/claim-code', input.serverUrl, {
      accessCode: input.pairingCode.trim().toUpperCase(),
      clientLabel: input.clientLabel ?? null,
    });
  },
};

async function claimHermesRelay(
  path: '/v1/hermes/pair/claim' | '/v1/hermes/pair/claim-code',
  serverUrl: string,
  body: Record<string, unknown>,
): Promise<HermesRelayPairingClaimResult> {
  return pairingRequest(async (signal, receivedResponse) => {
    const response = await fetch(`${normalizeHttpBase(serverUrl)}${path}`, {
      signal,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
    });

    receivedResponse(response.status);
    if (!response.ok) {
      throw await toRelayError(response, 'Failed to claim Hermes Relay pairing code.');
    }

    const payload = await response.json() as HermesPairClaimResponse;
    const bridgeId = payload.bridgeId?.trim() ?? '';
    const relayUrl = payload.relayUrl?.trim() ?? '';
    const clientToken = payload.clientToken?.trim() ?? '';
    if (!bridgeId || !relayUrl || !clientToken) {
      throw new Error('Hermes pairing response missing relay connection fields.');
    }

    return {
      bridgeId,
      relayUrl,
      clientToken,
      displayName: typeof payload.displayName === 'string' ? payload.displayName : null,
      region: typeof payload.region === 'string' ? payload.region : null,
    };
  }, { backend: 'hermes', transport: 'relay', operation: path.endsWith('claim-code') ? 'pair_claim_code' : 'pair_claim',
    environment: resolveOfficialRelayEnvironment(serverUrl) ?? 'custom' });
}

function normalizeHttpBase(url: string): string {
  const trimmed = canonicalizeOfficialRelayUrl(url.trim());
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed.replace(/\/+$/, '');
  }
  if (trimmed.startsWith('ws://')) return `http://${trimmed.slice('ws://'.length)}`.replace(/\/+$/, '');
  if (trimmed.startsWith('wss://')) return `https://${trimmed.slice('wss://'.length)}`.replace(/\/+$/, '');
  return `https://${trimmed}`.replace(/\/+$/, '');
}

async function toRelayError(response: Response, fallbackMessage: string): Promise<Error> {
  try {
    const payload = await response.json() as { error?: { code?: string; message?: string } };
    const code = payload.error?.code?.trim();
    const message = payload.error?.message?.trim();
    const friendly = code ? toFriendlyPairingMessage(code, message) : null;
    if (friendly) {
      return withPairingRejection(new Error(friendly), payload);
    }
    if (code || message) {
      return withPairingRejection(new Error([code, message].filter(Boolean).join(': ')), payload);
    }
  } catch {
    // Keep fallback message.
  }
  return new Error(fallbackMessage);
}

function toFriendlyPairingMessage(code: string, message?: string): string | null {
  switch (code) {
    case 'ACCESS_CODE_EXPIRED':
      return 'This Hermes Relay QR code has expired. Generate a new QR code in Clawket Bridge and try again.';
    case 'ACCESS_CODE_REQUIRED':
      return 'This Hermes Relay QR code has already been used. Generate a new QR code in Clawket Bridge and try again.';
    case 'UNAUTHORIZED':
      if (message?.toLowerCase().includes('access code')) {
        return 'This Hermes Relay QR code is invalid. Generate a new QR code in Clawket Bridge and try again.';
      }
      return null;
    default:
      return null;
  }
}
