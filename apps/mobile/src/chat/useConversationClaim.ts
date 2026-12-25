import { useEffect, useState, useSyncExternalStore } from 'react';
import { claimConversation, onConversationOwnerChange, type ConversationClaim } from './conversation-owner';

/** The claim of a mounted Thread, or null while another one delivers this conversation. */
export function useConversationClaim(scopeKey: string | null): ConversationClaim | null {
  const [claim, setClaim] = useState<ConversationClaim | null>(null);
  useEffect(() => {
    if (!scopeKey) return;
    const mine = claimConversation(scopeKey, 'thread');
    setClaim(mine);
    return () => mine.release();
  }, [scopeKey]);
  const owns = useSyncExternalStore(onConversationOwnerChange, () => claim?.owns() ?? false);
  return owns ? claim : null;
}
