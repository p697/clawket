import {
  LINK_OFFER_METHOD, LINK_JOIN_METHOD, parseLinkOffer, parseLinkJoined,
  type LinkFailure, type LinkUpgradeOperations,
} from '@clawket/agent-protocol';

const unavailable: LinkFailure = { ok: false, reason: 'unavailable' };

/** The old connection carries only authenticated public information, never a private key or an invitation code. */
export function linkOperations(request: (method: string, params: Record<string, unknown>) => Promise<unknown>): LinkUpgradeOperations {
  return {
    async offer() {
      const result = await request(LINK_OFFER_METHOD, { v: 1 });
      const reply = parseLinkJoined(result);
      return parseLinkOffer(result) ?? (reply && !reply.ok ? reply : unavailable);
    },
    async join(params) {
      return parseLinkJoined(await request(LINK_JOIN_METHOD, { ...params })) ?? unavailable;
    },
  };
}
