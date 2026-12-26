import React, { useCallback } from 'react';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { getConnectionRuntime } from '../connection';
import type { RootStackParamList } from '../navigation/root-stack';
import {
  renameRosterSession,
  resolveRosterCreateAgentTarget,
  RosterController,
  RosterView,
  type RosterDisplayRow,
  type RosterViewProps,
} from '../screens/Roster';
import { analyticsEvents } from '../services/analytics/events';
import { SessionPreferencesService } from '../services/session-preferences';
import { canCreateAgent as canCreateProAgent, isGraceActive } from '../utils/pro';
import { useAppServices } from './services-context';

/** The list of Agents and conversations, as a page or as the sidebar beside a chat. */
export function useClassicRoster(removeConnectionAndExit: (connectionId: string) => Promise<void>) {
  const {
    activeAdapter,
    activeRouteName,
    activeCapabilities,
    agentPreferences,
    canAccessConnection,
    canAccessRosterAgent,
    canAddSettingsConnection,
    cancelReviewOpportunity,
    classic,
    connections,
    currentAgentId,
    entitlement,
    isPro,
    pinnedSessionKeys,
    presentPaywall,
    rosterGraceBanner,
    setAgentPreferences,
    setCurrentAgentId,
    setPinnedSessionKeys,
  } = useAppServices();
  const { manualSessions, setRosterReviewBusy, threadContext } = classic;

  const handleToggleRosterAgentPinned = useCallback(async (row: RosterDisplayRow) => {
    if (!canAccessRosterAgent(row.connectionId, row.agentId)) {
      presentPaywall(canAccessConnection(row.connectionId) ? 'agents' : 'gatewayConnections');
      return;
    }
    const scope = `${row.connectionId}:${row.agentId}`;
    const preferences = await SessionPreferencesService.toggleAgentPinned(
      row.connectionId,
      row.agentId,
    );
    setAgentPreferences((current) => ({ ...current, [scope]: preferences }));
    analyticsEvents.rosterPinToggled({
      action: row.agentPinned ? 'unpin' : 'pin',
      kind: 'agent',
    });
  }, [canAccessConnection, canAccessRosterAgent, presentPaywall]);

  const handleRosterSessionUnpin = useCallback(async (row: RosterDisplayRow) => {
    if (!canAccessRosterAgent(row.connectionId, row.agentId)) {
      presentPaywall(canAccessConnection(row.connectionId) ? 'agents' : 'gatewayConnections');
      return;
    }
    const scope = `${row.connectionId}:${row.agentId}`;
    const keys = await SessionPreferencesService.setPinnedSession(
      row.connectionId,
      row.agentId,
      row.sessionKey,
      false,
    );
    setPinnedSessionKeys((current) => ({ ...current, [scope]: keys }));
    analyticsEvents.rosterPinToggled({ action: 'unpin', kind: 'session' });
  }, [canAccessConnection, canAccessRosterAgent, presentPaywall]);

  const handleRosterSessionRename = useCallback(async (
    row: RosterDisplayRow,
    title: string,
  ) => {
    if (!canAccessRosterAgent(row.connectionId, row.agentId)) {
      presentPaywall(canAccessConnection(row.connectionId) ? 'agents' : 'gatewayConnections');
      return;
    }
    const adapter = getConnectionRuntime().getAdapter(row.connectionId);
    await renameRosterSession({
      adapter,
      row,
      title,
      refreshRoster: () => getConnectionRuntime().refreshRoster(),
    });
  }, [canAccessConnection, canAccessRosterAgent, presentPaywall]);

  const handleRosterConnectionRemove = useCallback(async (row: RosterDisplayRow) => {
    await removeConnectionAndExit(row.connectionId);
  }, [removeConnectionAndExit]);

  return (
    navigation: Pick<NativeStackNavigationProp<RootStackParamList>, 'navigate'>,
    presentation: 'page' | 'sidebar' = 'page',
    children: (props: RosterViewProps) => React.ReactNode = (props) => <RosterView {...props} />,
  ) => (
    <RosterController
      children={children}
      onReviewInteraction={cancelReviewOpportunity}
      onReviewBusyChange={setRosterReviewBusy}
      presentation={presentation}
      selectedThread={activeRouteName === 'Thread' ? threadContext ?? undefined : undefined}
      onManageActiveConnection={(connectionId) => navigation.navigate('Connection', { connectionId })}
      pinnedSessionKeys={pinnedSessionKeys}
      agentPreferences={agentPreferences}
      canAccessAgent={canAccessRosterAgent}
      graceBanner={rosterGraceBanner}
      manualSessions={manualSessions}
      sessionHistoryGraceActive={isGraceActive(entitlement)}
      canCreateAgent={activeCapabilities.agentCreate === true
        && Boolean(activeAdapter?.management?.agents?.create)}
      addConnectionLocked={!canAddSettingsConnection}
      canRenamePinnedSession={connections.activeState === 'ready'
        && activeCapabilities.sessionRename === true
        && Boolean(activeAdapter?.patchSession)}
      isPro={isPro}
      onOpenAccount={() => navigation.navigate('AccountSettings')}
      onSearch={() => navigation.navigate('Search')}
      onAdd={() => {
        if (!canAddSettingsConnection) {
          presentPaywall('gatewayConnections', () => {
            navigation.navigate('Onboarding', { presentation: 'modal' });
          });
          return;
        }
        navigation.navigate('Onboarding', { presentation: 'modal' });
      }}
      onChatCreated={scope => {
        if (!canAccessRosterAgent(scope.connectionId, scope.agentId)) return;
        setCurrentAgentId(scope.agentId);
        navigation.navigate('Thread', { ...scope, from: 'roster' });
      }}
      onCreateAgent={() => {
        const target = resolveRosterCreateAgentTarget({
          activeConnectionId: connections.activeConnectionId,
          currentAgentId,
          roster: connections.roster,
        });
        if (!target) return;
        const openCreateAgent = () => navigation.navigate('AgentSettingsSection', {
          connectionId: target.connectionId,
          agentId: target.agentId,
          section: 'identity',
          action: 'create-agent',
        });
        if (!canCreateProAgent(entitlement)) {
          presentPaywall('agents', openCreateAgent);
          return;
        }
        openCreateAgent();
      }}
      onCreateAgentLocked={() => {
        const target = resolveRosterCreateAgentTarget({
          activeConnectionId: connections.activeConnectionId,
          currentAgentId,
          roster: connections.roster,
        });
        presentPaywall('agents', target ? () => {
          navigation.navigate('AgentSettingsSection', {
            connectionId: target.connectionId,
            agentId: target.agentId,
            section: 'identity',
            action: 'create-agent',
          });
        } : undefined);
      }}
      onOpenRow={(row: RosterDisplayRow) => {
        analyticsEvents.rosterRowOpened({
          kind: row.kind,
          unread: row.unreadCount > 0,
          attention: Boolean(row.attention),
          locked: row.locked,
          cached: row.cached,
        });
        if (!canAccessRosterAgent(row.connectionId, row.agentId)) {
          presentPaywall(
            canAccessConnection(row.connectionId) ? 'agents' : 'gatewayConnections',
            () => navigation.navigate('Thread', {
              connectionId: row.connectionId,
              agentId: row.agentId,
              sessionKey: row.sessionKey,
              from: 'roster',
            }),
          );
          return;
        }
        navigation.navigate('Thread', {
          connectionId: row.connectionId,
          agentId: row.agentId,
          sessionKey: row.sessionKey,
          from: 'roster',
        });
      }}
      onOpenLockedRow={(row: RosterDisplayRow) => {
        analyticsEvents.rosterRowOpened({
          kind: row.kind,
          unread: row.unreadCount > 0,
          attention: Boolean(row.attention),
          locked: true,
          cached: row.cached,
        });
        presentPaywall(
          canAccessConnection(row.connectionId) ? 'agents' : 'gatewayConnections',
          () => navigation.navigate('Thread', {
            connectionId: row.connectionId,
            agentId: row.agentId,
            sessionKey: row.sessionKey,
            from: 'roster',
          }),
        );
      }}
      onToggleAgentPinned={handleToggleRosterAgentPinned}
      onManageConnection={(row) => navigation.navigate('Connection', { connectionId: row.connectionId })}
      onRemoveConnection={handleRosterConnectionRemove}
      onUnpinSession={handleRosterSessionUnpin}
      onRenameSession={handleRosterSessionRename}
      onGraceAction={() => presentPaywall('settingsMembershipPreview', undefined, 'grace_banner')}
      onOpenPro={() => presentPaywall('settingsMembershipPreview', undefined, 'pro_badge')}
    />
  );
}
