import 'react-native-get-random-values';
import React, { useEffect, useState } from 'react';
import { AppServices } from './src/app/AppServices';
import { LaunchLoading } from './src/app/launch-loading';
import { AppProviders } from './src/bootstrap/AppProviders';
import { useAppBootstrap } from './src/bootstrap/useAppBootstrap';
import { useFreshInstallGate } from './src/bootstrap/useFreshInstallGate';
import { InterfaceChoice } from './src/client/interface-context';
import { useInterfaceChoice } from './src/client/interface-choice';
import { getConnectionRuntime, useConnections } from './src/connection';
import { ProPaywallProvider } from './src/contexts/ProPaywallContext';
import { NodeClient } from './src/services/node-client';
import { StorageService } from './src/services/storage';

function Classic() {
  const { ClassicApp } = require('./src/app/ClassicApp') as typeof import('./src/app/ClassicApp');
  return <ClassicApp />;
}

export default function App(): React.JSX.Element {
  // Keychain state outlives the bundle on iOS: settle the fresh-install reset
  // before any preference or connection read so a reinstall boots clean.
  const installState = useFreshInstallGate();
  if (installState === null) return <LaunchLoading />;
  return <AppRoot />;
}

function AppRoot(): React.JSX.Element {
  const { choice, fallback, choose } = useInterfaceChoice();
  const [connectionRuntime] = useState(() => getConnectionRuntime());
  const connectionSnapshot = useConnections();
  const activeConnection = connectionSnapshot.connections.find(
    (connection) => connection.id === connectionSnapshot.activeConnectionId,
  ) ?? null;
  const [nodeClient] = useState(() => new NodeClient());
  const {
    accentId,
    chatFontSize,
    chatAppearance,
    debugMode,
    execApprovalEnabled,
    initialAgentId,
    initialChatPreview,
    loading,
    preferencesLoaded,
    nodeCapabilityToggles,
    nodeEnabled,
    setAccentId,
    setChatFontSize,
    setChatAppearance,
    setDebugMode,
    setExecApprovalEnabled,
    setNodeCapabilityToggles,
    setNodeEnabled,
    setShowAgentAvatar,
    setShowModelUsage,
    setThemeMode,
    showAgentAvatar,
    showModelUsage,
    themeMode,
  } = useAppBootstrap({
    nodeClient,
    connection: activeConnection,
    connectionsInitialized: connectionSnapshot.initialized,
  });

  useEffect(() => {
    void connectionRuntime.start();
    return () => { void connectionRuntime.stop(); };
  }, [connectionRuntime]);

  if (!choice || (choice.current === 'new' ? !preferencesLoaded : loading)) return <LaunchLoading />;
  // Ordinary builds never evaluate the WebView, its file store or the 4.0 source host.
  const NewApp = choice.current === 'new' ? (require('./src/client/NewApp') as typeof import('./src/client/NewApp')).NewApp : null;

  return (
    <AppProviders
      pageFirst={!!NewApp}
      mode={themeMode}
      accentId={accentId}
      onModeChange={setThemeMode}
      onAccentChange={setAccentId}
    >
      <ProPaywallProvider>
        <AppServices
          pageFirst={choice.current === 'new'}
          nodeClient={nodeClient}
          debugMode={debugMode}
          showAgentAvatar={showAgentAvatar}
          showModelUsage={showModelUsage}
          execApprovalEnabled={execApprovalEnabled}
          nodeEnabled={nodeEnabled}
          nodeCapabilityToggles={nodeCapabilityToggles}
          chatFontSize={chatFontSize}
          chatAppearance={chatAppearance}
          initialAgentId={initialAgentId}
          initialChatPreview={initialChatPreview}
          onDebugToggle={(enabled) => {
            setDebugMode(enabled);
            StorageService.setDebugMode(enabled);
          }}
          onShowAgentAvatarToggle={(show) => {
            setShowAgentAvatar(show);
            StorageService.setShowAgentAvatar(show);
          }}
          onShowModelUsageToggle={(enabled) => {
            setShowModelUsage(enabled);
            StorageService.setShowModelUsage(enabled);
          }}
          onExecApprovalToggle={(enabled) => {
            setExecApprovalEnabled(enabled);
            StorageService.setExecApprovalEnabled(enabled);
          }}
          onNodeEnabledToggle={(enabled) => {
            setNodeEnabled(enabled);
            StorageService.setNodeEnabled(enabled);
          }}
          onNodeCapabilityTogglesChange={(toggles) => {
            setNodeCapabilityToggles(toggles);
            StorageService.setNodeCapabilityToggles(toggles);
          }}
          onChatFontSizeChange={(size) => {
            setChatFontSize(size);
            StorageService.setChatFontSize(size);
          }}
          onChatAppearanceChange={async (settings) => {
            await StorageService.setChatAppearance(settings);
            setChatAppearance(settings);
          }}
        >
          <InterfaceChoice.Provider value={choice.page && { current: choice.current, choose }}>
            {NewApp && choice.page ? <NewApp page={choice.page} fallback={fallback} /> : <Classic />}
          </InterfaceChoice.Provider>
        </AppServices>
      </ProPaywallProvider>
    </AppProviders>
  );
}
