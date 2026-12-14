import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import {
  buildHermesRelayPairingQrPayload, buildPairingQrPayload, buildPairingSessionDraft,
  canonicalizeOfficialRelayUrl, officialRelayEndpoints, securePairingCodeKeyHex,
} from '@clawket/bridge-core';
import type { CodexRelayConfig } from '@clawket/bridge-runtime';
import { agentLabels } from '../agent-inventory.js';
import { DesktopError, type Backend } from './transport.js';
import type { GatewayOwners } from './gateway-owner.js';
import type { Config, OwnedBridge } from './runtime.js';

export type Invitation = { qr: string; code?: string; expiresAt?: string };

export function readLocalFile(name: string) {
  const file = join(homedir(), '.clawket', name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 256 * 1024) throw new DesktopError('unverified');
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function validateOfficialRelay(backend: Backend, config: CodexRelayConfig): void {
  const expected = officialRelayEndpoints(backend);
  if (!config.gatewayId || !config.relaySecret
    || canonicalizeOfficialRelayUrl(config.relayUrl, backend, 'production') !== expected.relayUrl
    || (config.registryUrl && canonicalizeOfficialRelayUrl(config.registryUrl, backend, 'production').replace(/\/$/, '') !== expected.registryUrl)) {
    throw new DesktopError('unsupported');
  }
}

export async function restoreRelay(backend: Backend, owner: OwnedBridge): Promise<void> {
  const config = owner.config.relay;
  if (!config) return;
  validateOfficialRelay(backend, config);
  await owner.relayReady(config);
}

async function post(url: string, body: object) {
  const result = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!result.ok) {
    await result.body?.cancel();
    throw new DesktopError('pairing_unavailable');
  }
  return await result.json() as Record<string, unknown>;
}

/** Reuse the running CLI's identity without restarting it or modifying its files. */
export async function invite(backend: Backend, config?: Config, owner?: OwnedBridge, gateways?: GatewayOwners): Promise<Invitation> {
  const { registryUrl } = officialRelayEndpoints(backend);
  const hermes = backend === 'hermes';
  const base = registryUrl + (hermes ? '/v1/hermes/pair' : '/v1/pair');
  const key = hermes ? 'bridgeId' : 'gatewayId';
  let previous = config?.relay;
  let displayName = config?.displayName;
  const gateway = hermes || backend === 'openclaw' ? backend : undefined;
  const managed = gateway && gateways && !gateways.useCli(gateway);
  if (managed) {
    previous = gateways.previous(gateway);
    displayName = hermes ? 'Hermes' : 'OpenClaw';
  } else if (hermes || backend === 'openclaw') {
    const saved = readLocalFile(hermes ? 'hermes-relay.json' : 'bridge-cli.json');
    previous = { registryUrl: saved.serverUrl, gatewayId: saved[key], relayUrl: saved.relayUrl, relaySecret: saved.relaySecret };
    displayName = saved.displayName;
  } else {
    displayName ||= agentLabels[backend] + (config && !config.device ? ' · ' + basename(config.project) : '');
  }
  if (previous) validateOfficialRelay(backend, previous);
  else if (!owner && !managed) throw new DesktopError('unsupported');
  const answer = previous
    ? await post(base + '/access-code', { [key]: previous.gatewayId, relaySecret: previous.relaySecret, displayName })
    : await post(base + '/register', { displayName });
  const gatewayId = answer[key];
  const { accessCode, relayUrl, accessCodeExpiresAt } = answer;
  const relaySecret = previous?.relaySecret ?? answer.relaySecret;
  if (typeof gatewayId !== 'string' || !gatewayId || previous && previous.gatewayId !== gatewayId
    || typeof accessCode !== 'string' || !accessCode || typeof relayUrl !== 'string'
    || typeof relaySecret !== 'string' || !relaySecret) throw new DesktopError('pairing_unavailable');
  const next = { registryUrl, gatewayId, relaySecret, relayUrl };
  validateOfficialRelay(backend, next);
  const expiresAt = typeof accessCodeExpiresAt === 'string' ? accessCodeExpiresAt : undefined;
  if (managed) await gateways.ready(gateway, next);
  if (hermes) return { qr: buildHermesRelayPairingQrPayload({ server: registryUrl, bridgeId: gatewayId,
    accessCode, displayName, relayUrl }), expiresAt };
  // Relay bootstrap deliberately omits any reusable Gateway token or password.
  const qr = backend === 'openclaw'
    ? buildPairingQrPayload({ server: registryUrl, gatewayId, accessCode, displayName })
    : JSON.stringify({ v: 2, k: 'cp', b: backend, s: registryUrl, g: gatewayId, a: accessCode, n: displayName });
  if (!owner) return { qr, expiresAt };
  if (owner.config.relay) delete owner.config.relay.invitation;
  await owner.relayReady(next);
  const draft = buildPairingSessionDraft({ gatewayId, relaySecret, qrPayload: qr });
  try {
    const response = await post(base + '/session', draft.request);
    const { sessionId, capabilities } = response;
    if (Array.isArray(capabilities) && capabilities.includes('pairing.secure-short-code.v2')
      && typeof sessionId === 'string' && /^ps_[a-f0-9]{64}$/.test(sessionId)
      && typeof response.expiresAt === 'string' && Date.parse(response.expiresAt) > Date.now()) {
      owner.config.relay!.invitation = { sessionId, expiresAt: response.expiresAt, qrPayload: qr,
        codeKeyHex: securePairingCodeKeyHex(draft.shortPairingCode), attempts: 0 };
      return { qr, code: draft.shortPairingCode, expiresAt: response.expiresAt };
    }
  } catch { /* Old Registry or session endpoint unavailable. The QR remains valid. */ }
  return { qr, expiresAt };
}
