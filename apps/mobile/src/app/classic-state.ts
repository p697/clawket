import { useEffect, useRef, useState } from 'react';
import type { AgentAdapter } from '@clawket/agent-protocol';
import type { RootStackParamList } from '../navigation/root-stack';
import type { SessionPanelHandle, SessionPanelRow } from '../screens/SessionPanel';
import { useManualSessions } from '../services/manual-sessions';

/**
 * Shared native surfaces for both interfaces: its session panel, chat export and open Thread.
 * AppServices holds it because automatic review waits for these surfaces, and because
 * these effects run among its own on every connection change.
 */
export function useClassicState(activeAdapter: AgentAdapter | null) {
  const sessionPanelRef = useRef<SessionPanelHandle>(null);
  const [sessionPanelVisible, setSessionPanelVisible] = useState(false);
  const [archivesVisible, setArchivesVisible] = useState(false);
  const [rosterReviewBusy, setRosterReviewBusy] = useState(false);
  const [exportTarget, setExportTarget] = useState<SessionPanelRow | null>(null);
  const pendingExport = useRef<SessionPanelRow | null>(null);
  useEffect(() => { pendingExport.current = null; }, [activeAdapter]);
  const manualSessions = useManualSessions();
  useEffect(() => { setExportTarget(null); }, [activeAdapter]);
  const [threadContext, setThreadContext] = useState<RootStackParamList['Thread'] | null>(null);
  return {
    sessionPanelRef,
    sessionPanelVisible,
    setSessionPanelVisible,
    archivesVisible,
    setArchivesVisible,
    rosterReviewBusy,
    setRosterReviewBusy,
    exportTarget,
    setExportTarget,
    pendingExport,
    manualSessions,
    threadContext,
    setThreadContext,
  };
}

export type ClassicState = Readonly<ReturnType<typeof useClassicState>>;
