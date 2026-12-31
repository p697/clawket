import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Whether anything was ever said in an assistant's main conversation on this
 * phone. The opening suggestions belong to that first minute only: a reset
 * conversation is empty again, but it is not a first meeting.
 */
const PREFIX = 'clawket.firstMinute.v1::';
const spokenScopes = new Set<string>();
const scopeKey = (connectionId: string, agentId: string) => `${PREFIX}${connectionId}::${agentId}`;

export const FirstMinute = {
  async spoken(connectionId: string, agentId: string): Promise<boolean> {
    const key = scopeKey(connectionId, agentId);
    if (spokenScopes.has(key)) return true;
    const stored = await AsyncStorage.getItem(key).catch(() => null);
    if (stored) spokenScopes.add(key);
    return stored !== null;
  },
  markSpoken(connectionId: string, agentId: string): void {
    const key = scopeKey(connectionId, agentId);
    if (spokenScopes.has(key)) return;
    spokenScopes.add(key);
    void AsyncStorage.setItem(key, '1').catch(() => undefined);
  },
  async clearConnection(connectionId: string): Promise<void> {
    const prefix = `${PREFIX}${connectionId}::`;
    for (const key of [...spokenScopes]) if (key.startsWith(prefix)) spokenScopes.delete(key);
    const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix));
    if (keys.length > 0) await AsyncStorage.multiRemove(keys);
  },
};

export type FirstMinuteState = 'loading' | 'new' | 'over';

export function useFirstMinute({ connectionId, agentId, enabled, spoken }: Readonly<{
  connectionId: string;
  agentId: string;
  enabled: boolean;
  /** The conversation shows a message now. */
  spoken: boolean;
}>): FirstMinuteState {
  const scope = scopeKey(connectionId, agentId);
  const [known, setKnown] = useState<{ scope: string; state: FirstMinuteState }>({ scope, state: 'loading' });
  useEffect(() => {
    if (!enabled) return undefined;
    if (spoken) {
      FirstMinute.markSpoken(connectionId, agentId);
      setKnown({ scope, state: 'over' });
      return undefined;
    }
    let cancelled = false;
    void FirstMinute.spoken(connectionId, agentId).then(over => {
      if (!cancelled) setKnown({ scope, state: over ? 'over' : 'new' });
    });
    return () => { cancelled = true; };
  }, [agentId, connectionId, enabled, scope, spoken]);
  return known.scope === scope ? known.state : 'loading';
}
