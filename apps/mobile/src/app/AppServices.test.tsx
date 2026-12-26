import React, { useEffect } from 'react';
import { act, render } from '@testing-library/react-native';
import type { NodeClient } from '../services/node-client';
import { AppServices } from './AppServices';
import { useAppServices } from './services-context';

const mockStopNetwork = jest.fn();
const mockWork = {
  announcement: jest.fn(async () => null),
  deepLinks: jest.fn(),
  network: jest.fn(() => mockStopNetwork),
  nodeInvokes: jest.fn(),
  watchable: jest.fn(),
};
const mockState = { connections: {} as Record<string, unknown>, permissionsLoading: false };

/** Draws its own name around its children, so the tree shows what wraps what. */
function mockProvider(name: string) {
  const { createElement } = require('react');
  return { [name]: ({ children }: { children?: unknown }) => createElement(name, null, children) };
}

jest.mock('react-native', () => ({ ...jest.requireActual('react-native'), View: 'View' }));
jest.mock('@react-navigation/native', () => ({
  createNavigationContainerRef: () => ({ isReady: () => false }),
  DarkTheme: { colors: {} },
  DefaultTheme: { colors: {} },
}));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('../theme', () => ({ useAppTheme: () => ({ theme: { scheme: 'light', colors: {} }, mode: 'system', accentId: 'default' }) }));
jest.mock('./launch-loading', () => ({ loadingStyles: {}, SPLASH_COMPANION_WIDTH: 59 }));
jest.mock('../components/DeepLinkConfirmationModal', () => ({ DeepLinkConfirmationModal: () => null }));
jest.mock('../components/pro/ProPaywallOverlay', () => mockProvider('ProPaywallOverlay'));
jest.mock('../components/ui', () => mockProvider('GlobalLoadingOverlay'));
jest.mock('../components/ui/Companion', () => mockProvider('Companion'));
jest.mock('../connection', () => ({
  getConnectionRuntime: () => ({ getAdapter: () => null, setWatchableConnections: mockWork.watchable }),
  useConnections: () => mockState.connections,
}));
jest.mock('../contexts/AppContext', () => mockProvider('AppContextProvider'));
jest.mock('../contexts/GatewayScannerContext', () => mockProvider('GatewayScannerProvider'));
jest.mock('../contexts/GlobalLoadingOverlayContext', () => ({
  ...mockProvider('GlobalLoadingOverlayProvider'), useGlobalLoadingOverlay: () => ({ loadingMessage: null }),
}));
jest.mock('../contexts/NodeCameraCaptureContext', () => mockProvider('NodeCameraCaptureProvider'));
jest.mock('../contexts/ProPaywallContext', () => ({
  useProPaywall: () => ({ blockedFeature: null, isLoading: mockState.permissionsLoading, isPro: true, visible: false }),
}));
jest.mock('../features/app-updates/useBridgeRelease', () => ({ useBridgeRelease: () => ({ refresh: jest.fn(), release: null }) }));
jest.mock('../features/app-updates/useBridgeRemoteUpdate', () => ({ useBridgeRemoteUpdate: () => ({ view: null }) }));
jest.mock('../features/app-updates/useBridgeUpgrade', () => ({ useBridgeUpgrade: () => [] }));
jest.mock('../features/app-updates/useBridgeVersions', () => ({ useBridgeVersions: () => ({}) }));
jest.mock('../hooks/useAutomaticAppReview', () => ({ useAutomaticAppReview: () => jest.fn() }));
jest.mock('../hooks/useDeepLinkHandler', () => ({ useDeepLinkHandler: () => mockWork.deepLinks() }));
jest.mock('../hooks/usePostHogIdentity', () => ({ usePostHogIdentity: jest.fn() }));
jest.mock('../hooks/usePostHogScreenTracking', () => ({ usePostHogScreenTracking: () => ({ trackManualScreen: jest.fn() }) }));
jest.mock('../hooks/useProEntitlement', () => {
  const entitlement = { freeConnectionId: null, graceUntil: null, isPro: true, now: 1 };
  return { useProEntitlement: () => ({ entitlement, loading: false }) };
});
jest.mock('../screens/AccountSettings', () => ({ resolveAccountSettingsRuntimeStatus: () => 'ready' }));
jest.mock('../screens/Roster', () => ({ buildRosterRows: () => [] }));
jest.mock('../services/agent-avatar', () => ({ loadAgentAvatars: async () => ({}) }));
jest.mock('../services/analytics/events', () => ({ analyticsEvents: {} }));
jest.mock('../services/app-icon', () => ({ getCurrentAppIconAsync: async () => 'default' }));
jest.mock('../services/app-update-announcement', () => ({ resolveLaunchAppUpdateAnnouncement: () => mockWork.announcement() }));
jest.mock('../services/app-version-label', () => ({ getAppVersionLabel: () => '4.0' }));
jest.mock('../services/manual-sessions', () => ({ useManualSessions: () => [] }));
jest.mock('../services/networkRecoveryObserver', () => ({ observeNetworkRecovery: () => mockWork.network() }));
jest.mock('../services/node-invoke-dispatcher', () => ({}));
jest.mock('../services/session-preferences', () => ({}));
jest.mock('../services/storage', () => ({ StorageService: {} }));
jest.mock('../web-access/desktop-sync', () => ({ useDesktopSync: jest.fn() }));

const uninitialized = {
  activeAdapter: null, activeConnectionId: null, activeState: 'idle', connectionDetails: {},
  connections: [{ backendKind: 'hermes', id: 'hermes' }], initialized: false, roster: [],
};
const nodeClient = {
  configure: jest.fn(), disconnect: jest.fn(), on: mockWork.nodeInvokes, setCapabilityToggles: jest.fn(),
} as unknown as NodeClient;
const nodeCapabilityToggles = {} as never;
const mounted = jest.fn();
const unmounted = jest.fn();

function Interface({ name }: Readonly<{ name: string }>): React.JSX.Element {
  const { connections } = useAppServices();
  useEffect(() => { mounted(name); return () => unmounted(name); }, [name]);
  return React.createElement('Interface', { connected: connections.initialized, name });
}

const app = (children: React.ReactNode, pageFirst = false) => (
  <AppServices pageFirst={pageFirst}
    nodeClient={nodeClient} nodeCapabilityToggles={nodeCapabilityToggles} nodeEnabled={false}
    debugMode={false} execApprovalEnabled={false} showAgentAvatar showModelUsage
    chatAppearance={{ bubbles: { style: 'solid' } } as never} chatFontSize={16}
    initialAgentId="main" initialChatPreview={null}
    onChatAppearanceChange={jest.fn()} onChatFontSizeChange={jest.fn()} onDebugToggle={jest.fn()}
    onExecApprovalToggle={jest.fn()} onNodeCapabilityTogglesChange={jest.fn()} onNodeEnabledToggle={jest.fn()}
    onShowAgentAvatarToggle={jest.fn()} onShowModelUsageToggle={jest.fn()}
  >
    {children}
  </AppServices>
);
const settle = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  jest.clearAllMocks();
  mockState.connections = { ...uninitialized, initialized: true };
  mockState.permissionsLoading = false;
});

test('shows no interface until the connection runtime has loaded', async () => {
  mockState.connections = uninitialized;
  const view = render(app(<Interface name="classic" />));
  await settle();
  expect(view.UNSAFE_queryAllByType('Companion' as never)).toHaveLength(1);
  expect(mounted).not.toHaveBeenCalled();

  mockState.connections = { ...uninitialized, initialized: true };
  view.rerender(app(<Interface name="classic" />));
  await settle();
  expect(mounted.mock.calls).toEqual([['classic']]);
  expect(view.UNSAFE_getByType('Interface' as never).props).toMatchObject({ connected: true });
});

test('shares its overlays with the interface, inside the providers in their old order', async () => {
  const view = render(app(<Interface name="classic" />));
  await settle();
  const outline = (node: unknown): unknown => (typeof node === 'object' && node !== null && 'type' in node
    ? [node.type, ...((node as { children?: unknown[] | null }).children ?? []).map(outline)] : node);
  expect(outline(view.toJSON())).toEqual(['AppContextProvider', ['GlobalLoadingOverlayProvider', ['GatewayScannerProvider',
    ['NodeCameraCaptureProvider', ['Interface'], ['GlobalLoadingOverlay'], ['ProPaywallOverlay']]]]]);
});

test('starts deep links only once the account permissions are known', async () => {
  mockState.permissionsLoading = true;
  const view = render(app(<Interface name="classic" />));
  await settle();
  expect(mockWork.deepLinks).not.toHaveBeenCalled();
  expect(mockWork.watchable).not.toHaveBeenCalled();

  mockState.permissionsLoading = false;
  view.rerender(app(<Interface name="classic" />));
  await settle();
  expect(mockWork.deepLinks).toHaveBeenCalled();
  expect(mockWork.watchable).toHaveBeenCalledTimes(1);
});

test('keeps every service running when another interface takes over', async () => {
  const view = render(app(<Interface key="classic" name="classic" />));
  await settle();
  const once = [mockWork.network, mockWork.nodeInvokes, mockWork.watchable, mockWork.announcement];
  once.forEach((work) => expect(work).toHaveBeenCalledTimes(1));

  view.rerender(app(<Interface key="next" name="next" />));
  await settle();
  expect(unmounted.mock.calls).toEqual([['classic']]);
  expect(mounted.mock.calls).toEqual([['classic'], ['next']]);
  once.forEach((work) => expect(work).toHaveBeenCalledTimes(1));
  expect(mockStopNetwork).not.toHaveBeenCalled();
  console.info(`${once.length} services stayed up across an interface switch`);
});

test('the bundled page can draw before registry initialization and is not remounted on readiness', async () => {
  mockState.connections = uninitialized;
  const view = render(app(<Interface name="new" />, true));
  await settle();
  expect(view.UNSAFE_getByType('Interface' as never).props.connected).toBe(false);
  mockState.connections = { ...uninitialized, initialized: true };
  view.rerender(app(<Interface name="new" />, true));
  await settle();
  expect(view.UNSAFE_getByType('Interface' as never).props.connected).toBe(true);
  expect(mounted.mock.calls).toEqual([['new']]);
  expect(unmounted).not.toHaveBeenCalled();
});
