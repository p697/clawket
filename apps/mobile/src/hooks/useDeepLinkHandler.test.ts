import { Alert } from 'react-native';
import * as Linking from 'expo-linking';

// Capture the useEffect callback and useRef value
let effectCallback: (() => void | (() => void)) | null = null;
const refObject = { current: null as string | null };
const connectPairingLinkMock = jest.fn();
const mockPrompt = jest.fn();
const mockGetAdapter = jest.fn();
const mockGetSnapshot = jest.fn();
const mockUpsertConnection = jest.fn();
const mockActivate = jest.fn();
const mockRequestConfirmation = jest.fn();
const mockOpenPaywall = jest.fn();
const mockGatewayConnectSaved = jest.fn();
const mockActiveAdapter = {
  connection: { id: 'connection-1' },
  prompt: mockPrompt,
};
const mockRuntime = {
  getAdapter: mockGetAdapter,
  getSnapshot: mockGetSnapshot,
  upsertConnection: mockUpsertConnection,
  activate: mockActivate,
};

jest.mock('react', () => ({
  useEffect: jest.fn((cb: () => void | (() => void)) => {
    effectCallback = cb;
  }),
  useRef: jest.fn(() => refObject),
}));

jest.mock('../connection', () => ({
  getConnectionRuntime: () => mockRuntime,
}));

// The app catalog needs React; notices only need the key, which is the English copy.
jest.mock('../i18n', () => ({
  __esModule: true,
  default: { t: (key: string) => key },
}));

jest.mock('../contexts/GatewayScannerContext', () => ({
  useGatewayScanner: () => ({ connectPairingLink: connectPairingLinkMock }),
}));

jest.mock('../services/analytics/events', () => ({
  analyticsEvents: {
    gatewayConnectSaved: (...args: unknown[]) => mockGatewayConnectSaved(...args),
  },
}));

// Import after mocks are set up
import { useDeepLinkHandler, type DeepLinkDeps } from './useDeepLinkHandler';

describe('useDeepLinkHandler', () => {
  const mockNavigate = jest.fn();
  const mockIsReady = jest.fn(() => true);
  const mockCurrentRoute = jest.fn<{ name: string; params?: object } | undefined, []>();

  const deps: DeepLinkDeps = {
    rootNavigationRef: {
      isReady: mockIsReady,
      getCurrentRoute: mockCurrentRoute,
      navigate: mockNavigate,
      current: null,
    } as any,
    activeAdapter: mockActiveAdapter as any,
    activeConnectionId: 'connection-1',
    navigationReady: true,
    agentTarget: { agentId: 'hermes', sessionKey: 'main' },
    requestConfirmation: mockRequestConfirmation,
  };

  // Helper to simulate a deep link URL event
  function simulateUrl(url: string) {
    const addEventListener = Linking.addEventListener as jest.Mock;
    const urlCallback = addEventListener.mock.calls[0]?.[1];
    if (urlCallback) {
      urlCallback({ url });
    }
  }

  /** The conversations every connection lists. */
  function lists(roster: Record<string, string[]>, snapshot: object = {}) {
    mockGetSnapshot.mockReturnValue({
      connections: [{ id: 'existing' }],
      roster: Object.entries(roster).map(([id, keys]) => ({
        connection: { id, backendKind: 'hermes' },
        agents: [{ agent: { agentId: `agent-of-${id}`, mainSessionKey: 'main-of-hermes' }, sessions: keys.map((key) => ({ key })) }],
      })),
      ...snapshot,
    });
  }

  function confirmRequest() {
    const lastCall = mockRequestConfirmation.mock.calls.at(-1)?.[0];
    lastCall?.onConfirm();
  }

  beforeEach(() => {
    jest.clearAllMocks();
    refObject.current = null;
    effectCallback = null;
    deps.activeConnectionId = 'connection-1';
    deps.activeAdapter = mockActiveAdapter as any;
    deps.canAddConnection = undefined;
    deps.accessDeniedReason = undefined;
    deps.rosterSettling = false;
    deps.agentTarget = { agentId: 'hermes', sessionKey: 'main' };
    deps.navigationReady = true;
    deps.onOpenPaywall = mockOpenPaywall;
    mockIsReady.mockReturnValue(true);
    mockCurrentRoute.mockReturnValue({ name: 'Roster' });
    mockPrompt.mockResolvedValue({ runId: 'deep-link-run' });
    mockGetAdapter.mockReturnValue(mockActiveAdapter);
    lists({ 'connection-1': ['main', 'custom', 'abc', 'test', 'test-session'] });
    mockUpsertConnection.mockResolvedValue({
      connection: { id: 'connection-from-link' },
      created: true,
    });
    mockActivate.mockResolvedValue(undefined);

    // Reset Linking mocks
    (Linking.getInitialURL as jest.Mock).mockResolvedValue(null);
    (Linking.addEventListener as jest.Mock).mockReturnValue({ remove: jest.fn() });
  });

  function setupHook(overrides?: Partial<DeepLinkDeps>) {
    useDeepLinkHandler(overrides ? { ...deps, ...overrides } : deps);
    // Run the captured useEffect callback
    if (effectCallback) effectCallback();
  }

  describe('URL filtering', () => {
    it('hands a matching invitation or an upgrade notice to the page once and ignores lookalikes', async () => {
      const address = 'https://web.clawket.ai/link#2.not-a-real-invitation';
      const openInvitation = jest.fn();
      (Linking.getInitialURL as jest.Mock).mockResolvedValue(address);
      setupHook({ openInvitation });
      simulateUrl(address);
      await flushPromises();
      for (const other of [
        address.replace('https:', 'http:'), address.replace('.ai', '.ai.example'), address.replace('/link', '/link/extra'),
        address.replace('#2.', '#1.'),
      ]) simulateUrl(other);
      expect(openInvitation).toHaveBeenCalledTimes(1);
      expect(openInvitation).toHaveBeenCalledWith(address);
      expect(connectPairingLinkMock).not.toHaveBeenCalled();
      expect(mockRequestConfirmation).not.toHaveBeenCalled();
    });

    it('routes a widget to the new composer when only a linked computer is saved', async () => {
      const openNew = jest.fn();
      setupHook({ activeConnectionId: null, activeAdapter: null, agentTarget: null, openNew });
      await flushPromises();
      simulateUrl('clawket://widget?action=voice');
      expect(openNew).toHaveBeenCalledWith({ do: 'new', start: 'voice' });
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('should ignore non-clawket URLs', async () => {
      (Linking.getInitialURL as jest.Mock).mockResolvedValue('https://example.com');
      setupHook();
      await flushPromises();
      expect(mockRequestConfirmation).not.toHaveBeenCalled();
    });

    it('should process clawket:// URLs from initial URL', async () => {
      (Linking.getInitialURL as jest.Mock).mockResolvedValue(
        'clawket://config'
      );
      setupHook();
      await flushPromises();
      expect(mockRequestConfirmation).toHaveBeenCalledWith({
        action: { type: 'config' },
        onConfirm: expect.any(Function),
      });
    });

    it('should process clawket:// URLs from events', async () => {
      setupHook();
      await flushPromises();
      simulateUrl('clawket://config');
      expect(mockRequestConfirmation).toHaveBeenCalledWith({
        action: { type: 'config' },
        onConfirm: expect.any(Function),
      });
    });

    it('should send an official pairing Universal Link directly to the secure pairing flow', async () => {
      const url = 'https://registry.clawket.ai/pair/ps_abc123#k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
      setupHook();
      await flushPromises();
      simulateUrl(url);
      expect(connectPairingLinkMock).toHaveBeenCalledWith(url);
      expect(mockRequestConfirmation).not.toHaveBeenCalled();
    });

    it('paywalls a second pairing and resumes the same secure link after purchase', async () => {
      const url = 'https://registry.clawket.ai/pair/ps_abc123#k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
      deps.canAddConnection = false;
      setupHook();
      await flushPromises();
      simulateUrl(url);
      expect(connectPairingLinkMock).not.toHaveBeenCalled();
      expect(mockOpenPaywall).toHaveBeenCalledWith('gatewayConnections', expect.any(Function));
      await mockOpenPaywall.mock.calls[0]?.[1]?.();
      expect(connectPairingLinkMock).toHaveBeenCalledWith(url);
    });
  });

  describe('a pairing link and the pairing page', () => {
    const url = 'https://registry.clawket.ai/pair/ps_abc123#k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    it('stays on an open pairing page and keeps what the page already is', async () => {
      mockCurrentRoute.mockReturnValue({ name: 'Onboarding', params: { presentation: 'modal', page: 'connect', initialBackend: 'openclaw' } });
      setupHook();
      await flushPromises();
      simulateUrl(url);
      expect(mockNavigate).toHaveBeenCalledWith('Onboarding', { presentation: 'modal', page: 'connect', initialBackend: 'openclaw', pairingUrl: url });
      expect(connectPairingLinkMock).not.toHaveBeenCalled();
    });

    it('opens the page for someone without a computer, once navigation is ready', async () => {
      (Linking.getInitialURL as jest.Mock).mockResolvedValue(url);
      setupHook({ activeConnectionId: null, navigationReady: false });
      await flushPromises();
      expect(mockNavigate).not.toHaveBeenCalled();
      setupHook({ activeConnectionId: null });
      await flushPromises();
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith('Onboarding', { presentation: 'modal', pairingUrl: url });
    });
  });

  describe('deduplication', () => {
    it('should not process the same URL twice', async () => {
      setupHook();
      await flushPromises();
      simulateUrl('clawket://config');
      simulateUrl('clawket://config');
      expect(mockRequestConfirmation).toHaveBeenCalledTimes(1);
    });

    it('should process different URLs', async () => {
      setupHook();
      await flushPromises();
      simulateUrl('clawket://config');
      simulateUrl('clawket://session?key=abc');
      expect(mockRequestConfirmation).toHaveBeenCalledTimes(2);
    });
  });

  it('does not reopen the cold-start widget when connection state rerenders, but allows later widget taps', async () => {
    (Linking.getInitialURL as jest.Mock).mockResolvedValue('clawket://widget?action=chat');
    setupHook();
    await flushPromises();
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    setupHook();
    await flushPromises();
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    simulateUrl('clawket://widget?action=chat');
    expect(mockNavigate).toHaveBeenCalledTimes(2);
    expect(mockPrompt).not.toHaveBeenCalled();
  });

  it('waits for a real widget Agent and navigation readiness instead of opening a fallback identity', async () => {
    deps.agentTarget = null; deps.navigationReady = false;
    (Linking.getInitialURL as jest.Mock).mockResolvedValue('clawket://widget?action=skills');
    setupHook(); await flushPromises();
    expect(mockNavigate).not.toHaveBeenCalled();
    deps.agentTarget = { agentId: 'hermes', sessionKey: 'main' }; deps.navigationReady = true;
    setupHook(); await flushPromises();
    expect(mockNavigate).toHaveBeenCalledWith('Thread', expect.objectContaining({ agentId: 'hermes', sessionKey: 'main', shortcut: 'skills' }));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('does not resume a widget into a replaced connection after purchasing', async () => {
    deps.agentTarget = { agentId: 'hermes', sessionKey: 'main', accessDeniedReason: 'gatewayConnections' };
    (Linking.getInitialURL as jest.Mock).mockResolvedValue('clawket://widget?action=chat');
    setupHook(); await flushPromises();
    const resume = mockOpenPaywall.mock.calls[0][1];
    mockGetSnapshot.mockReturnValue({ activeConnectionId: 'connection-2', activeAdapter: {} });
    await resume();
    expect(mockNavigate).not.toHaveBeenCalled();
    mockGetSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: mockActiveAdapter });
    await resume();
    expect(mockNavigate).toHaveBeenCalledWith('Thread', expect.objectContaining({ connectionId: 'connection-1', agentId: 'hermes' }));
  });

  describe('agent links', () => {
    const thread = (text: string, sessionKey = 'main', connectionId = 'connection-1') => ['Thread', {
      connectionId,
      agentId: sessionKey === 'main' ? 'hermes' : `agent-of-${connectionId}`,
      sessionKey,
      from: 'deeplink',
      composerDraft: { id: expect.stringMatching(/^deeplink:\d+$/), text },
    }];

    afterEach(() => expect(mockPrompt).not.toHaveBeenCalled());

    it.each([
      ['clawket://agent?message=hello', 'hello', 'main'],
      ['clawket://agent?message=hello&sessionKey=custom', 'hello', 'custom'],
      ['clawket://agent?message=%2Fthink%20high', '/think high', 'main'],
    ])('puts the text of %s in the composer and never sends it', async (url, text, sessionKey) => {
      setupHook();
      await flushPromises();
      simulateUrl(url);
      await flushPromises();
      expect(mockRequestConfirmation).not.toHaveBeenCalled();
      expect(mockNavigate.mock.calls).toEqual([thread(text, sessionKey)]);
      expect(mockGetAdapter).not.toHaveBeenCalled();
    });

    it('opens the launch link once, and again when it is tapped again', async () => {
      const url = 'clawket://agent?message=hello';
      (Linking.getInitialURL as jest.Mock).mockResolvedValue(url);
      setupHook();
      await flushPromises();
      setupHook();
      await flushPromises();
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      simulateUrl(url);
      expect(mockNavigate).toHaveBeenCalledTimes(2);
    });

    it('waits for navigation and the real Agent on a cold start', async () => {
      deps.agentTarget = null;
      deps.navigationReady = false;
      (Linking.getInitialURL as jest.Mock).mockResolvedValue('clawket://agent?message=hello&sessionKey=custom');
      setupHook();
      await flushPromises();
      expect(mockNavigate).not.toHaveBeenCalled();
      deps.agentTarget = { agentId: 'hermes', sessionKey: 'main' };
      deps.navigationReady = true;
      setupHook();
      await flushPromises();
      expect(mockNavigate.mock.calls).toEqual([thread('hello', 'custom')]);
    });

    it('keeps the same draft behind the paywall, for the same connection only', async () => {
      deps.agentTarget = { agentId: 'hermes', sessionKey: 'main', accessDeniedReason: 'agents' };
      setupHook();
      await flushPromises();
      simulateUrl('clawket://agent?message=hello');
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockOpenPaywall).toHaveBeenCalledWith('agents', expect.any(Function));
      const resume = mockOpenPaywall.mock.calls[0][1];
      mockGetSnapshot.mockReturnValue({ activeConnectionId: 'connection-2', activeAdapter: {} });
      await resume();
      expect(mockNavigate).not.toHaveBeenCalled();
      mockGetSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: mockActiveAdapter });
      await resume();
      expect(mockNavigate.mock.calls).toEqual([thread('hello')]);
    });

    it('opens the connection that has the linked conversation, with the text as a draft', async () => {
      lists({ 'connection-1': ['one'], 'connection-2': ['two'] });
      setupHook();
      await flushPromises();
      simulateUrl('clawket://agent?message=hello&sessionKey=two');
      expect(mockNavigate.mock.calls).toEqual([thread('hello', 'two', 'connection-2')]);
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(mockActivate).not.toHaveBeenCalled();
    });

    it.each([
      ['none', { 'connection-1': ['one'], 'connection-2': ['two'] }, 'None of your connections lists this conversation.'],
      ['two', { 'connection-1': ['custom'], 'connection-2': ['custom'] }, 'More than one connection has this conversation. Open it from the list.'],
    ])('opens nothing when %s of the connections has the linked conversation', async (_count, roster, message) => {
      lists(roster);
      setupHook();
      await flushPromises();
      simulateUrl('clawket://agent?message=hello&sessionKey=custom');
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenCalledTimes(1);
      expect(Alert.alert).toHaveBeenLastCalledWith('Could not open this conversation', message, [{ text: 'OK' }]);
    });

    it('waits for the list of a starting connection before it gives up', async () => {
      lists({ 'connection-1': [] });
      deps.rosterSettling = true;
      setupHook();
      await flushPromises();
      simulateUrl('clawket://agent?message=hello&sessionKey=new');
      setupHook();
      await flushPromises();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(Alert.alert).not.toHaveBeenCalled();
      lists({ 'connection-1': ['new'] });
      deps.rosterSettling = false;
      setupHook();
      await flushPromises();
      expect(mockNavigate.mock.calls).toEqual([thread('hello', 'new')]);
      expect(Alert.alert).not.toHaveBeenCalled();
    });

    it('asks to pay for the connection it opens, and looks again afterwards', async () => {
      lists({ 'connection-1': ['one'], 'connection-2': ['two'] });
      deps.accessDeniedReason = (connectionId, agentId) => (
        connectionId === 'connection-2' && agentId === 'agent-of-connection-2' ? 'gatewayConnections' : null);
      setupHook();
      await flushPromises();
      simulateUrl('clawket://agent?message=hello&sessionKey=one');
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      simulateUrl('clawket://agent?message=hello&sessionKey=two');
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockOpenPaywall.mock.calls).toEqual([['gatewayConnections', expect.any(Function)]]);
      const resume = mockOpenPaywall.mock.calls[0][1];
      lists({ 'connection-1': ['one', 'two'], 'connection-2': ['two'] });
      await resume();
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(Alert.alert).toHaveBeenCalledTimes(1);
      lists({ 'connection-1': ['one'], 'connection-2': ['two'] });
      await resume();
      expect(mockNavigate.mock.calls[1]).toEqual(thread('hello', 'two', 'connection-2'));
    });

    it('asks for a connection when there is none', async () => {
      deps.activeConnectionId = null;
      deps.agentTarget = null;
      setupHook();
      await flushPromises();
      simulateUrl('clawket://agent?message=hello');
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenLastCalledWith(
        'Connection required',
        'Connect to an Agent before sending this message.',
        [{ text: 'OK' }],
      );
    });
  });

  describe('confirmation requests', () => {
    beforeEach(async () => {
      setupHook();
      await flushPromises();
    });

    it('should show session action description', () => {
      simulateUrl('clawket://session?key=test-session');
      expect(mockRequestConfirmation).toHaveBeenCalledWith({
        action: { type: 'session', key: 'test-session' },
        onConfirm: expect.any(Function),
      });
    });

    it('should show config action description', () => {
      simulateUrl('clawket://config');
      expect(mockRequestConfirmation).toHaveBeenCalledWith({
        action: { type: 'config' },
        onConfirm: expect.any(Function),
      });
    });

    it('should show connect action description', () => {
      simulateUrl('clawket://connect?url=https://example.com&token=abc');
      expect(mockRequestConfirmation).toHaveBeenCalledWith({
        action: {
          type: 'connect',
          url: 'https://example.com',
          token: 'abc',
          password: undefined,
        },
        onConfirm: expect.any(Function),
      });
    });
  });

  describe('executeAction (after confirmation)', () => {
    beforeEach(async () => {
      setupHook();
      await flushPromises();
    });

    it('should navigate directly to the linked session', () => {
      simulateUrl('clawket://session?key=test');
      confirmRequest();
      expect(mockNavigate).toHaveBeenCalledWith('Thread', {
        connectionId: 'connection-1',
        agentId: 'agent-of-connection-1',
        sessionKey: 'test',
        from: 'deeplink',
      });
    });

    it('should open the connection that has the linked session', () => {
      lists({ 'connection-1': ['one'], 'connection-2': ['two'] });
      simulateUrl('clawket://session?key=two');
      expect(mockNavigate).not.toHaveBeenCalled();
      confirmRequest();
      expect(mockNavigate.mock.calls).toEqual([['Thread', {
        connectionId: 'connection-2', agentId: 'agent-of-connection-2', sessionKey: 'two', from: 'deeplink',
      }]]);
      expect(mockPrompt).not.toHaveBeenCalled();
    });

    it.each([
      ['none', { 'connection-1': ['one'], 'connection-2': ['two'] }, 'None of your connections lists this conversation.'],
      ['two', { 'connection-1': ['test'], 'connection-2': ['test'] }, 'More than one connection has this conversation. Open it from the list.'],
    ])('should not ask or open anything when %s of the connections has the session', (_count, roster, message) => {
      lists(roster);
      simulateUrl('clawket://session?key=test');
      expect(mockRequestConfirmation).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenLastCalledWith('Could not open this conversation', message, [{ text: 'OK' }]);
    });

    it('should look again when the question is answered', () => {
      simulateUrl('clawket://session?key=test');
      lists({ 'connection-1': ['test'], 'connection-2': ['test'] });
      confirmRequest();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenCalledTimes(1);
    });

    it('should navigate to Account Settings for a config action', () => {
      simulateUrl('clawket://config');
      confirmRequest();
      expect(mockNavigate).toHaveBeenCalledWith('AccountSettings');
    });

    it('should upsert and activate an OpenClaw custom connection with token credentials', async () => {
      simulateUrl('clawket://connect?url=https://example.com&token=secret');
      confirmRequest();
      await flushPromises();
      expect(mockUpsertConnection).toHaveBeenCalledWith({
        backendKind: 'openclaw',
        transportKind: 'custom',
        label: 'Custom (example.com)',
        url: 'https://example.com',
        auth: { token: 'secret' },
      });
      expect(mockActivate).toHaveBeenCalledWith('connection-from-link');
      expect(mockGatewayConnectSaved).toHaveBeenCalledWith({
        backend: 'openclaw',
        transport: 'custom',
        source: 'deeplink',
      });
      expect(mockUpsertConnection.mock.invocationCallOrder[0]).toBeLessThan(
        mockActivate.mock.invocationCallOrder[0],
      );
    });

    it('paywalls a second custom connection and resumes its original action', async () => {
      deps.canAddConnection = false;
      simulateUrl('clawket://connect?url=https://example.com&token=secret');
      confirmRequest();
      await flushPromises();
      expect(mockUpsertConnection).not.toHaveBeenCalled();
      expect(mockOpenPaywall).toHaveBeenCalledWith('gatewayConnections', expect.any(Function));
      await mockOpenPaywall.mock.calls[0]?.[1]?.();
      await flushPromises();
      expect(mockUpsertConnection).toHaveBeenCalledTimes(1);
      expect(mockActivate).toHaveBeenCalledWith('connection-from-link');
    });

    it('should store password-only credentials in the connection registry', async () => {
      simulateUrl('clawket://connect?url=https://example.com&password=secret');
      confirmRequest();
      await flushPromises();
      expect(mockUpsertConnection).toHaveBeenCalledWith({
        backendKind: 'openclaw',
        transportKind: 'custom',
        label: 'Custom (example.com)',
        url: 'https://example.com',
        auth: { password: 'secret' },
      });
      expect(mockActivate).toHaveBeenCalledWith('connection-from-link');
    });

    it('should report a registry failure without activating a partial connection', async () => {
      mockUpsertConnection.mockRejectedValueOnce(new Error('secure write failed'));
      simulateUrl('clawket://connect?url=https://example.com&token=secret');
      confirmRequest();
      await flushPromises();
      expect(mockActivate).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenLastCalledWith(
        'Connection failed',
        'Could not save this connection. Try again.',
        [{ text: 'OK' }],
      );
    });

    it('should report an activation failure after the connection is saved', async () => {
      mockActivate.mockRejectedValueOnce(new Error('switch failed'));
      simulateUrl('clawket://connect?url=https://example.com');
      confirmRequest();
      await flushPromises();
      expect(mockUpsertConnection).toHaveBeenCalledTimes(1);
      expect(mockActivate).toHaveBeenCalledWith('connection-from-link');
      expect(Alert.alert).toHaveBeenLastCalledWith(
        'Connection failed',
        'Could not save this connection. Try again.',
        [{ text: 'OK' }],
      );
    });

    it('should not navigate a session action without an active connection', () => {
      deps.activeConnectionId = null;
      simulateUrl('clawket://session?key=test');
      expect(mockRequestConfirmation).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockPrompt).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenLastCalledWith(
        'Connection required',
        'Connect to an Agent before opening this session.',
        [{ text: 'OK' }],
      );
    });
  });

  describe('invalid URLs', () => {
    it('should not show alert for unknown routes', async () => {
      setupHook();
      await flushPromises();
      simulateUrl('clawket://unknown');
      expect(mockRequestConfirmation).not.toHaveBeenCalled();
    });

    it('should ignore an agent link without text', async () => {
      setupHook();
      await flushPromises();
      simulateUrl('clawket://agent');
      expect(mockRequestConfirmation).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });

  describe('cleanup', () => {
    it('should return cleanup function that removes listener', () => {
      const mockRemove = jest.fn();
      (Linking.addEventListener as jest.Mock).mockReturnValue({ remove: mockRemove });
      useDeepLinkHandler(deps);
      const cleanup = effectCallback?.() as (() => void) | undefined;
      if (typeof cleanup === 'function') {
        cleanup();
        expect(mockRemove).toHaveBeenCalled();
      }
    });
  });
});

function flushPromises() {
  return new Promise((resolve) => process.nextTick(resolve));
}
