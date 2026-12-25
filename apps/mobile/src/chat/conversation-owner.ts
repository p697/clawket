/** `thread`: a native conversation on screen. `source`: the connection's 4.0 source. */
export type ConversationOwner = 'thread' | 'source';

export type ConversationClaim = Readonly<{
  scopeKey: string;
  /** Whether this one delivers now. Ask right before each delivery: a claim made later may have taken over. */
  owns(): boolean;
  release(): void;
}>;

const claims = new Map<string, readonly ConversationClaim[]>();
const threads = new WeakSet<ConversationClaim>();
const listeners = new Set<() => void>();

/**
 * Two may be there for one conversation, and both see the same queue. Exactly one
 * delivers it: the mounted Thread opened last, or the source while there is none.
 */
export function claimConversation(scopeKey: string, owner: ConversationOwner): ConversationClaim {
  const claim: ConversationClaim = {
    scopeKey,
    owns: () => holder(scopeKey) === claim,
    release() {
      const left = (claims.get(scopeKey) ?? []).filter(other => other !== claim);
      if (left.length) claims.set(scopeKey, left);
      else claims.delete(scopeKey);
      changed();
    },
  };
  if (owner === 'thread') threads.add(claim);
  claims.set(scopeKey, [...claims.get(scopeKey) ?? [], claim]);
  changed();
  return claim;
}

export function onConversationOwnerChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function holder(scopeKey: string): ConversationClaim | undefined {
  const all = claims.get(scopeKey) ?? [];
  return all.findLast(claim => threads.has(claim)) ?? all.at(-1);
}

function changed(): void {
  for (const listener of [...listeners]) listener();
}
