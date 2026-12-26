import { isLinkSlot } from '../link/slot-id';
import { useCallback, useMemo } from 'react';
import { Alert } from 'react-native';
import type { TFunction } from 'i18next';
import { getConnectionRuntime, type ConnectionRuntimeSnapshot } from '../connection';
import type { ProEntitlementRuntime } from '../hooks/useProEntitlement';
import i18n from '../i18n';
import { resolveAccountSettingsRuntimeStatus } from '../screens/AccountSettings';
import type { AppIconVariant } from '../services/app-icon';
import { getAppVersionLabel } from '../services/app-version-label';
import type { AccentColorId, ChatAppearanceSettings, ThemeMode } from '../types';
import { canUseConnection } from '../utils/pro';

/** What the settings pages show about connections, appearance and the free connection. */
export function useAccountSettings({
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
}: Readonly<{
  translate: TFunction;
  connections: ConnectionRuntimeSnapshot;
  isPro: boolean;
  entitlement: ProEntitlementRuntime['entitlement'];
  permissionsLoading: boolean;
  canAddConnectionWithEntitlement: boolean;
  freeConnectionSwitching: boolean;
  nextFreeConnectionSwitchAt: number | null;
  switchFreeConnection: ProEntitlementRuntime['switchFreeConnection'];
  activeThemeMode: ThemeMode;
  activeAccentId: AccentColorId;
  chatAppearance: ChatAppearanceSettings;
  currentAppIcon: AppIconVariant;
  debugMode: boolean;
}>) {
  const settingsConnections = useMemo(() => connections.connections.map((connection) => ({
    ...connection,
    locked: !canUseConnection(connection, entitlement),
  })), [connections.connections, entitlement]);
  const canAddSettingsConnection = canAddConnectionWithEntitlement;
  const accountSettingsStatus = useMemo(() => resolveAccountSettingsRuntimeStatus({
    connectionInitialized: connections.initialized,
    connectionSwitching: connections.switching,
    connectionCount: settingsConnections.length,
    activeConnectionId: connections.activeConnectionId,
    activeState: connections.activeState,
    connectionErrorCode: connections.error?.operation,
    permissionsLoading,
    permissionReason: canAddSettingsConnection ? null : 'gatewayConnections',
  }), [
    permissionsLoading,
    canAddSettingsConnection,
    connections.activeConnectionId,
    connections.activeState,
    connections.error?.operation,
    connections.initialized,
    connections.switching,
    settingsConnections.length,
  ]);

  const accountSettingsLabels = useMemo(() => {
    const themeLabels = {
      system: i18n.t('Follow System', { ns: 'config' }),
      light: i18n.t('Light', { ns: 'config' }),
      dark: i18n.t('Dark', { ns: 'config' }),
    } as const;
    const accentLabels = {
      mono: i18n.t('Monochrome', { ns: 'config' }),
      iceBlue: i18n.t('Blue', { ns: 'config' }),
      jadeGreen: i18n.t('Green', { ns: 'config' }),
      oceanTeal: i18n.t('Teal', { ns: 'config' }),
      sunsetOrange: i18n.t('Orange', { ns: 'config' }),
      rosePink: i18n.t('Pink', { ns: 'config' }),
      royalPurple: i18n.t('Purple', { ns: 'config' }),
    } as const;
    const appearanceLabels = {
      solid: i18n.t('Solid', { ns: 'config' }),
      soft: i18n.t('Soft', { ns: 'config' }),
      glass: i18n.t('Glass', { ns: 'config' }),
    } as const;
    return {
      theme: themeLabels[activeThemeMode],
      accent: accentLabels[activeAccentId],
      chatAppearance: appearanceLabels[chatAppearance.bubbles.style],
      appIcon: i18n.t(currentAppIcon === 'black' ? 'Dark' : 'Light', { ns: 'config' }),
      appVersion: getAppVersionLabel(),
      previewEnvironment: i18n.t(debugMode ? 'Preview' : 'Production', { ns: 'config' }),
    };
  }, [
    translate,
    activeAccentId,
    activeThemeMode,
    chatAppearance.bubbles.style,
    currentAppIcon,
    debugMode,
  ]);

  /** Free-tier slot state for the connection page; Pro users never see the group. */
  const resolveConnectionFreeSlot = useCallback((connectionId: string) => (isPro ? undefined : {
    current: connectionId === entitlement.freeConnectionId,
    switchAvailable: nextFreeConnectionSwitchAt === null || entitlement.now >= nextFreeConnectionSwitchAt,
    switchStatus: nextFreeConnectionSwitchAt !== null && entitlement.now < nextFreeConnectionSwitchAt
      ? i18n.t('Available {{time}}', {
          ns: 'config',
          time: new Date(nextFreeConnectionSwitchAt).toLocaleString(i18n.language),
        })
      : undefined,
    switching: freeConnectionSwitching,
  }), [
    entitlement.freeConnectionId,
    entitlement.now,
    freeConnectionSwitching,
    isPro,
    nextFreeConnectionSwitchAt,
    translate,
  ]);
  const switchToFreeConnection = useCallback((connectionId: string) => {
    return switchFreeConnection(connectionId).then(async (result) => {
      if (result.ok) {
        if (result.changed && !isLinkSlot(connectionId)) await getConnectionRuntime().activate(connectionId);
        return true;
      }
      Alert.alert(
        i18n.t('Unable to switch free connection', { ns: 'config' }),
        result.reason === 'cooldown' && result.retryAt !== null
          ? i18n.t('You can switch again at {{time}}.', {
              ns: 'config',
              time: new Date(result.retryAt).toLocaleString(i18n.language),
            })
          : i18n.t('Please try again later.', { ns: 'common' }),
      );
      return false;
    }).catch(() => {
      Alert.alert(
        i18n.t('Unable to switch free connection', { ns: 'config' }),
        i18n.t('Please try again later.', { ns: 'common' }),
      );
      return false;
    });
  }, [switchFreeConnection]);

  return {
    settingsConnections,
    canAddSettingsConnection,
    accountSettingsStatus,
    accountSettingsLabels,
    nextFreeConnectionSwitchAt,
    resolveConnectionFreeSlot,
    switchToFreeConnection,
  };
}
