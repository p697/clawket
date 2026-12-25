import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ProPaywallOverlay } from '../components/pro/ProPaywallOverlay';
import { useConnections } from '../connection';
import { useProPaywall, type ProPaywallContextType } from '../contexts/ProPaywallContext';
import { PaywallContinuationCoordinator } from '../navigation/paywall-continuation';
import type { AgentSettingsSection, RootStackParamList } from '../navigation/root-stack';
import { useAppTheme } from '../theme';
import { normalizeProFeature, type PaywallEntry, type ProFeature } from '../utils/pro';
import { loadingStyles } from './launch-loading';

export type PresentPaywall = (
  feature: ProFeature,
  onContinue?: () => void | Promise<void>,
  entry?: PaywallEntry,
) => boolean;

/** Opens the paywall and keeps what the person was doing, to resume it once they have access. */
export function usePaywallActions({ isPro, paywallVisible, showPaywall, hidePaywall }: Readonly<{
  isPro: boolean;
  paywallVisible: boolean;
  showPaywall: ProPaywallContextType['showPaywall'];
  hidePaywall: ProPaywallContextType['hidePaywall'];
}>) {
  const paywallContinuationCoordinatorRef = useRef(new PaywallContinuationCoordinator());
  const presentPaywall = useCallback((
    feature: ProFeature,
    onContinue?: () => void | Promise<void>,
    entry?: PaywallEntry,
  ): boolean => {
    if (paywallVisible) return false;
    if (isPro && feature !== 'settingsMembershipPreview') {
      if (onContinue) void Promise.resolve(onContinue()).catch(() => undefined);
      return false;
    }
    return paywallContinuationCoordinatorRef.current.tryPresent(
      () => showPaywall(feature, entry),
      onContinue,
    );
  }, [isPro, paywallVisible, showPaywall]);
  const dismissPaywall = useCallback(() => {
    paywallContinuationCoordinatorRef.current.clear();
    hidePaywall();
  }, [hidePaywall]);
  const continueAfterPaywall = useCallback(() => {
    const continuation = paywallContinuationCoordinatorRef.current.take();
    if (continuation) void Promise.resolve(continuation()).catch(() => undefined);
  }, []);
  return { presentPaywall, dismissPaywall, continueAfterPaywall };
}

export function normalizePaywallFeature(reason: string): ProFeature {
  switch (reason) {
    case 'gatewayConnections':
    case 'appIcons':
    case 'configBackups':
    case 'configManage':
    case 'configBackupCreate':
    case 'configBackupRestore':
    case 'openclawDiagnostics':
    case 'openclawPermissions':
    case 'agents':
    case 'coreFileEditing':
    case 'logs':
    case 'usage':
    case 'messageHistory':
    case 'sessionHistory':
    case 'launch':
    case 'settingsMembershipPreview':
      return normalizeProFeature(reason);
    default:
      return 'settingsMembershipPreview';
  }
}

export function resolveAgentPaywallFeature(section: AgentSettingsSection): ProFeature {
  if (section === 'files') return 'coreFileEditing';
  if (section === 'logs') return 'logs';
  if (section === 'usage') return 'usage';
  if (section === 'openclaw') return 'configManage';
  return 'agents';
}

export function PaywallRouteBridge({
  navigation,
  route,
}: NativeStackScreenProps<RootStackParamList, 'Paywall'>): React.JSX.Element {
  const { theme } = useAppTheme();
  const { isPro, showPaywall, visible } = useProPaywall();
  const openedRef = useRef(false);

  useEffect(() => {
    const feature = normalizePaywallFeature(route.params?.reason ?? 'settingsMembershipPreview');
    if (isPro && feature !== 'settingsMembershipPreview') {
      navigation.goBack();
      return;
    }
    // In-app gates navigate here with their reason; a bare link to the paywall carries none.
    if (!openedRef.current) showPaywall(feature, route.params?.reason ? 'feature' : 'deep_link');
  }, [isPro, navigation, route.params?.reason, showPaywall]);

  useEffect(() => {
    if (visible) {
      openedRef.current = true;
      return;
    }
    if (openedRef.current && navigation.canGoBack()) navigation.goBack();
  }, [navigation, visible]);

  return <View style={[loadingStyles.loading, { backgroundColor: theme.colors.canvas }]} />;
}

export function GlobalProPaywallOverlay({
  onDismiss,
  onContinue,
}: Readonly<{
  onDismiss: () => void;
  onContinue: () => void;
}>): React.JSX.Element | null {
  const { visible } = useProPaywall();
  const { connections } = useConnections();
  const connectedBackends = useMemo(
    () => [...new Set(connections.map((connection) => connection.backendKind))].sort(),
    [connections],
  );
  return (
    <ProPaywallOverlay
      visible={visible}
      connectedBackends={connectedBackends}
      onClose={onDismiss}
      onContinue={onContinue}
    />
  );
}
