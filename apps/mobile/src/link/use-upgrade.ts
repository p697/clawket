import AsyncStorage from '@react-native-async-storage/async-storage';
import type { FromHost, Up } from '@clawket/inbox';
import { useEffect, useRef } from 'react';
import { getConnectionRuntime } from '../connection';
import { sourceIdOf } from '../inbox-source/ids';
import { Upgrades } from './upgrade';
import { phoneVault } from './vault';

const upgrades = new Upgrades(phoneVault, AsyncStorage);
type Verification = Extract<Up, { t: 'link/checked' }>;

/** An opportunity only when the existing active Bridge is ready. It never causes a connection or a watcher. */
export function useUpgrade(activeId: string | null, device: string, send: (m: FromHost) => void) {
  const waiting = useRef<{ id: string; result: (state: Verification['state']) => void } | undefined>(undefined);
  useEffect(() => {
    if (!activeId) return;
    const runtime = getConnectionRuntime();
    const adapter = runtime.getAdapter(activeId);
    const operations = adapter?.linkUpgrade;
    if (!adapter || !operations) return;
    const generation = runtime.generationOf(activeId);
    let stopped = false;
    const current = () => !stopped && runtime.getAdapter(activeId) === adapter &&
      runtime.generationOf(activeId) === generation && adapter.linkUpgrade === operations;
    void upgrades.run({
      source: sourceIdOf(activeId), agent: adapter.connection.backendKind, device, operations, current,
      verify: link => new Promise(resolve => {
        if (!current()) return resolve('later');
        const timer = setTimeout(() => result('later'), 45_000);
        function result(state: Verification['state']) {
          clearTimeout(timer);
          if (waiting.current?.result === result) waiting.current = undefined;
          resolve(state);
        }
        waiting.current = { id: link.id, result };
        send({ t: 'link/check', link });
      }),
    }).catch(() => undefined);
    return () => {
      stopped = true;
      waiting.current?.result('later');
    };
  }, [activeId, device, send]);
  return (m: Up) => {
    if (m.t !== 'link/checked') return false;
    if (m.id === waiting.current?.id) waiting.current.result(m.state);
    return true;
  };
}
