import { useCallback } from 'react';
import * as Clipboard from 'expo-clipboard';
import { StackActions } from '@react-navigation/native';
import { forgetConversationSends } from '../chat/sendRecovery';
import { getConnectionRuntime } from '../connection';
import { resetSessionHistory } from '../connection/session-reset';
import type { RootStackParamList } from '../navigation/root-stack';
import type { SessionPanelAction, SessionPanelRow } from '../screens/SessionPanel';
import { FreshSessions } from '../services/fresh-sessions';
import { SessionPreferencesService } from '../services/session-preferences';
import { isGraceActive } from '../utils/pro';
import { isMainConversation } from '../utils/session-preview';
import { useAppServices } from './services-context';

/** What the session panel does to a conversation, and the export it leads to. */
export function useClassicSessions() {
  const {
    canAccessConnection,
    canAccessRosterAgent,
    classic: { manualSessions, pendingExport, sessionPanelRef, setExportTarget, setSessionPanelVisible, setThreadContext },
    connections,
    entitlement,
    isPro,
    presentPaywall,
    rootNavigationRef,
    setPinnedSessionKeys,
    trackManualScreen,
  } = useAppServices();

  const handleSessionPanelVisibilityChange = useCallback((visible: boolean) => {
    setSessionPanelVisible(visible);
    setExportTarget(null);
    if (visible) trackManualScreen('SessionPanel');
  }, [trackManualScreen]);

  const canExportSession = useCallback((row: SessionPanelRow): boolean => {
    if (!canAccessRosterAgent(row.connectionId, row.agentId)) return false;
    const agent = connections.roster.find(group => group.connection.id === row.connectionId)
      ?.agents.find(item => item.agent.agentId === row.agentId)?.agent;
    if (!agent) return false;
    return isPro || isGraceActive(entitlement)
      || (agent.entryMode === 'sessions' && row.source === 'bridge')
      || manualSessions.some(item => item.connectionId === row.connectionId && item.agentId === row.agentId && item.key === row.key)
      || isMainConversation({ sessionKey: row.key, mainSessionKey: agent.mainSessionKey, kind: row.kind });
  }, [canAccessRosterAgent, connections.roster, isPro, entitlement, manualSessions]);

  const handleSessionAction = useCallback(async (
    row: SessionPanelRow,
    action: SessionPanelAction,
    payload?: { title: string },
  ) => {
    if (!canAccessRosterAgent(row.connectionId, row.agentId)) {
      presentPaywall(canAccessConnection(row.connectionId) ? 'agents' : 'gatewayConnections');
      return;
    }
    if (action === 'copy_id') {
      if (row.sessionId) await Clipboard.setStringAsync(row.sessionId);
      return;
    }
    // Any explicit action (rename, pin, export, delete) means this session is no longer an abandoned new one.
    FreshSessions.settle(row.connectionId, row.agentId, row.key);
    if (action === 'export') {
      if (connections.activeAdapter?.connection.id !== row.connectionId) return;
      if (!canExportSession(row)) {
        presentPaywall('sessionHistory', () => setExportTarget(row));
        return;
      }
      pendingExport.current = row;
      sessionPanelRef.current?.close();
      return;
    }
    if (action === 'pin') {
      const scope = `${row.connectionId}:${row.agentId}`;
      const keys = await SessionPreferencesService.togglePinnedSession(
        row.connectionId,
        row.agentId,
        row.key,
      );
      setPinnedSessionKeys((current) => ({ ...current, [scope]: keys }));
      return;
    }
    const adapter = getConnectionRuntime().getAdapter(row.connectionId);
    if (!adapter) return;
    if (action === 'rename' && payload?.title) {
      await adapter.patchSession?.(row.key, { title: payload.title });
    }
    if (action === 'archive') {
      if (!adapter.archiveSession || !adapter.capabilities.sessionArchive) throw new Error('Archive unavailable');
      await adapter.archiveSession(row.key, !row.archived);
    }
    if (action === 'reset') await resetSessionHistory(adapter, row.agentId, row.key);
    if (action === 'delete') {
      await adapter.deleteSession?.(row.key);
      forgetConversationSends(row.connectionId, row.key);
      await SessionPreferencesService.clearSession(row.connectionId, row.agentId, row.key);
    }
    await getConnectionRuntime().refreshRoster();
    if (action === 'delete' || (action === 'archive' && !row.archived)) {
      const current = rootNavigationRef.getCurrentRoute();
      const params = current?.name === 'Thread' ? current.params as RootStackParamList['Thread'] : undefined;
      const agent = getConnectionRuntime().getSnapshot().roster.find(group => group.connection.id === row.connectionId)
        ?.agents.find(item => item.agent.agentId === row.agentId)?.agent;
      if (params?.connectionId === row.connectionId && params.sessionKey === row.key) {
        // A deleted conversation cannot stay on screen: a sessions-first Agent returns to its picker,
        // every other Agent to its main conversation (device review 2026-09-27: Hermes kept showing
        // the deleted session's messages under a plain "Hermes" header).
        const fallback = agent?.entryMode === 'sessions' ? '' : agent?.mainSessionKey;
        if (fallback !== undefined) {
          sessionPanelRef.current?.close();
          rootNavigationRef.dispatch(StackActions.replace('Thread', { ...params, sessionKey: fallback }));
          if (fallback) setThreadContext((context) => (context?.connectionId === row.connectionId && context.sessionKey === row.key
            ? { ...context, sessionKey: fallback }
            : context));
        }
      }
    }
  }, [canAccessConnection, canAccessRosterAgent, presentPaywall, connections.activeAdapter, canExportSession]);

  const handleSessionPanelAfterClose = useCallback(() => {
    const target = pendingExport.current;
    pendingExport.current = null;
    if (target && connections.activeAdapter?.connection.id === target.connectionId && canExportSession(target)) setExportTarget(target);
  }, [connections.activeAdapter, canExportSession]);

  return { canExportSession, handleSessionAction, handleSessionPanelAfterClose, handleSessionPanelVisibilityChange };
}
