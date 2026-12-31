import { useEffect, useState } from 'react';
import type { ConnectionOutage } from './reachability';

/** A reconnect that finishes within this time was routine: nothing is said about it. */
export const OUTAGE_QUIET_MS = 3_000;

/**
 * The outage worth showing. One that was already there when the screen opened
 * is news to the reader and shows at once; one that starts while reading waits.
 */
export function useSettledOutage(outage: ConnectionOutage | null, scope: string): ConnectionOutage | null {
  const down = outage !== null;
  const known = outage !== null && outage.kind !== 'connecting';
  const [settled, setSettled] = useState(() => ({ scope, value: known }));
  useEffect(() => {
    if (!down) {
      setSettled(previous => previous.value || previous.scope !== scope ? { scope, value: false } : previous);
      return undefined;
    }
    const timer = setTimeout(() => setSettled({ scope, value: true }), OUTAGE_QUIET_MS);
    return () => clearTimeout(timer);
  }, [down, scope]);
  return settled.scope === scope && settled.value ? outage : null;
}
