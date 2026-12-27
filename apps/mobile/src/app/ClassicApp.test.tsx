import { render } from '@testing-library/react-native';
import { ROOT_ROUTE_NAMES } from '../navigation/root-stack';
import { ClassicApp, PhoneNavigator } from './ClassicApp';
import { AppServicesProvider, type AppServices } from './services-context';

type PageProps = Record<string, (...args: never[]) => unknown>;

let mockPlatform: 'android' | 'ios';
const mockPages = new Map<string, PageProps>();
const mockRemoveConnection = jest.fn(async (_id: string) => true);
const mockResetDevice = jest.fn(async (_input: unknown) => undefined);

/** A page that draws its own name, so a route can be traced to the page it opens. */
function mockPage(name: string) {
  return { [name]: (props: PageProps) => { mockPages.set(name, props); return name; } };
}

jest.mock('react-native', () => {
  const react = require('react');
  const host = (name: string) => (props: Record<string, unknown>) => react.createElement(name, props);
  return { ...jest.requireActual('react-native'), Text: host('Text'), View: host('View') };
});
jest.mock('@react-navigation/native', () => ({
  NavigationContainer: ({ children }: { children: unknown }) => children,
  StackActions: { replace: jest.fn() },
}));
// Reads its children as the real navigator does: fragments are opened, anything but a Screen is an error.
jest.mock('@react-navigation/native-stack', () => {
  const react = require('react');
  const Screen = () => null;
  const readScreens = (children: unknown): Array<Record<string, any>> => react.Children.toArray(children)
    .flatMap((child: any) => {
      if (child.type === react.Fragment) return readScreens(child.props.children);
      if (child.type !== Screen) throw new Error('A navigator can only contain Screen components');
      return [child.props];
    });
  const Navigator = ({ children }: { children: unknown }) => readScreens(children).map(({ name, component, children: draw }) => {
    const props = {
      navigation: { goBack: jest.fn(), navigate: jest.fn(), setOptions: jest.fn() },
      route: { key: name, name, params: { agentId: 'main', connectionId: 'openclaw', section: 'developer', sessionKey: 'agent:main:main' } },
    };
    return react.createElement('Route', { key: name, name }, component ? react.createElement(component, props) : draw(props));
  });
  return { createNativeStackNavigator: () => ({ Navigator, Screen }) };
});
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('../i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('./paywall', () => mockPage('PaywallRouteBridge'));
jest.mock('../theme', () => ({ useAppTheme: () => ({ theme: { scheme: 'light', colors: {} } }) }));
jest.mock('../utils/platform', () => ({ getRuntimePlatform: () => mockPlatform }));
jest.mock('../connection', () => ({
  getConnectionRuntime: () => ({
    getSnapshot: () => ({ connections: [{ id: 'hermes' }] }),
    removeConnection: mockRemoveConnection,
  }),
}));
jest.mock('../connection/session-reset', () => ({}));
jest.mock('../services/account-maintenance', () => ({ resetAccountDevice: (input: unknown) => mockResetDevice(input) }));
jest.mock('../services/auto-app-review', () => ({}));
jest.mock('../services/session-preferences', () => ({}));
jest.mock('../services/analytics/events', () => ({ analyticsEvents: {} }));
jest.mock('../navigation/AdaptiveWorkspace', () => ({
  AdaptiveWorkspace: ({ children }: { children: (wideRoster: boolean) => unknown }) => children(false),
}));
jest.mock('../features/app-updates/AppUpdateAnnouncementSheet', () => ({ AppUpdateAnnouncementSheet: () => null }));
jest.mock('../features/app-updates/BridgeUpgradeScreen', () => mockPage('BridgeUpgradeScreen'));
jest.mock('../features/sharing/ConversationArchiveSheet', () => ({ ConversationArchiveSheet: () => null }));
jest.mock('../features/sharing/ConversationExportSheet', () => ({ ConversationExportSheet: () => null }));
jest.mock('../features/sharing/IncomingShareCoordinator', () => ({ IncomingShareCoordinator: () => null }));
jest.mock('../screens/AccountSettings', () => ({
  ...mockPage('AccountSettingsScreen'),
  ...mockPage('AccountSettingsSectionScreen'),
  ...mockPage('ChatAppearanceScreen'),
  ...mockPage('HelpCenterScreen'),
  ...mockPage('ReleaseNotesHistoryScreen'),
}));
jest.mock('../screens/AccountSettings/DesignSystemScreen', () => mockPage('DesignSystemScreen'));
jest.mock('../screens/AgentSettings', () => ({
  ...mockPage('AgentSettingsRouteLoading'),
  ...mockPage('AgentSettingsScreen'),
  ...mockPage('AgentSettingsSectionScreen'),
}));
jest.mock('../screens/Connection/ConnectionScreen', () => mockPage('ConnectionScreen'));
jest.mock('../screens/Connection/ConnectionsScreen', () => mockPage('ConnectionsScreen'));
jest.mock('../screens/Connection/WebAccessScreen', () => mockPage('WebAccessScreen'));
jest.mock('../screens/Onboarding/OnboardingRoute', () => mockPage('OnboardingRoute'));
jest.mock('../screens/Onboarding/OpenClawDirectRoute', () => mockPage('OpenClawDirectRoute'));
// As the real controller does, it leaves the drawing to its children: on iOS that is the whole navigator.
jest.mock('../screens/Roster', () => {
  const react = require('react');
  return {
    ...mockPage('RosterView'),
    RosterController: ({ children }: { children: (props: object) => unknown }) => (
      react.createElement(react.Fragment, null, 'RosterController', children({}))
    ),
  };
});
jest.mock('../screens/Search', () => ({ ...mockPage('MessageDetailScreen'), ...mockPage('SearchScreen') }));
jest.mock('../screens/SessionPanel', () => ({ SessionPanelHost: () => null }));
jest.mock('../screens/SessionPanel/create-session', () => ({}));
jest.mock('../screens/Thread', () => mockPage('ThreadScreen'));

const PAGE_BY_ROUTE: Readonly<Record<typeof ROOT_ROUTE_NAMES[number], string>> = {
  Onboarding: 'OnboardingRoute',
  OpenClawDirect: 'OpenClawDirectRoute',
  Roster: 'RosterView',
  Thread: 'ThreadScreen',
  AgentSettings: 'AgentSettingsScreen',
  AgentSettingsSection: 'AgentSettingsSectionScreen',
  WebAccess: 'WebAccessScreen',
  Connections: 'ConnectionsScreen',
  DesignSystem: 'DesignSystemScreen',
  BridgeUpgrade: 'BridgeUpgradeScreen',
  Connection: 'ConnectionScreen',
  AccountSettings: 'AccountSettingsScreen',
  AccountSettingsSection: 'AccountSettingsSectionScreen',
  HelpCenter: 'HelpCenterScreen',
  ChatAppearance: 'ChatAppearanceScreen',
  ReleaseNotes: 'ReleaseNotesHistoryScreen',
  Search: 'SearchScreen',
  MessageDetail: 'MessageDetailScreen',
  Paywall: 'PaywallRouteBridge',
};

const connection = { id: 'openclaw', backendKind: 'openclaw', label: 'Desk', transportKind: 'local' };
const agent = { agentId: 'main', connectionId: 'openclaw', isMain: true, mainSessionKey: 'agent:main:main', name: 'Main' };
const reset = jest.fn();

const lastThread = { connectionId: 'openclaw', agentId: 'main', sessionKey: 'agent:main:main' };
function classicTree(overClient = false, activeRouteName?: 'Roster' | 'Onboarding' | 'Thread' | 'AgentSettings' | 'Search') {
  const services = {
    activeAdapter: null,
    activeRouteName,
    navigationTheme: { colors: {} },
    activeCapabilities: {},
    bridgeRelease: {},
    bridgeRemoteUpdate: { view: null },
    bridgeUpgradeIds: [],
    bridgeVersions: {},
    canAccessConnection: () => true,
    canAccessRosterAgent: () => true,
    classic: { exportTarget: null, manualSessions: [], pendingExport: { current: null }, sessionPanelRef: { current: null }, threadContext: activeRouteName ? lastThread : null },
    connections: {
      activeAdapter: null, activeConnectionId: 'openclaw', activeState: 'ready', connectionDetails: {}, connections: [connection],
      roster: [{ connection, agents: [{ agent }] }],
    },
    entitlement: { freeConnectionId: null, graceUntil: null, isPro: true, now: 1 },
    presentPaywall: jest.fn(),
    resolveConnectionFreeSlot: () => undefined,
    rootNavigationRef: { isReady: () => true, reset },
    settingsConnections: [],
    translate: (key: string) => key,
  } as unknown as AppServices;
  return <AppServicesProvider value={services}>{overClient ? <PhoneNavigator overClient /> : <ClassicApp />}</AppServicesProvider>;
}

function renderClassicApp(overClient = false) {
  return render(classicTree(overClient));
}

describe.each(['android', 'ios'] as const)('on %s', (platform) => {
  beforeEach(() => { mockPlatform = platform; mockPages.clear(); jest.clearAllMocks(); });

  test('mounts every root route once, in the order the navigator has always had', () => {
    const view = renderClassicApp();
    const routes = view.UNSAFE_getAllByType('Route' as never).map((node) => [
      node.props.name as string,
      node.findAll(({ type }) => typeof type === 'function').flatMap(({ children }) => children.filter((child) => typeof child === 'string')),
    ] as const);
    // iOS keeps one Roster controller around the navigator, so its Roster page only draws; Android's page has its own.
    const pages = Object.entries(PAGE_BY_ROUTE).map(([name, page]) => [
      name, name === 'Roster' && platform === 'android' ? ['RosterController', page] : [page],
    ]);

    expect(ROOT_ROUTE_NAMES.length).toBeGreaterThan(0);
    expect(routes.map(([name]) => name).sort()).toEqual([...ROOT_ROUTE_NAMES].sort());
    expect(routes).toEqual(pages);
    console.info(`ClassicApp mounts ${routes.length} of ${ROOT_ROUTE_NAMES.length} root routes on ${platform}`);
  });

  test('keeps all native pages above the new interface without mounting a second roster', () => {
    const view = renderClassicApp(true);
    expect(view.UNSAFE_getAllByType('Route' as never)).toHaveLength(ROOT_ROUTE_NAMES.length);
    expect(mockPages.has('RosterView')).toBe(false);
    expect(mockPages.has('ThreadScreen')).toBe(true);
    expect(mockPages.has('AccountSettingsScreen')).toBe(true);
  });

  test('keeps the Android stack parent mounted as touch handling passes to setup and back', () => {
    const view = render(classicTree(true, 'Roster'));
    const stackParent = () => view.UNSAFE_getAllByType('View' as never).find(node => node.props.pointerEvents);
    const parent = stackParent();
    expect(parent?.props).toMatchObject({ pointerEvents: 'none', collapsable: platform !== 'android' });
    view.rerender(classicTree(true, 'Onboarding'));
    expect(stackParent()).toBe(parent);
    expect(parent?.props).toMatchObject({ pointerEvents: 'auto', collapsable: platform !== 'android' });
    view.rerender(classicTree(true, 'Roster'));
    expect(stackParent()).toBe(parent);
    expect(parent?.props.pointerEvents).toBe('none');
  });

  test('shared pages lead back through the classic Roster and first run', async () => {
    renderClassicApp();

    await mockPages.get('ConnectionsScreen')?.onRemove('openclaw' as never);
    expect(mockRemoveConnection).toHaveBeenCalledWith('openclaw');
    expect(reset).toHaveBeenLastCalledWith({ index: 0, routes: [{ name: 'Roster' }] });

    mockPages.get('AccountSettingsSectionScreen')?.onAction({ action: 'reset-device' } as never);
    await Promise.resolve();
    expect(mockResetDevice).toHaveBeenCalledWith(expect.objectContaining({ connectionIds: ['openclaw'] }));
    expect(reset).toHaveBeenLastCalledWith({ index: 0, routes: [{ name: 'Onboarding', params: { presentation: 'root' } }] });
  });
});

test.each(['Thread', 'AgentSettings', 'Search'] as const)('iOS sidebar selection follows the visible page on %s', route => {
  mockPlatform = 'ios';
  const view = render(classicTree(false, route));
  const { RosterController } = require('../screens/Roster');
  expect(view.UNSAFE_getByType(RosterController).props.selectedThread).toEqual(route === 'Thread' ? lastThread : undefined);
});
