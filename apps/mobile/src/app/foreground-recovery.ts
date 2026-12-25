import { useEffect, useRef } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import type { AgentAdapter } from '@clawket/agent-protocol';
import { getConnectionRuntime, type ConnectionRuntimeSnapshot } from '../connection';
import { logAppTelemetry } from '../services/app-telemetry';
import { FOREGROUND_PROBE_TIMEOUT_MS, shouldProbeGatewayOnForegroundResume } from '../services/foregroundReconnectPolicy';
import { observeNetworkRecovery } from '../services/networkRecoveryObserver';

/** Tells the connection runtime about network changes and returns to the foreground. */
export function useForegroundRecovery({ connections, activeAdapter, setForegroundEpoch }: Readonly<{
  connections: ConnectionRuntimeSnapshot;
  activeAdapter: AgentAdapter | null;
  setForegroundEpoch: React.Dispatch<React.SetStateAction<number>>;
}>): void {
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const backgroundedAtRef = useRef<number | null>(null);

  useEffect(() => observeNetworkRecovery(hint => {
    getConnectionRuntime().observeNetworkState(hint);
  }), []);

  // Ask the coordinator to verify the only live transport after foreground resume.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;
      logAppTelemetry('app_lifecycle', 'app_state_change', {
        prevState,
        nextState,
        hasGatewayConfig: Boolean(connections.activeConnectionId),
        connectionState: connections.activeState,
      });

      getConnectionRuntime().setAppActive(nextState === 'active');
      if (nextState === 'background' || nextState === 'inactive') {
        backgroundedAtRef.current = Date.now();
        return;
      }
      if (nextState !== 'active' || prevState === 'active') return;
      if (!connections.activeConnectionId || !activeAdapter) return;

      const awayMs = backgroundedAtRef.current ? Date.now() - backgroundedAtRef.current : 0;
      backgroundedAtRef.current = null;
      setForegroundEpoch((prev) => prev + 1);
      const state = connections.activeState;
      const shouldProbe = shouldProbeGatewayOnForegroundResume({
        platformOs: Platform.OS,
        awayMs,
        connectionState: state,
      });
      logAppTelemetry('app_lifecycle', 'foreground_resume', {
        prevState,
        awayMs,
        connectionState: state,
        shouldProbe,
      });
      if (shouldProbe) {
        void getConnectionRuntime().probeActive(FOREGROUND_PROBE_TIMEOUT_MS, 'foreground');
      }
    });
    return () => sub.remove();
  }, [activeAdapter, connections.activeConnectionId, connections.activeState]);
}
