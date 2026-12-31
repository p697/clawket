import { buildPairingSessionDraft, sameRelayRegistry, securePairingCodeKeyHex, unlessGone } from '@clawket/bridge-core';

type SavedRelay = { registryUrl?: string; relayUrl: string; gatewayId: string; relaySecret: string; invitation?: AgentInvitation };
type Registration = { gatewayId: string; relaySecret: string; relayUrl: string; accessCode: string };
export type AgentInvitation = { sessionId: string; codeKeyHex: string; qrPayload: string; expiresAt: string; attempts: number };

class RegistryError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

export async function postRegistry<T>(name: string, url: string, body: object): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000), redirect: 'error' });
  if (!response.ok) {
    let code: string | undefined;
    try { code = (await response.json() as { error?: { code?: string } })?.error?.code; } catch { /* An HTML or empty error page. */ }
    throw new RegistryError(`${name} Registry returned HTTP ${response.status}`, response.status, typeof code === 'string' ? code : undefined);
  }
  return response.json() as Promise<T>;
}

const isGone = (error: unknown) => error instanceof RegistryError && error.status === 404 && error.code === 'GATEWAY_NOT_FOUND';

/**
 * Asks for a new access code for the saved registration. Returns null only when the Registry twice
 * says that registration does not exist: replacing a good one would disconnect every paired phone.
 */
export async function refreshAgentAccessCode<T extends { accessCode: string }>(
  name: string, registryUrl: string, saved: { gatewayId: string; relaySecret: string }, extra: object = {}, confirmMs?: number,
): Promise<T | null> {
  const ask = () => postRegistry<T>(name, `${registryUrl.replace(/\/$/, '')}/v1/pair/access-code`, { gatewayId: saved.gatewayId, relaySecret: saved.relaySecret, ...extra });
  return unlessGone(ask, isGone, confirmMs);
}

/** Keeps the saved registration while the same Registry still knows it, and registers again otherwise. */
export async function registerAgent(input: {
  name: string; registryUrl: string; previous?: SavedRelay; displayName: string;
  /** Older saved pairings keep the name the phone already shows. */
  renameOnRefresh?: boolean; confirmMs?: number;
}): Promise<Registration> {
  const { name, registryUrl, previous, displayName } = input;
  const previousRegistry = previous?.registryUrl ?? (() => { try { return JSON.parse(previous?.invitation?.qrPayload ?? '{}').s; } catch { return undefined; } })();
  const refreshed = previous && sameRelayRegistry(previousRegistry, registryUrl)
    ? await refreshAgentAccessCode<{ accessCode: string }>(name, registryUrl, previous, input.renameOnRefresh === false ? {} : { displayName }, input.confirmMs)
    : null;
  const registered = previous && refreshed
    ? { ...previous, ...refreshed }
    : await postRegistry<Registration>(name, `${registryUrl.replace(/\/$/, '')}/v1/pair/register`, { displayName });
  if (!registered.gatewayId || !registered.relaySecret || !registered.relayUrl || !registered.accessCode) throw new Error(`Invalid ${name} registration`);
  return registered;
}

/** Null when this Registry offers no six-digit code; the QR code still works. */
export async function inviteAgent(name: string, registryUrl: string, registered: Registration, qrPayload: string,
): Promise<{ invitation: AgentInvitation; code: string; link: string | null; linkOnly: string | null } | null> {
  const draft = buildPairingSessionDraft({ gatewayId: registered.gatewayId, relaySecret: registered.relaySecret, qrPayload });
  const session = await postRegistry<{ sessionId: string; expiresAt: string; pairingUrl?: string; capabilities?: string[] }>(
    name, `${registryUrl.replace(/\/$/, '')}/v1/pair/session`, draft.request);
  if (!session.capabilities?.includes('pairing.secure-short-code.v2') || !/^ps_[a-f0-9]{64}$/.test(session.sessionId) || !Number.isFinite(Date.parse(session.expiresAt))) return null;
  return {
    code: draft.shortPairingCode,
    link: invitationLink(session.pairingUrl, draft.linkSecret, draft.shortPairingCode),
    linkOnly: invitationLink(session.pairingUrl, draft.linkSecret),
    invitation: { sessionId: session.sessionId, expiresAt: session.expiresAt, codeKeyHex: securePairingCodeKeyHex(draft.shortPairingCode), qrPayload, attempts: 0 },
  };
}

function invitationLink(pairingUrl: unknown, linkSecret: string, code?: string): string | null {
  if (typeof pairingUrl !== 'string') return null;
  try {
    const url = new URL(pairingUrl);
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) return null;
    // The secret stays in the fragment, which a browser never sends to the Registry.
    url.hash = new URLSearchParams({ k: linkSecret, ...(code ? { c: code } : {}) }).toString();
    return url.toString();
  } catch { return null; }
}
