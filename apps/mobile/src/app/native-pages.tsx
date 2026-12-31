import React from 'react';
import { createNativeStackNavigator, type NativeStackNavigationProp } from '@react-navigation/native-stack';
import { resolveCapabilities, type AgentDescriptor } from '@clawket/agent-protocol';
import { getConnectionRuntime } from '../connection';
import { BridgeUpgradeScreen } from '../features/app-updates/BridgeUpgradeScreen';
import type { RootStackParamList } from '../navigation/root-stack';
import {
  AccountSettingsScreen,
  AccountSettingsSectionScreen,
  ChatAppearanceScreen,
  HelpCenterScreen,
  ReleaseNotesHistoryScreen,
} from '../screens/AccountSettings';
import { DesignSystemScreen } from '../screens/AccountSettings/DesignSystemScreen';
import {
  AgentSettingsRouteLoading,
  AgentSettingsScreen,
  AgentSettingsSectionScreen,
  type AgentSettingsSectionActionResolver,
} from '../screens/AgentSettings';
import { ConnectionScreen } from '../screens/Connection/ConnectionScreen';
import { ConnectionsScreen } from '../screens/Connection/ConnectionsScreen';
import { WebAccessScreen } from '../screens/Connection/WebAccessScreen';
import { OnboardingRoute, type OnboardingConnectedResult } from '../screens/Onboarding/OnboardingRoute';
import { OpenClawDirectRoute } from '../screens/Onboarding/OpenClawDirectRoute';
import { MessageDetailScreen } from '../screens/Search';
import { analyticsEvents } from '../services/analytics/events';
import { ACCOUNT_ACTION_SECTION, handleAccountSectionAction } from './account-actions';
import { normalizePaywallFeature, PaywallRouteBridge, resolveAgentPaywallFeature } from './paywall';
import type { AppServices } from './services-context';

export const RootStack = createNativeStackNavigator<RootStackParamList>();

/** Where the shared pages lead back to; each interface has its own answer. */
export type NativePageActions = Readonly<{
  completeOnboardingConnection: (result: OnboardingConnectedResult, entry?: 'direct') => void;
  continueAgentChat: (
    navigation: NativeStackNavigationProp<RootStackParamList>,
    connectionId: string,
    agent: AgentDescriptor,
  ) => void;
  removeConnectionAndExit: (connectionId: string) => Promise<void>;
  showFirstRun: () => void;
}>;

// Connection lifecycle moved to the shared Connection route; section rows resolve nothing here yet.
const resolveAgentSettingsAction: AgentSettingsSectionActionResolver = async () => {};

/** Resume or explicitly reconnect; a free user's second connection meets the paywall first. */
async function resumeConnection(
  { canAccessConnection, presentPaywall }: AppServices,
  connectionId: string,
  reconnect = false,
): Promise<void> {
  const runtime = getConnectionRuntime();
  const action = () => reconnect ? runtime.reconnectConnection(connectionId) : runtime.activate(connectionId);
  if (!canAccessConnection(connectionId)) {
    presentPaywall('gatewayConnections', async () => { await action(); });
    return;
  }
  await action();
}

// A navigator only accepts Screen elements, so the shared pages are functions that return them, not
// components. They come in groups because an interface puts its own screens between them.

export function renderPairingPages({ bridgeRelease, presentPaywall }: AppServices, actions: NativePageActions): React.JSX.Element {
  return (
    <>
      <RootStack.Screen name="Onboarding">
        {(props) => (
          <OnboardingRoute
            {...props}
            onViewed={() => analyticsEvents.onboardingViewed({
              source: props.route.params?.presentation === 'modal'
                ? 'add_connection'
                : 'first_run',
            })}
            publishedVersion={bridgeRelease.release?.version}
            onDoorwayChosen={(choice) => analyticsEvents.onboardingDoorwayChosen({ choice })}
            onPairingCodeSubmitted={(backend) => analyticsEvents.pairingCodeSubmitted({ length_ok: true, backend })}
            onShared={(what, backend) => analyticsEvents.onboardingShared({ what, backend: backend ?? 'unconfigured' })}
            onDocsOpened={(backend, target) => analyticsEvents.onboardingDocsOpened({ backend, target })}
            onInstallGuideOpened={(backend) => analyticsEvents.onboardingInstallGuideOpened({ backend })}
            onAgentPromptCopied={(backend) => analyticsEvents.onboardingAgentPromptCopied({ backend })}
            onPlatformChosen={(backend, source) => analyticsEvents.onboardingPlatformChosen({ backend, source })}
            onCommandCopied={(command, backend) => analyticsEvents.onboardingCommandCopied({ backend, command })}
            onScanQrTapped={(kind) => analyticsEvents.gatewayScanQrTapped({
              entry: kind === 'any' ? 'any' : 'backend',
              backend: kind === 'any' ? 'unconfigured' : kind,
              source: props.route.params?.presentation === 'modal'
                ? 'add_connection'
                : 'first_run',
            })}
            onPairingFailed={({ backendKind, method, reason }) => analyticsEvents.onboardingPairingFailed({
              backend: backendKind, method, reason,
            })}
            onOpenPaywall={(reason, onContinue) => presentPaywall(reason, onContinue)}
            onConnected={actions.completeOnboardingConnection}
          />
        )}
      </RootStack.Screen>
      <RootStack.Screen name="OpenClawDirect">
        {(props) => <OpenClawDirectRoute {...props} onConnected={(result) => actions.completeOnboardingConnection(result, 'direct')}
          onOpenPaywall={presentPaywall} />}
      </RootStack.Screen>
    </>
  );
}

export function renderSettingsPages(services: AppServices, actions: NativePageActions): React.JSX.Element {
  const {
    accountSettingsLabels,
    accountSettingsStatus,
    bridgeRelease,
    bridgeRemoteUpdate,
    bridgeUpgradeIds,
    bridgeVersions,
    canAccessConnection,
    canAccessRosterAgent,
    canAddSettingsConnection,
    checkBridgeRelease,
    connections,
    debugMode,
    isPro,
    onDebugToggle,
    presentPaywall,
    remoteUpdateConnectionId,
    resolveConnectionFreeSlot,
    restorePurchases,
    setCurrentAppIcon,
    settingsConnections,
    simulateFreeAccount,
    switchToFreeConnection,
  } = services;
  return (
    <>
      <RootStack.Screen name="AgentSettings">
        {({ navigation, route }) => {
          const group = connections.roster.find((candidate) => (
            candidate.connection.id === route.params.connectionId
          ));
          const connection = connections.connections.find((candidate) => (
            candidate.id === route.params.connectionId
          )) ?? group?.connection;
          const agent = group?.agents.find((candidate) => (
            candidate.agent.agentId === route.params.agentId
          ))?.agent ?? null;
          const adapter = connections.activeConnectionId === route.params.connectionId
            ? connections.activeAdapter
            : null;
          if (!connection) {
            return <AgentSettingsRouteLoading onBack={navigation.goBack} />;
          }
          const permissionDenied = Boolean(agent && !canAccessRosterAgent(
            connection.id,
            agent.agentId,
          ));
          return (
            <AgentSettingsScreen
              adapter={adapter}
              connection={connection}
              agent={agent}
              agentCount={group?.agents.length}
              reconnecting={adapter !== null && connections.recovering}
              capabilities={adapter?.capabilities ?? resolveCapabilities(connection.backendKind)}
              isPro={isPro}
              permissionDenied={permissionDenied}
              onBack={navigation.goBack}
              onContinueChat={() => {
                if (!agent) return;
                actions.continueAgentChat(navigation, connection.id, agent);
              }}
              onNavigate={(name, params) => {
                if (params.section === 'connection') navigation.navigate('Connection', { connectionId: params.connectionId });
                else navigation.navigate(name, params);
              }}
              onOpenPro={(section, onContinue) => presentPaywall(
                permissionDenied
                  ? (canAccessConnection(connection.id) ? 'agents' : 'gatewayConnections')
                  : resolveAgentPaywallFeature(section),
                onContinue,
              )}
              onRetry={() => {
                if (!canAccessRosterAgent(connection.id, agent?.agentId ?? route.params.agentId)) {
                  presentPaywall(
                    canAccessConnection(connection.id) ? 'agents' : 'gatewayConnections',
                    async () => {
                      await getConnectionRuntime().activate(connection.id);
                      await getConnectionRuntime().probeActive();
                    },
                  );
                  return;
                }
                void getConnectionRuntime().activate(connection.id)
                  .then(() => getConnectionRuntime().probeActive());
              }}
              onRefresh={async () => {
                // Locked agents keep the paywall on the explicit Retry action, not the pull.
                if (permissionDenied) return;
                const runtime = getConnectionRuntime();
                await runtime.activate(connection.id);
                await Promise.all([runtime.refreshRoster(), runtime.probeActive()]);
              }}
            />
          );
        }}
      </RootStack.Screen>
      <RootStack.Screen name="AgentSettingsSection">
        {(props) => {
          const permissionDenied = !canAccessRosterAgent(
            props.route.params.connectionId,
            props.route.params.agentId,
          );
          return (
            <AgentSettingsSectionScreen
              {...props}
              isPro={isPro}
              permissionDenied={permissionDenied}
              resolveAction={resolveAgentSettingsAction}
              onOpenPaywall={(reason, onContinue) => presentPaywall(
                permissionDenied
                  ? (canAccessConnection(props.route.params.connectionId)
                    ? 'agents'
                    : 'gatewayConnections')
                  : normalizePaywallFeature(reason),
                onContinue,
              )}
            />
          );
        }}
      </RootStack.Screen>
      <RootStack.Screen name="WebAccess">
        {({ navigation }) => <WebAccessScreen onBack={navigation.goBack} />}
      </RootStack.Screen>
      <RootStack.Screen name="Connections">
        {({ navigation }) => <ConnectionsScreen onBack={navigation.goBack}
          onAdd={() => navigation.navigate('Onboarding', { presentation: 'modal' })}
          onOpen={(connectionId) => navigation.navigate('Connection', { connectionId })}
          onPause={(connectionId) => getConnectionRuntime().pauseConnection(connectionId)}
          onResume={(connectionId) => resumeConnection(services, connectionId)}
          onReconnect={(connectionId) => resumeConnection(services, connectionId, true)}
          onRemove={actions.removeConnectionAndExit} />}
      </RootStack.Screen>
      <RootStack.Screen name="DesignSystem">
        {({ navigation }) => <DesignSystemScreen onBack={navigation.goBack} />}
      </RootStack.Screen>
      <RootStack.Screen name="BridgeUpgrade" listeners={{ focus: checkBridgeRelease, blur: bridgeRemoteUpdate.dismissFinished }}>
        {({ navigation }) => <BridgeUpgradeScreen onBack={navigation.goBack} connections={connections.connections} versions={bridgeVersions} outdatedIds={bridgeUpgradeIds} {...bridgeRelease} onCheck={checkBridgeRelease} onOpenConnection={(connectionId) => navigation.navigate('Connection', { connectionId })}
          remoteUpdate={{
            available: Boolean(remoteUpdateConnectionId && connections.activeState === 'ready' && bridgeUpgradeIds.includes(remoteUpdateConnectionId) && connections.activeAdapter?.bridgeUpdate),
            connectionLabel: connections.connections.find(connection => connection.id === remoteUpdateConnectionId)?.label ?? '',
            view: bridgeRemoteUpdate.view,
            onStart: () => { if (remoteUpdateConnectionId) void bridgeRemoteUpdate.start(remoteUpdateConnectionId); },
          }} />}
      </RootStack.Screen>
      <RootStack.Screen name="Connection">
        {({ navigation, route }) => {
          const connection = connections.connections.find((item) => item.id === route.params.connectionId);
          if (!connection) return <AgentSettingsRouteLoading onBack={navigation.goBack} />;
          const runtime = getConnectionRuntime();
          const freeSlot = resolveConnectionFreeSlot(connection.id);
          return <ConnectionScreen connection={connection}
            active={connections.activeConnectionId === connection.id}
            state={connections.activeConnectionId === connection.id ? connections.activeState : 'idle'}
            watching={connections.watchedConnections?.some((item) => item.connectionId === connection.id)}
            paused={connections.pausedConnectionIds?.includes(connection.id) ?? false}
            agentNames={connections.roster.find((group) => group.connection.id === connection.id)?.agents.map(({ agent }) => agent.name) ?? []}
            details={connections.connectionDetails[connection.id]}
            onUpgradeBridge={bridgeUpgradeIds.includes(connection.id) ? () => navigation.navigate('BridgeUpgrade', undefined, { pop: true }) : undefined}
            {...(freeSlot ? { freeSlot, onUseAsFreeConnection: () => switchToFreeConnection(connection.id) } : {})}
            onBack={navigation.goBack} onReconnect={() => resumeConnection(services, connection.id, true)} onResume={() => resumeConnection(services, connection.id)}
            onPause={() => runtime.pauseConnection(connection.id)}
            onRename={(label) => runtime.renameConnection(connection.id, label)}
            onRemove={() => actions.removeConnectionAndExit(connection.id)} />;
        }}
      </RootStack.Screen>
      <RootStack.Screen name="AccountSettings" listeners={{ focus: checkBridgeRelease }}>
        {({ navigation }) => (
          <AccountSettingsScreen
            onOpenWeb={() => navigation.navigate('WebAccess')}
            onUpgradeBridge={() => navigation.navigate('BridgeUpgrade')} bridgeUpdateAvailable={bridgeUpgradeIds.length > 0}
            status={accountSettingsStatus}
            connections={settingsConnections}
            labels={accountSettingsLabels}
            isPro={isPro}
            canAddConnection={canAddSettingsConnection}
            debugMode={debugMode}
            onBack={navigation.goBack}
            onOpenSection={(section) => section === 'connections' ? navigation.navigate('Connections') : navigation.navigate('AccountSettingsSection', { section })}
            onRetry={() => { void getConnectionRuntime().probeActive(); }}
            onOpenAction={(action) => {
              if (action === 'view-pro') {
                presentPaywall('settingsMembershipPreview', undefined, 'membership_card');
                return;
              }
              if (action === 'restore-purchases') {
                void restorePurchases();
                return;
              }
              if (action === 'add-connection') {
                navigation.navigate('Onboarding', { presentation: 'modal' });
                return;
              }
              if (action === 'chat-appearance') {
                navigation.navigate('ChatAppearance');
                return;
              }
              const section = ACCOUNT_ACTION_SECTION[action];
              if (section) navigation.navigate('AccountSettingsSection', { section });
            }}
            onOpenConnection={(connectionId) => {
              navigation.navigate('Connection', { connectionId });
            }}
            onOpenPaywall={(reason, onContinue) => presentPaywall(
              normalizePaywallFeature(reason),
              onContinue,
            )}
            onPreferenceChanged={(preference, value) => {
              if (preference === 'app-icon' && (value === 'default' || value === 'black')) {
                setCurrentAppIcon(value);
              }
            }}
            onDebugModeChange={onDebugToggle}
          />
        )}
      </RootStack.Screen>
      <RootStack.Screen name="AccountSettingsSection">
        {({ navigation, route }) => (
          <AccountSettingsSectionScreen
            section={route.params.section}
            data={{
              isPro,
              canAddConnection: canAddSettingsConnection,
              debugMode,
              simulateFreeAccount,
              labels: accountSettingsLabels,
            }}
            onBack={navigation.goBack}
            onRetry={() => { void getConnectionRuntime().probeActive(); }}
            onAction={(request) => handleAccountSectionAction(services, request, navigation, actions.showFirstRun)}
            onOpenPaywall={(reason, onContinue) => presentPaywall(
              normalizePaywallFeature(reason),
              onContinue,
            )}
          />
        )}
      </RootStack.Screen>
      <RootStack.Screen name="HelpCenter">
        {({ navigation }) => <HelpCenterScreen onBack={navigation.goBack} />}
      </RootStack.Screen>
      <RootStack.Screen name="ChatAppearance">
        {({ navigation }) => (
          <ChatAppearanceScreen onBack={navigation.goBack} />
        )}
      </RootStack.Screen>
      <RootStack.Screen name="ReleaseNotes">
        {({ navigation }) => (
          <ReleaseNotesHistoryScreen onBack={navigation.goBack} />
        )}
      </RootStack.Screen>
    </>
  );
}

export function renderClosingPages({ canAccessConnection, canAccessRosterAgent }: AppServices): React.JSX.Element {
  return (
    <>
      <RootStack.Screen name="MessageDetail">
        {(props) => <MessageDetailScreen {...props} resolveThreadLockedReason={(connectionId, agentId) => {
          if (!canAccessConnection(connectionId)) return 'gatewayConnections';
          if (!canAccessRosterAgent(connectionId, agentId)) return 'agents';
          return null;
        }} />}
      </RootStack.Screen>
      <RootStack.Screen
        name="Paywall"
        component={PaywallRouteBridge}
        options={{ presentation: 'fullScreenModal', gestureEnabled: true }}
      />
    </>
  );
}
