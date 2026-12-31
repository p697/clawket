import React from 'react';
import type { AgentAdapter, Capabilities } from '@clawket/agent-protocol';
import type { NavigationContainerRefWithCurrent, NavigationState, Theme } from '@react-navigation/native';
import type { TFunction } from 'i18next';
import type { OpenQueue } from '../client/open-queue';
import type { ConnectionRuntimeSnapshot } from '../connection';
import type { ProPaywallContextType } from '../contexts/ProPaywallContext';
import type { useBridgeRelease } from '../features/app-updates/useBridgeRelease';
import type { useBridgeRemoteUpdate } from '../features/app-updates/useBridgeRemoteUpdate';
import type { usePostHogScreenTracking } from '../hooks/usePostHogScreenTracking';
import type { ResolveStartupNavigationInput, StartupThreadTarget } from '../navigation/launch-paywall';
import type { RootStackParamList } from '../navigation/root-stack';
import type { AppIconVariant } from '../services/app-icon';
import type { Entitlement } from '../utils/pro';
import type { useAccountSettings } from './account-settings';
import type { AnnouncementPresentation, useAnnouncementActions } from './announcements';
import type { ClassicState } from './classic-state';
import type { PresentPaywall } from './paywall';
import type { useRosterPreferences } from './roster-state';

/** What AppServices keeps running for the interface it shows, whichever one that is. */
export type AppServices = Readonly<{
  openings?: OpenQueue;
  translate: TFunction;
  debugMode: boolean;
  onDebugToggle: (enabled: boolean) => void;
  openExternalUrl: (url: string | null | undefined) => void;

  connections: ConnectionRuntimeSnapshot;
  activeAdapter: AgentAdapter | null;
  activeCapabilities: Capabilities;
  currentAgentId: string;
  setCurrentAgentId: (id: string) => void;
  mainSessionKey: string;

  isPro: boolean;
  entitlement: Entitlement;
  permissionsLoading: boolean;
  canAccessConnection: (connectionId: string) => boolean;
  canAccessRosterAgent: (connectionId: string, targetAgentId: string) => boolean;
  paywallVisible: boolean;
  presentPaywall: PresentPaywall;
  restorePurchases: ProPaywallContextType['restorePurchases'];
  simulateFreeAccount: boolean;
  setSimulateFreeAccount: (enabled: boolean) => void;
  rosterGraceBanner: { message: string; actionLabel: string } | undefined;

  bridgeRelease: ReturnType<typeof useBridgeRelease>;
  checkBridgeRelease: () => void;
  bridgeVersions: Record<string, string>;
  bridgeUpgradeIds: string[];
  bridgeRemoteUpdate: ReturnType<typeof useBridgeRemoteUpdate>;
  remoteUpdateConnectionId: string | null;

  rootNavigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
  navigationTheme: Theme;
  navigationReady: boolean;
  handleNavigationReady: () => void;
  handleNavigationStateChange: (state: NavigationState | undefined) => void;
  activeRouteName: keyof RootStackParamList | null;
  trackManualScreen: ReturnType<typeof usePostHogScreenTracking>['trackManualScreen'];
  launchState: Omit<ResolveStartupNavigationInput, 'rosterRendered' | 'pendingAutoOpen'>;
  /** The launch has opened a conversation itself. Nothing else opens one after it. */
  settleLaunch: () => void;
  setPendingAutoOpen: (target: StartupThreadTarget | null) => void;
  cancelReviewOpportunity: () => void;

  setCurrentAppIcon: (icon: AppIconVariant) => void;
  announcementPresentation: AnnouncementPresentation | null;
  announcementVisible: boolean;
  classic: ClassicState;
}> & Readonly<ReturnType<typeof useRosterPreferences>>
  & Readonly<ReturnType<typeof useAccountSettings>>
  & Readonly<ReturnType<typeof useAnnouncementActions>>;

const AppServicesContext = React.createContext<AppServices | null>(null);

export const AppServicesProvider = AppServicesContext.Provider;

export function useAppServices(): AppServices {
  const services = React.useContext(AppServicesContext);
  if (!services) {
    throw new Error('useAppServices must be used within AppServices');
  }
  return services;
}
