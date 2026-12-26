import {
  LINK_JOIN_METHOD, LINK_OFFER_METHOD, parseLinkJoin, type LinkFailure, type LinkJoin, type LinkJoined, type LinkOffer,
} from '@clawket/agent-protocol';

export { LINK_UPGRADE_CAPABILITY, LINK_JOIN_METHOD, LINK_OFFER_METHOD } from '@clawket/agent-protocol';
export type { LinkAgent, LinkFailure, LinkJoin, LinkJoined, LinkOffer } from '@clawket/agent-protocol';

export interface LinkAuthority { write: boolean; approve: boolean }

/** CLI injection. Scope comes from the saved 3.x pairing, before any phone data is inspected. */
export interface LinkUpgradeControl {
  available(): boolean;
  upgrade(phone?: LinkJoin, authority?: LinkAuthority): Promise<LinkOffer | LinkJoined>;
}

export function isLinkMethod(method: unknown): boolean {
  return method === LINK_OFFER_METHOD || method === LINK_JOIN_METHOD;
}

export function upgradeHealth(control?: LinkUpgradeControl): { linkUpgrade?: 1 } {
  return control?.available() ? { linkUpgrade: 1 } : {};
}

export async function handleUpgrade(
  control: LinkUpgradeControl | undefined, method: string, params: unknown, authority?: LinkAuthority,
): Promise<LinkOffer | LinkJoined> {
  const unavailable: LinkFailure = { ok: false, reason: 'unavailable' };
  if (!control) return unavailable;
  if (!control.available()) return { ok: false, reason: 'disabled' };
  if (!params || (params as { v?: unknown }).v !== 1 || !isLinkMethod(method)) return unavailable;
  const phone = method === LINK_JOIN_METHOD ? parseLinkJoin(params) : undefined;
  if (method === LINK_JOIN_METHOD && !phone) return unavailable;
  try { return await control.upgrade(phone, authority); }
  catch { return unavailable; }
}
