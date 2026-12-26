import React, { useCallback } from 'react';
import { I18nManager, Text, View } from 'react-native';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { NavigationContainer } from '@react-navigation/native';
import { StatusBar } from 'expo-status-bar';
import { getConnectionRuntime } from '../connection';
import { liveRecipient, readyForChat } from '../connection/pairing/chat-recipient';
import { resolveConnectedThreadTarget } from '../connection/session-scope';
import { ConversationArchiveSheet } from '../features/sharing/ConversationArchiveSheet';
import { ConversationExportSheet } from '../features/sharing/ConversationExportSheet';
import { AdaptiveWorkspace } from '../navigation/AdaptiveWorkspace';
import { firstChatStack, type StartupThreadTarget } from '../navigation/launch-paywall';
import { findAgentChatReturnIndex, type RootStackParamList } from '../navigation/root-stack';
import type { OnboardingConnectedResult } from '../screens/Onboarding/OnboardingRoute';
import { RosterView, type RosterViewProps } from '../screens/Roster';
import { SearchScreen } from '../screens/Search';
import { SessionPanelHost } from '../screens/SessionPanel';
import { createSessionForPresentation } from '../screens/SessionPanel/create-session';
import { ThreadScreen } from '../screens/Thread';
import { useAppTheme } from '../theme';
import { FontSize, Space } from '../theme/tokens';
import { IPAD_CHAT_MAX_WIDTH } from '../utils/ipad-layout';
import { getRuntimePlatform } from '../utils/platform';
import { isGraceActive } from '../utils/pro';
import { useClassicRoster } from './classic-roster';
import { useClassicSessions } from './classic-sessions';
import {
  renderClosingPages,
  renderPairingPages,
  renderSettingsPages,
  RootStack,
  type NativePageActions,
} from './native-pages';
import { normalizePaywallFeature } from './paywall';
import { useAppServices } from './services-context';
import { AnnouncementSheet, IncomingShares } from './shared-sheets';

/** The 3.x interface. It runs no effect of its own: everything that must keep running is in AppServices. */
export function ClassicApp(): React.JSX.Element {
  return <PhoneNavigator />;
}

/** Both interfaces use the same native stack. In the new interface its root lets the page underneath through. */
export function PhoneNavigator({ overClient = false }: { overClient?: boolean }): React.JSX.Element {
  const services = useAppServices();
  const {
    activeRouteName,
    announcementPresentation,
    canAccessConnection,
    canAccessRosterAgent,
    classic,
    connections,
    currentAgentId,
    entitlement,
    handleNavigationReady,
    handleNavigationStateChange,
    launchState,
    mainSessionKey,
    navigationReady,
    navigationTheme,
    paywallVisible,
    pinnedSessionKeys,
    presentPaywall,
    rootNavigationRef,
    setCurrentAgentId,
    setPendingAutoOpen,
    translate,
  } = services;
  const {
    exportTarget, manualSessions, sessionPanelRef, setExportTarget, setThreadContext, threadContext,
  } = classic;
  const { theme } = useAppTheme();

  const removeConnectionAndExit = useCallback(async (connectionId: string) => {
    const runtime = getConnectionRuntime();
    const removed = await runtime.removeConnection(connectionId);
    if (!removed || !rootNavigationRef.isReady()) return;
    // Removed connection routes cannot remain in the back stack.
    rootNavigationRef.reset({
      index: 0,
      routes: runtime.getSnapshot().connections.length === 0
        ? [{ name: 'Onboarding', params: { presentation: 'root' } }]
        : [{ name: 'Roster' }],
    });
  }, [rootNavigationRef]);

  const renderRoster = useClassicRoster(removeConnectionAndExit);
  const {
    canExportSession, handleSessionAction, handleSessionPanelAfterClose, handleSessionPanelVisibilityChange,
  } = useClassicSessions();

  const completeOnboardingConnection = (
    result: OnboardingConnectedResult,
    entry?: 'direct',
  ) => {
    const { connectionId, backendKind, reviewedChat } = result;
    const runtime = getConnectionRuntime();
    const latest = runtime.getSnapshot();
    const group = latest.roster.find(row => row.connection.id === connectionId);
    const target: StartupThreadTarget = {
      connectionId, from: 'onboarding',
      ...resolveConnectedThreadTarget(backendKind, group?.agents.map(row => row.agent)),
    };
    // A direct handshake may name its own live destination. Never infer a
    // recipient for a desktop ticket which had none when it was reviewed.
    const recipient = entry === 'direct' && readyForChat(latest, result)
      ? liveRecipient(latest, result) : reviewedChat;
    const stack = recipient && latest === connections && latest.activeConnectionId === connectionId
      && navigationReady && !paywallVisible && !announcementPresentation
      && canAccessRosterAgent(connectionId, target.agentId)
      ? firstChatStack(launchState, target, recipient) : undefined;
    setCurrentAgentId(target.agentId);
    setPendingAutoOpen(stack ? null : target);
    if (stack) runtime.markLaunchPaywallShown();
    rootNavigationRef.reset(stack ?? { index: 0, routes: [{ name: 'Roster' }] });
  };

  const pageActions: NativePageActions = {
    completeOnboardingConnection,
    continueAgentChat: (navigation, connectionId, agent) => {
      const state = navigation.getState();
      const previous = findAgentChatReturnIndex(state, connectionId, agent.agentId);
      if (previous >= 0) navigation.pop(state.index - previous);
      else navigation.navigate('Thread', { connectionId, agentId: agent.agentId, sessionKey: agent.mainSessionKey, from: 'roster' });
    },
    removeConnectionAndExit,
    showFirstRun: () => {
      if (rootNavigationRef.isReady()) {
        rootNavigationRef.reset({
          index: 0,
          routes: [{ name: 'Onboarding', params: { presentation: 'root' } }],
        });
      }
    },
  };

  const initialRoute = overClient || connections.connections.length > 0 ? 'Roster' : 'Onboarding';
  const renderStack = (wideRoster: boolean, rosterViewProps?: RosterViewProps) => (
        <RootStack.Navigator
          initialRouteName={initialRoute}
          screenOptions={({ route }) => ({
            headerShown: false,
            contentStyle: { backgroundColor: overClient && route.name === 'Roster' ? 'transparent' : theme.colors.canvas,
              ...(getRuntimePlatform() === 'ios' && !['Thread', 'Roster', 'Paywall'].includes(route.name)
                ? { maxWidth: IPAD_CHAT_MAX_WIDTH, width: '100%', alignSelf: 'center' } : {}),
            },
          })}
        >
          {renderPairingPages(services, pageActions)}
          <RootStack.Screen name="Roster">
            {({ navigation }) => overClient ? <View /> : wideRoster ? (
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: Space.lg }}>
                <Text style={{ color: theme.colors.inkSecondary, fontSize: FontSize.body }}>{rosterViewProps?.filters && rosterViewProps.filters.active !== 'agents'
                  ? translate('Select a chat', { ns: 'common' })
                  : translate('Select an Agent', { ns: 'common' })}</Text>
              </View>
            ) : rosterViewProps ? <RosterView {...rosterViewProps} selectedThread={undefined} /> : renderRoster(navigation)}
          </RootStack.Screen>
          <RootStack.Screen name="Thread">
            {(props) => (
              <ThreadScreen
                {...props}
                canAccessAgent={canAccessRosterAgent}
                manualSessions={manualSessions}
                onSessionAction={handleSessionAction}
                onSessionPanelAfterClose={handleSessionPanelAfterClose}
                pinnedSessionKeys={pinnedSessionKeys}
                sessionHistoryGraceActive={isGraceActive(entitlement)}
                locked={!canAccessRosterAgent(
                  props.route.params.connectionId,
                  props.route.params.agentId,
                )}
                lockedReason={canAccessConnection(props.route.params.connectionId)
                  ? 'agents'
                  : 'gatewayConnections'}
                onOpenSessionPanel={() => {
                  if (!canAccessRosterAgent(
                    props.route.params.connectionId,
                    props.route.params.agentId,
                  )) {
                    presentPaywall(
                      canAccessConnection(props.route.params.connectionId)
                        ? 'agents'
                        : 'gatewayConnections',
                      () => {
                        sessionPanelRef.current?.open(props.route.params);
                      },
                    );
                    return;
                  }
                  sessionPanelRef.current?.open(props.route.params);
                }}
                onOpenRunSession={(sessionKey, agentId) => {
                  const targetAgentId = agentId ?? props.route.params.agentId;
                  if (!canAccessRosterAgent(props.route.params.connectionId, targetAgentId)) {
                    presentPaywall(
                      canAccessConnection(props.route.params.connectionId)
                        ? 'agents'
                        : 'gatewayConnections',
                      () => {
                        const target: RootStackParamList['Thread'] = {
                          connectionId: props.route.params.connectionId,
                          agentId: targetAgentId,
                          sessionKey,
                          from: 'panel',
                        };
                        setThreadContext(target);
                        setCurrentAgentId(target.agentId);
                        props.navigation.push('Thread', target);
                      },
                    );
                    return;
                  }
                  const target: RootStackParamList['Thread'] = {
                    connectionId: props.route.params.connectionId,
                    agentId: targetAgentId,
                    sessionKey,
                    from: 'panel',
                  };
                  setThreadContext(target);
                  setCurrentAgentId(target.agentId);
                  props.navigation.push('Thread', target);
                }}
                onOpenRunLogs={(_sessionKey, agentId) => {
                  props.navigation.push('AgentSettingsSection', {
                    connectionId: props.route.params.connectionId,
                    agentId: agentId ?? props.route.params.agentId,
                    section: 'logs',
                  });
                }}
                onThreadOpened={setThreadContext}
              />
            )}
          </RootStack.Screen>
          {renderSettingsPages(services, pageActions)}
          <RootStack.Screen name="Search">
            {(props) => (
              <SearchScreen
                {...props}
                sessionHistoryGraceActive={isGraceActive(entitlement)}
                resolveThreadLockedReason={(connectionId, agentId) => {
                  if (!canAccessConnection(connectionId)) return 'gatewayConnections';
                  if (!canAccessRosterAgent(connectionId, agentId)) return 'agents';
                  return null;
                }}
                onOpenPaywall={(reason, onContinue) => presentPaywall(
                  normalizePaywallFeature(reason),
                  onContinue,
                )}
              />
            )}
          </RootStack.Screen>
          {renderClosingPages(services)}
        </RootStack.Navigator>
  );
  const renderWorkspace = (rosterViewProps?: RosterViewProps) => (
    <AdaptiveWorkspace
      routeName={activeRouteName ?? initialRoute}
      selectionKey={threadContext ? `${threadContext.connectionId}:${threadContext.sessionKey}` : undefined}
      roster={rosterViewProps ? <RosterView {...rosterViewProps} /> : renderRoster(rootNavigationRef, 'sidebar')}
    >
      {(wideRoster) => renderStack(wideRoster, rosterViewProps)}
    </AdaptiveWorkspace>
  );

  return (
    <NavigationContainer
      ref={rootNavigationRef}
      theme={overClient
        ? { ...navigationTheme, colors: { ...navigationTheme.colors, background: 'transparent' } }
        : navigationTheme}
      direction={I18nManager.isRTL ? 'rtl' : 'ltr'}
      onReady={handleNavigationReady}
      onStateChange={handleNavigationStateChange}
    >
      <BottomSheetModalProvider>
        <StatusBar style={theme.scheme === 'dark' ? 'light' : 'dark'} />
        {overClient ? (
          // On Android a pointerEvents change can flatten this view and detach the
          // screen stack while FragmentManager is still opening the first native page.
          <View
            style={{ flex: 1 }}
            collapsable={getRuntimePlatform() !== 'android'}
            pointerEvents={!activeRouteName || activeRouteName === 'Roster' ? 'none' : 'auto'}
          >
            {getRuntimePlatform() === 'ios'
              ? <AdaptiveWorkspace routeName={activeRouteName ?? initialRoute} roster={null}>{renderStack}</AdaptiveWorkspace>
              : renderStack(false)}
          </View>
        ) : getRuntimePlatform() === 'ios'
          ? renderRoster(rootNavigationRef, 'sidebar', renderWorkspace)
          : renderWorkspace()}
        <AnnouncementSheet />
        <SessionPanelHost
          ref={sessionPanelRef}
          onVisibilityChange={handleSessionPanelVisibilityChange}
          pinnedSessionKeys={pinnedSessionKeys}
          currentAgentId={threadContext?.agentId ?? currentAgentId}
          currentSessionKey={threadContext?.sessionKey ?? mainSessionKey}
          permissionDenied={threadContext
            ? !canAccessRosterAgent(threadContext.connectionId, threadContext.agentId)
            : false}
          onSelectSession={(row) => {
            if (!canAccessRosterAgent(row.connectionId, row.agentId)) {
              presentPaywall(
                canAccessConnection(row.connectionId) ? 'agents' : 'gatewayConnections',
                () => {
                  const params: RootStackParamList['Thread'] = {
                    connectionId: row.connectionId,
                    agentId: row.agentId,
                    sessionKey: row.key,
                    from: 'panel',
                  };
                  setThreadContext(params);
                  setCurrentAgentId(row.agentId);
                  if (rootNavigationRef.isReady()) rootNavigationRef.navigate('Thread', params);
                },
              );
              return;
            }
            const params: RootStackParamList['Thread'] = {
              connectionId: row.connectionId,
              agentId: row.agentId,
              sessionKey: row.key,
              from: 'panel',
            };
            setThreadContext(params);
            setCurrentAgentId(row.agentId);
            if (rootNavigationRef.isReady()) rootNavigationRef.navigate('Thread', params);
          }}
          onCreateSession={async (agent, projectId, canPresent) => {
            const create = async () => {
              if (!canPresent()) return false;
              const adapter = connections.activeAdapter;
              if (adapter?.connection.id !== agent.connectionId || !adapter.capabilities.sessionCreate || !adapter.createSession) throw new Error('Session creation unavailable');
              return createSessionForPresentation(adapter, agent.agentId, projectId,
                () => canPresent() && getConnectionRuntime().getSnapshot().activeAdapter === adapter && rootNavigationRef.isReady(),
                (session) => {
                  const params: RootStackParamList['Thread'] = { connectionId: agent.connectionId, agentId: agent.agentId, sessionKey: session.key, from: 'panel' };
                  setThreadContext(params); setCurrentAgentId(agent.agentId);
                  rootNavigationRef.navigate('Thread', params);
                });
            };
            if (!canAccessRosterAgent(agent.connectionId, agent.agentId)) {
              presentPaywall(canAccessConnection(agent.connectionId) ? 'agents' : 'gatewayConnections', async () => {
                if (await create() && canPresent()) sessionPanelRef.current?.close();
              });
              return false;
            } else return await create() ? undefined : false;
          }}
          onSessionAction={handleSessionAction}
          onAfterClose={handleSessionPanelAfterClose}
          onOpenPermission={() => presentPaywall(
            threadContext && !canAccessConnection(threadContext.connectionId)
              ? 'gatewayConnections'
              : 'agents',
          )}
          onOpenAgentProfile={(agent) => {
            const open = () => {
              if (rootNavigationRef.isReady()) {
                rootNavigationRef.navigate('AgentSettings', { connectionId: agent.connectionId, agentId: agent.agentId });
              }
            };
            if (!canAccessRosterAgent(agent.connectionId, agent.agentId)) {
              presentPaywall(canAccessConnection(agent.connectionId) ? 'agents' : 'gatewayConnections', open);
            } else open();
          }}
        />
        {overClient && classic.archivesVisible && (
          <ConversationArchiveSheet visible suspended={paywallVisible} isPro={services.isPro}
            onClose={() => classic.setArchivesVisible(false)} onRequirePro={action => presentPaywall('archiveTools', action)} />
        )}
        <ConversationExportSheet target={exportTarget && !paywallVisible && canExportSession(exportTarget) ? exportTarget : null}
          adapter={connections.activeAdapter?.connection.id === exportTarget?.connectionId ? connections.activeAdapter : null}
          onClose={() => setExportTarget(null)} />
        <IncomingShares
          onConnect={() => rootNavigationRef.navigate('Onboarding', { presentation: 'modal' })}
          onOpen={(agent, shareId) => {
            rootNavigationRef.navigate('Thread', {
              connectionId: agent.connectionId, agentId: agent.agentId, sessionKey: agent.mainSessionKey, from: 'deeplink', shareId,
            });
          }}
        />
      </BottomSheetModalProvider>
    </NavigationContainer>
  );
}
