import { isLinkSlot } from '../link/slot-id';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import {
  createNavigationContainerRef,
  DarkTheme as NavigationDarkTheme,
  DefaultTheme as NavigationDefaultTheme,
  type NavigationState,
  type Theme as NavigationTheme,
} from '@react-navigation/native';
import {
  CAPABILITY_KEYS,
  resolveCapabilities,
  resolveGlobalMainSessionKey,
  type Capabilities,
} from '@clawket/agent-protocol';
import { useTranslation } from 'react-i18next';
import { DeepLinkConfirmationModal } from '../components/DeepLinkConfirmationModal';
import { GlobalLoadingOverlay } from '../components/ui';
import { Companion } from '../components/ui/Companion';
import { getConnectionRuntime, useConnections } from '../connection';
import { resolveMainSessionKey } from '../connection/session-scope';
import { AppContextProvider } from '../contexts/AppContext';
import { GatewayScannerProvider } from '../contexts/GatewayScannerContext';
import { GlobalLoadingOverlayProvider, useGlobalLoadingOverlay } from '../contexts/GlobalLoadingOverlayContext';
import { NodeCameraCaptureProvider } from '../contexts/NodeCameraCaptureContext';
import { useProPaywall } from '../contexts/ProPaywallContext';
import { newerVersion, usesBridge } from '../features/app-updates/bridge-release';
import { useBridgeRelease } from '../features/app-updates/useBridgeRelease';
import { useBridgeRemoteUpdate } from '../features/app-updates/useBridgeRemoteUpdate';
import { useBridgeUpgrade } from '../features/app-updates/useBridgeUpgrade';
import { useBridgeVersions } from '../features/app-updates/useBridgeVersions';
import { useAutomaticAppReview } from '../hooks/useAutomaticAppReview';
import {
  useDeepLinkHandler,
  type DeepLinkConfirmationRequest,
  type DeepLinkDeps,
} from '../hooks/useDeepLinkHandler';
import { usePostHogIdentity } from '../hooks/usePostHogIdentity';
import { usePostHogScreenTracking } from '../hooks/usePostHogScreenTracking';
import {
  findPendingApprovalTarget,
  isApprovalScanFresh,
  resolveStartupNavigation,
  type StartupThreadTarget,
} from '../navigation/launch-paywall';
import type { RootStackParamList } from '../navigation/root-stack';
import { loadAgentAvatars } from '../services/agent-avatar';
import { getCurrentAppIconAsync, type AppIconVariant } from '../services/app-icon';
import type { NodeCapabilityToggles } from '../services/node-capabilities';
import type { NodeClient } from '../services/node-client';
import { isRosterSettling } from '../services/session-owner';
import { StorageService, type LastOpenedSessionSnapshot } from '../services/storage';
import { useAppTheme } from '../theme';
import type { ChatAppearanceSettings } from '../types';
import type { AgentInfo } from '../types/agent';
import { getActiveLeafRouteName } from '../utils/posthog-navigation';
import { canUseAgent, canUseConnection, isGraceActive } from '../utils/pro';
import { useAccountAccess, useGraceBanner } from './account-access';
import { useAccountSettings } from './account-settings';
import { useAnnouncementActions, useAnnouncementState } from './announcements';
import { useClassicState } from './classic-state';
import { useForegroundRecovery } from './foreground-recovery';
import { loadingStyles, SPLASH_COMPANION_WIDTH } from './launch-loading';
import { OpenQueue } from '../client/open-queue';
import { useNodeSidecar } from './node-sidecar';
import { GlobalProPaywallOverlay, usePaywallActions } from './paywall';
import { useRosterPreferences, useRosterViewedAnalytics } from './roster-state';
import { AppServicesProvider, type AppServices as AppServicesValue } from './services-context';

const NO_CAPABILITIES = Object.freeze(Object.fromEntries(
  CAPABILITY_KEYS.map((capability) => [capability, false]),
)) as unknown as Capabilities;

type AppServicesProps = {
  /** Only the bundled page can boot from the saved list before the registry is ready. */
  pageFirst?: boolean;
  nodeClient: NodeClient;
  debugMode: boolean;
  showAgentAvatar: boolean;
  showModelUsage: boolean;
  execApprovalEnabled: boolean;
  nodeEnabled: boolean;
  nodeCapabilityToggles: NodeCapabilityToggles;
  chatFontSize: number;
  chatAppearance: ChatAppearanceSettings;
  initialAgentId: string | null;
  initialChatPreview: LastOpenedSessionSnapshot | null;
  onDebugToggle: (enabled: boolean) => void;
  onShowAgentAvatarToggle: (show: boolean) => void;
  onShowModelUsageToggle: (enabled: boolean) => void;
  onExecApprovalToggle: (enabled: boolean) => void;
  onNodeEnabledToggle: (enabled: boolean) => void;
  onNodeCapabilityTogglesChange: (toggles: NodeCapabilityToggles) => void;
  onChatFontSizeChange: (size: number) => void;
  onChatAppearanceChange: (settings: ChatAppearanceSettings) => void | Promise<void>;
  /** The interface these services run for. */
  children: React.ReactNode;
};

/**
 * Everything that keeps running whichever interface is shown: connections, access, the phone node,
 * updates, links and analytics. Its effects run in the order written here.
 */
export function AppServices({
  pageFirst = false,
  nodeClient,
  debugMode,
  showAgentAvatar,
  showModelUsage,
  execApprovalEnabled,
  nodeEnabled,
  nodeCapabilityToggles,
  chatFontSize,
  chatAppearance,
  initialAgentId,
  initialChatPreview,
  onDebugToggle,
  onShowAgentAvatarToggle,
  onShowModelUsageToggle,
  onExecApprovalToggle,
  onNodeEnabledToggle,
  onNodeCapabilityTogglesChange,
  onChatFontSizeChange,
  onChatAppearanceChange,
  children,
}: AppServicesProps): React.JSX.Element {
  const { t: translate } = useTranslation();
  const [, updateOpenings] = useState(0);
  const [openings] = useState(() => new OpenQueue(() => updateOpenings(n => n + 1)));
  const quiet = !pageFirst || openings.atRest;
  const { theme, mode: activeThemeMode, accentId: activeAccentId } = useAppTheme();
  const {
    isPro,
    isLoading: accountPermissionsLoading,
    visible: paywallVisible,
    hidePaywall,
    restorePurchases,
    showPaywall,
    simulateFreeAccount,
    setSimulateFreeAccount,
  } = useProPaywall();
  const connections = useConnections();
  const legacyBridgeUpgradeIds = useBridgeUpgrade(connections.initialized, connections.connections, connections.connectionDetails);
  const bridgeRelease = useBridgeRelease(connections.initialized);
  const bridgeVersions = useBridgeVersions(connections.initialized, connections.connections, connections.connectionDetails);
  // The latest Bridge release is checked live whenever Settings or the Bridge guide opens.
  const checkBridgeRelease = useCallback(() => { void bridgeRelease.refresh(); }, [bridgeRelease.refresh]);
  // Phone-started update lives here so its progress survives navigation and the Bridge restart.
  const bridgeRemoteUpdate = useBridgeRemoteUpdate(useCallback((connectionId: string) => getConnectionRuntime().getAdapter(connectionId)?.bridgeUpdate, []));
  const remoteUpdateConnectionId = connections.activeConnectionId;
  const bridgeUpgradeIds = Array.from(new Set([...legacyBridgeUpgradeIds, ...connections.connections.filter(c => usesBridge(c) && bridgeRelease.release && bridgeVersions[c.id] && newerVersion(bridgeRelease.release.version, bridgeVersions[c.id])).map(c => c.id)]));
  const rootNavigationRef = useMemo(() => createNavigationContainerRef<RootStackParamList>(), []);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentAvatars, setAgentAvatars] = useState<Record<string, string>>({});
  const [currentAgentId, setCurrentAgentIdState] = useState<string>(initialAgentId ?? 'main');
  const [pendingAgentSwitch, setPendingAgentSwitch] = useState<string | null>(null);
  const [foregroundEpoch, setForegroundEpoch] = useState(0);
  const activeRouteRef = useRef<keyof RootStackParamList>('Roster');

  // Load saved agent avatars on mount
  useEffect(() => { loadAgentAvatars().then(setAgentAvatars).catch(() => {}); }, []);
  const [chatSessionRequest, setChatSessionRequest] = useState<{
    sessionKey: string;
    requestedAt: number;
    sourceRole?: string;
  } | null>(null);
  const [pendingChatInput, setPendingChatInput] = useState<string | null>(null);
  const [pendingMainSessionSwitch, setPendingMainSessionSwitch] = useState(false);
  const [pendingAddGateway, setPendingAddGateway] = useState(false);
  const classic = useClassicState(connections.activeAdapter);
  const [currentAppIcon, setCurrentAppIcon] = useState<AppIconVariant>('default');
  const [navigationReady, setNavigationReady] = useState(false);
  const [activeRouteName, setActiveRouteName] = useState<keyof RootStackParamList | null>(null);
  const [rosterRenderedAt, setRosterRenderedAt] = useState<number | null>(null);
  const [pendingAutoOpen, setPendingAutoOpen] = useState<StartupThreadTarget | null>(null);
  const [isLaunchSettled, setLaunchSettled] = useState(false);
  const settleLaunch = useCallback(() => setLaunchSettled(true), []);
  const announcement = useAnnouncementState();
  const { launchAnnouncement, setLaunchAnnouncement, announcementPresentation, announcementVisible } = announcement;
  const { presentPaywall, dismissPaywall, continueAfterPaywall } = usePaywallActions({
    isPro, paywallVisible, showPaywall, hidePaywall,
  });

  const openExternalUrl = useCallback((url: string | null | undefined) => {
    if (url) void Linking.openURL(url).catch(() => undefined);
  }, []);
  const {
    entitlement,
    entitlementLoading,
    freeConnectionSwitching,
    nextFreeConnectionSwitchAt,
    switchFreeConnection,
    permissionsLoading,
    canAddConnectionWithEntitlement,
    canAccessConnection,
    canAccessRosterAgent,
  } = useAccountAccess({ connections, isPro, accountPermissionsLoading, debugMode, foregroundEpoch });
  const activeConnection = useMemo(() => connections.connections.find(
    (connection) => connection.id === connections.activeConnectionId,
  ) ?? null, [connections.activeConnectionId, connections.connections]);

  useEffect(() => {
    let active = true;
    void getCurrentAppIconAsync().then((icon) => {
      if (active) setCurrentAppIcon(icon);
    }).catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const rosterPreferences = useRosterPreferences(connections.roster);
  const { pinnedSessionKeys, agentPreferences } = rosterPreferences;

  const { trackInitialScreen, trackScreenState, trackManualScreen } = usePostHogScreenTracking({
    rootNavigationRef,
    activeBackend: activeConnection?.backendKind,
  });
  const manualScreenVisibilityRef = useRef({ paywall: false });

  useEffect(() => {
    if (paywallVisible && !manualScreenVisibilityRef.current.paywall) {
      trackManualScreen('Paywall');
    }
    manualScreenVisibilityRef.current.paywall = paywallVisible;
  }, [paywallVisible, trackManualScreen]);

  const activeAdapter = connections.activeAdapter;
  const activeCapabilities = activeAdapter?.capabilities
    ?? (activeConnection ? resolveCapabilities(activeConnection.backendKind) : NO_CAPABILITIES);

  useEffect(() => {
    if (entitlementLoading || entitlement.isPro || isGraceActive(entitlement)) return;
    if (!activeConnection || canUseConnection(activeConnection, entitlement)) return;
    const freeConnectionId = entitlement.freeConnectionId;
    if (!freeConnectionId || isLinkSlot(freeConnectionId) || freeConnectionId === activeConnection.id) return;
    void getConnectionRuntime().activate(freeConnectionId).catch(() => undefined);
  }, [activeConnection, entitlement, entitlementLoading]);

  usePostHogIdentity({
    connections: connections.connections,
    activeConnectionId: connections.activeConnectionId,
    isPro,
    graceActive: isGraceActive(entitlement),
  });

  const handleNavigationStateChange = useCallback((state: NavigationState | undefined) => {
    if (!state) return;
    trackScreenState(state);
    const routeName = getActiveLeafRouteName(state);
    if (routeName) {
      activeRouteRef.current = routeName as keyof RootStackParamList;
      setActiveRouteName(routeName as keyof RootStackParamList);
    }
  }, [trackScreenState]);

  useRosterViewedAnalytics({
    connections, activeRouteName, pinnedSessionKeys, agentPreferences, canAccessRosterAgent,
  });

  const mainSessionKey = useMemo(
    () => connections.roster
      .find((group) => group.connection.id === activeConnection?.id)
      ?.agents.find(({ agent }) => agent.agentId === currentAgentId)?.agent.mainSessionKey
      ?? resolveMainSessionKey(currentAgentId, {
        mainSessionKey: resolveGlobalMainSessionKey(activeConnection?.backendKind),
      }),
    [activeConnection?.id, activeConnection?.backendKind, connections.roster, currentAgentId],
  );
  const accessDeniedReason = useCallback((connectionId: string, targetAgentId: string) => (
    !canAccessConnection(connectionId) ? 'gatewayConnections' as const
      : !canAccessRosterAgent(connectionId, targetAgentId) ? 'agents' as const : null
  ), [canAccessConnection, canAccessRosterAgent]);
  const deepLinkTarget = useMemo(() => {
    const group = connections.roster.find(item => item.connection.id === connections.activeConnectionId);
    const agent = group?.agents.find(item => item.agent.agentId === currentAgentId)?.agent
      ?? group?.agents.find(item => item.agent.isMain)?.agent;
    if (!agent) return null;
    return { agentId: agent.agentId, sessionKey: agent.mainSessionKey, accessDeniedReason: accessDeniedReason(agent.connectionId, agent.agentId) };
  }, [connections.roster, connections.activeConnectionId, currentAgentId, accessDeniedReason]);
  const isMultiAgent = agents.length > 1;

  const setCurrentAgentId = useCallback((id: string) => {
    setCurrentAgentIdState(id);
    StorageService.setCurrentAgentId(id);
  }, []);

  useEffect(() => {
    if (!activeConnection || entitlementLoading) return;
    const group = connections.roster.find(({ connection }) => connection.id === activeConnection.id);
    const currentAgent = group?.agents.find(({ agent }) => agent.agentId === currentAgentId)?.agent;
    if (!currentAgent || canUseAgent(currentAgent, activeConnection, entitlement)) return;
    const accessibleMain = group?.agents.find(({ agent }) => (
      agent.isMain && canUseAgent(agent, activeConnection, entitlement)
    ))?.agent.agentId;
    if (!accessibleMain || accessibleMain === currentAgentId) return;
    setCurrentAgentIdState(accessibleMain);
    StorageService.setCurrentAgentId(accessibleMain);
  }, [
    activeConnection,
    connections.roster,
    currentAgentId,
    entitlement,
    entitlementLoading,
  ]);

  const switchAgent = useCallback((id: string) => {
    setCurrentAgentIdState(id);
    StorageService.setCurrentAgentId(id);
    setPendingAgentSwitch(id);
  }, []);

  const clearPendingAgentSwitch = useCallback(() => {
    setPendingAgentSwitch(null);
  }, []);

  // Refresh device-local avatar state once the single active adapter becomes ready.
  const prevReadyRef = useRef(true);
  useEffect(() => {
    if (connections.activeState === 'ready') {
      if (!prevReadyRef.current) {
        loadAgentAvatars().then(setAgentAvatars).catch(() => {});
      }
      prevReadyRef.current = true;
      return;
    }
    prevReadyRef.current = false;
  }, [connections.activeConnectionId, connections.activeState]);

  useForegroundRecovery({ connections, activeAdapter, setForegroundEpoch });
  useNodeSidecar({ nodeClient, connections, activeAdapter, nodeEnabled, nodeCapabilityToggles });

  const appContextValue = useMemo(
    () => ({
      foregroundEpoch,
      debugMode,
      showAgentAvatar,
      showModelUsage,
      execApprovalEnabled,
      nodeEnabled,
      onNodeEnabledToggle,
      nodeCapabilityToggles,
      onNodeCapabilityTogglesChange,
      chatFontSize,
      chatAppearance,
      chatSessionRequest,
      agents,
      agentAvatars,
      setAgentAvatars,
      currentAgentId,
      initialChatPreview,
      mainSessionKey,
      isMultiAgent,
      setCurrentAgentId,
      switchAgent,
      pendingAgentSwitch,
      clearPendingAgentSwitch,
      setAgents,
      onDebugToggle,
      onShowAgentAvatarToggle,
      onShowModelUsageToggle,
      onExecApprovalToggle,
      onChatFontSizeChange,
      onChatAppearanceChange,
      requestChatSession: (sessionKey: string, sourceRole?: string) => {
        setChatSessionRequest({
          sessionKey,
          sourceRole,
          requestedAt: Date.now(),
        });
      },
      clearChatSessionRequest: () => {
        setChatSessionRequest(null);
      },
      pendingChatInput,
      pendingMainSessionSwitch,
      requestChatWithInput: (text: string) => {
        if (!connections.activeConnectionId
          || !canAccessRosterAgent(connections.activeConnectionId, currentAgentId)) {
          if (connections.activeConnectionId) {
            presentPaywall(canAccessConnection(connections.activeConnectionId)
              ? 'agents'
              : 'gatewayConnections');
          }
          return;
        }
        setPendingChatInput(text);
        setPendingMainSessionSwitch(true);
        if (rootNavigationRef.isReady() && connections.activeConnectionId) {
          rootNavigationRef.navigate('Thread', {
            connectionId: connections.activeConnectionId,
            agentId: currentAgentId,
            sessionKey: mainSessionKey,
            from: 'roster',
          });
        }
      },
      clearPendingChatInput: () => {
        setPendingChatInput(null);
      },
      clearPendingMainSessionSwitch: () => {
        setPendingMainSessionSwitch(false);
      },
      pendingAddGateway,
      requestAddGateway: () => {
        if (!canAddConnectionWithEntitlement) {
          presentPaywall('gatewayConnections', () => setPendingAddGateway(true));
          return;
        }
        setPendingAddGateway(true);
      },
      clearPendingAddGateway: () => {
        setPendingAddGateway(false);
      },
    }),
    [
      agentAvatars,
      agents,
      chatAppearance,
      chatFontSize,
      canAddConnectionWithEntitlement,
      canAccessConnection,
      canAccessRosterAgent,
      connections.activeConnectionId,
      currentAgentId,
      debugMode,
      execApprovalEnabled,
      showAgentAvatar,
      presentPaywall,
      nodeEnabled,
      nodeCapabilityToggles,
      pendingAddGateway,
      isMultiAgent,
      mainSessionKey,
      chatSessionRequest,
      pendingChatInput,
      pendingMainSessionSwitch,
      onDebugToggle,
      onChatAppearanceChange,
      onChatFontSizeChange,
      onNodeEnabledToggle,
      onNodeCapabilityTogglesChange,
      onExecApprovalToggle,
      onShowAgentAvatarToggle,
      onShowModelUsageToggle,
      foregroundEpoch,
      rootNavigationRef,
      setCurrentAgentId,
      switchAgent,
      pendingAgentSwitch,
      clearPendingAgentSwitch,
      showModelUsage,
    ],
  );

  const navigationTheme = useMemo<NavigationTheme>(() => {
    const base = theme.scheme === 'dark' ? NavigationDarkTheme : NavigationDefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: theme.colors.accent,
        background: theme.colors.canvas,
        card: theme.colors.surface,
        text: theme.colors.ink,
        border: theme.colors.line,
        notification: theme.colors.accent,
      },
    };
  }, [theme]);

  const accountSettings = useAccountSettings({
    translate,
    connections,
    isPro,
    entitlement,
    permissionsLoading,
    canAddConnectionWithEntitlement,
    freeConnectionSwitching,
    nextFreeConnectionSwitchAt,
    switchFreeConnection,
    activeThemeMode,
    activeAccentId,
    chatAppearance,
    currentAppIcon,
    debugMode,
  });
  const rosterGraceBanner = useGraceBanner(entitlement, entitlementLoading);

  const pendingApprovalTarget = useMemo(() => findPendingApprovalTarget(
    connections.roster,
    connections.activeConnectionId,
  ), [connections.activeConnectionId, connections.roster]);
  const activeRosterGroup = connections.roster.find((group) => (
    group.connection.id === connections.activeConnectionId
  ));
  const activeConnectionReadyAt = connections.activeConnectionId
    ? connections.connectionDetails[connections.activeConnectionId]?.lastReadyAt ?? null
    : null;
  const approvalScanReady = isApprovalScanFresh(
    activeRosterGroup?.source,
    activeRosterGroup?.syncedAt,
    activeConnectionReadyAt,
  );
  const launchState = useMemo(() => ({
    approvalScanReady,
    activeState: connections.activeState,
    subscriptionLoading: permissionsLoading,
    isPro,
    launchPaywallShownThisProcess: connections.launchPaywallShownThisProcess,
    pendingApproval: isLaunchSettled ? null : pendingApprovalTarget,
    updateAnnouncementPending: launchAnnouncement === undefined ? null : launchAnnouncement !== null,
  }), [approvalScanReady, connections.activeState, connections.launchPaywallShownThisProcess,
    permissionsLoading, isPro, pendingApprovalTarget, isLaunchSettled, launchAnnouncement]);

  useEffect(() => {
    if (activeRouteName === 'Roster' && rosterRenderedAt === null) {
      setRosterRenderedAt(Date.now());
    }
  }, [activeRouteName, rosterRenderedAt]);

  const announcementActions = useAnnouncementActions(announcement, {
    connections, rootNavigationRef, openExternalUrl, presentPaywall,
  });
  const { presentAnnouncement } = announcementActions;

  const openInvitation = useCallback((address: string) => {
    openings.push({ do: 'pair', link: address });
    if (rootNavigationRef.isReady() && rootNavigationRef.getCurrentRoute()?.name === 'Onboarding') {
      rootNavigationRef.reset({ index: 0, routes: [{ name: 'Roster' }] });
    }
  }, [openings, rootNavigationRef]);

  const openStartupThread = useCallback((target: StartupThreadTarget) => {
    if (!rootNavigationRef.isReady()) return;
    activeRouteRef.current = 'Thread';
    setActiveRouteName('Thread');
    setPendingAutoOpen(null);
    rootNavigationRef.navigate('Thread', target);
  }, [rootNavigationRef]);

  useEffect(() => {
    if (!navigationReady || activeRouteName !== 'Roster' || paywallVisible) return;
    const action = resolveStartupNavigation({
      ...launchState,
      rosterRendered: rosterRenderedAt !== null,
      pendingAutoOpen,
    });
    if (action.type === 'show_update_announcement') {
      if (!quiet || !launchAnnouncement || announcementPresentation) return;
      getConnectionRuntime().markLaunchPaywallShown();
      setLaunchAnnouncement(null);
      presentAnnouncement(launchAnnouncement, 'launch');
      return;
    }
    if (action.type === 'open_thread') {
      getConnectionRuntime().markLaunchPaywallShown();
      openStartupThread(action.target);
    }
  }, [navigationReady, activeRouteName, paywallVisible, rosterRenderedAt, launchState, pendingAutoOpen, openStartupThread,
    quiet, launchAnnouncement, announcementPresentation, presentAnnouncement]);

  const cancelReviewOpportunity = useAutomaticAppReview(activeRouteName,
    quiet && navigationReady && approvalScanReady && connections.activeState === 'ready'
    && !connections.recovering && !connections.error
    // Work on a computer kept live beside this one does not hold the invitation back.
    && !connections.runActivities?.some(activity => activity.connectionId === connections.activeConnectionId)
    && !activeRosterGroup?.agents.some(agent => agent.sessions.some(session => session.hasActiveRun || session.attention === 'input' || session.attention === 'approval'))
    && !permissionsLoading && !pendingApprovalTarget && !pendingAutoOpen
    && launchAnnouncement === null && !announcementPresentation && !paywallVisible
    && !classic.sessionPanelVisible && !classic.rosterReviewBusy && !classic.exportTarget && !debugMode);

  const handleNavigationReady = () => {
    setNavigationReady(true);
    const routeName = rootNavigationRef.getCurrentRoute()?.name;
    if (routeName) {
      activeRouteRef.current = routeName;
      setActiveRouteName(routeName);
    }
    trackInitialScreen();
  };

  if (!connections.initialized && !pageFirst) {
    return (
      <View style={[loadingStyles.loading, { backgroundColor: theme.colors.canvas }]}>
        <Companion size={SPLASH_COMPANION_WIDTH} />
        <StatusBar style={theme.scheme === 'dark' ? 'light' : 'dark'} />
      </View>
    );
  }

  // A fresh value on every render: the interface below re-renders whenever the services do.
  const services: AppServicesValue = {
    openings: pageFirst ? openings : undefined,
    translate,
    debugMode,
    onDebugToggle,
    openExternalUrl,

    connections,
    activeAdapter,
    activeCapabilities,
    currentAgentId,
    setCurrentAgentId,
    mainSessionKey,

    isPro,
    entitlement,
    permissionsLoading,
    canAccessConnection,
    canAccessRosterAgent,
    paywallVisible,
    presentPaywall,
    restorePurchases,
    simulateFreeAccount,
    setSimulateFreeAccount,
    rosterGraceBanner,

    bridgeRelease,
    checkBridgeRelease,
    bridgeVersions,
    bridgeUpgradeIds,
    bridgeRemoteUpdate,
    remoteUpdateConnectionId,

    rootNavigationRef,
    navigationTheme,
    navigationReady,
    handleNavigationReady,
    handleNavigationStateChange,
    activeRouteName,
    trackManualScreen,
    launchState,
    settleLaunch,
    setPendingAutoOpen,
    cancelReviewOpportunity,

    setCurrentAppIcon,
    announcementPresentation,
    announcementVisible,
    classic,
    ...rosterPreferences,
    ...accountSettings,
    ...announcementActions,
  };

  return (
    <AppContextProvider value={appContextValue}>
      <GlobalLoadingOverlayProvider>
        <GatewayScannerProvider openInvitation={pageFirst ? openInvitation : undefined}>
          {!permissionsLoading ? (
            <AppDeepLinkHandler
              rootNavigationRef={rootNavigationRef}
              navigationReady={navigationReady && connections.initialized}
              openInvitation={pageFirst ? openInvitation : undefined}
              openNew={pageFirst && openings.linked ? openings.push : undefined}
              agentTarget={deepLinkTarget}
              activeConnectionId={connections.activeConnectionId}
              activeAdapter={connections.activeAdapter}
              canAddConnection={accountSettings.canAddSettingsConnection}
              rosterSettling={isRosterSettling(connections)}
              accessDeniedReason={accessDeniedReason}
              onOpenPaywall={presentPaywall}
            />
          ) : null}
          <NodeCameraCaptureProvider>
            <AppServicesProvider value={services}>{children}</AppServicesProvider>
            <GlobalGatewayOverlay />
            <GlobalProPaywallOverlay
              onDismiss={dismissPaywall}
              onContinue={continueAfterPaywall}
            />
          </NodeCameraCaptureProvider>
        </GatewayScannerProvider>
      </GlobalLoadingOverlayProvider>
    </AppContextProvider>
  );
}

function AppDeepLinkHandler(
  props: Omit<DeepLinkDeps, 'requestConfirmation'>,
): React.JSX.Element | null {
  const [request, setRequest] = useState<DeepLinkConfirmationRequest | null>(null);
  const requestConfirmation = useCallback((next: DeepLinkConfirmationRequest) => {
    setRequest(next);
  }, []);
  useDeepLinkHandler({ ...props, requestConfirmation });

  return (
    <DeepLinkConfirmationModal
      request={request}
      onClose={() => setRequest(null)}
    />
  );
}

function GlobalGatewayOverlay(): React.JSX.Element | null {
  const { loadingMessage } = useGlobalLoadingOverlay();
  return <GlobalLoadingOverlay visible={!!loadingMessage} message={loadingMessage ?? undefined} />;
}
