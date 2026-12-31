import React from 'react';
import { act, render } from '@testing-library/react-native';
import { withPairingRejection } from '../../services/pairing-rejection';
import { PairingSessionError } from '../../services/pairing-session';
import type { AgentListScreen } from './AgentListScreen';
import type { CodeScreen } from './CodeScreen';
import type { ConnectScreenProps } from './ConnectScreen';
import type { DesktopStartScreen } from './DesktopStartScreen';
import type { DoorwayScreenProps } from './DoorwayScreen';
import type { NoAssistantScreen } from './NoAssistantScreen';
import { OnboardingRoute, type OnboardingRouteProps } from './OnboardingRoute';
import type { PairingPageActions } from './PairingPage';

type Shown = {
  doorway?: DoorwayScreenProps;
  connect?: ConnectScreenProps;
  code?: React.ComponentProps<typeof CodeScreen>;
  agents?: React.ComponentProps<typeof AgentListScreen>;
  desktop?: React.ComponentProps<typeof DesktopStartScreen>;
  'no-assistant'?: React.ComponentProps<typeof NoAssistantScreen>;
};
let mockShown: Shown = {};
const mockPage = (name: keyof Shown) => (props: never) => { mockShown = { [name]: props }; return null; };
jest.mock('./DoorwayScreen', () => ({ DoorwayScreen: (props: never) => mockPage('doorway')(props) }));
jest.mock('./ConnectScreen', () => ({ ConnectScreen: (props: never) => mockPage('connect')(props) }));
jest.mock('./CodeScreen', () => ({ CodeScreen: (props: never) => mockPage('code')(props) }));
jest.mock('./AgentListScreen', () => ({ AgentListScreen: (props: never) => mockPage('agents')(props) }));
jest.mock('./DesktopStartScreen', () => ({ DesktopStartScreen: (props: never) => mockPage('desktop')(props) }));
jest.mock('./NoAssistantScreen', () => ({ NoAssistantScreen: (props: never) => mockPage('no-assistant')(props) }));
jest.mock('./ConnectingStage', () => ({ CONNECTED_MOMENT_MS: 800 }));
const mockDesktop = jest.fn();
jest.mock('./DesktopPairing', () => ({ DesktopPairing: (props: unknown) => { mockDesktop(props); return null; } }));

let mockRuntime: Record<string, unknown>;
let mockApp: { debugMode: boolean };
let mockPro: { isPro: boolean; requirePro: jest.Mock };
const mockScanner = { connectPairingCode: jest.fn(), connectPairingLink: jest.fn(), openGatewayScanner: jest.fn() };
const mockCoordinator = { getSnapshot: jest.fn(), probeActive: jest.fn(async () => true), markLaunchPaywallShown: jest.fn() };
const mockCode = jest.fn();
const mockLink = jest.fn();
const mockPayload = jest.fn();
jest.mock('../../connection', () => ({
  getConnectionRuntime: () => mockCoordinator,
  useConnections: () => mockRuntime,
  connectBackendPairingCode: (input: unknown) => mockCode(input),
  connectBackendPairingLink: (input: unknown) => mockLink(input),
  connectBackendPairingPayload: (input: unknown) => mockPayload(input),
  resolvePairingPayloadBackend: (payload: { backendKind?: string }) => payload.backendKind ?? null,
  resolvePairingValidationReason: jest.requireActual('../../connection/pairing/pairing-validation').resolvePairingValidationReason,
}));
jest.mock('../../contexts/AppContext', () => ({ useAppContext: () => mockApp }));
jest.mock('../../contexts/GatewayScannerContext', () => ({ useGatewayScanner: () => mockScanner }));
jest.mock('../../contexts/ProPaywallContext', () => ({ useProPaywall: () => mockPro }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, data: Record<string, string> = {}) => key.replace(/\{\{(\w+)\}\}/g, (_, name) => String(data[name])),
}) }));
const mockSuccess = jest.fn();
const mockWarning = jest.fn();
jest.mock('../../services/haptics', () => ({ triggerSuccessHaptic: () => mockSuccess(), triggerWarningHaptic: () => mockWarning() }));
const mockShare = jest.fn();
jest.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios },
  Share: { share: (content: unknown) => mockShare(content), dismissedAction: 'dismissedAction' },
  StyleSheet: { create: (styles: unknown) => styles },
}));
jest.mock('../../components/ui/FloatingButton', () => ({ FloatingButton: 'FloatingButton' }));
jest.mock('../../components/ui/DirectionalIcon', () => ({}));
jest.mock('lucide-react-native', () => ({ Settings: 'Settings', X: 'X' }));
const mockCopied = jest.fn(async (_text: string) => true);
jest.mock('expo-clipboard', () => ({ setStringAsync: (text: string) => mockCopied(text), getStringAsync: async () => 'clipboard' }));
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));

const snapshot = (id?: string, backendKind = 'openclaw', state = 'ready') => ({
  initialized: true,
  connections: id ? [{ id, backendKind, transportKind: 'relay', label: 'Computer' }] : [],
  activeConnectionId: id ?? null,
  activeState: id ? state : 'idle',
  roster: [],
  error: null,
});

function show(params: Record<string, unknown> | undefined, overrides: Partial<OnboardingRouteProps> = {}) {
  const navigation = { goBack: jest.fn(), navigate: jest.fn(), push: jest.fn(), reset: jest.fn() };
  const props = { navigation, route: { key: 'k', name: 'Onboarding', params }, ...overrides } as unknown as OnboardingRouteProps;
  const view = render(<OnboardingRoute {...props} />);
  return { navigation, props, again: (next: Record<string, unknown> = {}) => view.rerender(<OnboardingRoute {...props} {...next} />) };
}
const page = () => mockShown.connect ?? mockShown.code;
const does = (): PairingPageActions => page()!.actions;
const act2 = async (work: () => void) => { await act(async () => { work(); }); };

// react-test-renderer announces its own deprecation on every render.
let consoleError: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  consoleError = jest.spyOn(console, 'error').mockImplementation((message) => {
    if (!String(message).includes('react-test-renderer is deprecated')) throw new Error(String(message));
  });
  mockShown = {};
  mockApp = { debugMode: false };
  mockPro = { isPro: false, requirePro: jest.fn(() => false) };
  mockRuntime = snapshot();
  mockCoordinator.getSnapshot.mockImplementation(() => snapshot('new'));
  mockCode.mockResolvedValue({ backendKind: 'openclaw', connectionId: 'new' });
  mockLink.mockResolvedValue({ backendKind: 'openclaw', connectionId: 'new' });
  mockPayload.mockResolvedValue({ backendKind: 'openclaw', connectionId: 'new' });
  mockShare.mockResolvedValue({ action: 'sharedAction' });
});
afterEach(() => { consoleError.mockRestore(); jest.useRealTimers(); });

it('turns every answer on the first page into its own screen', () => {
  const onDoorwayChosen = jest.fn();
  const { navigation } = show(undefined, { onDoorwayChosen });
  const doorway = mockShown.doorway!;
  doorway.onAssistant('hermes');
  doorway.onOthers();
  doorway.onHaveCode();
  doorway.onNoAssistant();
  expect(navigation.push.mock.calls.map(([, params]) => [params.page, params.initialBackend])).toEqual([
    ['connect', 'hermes'], ['agents', undefined], ['code', undefined], ['no-assistant', undefined],
  ]);
  expect(onDoorwayChosen.mock.calls.flat()).toEqual(['hermes', 'others', 'code', 'no_assistant']);
});

it('opens desktop pairing only from the quiet lists, and never in Preview', () => {
  const { navigation } = show({ page: 'agents' });
  mockShown.agents!.onDesktop!();
  mockShown.agents!.onChoose('codex');
  expect(navigation.push.mock.calls.map(([, params]) => params.page)).toEqual(['desktop', 'connect']);
  mockApp = { debugMode: true };
  show({ page: 'code' });
  expect(mockShown.code!.onDesktop).toBeUndefined();
});

describe('a typed or pasted code', () => {
  it('pairs, smiles once and opens the assistant without a paywall in the way', async () => {
    jest.useFakeTimers();
    const onConnected = jest.fn();
    const { again } = show({ initialBackend: 'openclaw' }, { onConnected });
    await act2(() => does().onText({ kind: 'code', code: '123456' }));
    expect(mockCode).toHaveBeenCalledWith(expect.objectContaining({ backendKind: 'openclaw', environment: 'production', pairingCode: '123456' }));
    expect(page()!.status).toEqual({ kind: 'connecting', phase: 'waiting_bridge' });
    expect(mockSuccess).not.toHaveBeenCalled();
    mockRuntime = snapshot('new');
    again();
    again();
    expect(page()!.status).toEqual({ kind: 'connecting', phase: 'ready' });
    act(() => { jest.advanceTimersByTime(799); });
    expect(onConnected).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(1); });
    expect(mockCoordinator.markLaunchPaywallShown).toHaveBeenCalledTimes(1);
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(onConnected).toHaveBeenCalledWith({ connectionId: 'new', backendKind: 'openclaw', reviewedChat: undefined });
    expect(mockSuccess).toHaveBeenCalledTimes(1);
  });

  it('is claimed once however often it is submitted', async () => {
    mockCode.mockReturnValue(new Promise(() => {}));
    show({ initialBackend: 'openclaw' });
    await act2(() => { does().onText({ kind: 'code', code: '123456' }); does().onText({ kind: 'code', code: '123456' }); });
    expect(mockCode).toHaveBeenCalledTimes(1);
  });

  it('leaves a clean page when the person declines the computer', async () => {
    mockCode.mockResolvedValue(null);
    const onConnected = jest.fn();
    show({ initialBackend: 'openclaw' }, { onConnected });
    await act2(() => does().onText({ kind: 'code', code: '123456' }));
    expect(page()!.status).toEqual({ kind: 'idle' });
    expect(mockWarning).not.toHaveBeenCalled();
  });

  it('follows the Registry to the Agent the code belongs to, and says so', async () => {
    const wrong = withPairingRejection(new PairingSessionError('PAIRING_SESSION_NOT_FOUND', 'no'), { error: { reason: 'other_backend', backend: 'hermes' } });
    mockCode.mockRejectedValueOnce(wrong).mockReturnValueOnce(new Promise(() => {}));
    show({ initialBackend: 'openclaw' });
    await act2(() => does().onText({ kind: 'code', code: '234567' }));
    expect(mockCode.mock.calls.map(([input]) => input.backendKind)).toEqual(['openclaw', 'hermes']);
    expect(mockShown.connect).toMatchObject({ backendKind: 'hermes', stageNote: 'Connecting to Hermes instead', status: { kind: 'connecting' } });
  });

  it('follows only once', async () => {
    const wrong = (backend: string) => withPairingRejection(new PairingSessionError('PAIRING_SESSION_NOT_FOUND', 'no'), { error: { reason: 'other_backend', backend } });
    mockCode.mockRejectedValueOnce(wrong('hermes')).mockRejectedValueOnce(wrong('openclaw'));
    const onPairingFailed = jest.fn();
    show({ initialBackend: 'openclaw' }, { onPairingFailed });
    await act2(() => does().onText({ kind: 'code', code: '234567' }));
    expect(mockCode).toHaveBeenCalledTimes(2);
    expect(page()!.status).toMatchObject({ kind: 'error', failure: { kind: 'other_backend' } });
    expect(onPairingFailed).toHaveBeenCalledTimes(1);
  });

  it('is tried on the named Agent when an older Registry cannot say why it refused', async () => {
    mockCode.mockRejectedValueOnce(new PairingSessionError('PAIRING_SESSION_NOT_FOUND', 'no')).mockReturnValueOnce(new Promise(() => {}));
    const onPairingFailed = jest.fn();
    show({ page: 'code' }, { onPairingFailed });
    await act2(() => does().onText({ kind: 'code', code: '123456' }));
    expect(page()!.status).toEqual({ kind: 'error', failure: { kind: 'unrecognized', method: 'code' } });
    expect(onPairingFailed).toHaveBeenCalledWith({ backendKind: 'openclaw', method: 'code', reason: 'unrecognized' });
    expect(mockWarning).toHaveBeenCalledTimes(1);
    await act2(() => does().onChooseAgent('codex'));
    expect(mockCode).toHaveBeenLastCalledWith(expect.objectContaining({ backendKind: 'codex', pairingCode: '123456' }));
  });

  it.each([
    ['hermes', { kind: 'code', code: '120456' }, 'openclaw'],
    ['hermes', { kind: 'code', code: '234567' }, 'hermes'],
    ['openclaw', { kind: 'code', code: 'ABC234', backendKind: 'hermes' }, 'hermes'],
  ] as const)('on the %s page sends %j to %s', async (chosen, text, owner) => {
    show({ initialBackend: chosen });
    await act2(() => does().onText(text));
    expect(mockCode).toHaveBeenCalledWith(expect.objectContaining({ backendKind: owner }));
  });

  it('uses the isolated Preview services', async () => {
    mockApp = { debugMode: true };
    show({ initialBackend: 'hermes' });
    expect(mockShown.connect!.preview).toBe(true);
    await act2(() => does().onText({ kind: 'code', code: 'ABC234' }));
    expect(mockCode).toHaveBeenCalledWith(expect.objectContaining({ environment: 'preview', debugMode: true }));
  });

  it('clears its failure as soon as the person starts over, and retries the same code', async () => {
    mockCode.mockRejectedValue(new PairingSessionError('PAIRING_NETWORK_ERROR', 'offline'));
    show({ initialBackend: 'openclaw' });
    await act2(() => does().onText({ kind: 'code', code: '123456' }));
    expect(page()!.status).toEqual({ kind: 'error', failure: { kind: 'network', method: 'code' } });
    await act2(() => does().onRetry());
    expect(mockCode).toHaveBeenCalledTimes(2);
    act(() => does().onEdit());
    expect(page()!.status).toEqual({ kind: 'idle' });
  });

  it('reports only the new connection, and probes only that one', async () => {
    mockPro.isPro = true;
    mockRuntime = snapshot('existing', 'openclaw', 'offline');
    const { again } = show({ initialBackend: 'openclaw', presentation: 'modal' });
    expect(page()!.status).toEqual({ kind: 'idle' });
    await act2(() => does().onText({ kind: 'code', code: '123456' }));
    mockRuntime = snapshot('new', 'openclaw', 'offline');
    again();
    expect(page()!.status).toEqual({ kind: 'offline' });
    await act2(() => does().onRetry());
    expect(mockCoordinator.probeActive).toHaveBeenCalledTimes(1);
    expect(mockCode).toHaveBeenCalledTimes(1);
  });
});

describe('a link', () => {
  const url = 'https://hermes-registry.example/pair/x';
  it('goes to the Agent it names', async () => {
    mockLink.mockResolvedValue({ backendKind: 'hermes', connectionId: 'new' });
    show({ initialBackend: 'openclaw' });
    await act2(() => does().onText({ kind: 'link', url, backendKind: 'hermes' }));
    expect(mockLink).toHaveBeenCalledWith(expect.objectContaining({ backendKind: 'hermes', url }));
    expect(mockShown.connect!.backendKind).toBe('hermes');
  });

  it('tapped outside is handled in place, once, on the page of its Agent', async () => {
    mockLink.mockRejectedValue(new PairingSessionError('PAIRING_SESSION_EXPIRED', 'old'));
    const link = `https://hermes-registry.clawket.ai/pair/ps_abc123#k=${'A'.repeat(43)}`;
    const { again, navigation } = show({ pairingUrl: link });
    await act2(() => {});
    again();
    expect(mockShown.connect).toMatchObject({ backendKind: 'hermes', status: { kind: 'error', failure: { kind: 'expired', method: 'link' } } });
    expect(mockLink).toHaveBeenCalledTimes(1);
    act(() => does().onBack());
    expect(mockShown.doorway).toBeDefined();
    expect(navigation.goBack).not.toHaveBeenCalled();
  });

  it('cut short says so without asking a server', async () => {
    show({ initialBackend: 'openclaw' });
    await act2(() => does().onText({ kind: 'broken_link' }));
    expect(page()!.status).toEqual({ kind: 'error', failure: { kind: 'broken_link', method: 'link' } });
    expect(mockLink).not.toHaveBeenCalled();
  });
});

describe('a QR code', () => {
  const scan = () => mockScanner.openGatewayScanner.mock.calls.at(-1)![0];
  it('pairs the Agent it names even from another Agent’s page', async () => {
    mockPayload.mockResolvedValue({ backendKind: 'pi', connectionId: 'new' });
    const onScanQrTapped = jest.fn();
    show({ initialBackend: 'openclaw' }, { onScanQrTapped });
    act(() => does().onScan());
    expect(onScanQrTapped).toHaveBeenCalledWith('openclaw');
    await act2(() => { void scan().onScanned({ backendKind: 'pi' }); });
    expect(mockPayload).toHaveBeenCalledWith(expect.objectContaining({ backendKind: 'pi' }));
    expect(mockShown.connect!.stageNote).toBe('Connecting to Pi instead');
  });

  it('without an Agent is not a pairing code', async () => {
    show({ page: 'code' });
    act(() => does().onScan());
    await act2(() => { void scan().onScanned({}); });
    expect(mockPayload).not.toHaveBeenCalled();
    expect(page()!.status).toEqual({ kind: 'error', failure: { kind: 'wrong_qr', method: 'scan' } });
  });

  it('from the desktop app opens its review in Production only', () => {
    const { again } = show({ page: 'desktop' });
    mockShown.desktop!.onScan();
    const late = scan().onDesktop;
    mockApp = { debugMode: true };
    again();
    act(() => late('ABCD'.repeat(8)));
    expect(mockDesktop).not.toHaveBeenCalled();
    mockApp = { debugMode: false };
    again();
    act(() => mockShown.desktop!.onTicket('ABCD'.repeat(8)));
    expect(mockDesktop).toHaveBeenCalledWith(expect.objectContaining({ pairingKey: 'ABCD'.repeat(8) }));
  });
});

describe('a second connection', () => {
  beforeEach(() => { mockRuntime = snapshot('existing'); });
  it('waits for Pro and then continues the exact code', async () => {
    const onOpenPaywall = jest.fn();
    show({ initialBackend: 'openclaw', presentation: 'modal' }, { onOpenPaywall });
    await act2(() => does().onText({ kind: 'code', code: '123456' }));
    expect(mockCode).not.toHaveBeenCalled();
    await act2(() => onOpenPaywall.mock.calls[0][1]());
    expect(mockCode).toHaveBeenCalledWith(expect.objectContaining({ pairingCode: '123456' }));
  });

  it('asks before the camera opens', () => {
    show({ initialBackend: 'openclaw', presentation: 'modal' });
    act(() => does().onScan());
    expect(mockPro.requirePro).toHaveBeenCalledWith('gatewayConnections');
    expect(mockScanner.openGatewayScanner).not.toHaveBeenCalled();
  });
});

describe('sending', () => {
  it('counts a message only when the person did not close the sheet', async () => {
    const onShared = jest.fn();
    show({ initialBackend: 'openclaw' }, { onShared });
    mockShare.mockResolvedValueOnce({ action: 'dismissedAction' });
    await expect(mockShown.connect!.onShare('hello', 'message')).resolves.toBe(false);
    expect(onShared).not.toHaveBeenCalled();
    await expect(mockShown.connect!.onShare('hello', 'message')).resolves.toBe(true);
    expect(onShared).toHaveBeenCalledWith('message', 'openclaw');
    expect(mockShare).toHaveBeenLastCalledWith({ message: 'hello' });
  });

  it('names the pinned release, or a newer published one', () => {
    show({ initialBackend: 'openclaw' }, { publishedVersion: '99.0.0' });
    expect(mockShown.connect!.version).toBe('99.0.0');
    show({ initialBackend: 'openclaw' });
    expect(mockShown.connect!.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('hands the install pages to another app', async () => {
    const onShared = jest.fn();
    show({ page: 'no-assistant' }, { onShared });
    await mockShown['no-assistant']!.onShare('install');
    expect(onShared).toHaveBeenCalledWith('install');
  });
});
