import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CodeScreen } from './CodeScreen';
import { ConnectScreen, NO_REPLY_MS, type ConnectScreenProps } from './ConnectScreen';
import { DoorwayScreen } from './DoorwayScreen';
import { AgentListScreen } from './AgentListScreen';
import { NoAssistantScreen } from './NoAssistantScreen';
import type { OnboardingStatus } from './model';
import type { PairingFailureKind } from './pairing-failure';
import type { PairingPageActions } from './PairingPage';

const mockApp: { change?: (state: string) => void } = {};
jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  const host = (name: string) => ReactRuntime.forwardRef(({ children, style, ...props }: Record<string, unknown>, ref: unknown) => (
    ReactRuntime.createElement(name, { ...props, ref, style: typeof style === 'function' ? style({ pressed: false }) : style }, children)
  ));
  const flatten = (style: unknown): object => Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : (style as object) ?? {};
  return {
    AppState: { addEventListener: (_: string, change: (state: string) => void) => { mockApp.change = change; return { remove: () => {} }; } },
    I18nManager: { isRTL: false },
    Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios },
    Keyboard: { dismiss: jest.fn() },
    useWindowDimensions: () => ({ width: 402, height: 874, scale: 3, fontScale: 1 }),
    ActivityIndicator: host('ActivityIndicator'), Pressable: host('Pressable'), ScrollView: host('ScrollView'), Text: host('Text'),
    TextInput: host('TextInput'), Image: host('Image'), View: host('View'),
    StyleSheet: { create: <T,>(styles: T) => styles, flatten, absoluteFill: {}, hairlineWidth: 1 },
  };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }) }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: require('react-native').View, useKeyboardHandler: jest.fn() }));
jest.mock('expo-clipboard', () => ({ isPasteButtonAvailable: false }));
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('../../utils/platform', () => ({ isIPad: false }));
jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { scheme: 'light', colors: new Proxy({}, { get: (_, name) => String(name) }) } }) }));
jest.mock('@gorhom/bottom-sheet', () => ({ BottomSheetScrollView: require('react-native').ScrollView }));
jest.mock('../../components/ui/Sheet', () => ({ Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => visible ? children : null }));
jest.mock('../../components/ui/Bubble', () => ({ Bubble: ({ children }: { children: string }) => require('react').createElement('Text', null, children) }));
jest.mock('../../components/ui/companion/CompanionScene', () => ({ CompanionScene: () => null }));
jest.mock('../../components/ui/Companion', () => ({ Companion: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, data: Record<string, string> = {}) => key.replace(/\{\{(\w+)\}\}/g, (_, name) => String(data[name])),
}) }));
jest.mock('./AgentInstallSheet', () => ({ AgentInstallSheet: () => null }));

const actions = () => ({
  onText: jest.fn(), onNothingFound: jest.fn(), onEdit: jest.fn(), onRetry: jest.fn(), onScan: jest.fn(), onChooseAgent: jest.fn(),
  readClipboard: jest.fn(async () => ''), onBack: jest.fn(),
}) satisfies PairingPageActions;
const failed = (kind: PairingFailureKind, method: 'code' | 'scan' | 'link' = 'code'): OnboardingStatus => ({ kind: 'error', failure: { kind, method } });
const connect = (overrides: Partial<ConnectScreenProps> = {}) => (
  <ConnectScreen backendKind="openclaw" status={{ kind: 'idle' }} actions={actions()} onShare={async () => true} onCopy={async () => {}} {...overrides} />
);

let consoleError: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  global.requestAnimationFrame = ((run: () => void) => setTimeout(run, 16)) as never;
  global.cancelAnimationFrame = clearTimeout as never;
  consoleError = jest.spyOn(console, 'error').mockImplementation((message) => {
    if (!String(message).includes('react-test-renderer is deprecated')) throw new Error(String(message));
  });
});
afterEach(() => { jest.useRealTimers(); consoleError.mockRestore(); });

it('asks one question with two answers and three quiet ways on', () => {
  const pressed: string[] = [];
  render(<DoorwayScreen onAssistant={(kind) => pressed.push(kind)} onOthers={() => pressed.push('others')} onHaveCode={() => pressed.push('code')} onNoAssistant={() => pressed.push('none')} />);
  expect(screen.getByText('Which one is your assistant?')).toBeTruthy();
  for (const id of ['assistant-openclaw', 'assistant-hermes', 'others', 'have-code', 'no-assistant']) fireEvent.press(screen.getByTestId(`onboarding-${id}`));
  expect(pressed).toEqual(['openclaw', 'hermes', 'others', 'code', 'none']);
  expect(screen.queryByText(/npx/)).toBeNull();
});

it('lists the other agents without the two assistants', () => {
  const onChoose = jest.fn();
  render(<AgentListScreen onChoose={onChoose} onBack={jest.fn()} />);
  expect(screen.queryByText('OpenClaw')).toBeNull();
  fireEvent.press(screen.getByTestId('onboarding-agent-pi'));
  expect(onChoose).toHaveBeenCalledWith('pi');
  expect(screen.queryByTestId('onboarding-desktop')).toBeNull();
});

describe('letting the assistant connect', () => {
  it('sends the whole message, then waits in the same place', async () => {
    const onShare = jest.fn(async () => true);
    render(connect({ onShare, version: '3.9.9' }));
    await act(async () => { fireEvent.press(screen.getByTestId('onboarding-share')); });
    expect(onShare).toHaveBeenCalledWith(expect.stringContaining('npx -y @p697/clawket@3.9.9 pair --backend openclaw'), 'message');
    expect(screen.getByTestId('onboarding-waiting')).toBeTruthy();
    expect(screen.queryByTestId('onboarding-share')).toBeNull();
    expect(screen.getByTestId('onboarding-pairing-code')).toBeTruthy();
  });

  it('stays when the share sheet was closed', async () => {
    render(connect({ onShare: async () => false }));
    await act(async () => { fireEvent.press(screen.getByTestId('onboarding-share')); });
    expect(screen.queryByTestId('onboarding-waiting')).toBeNull();
  });

  it('confirms a copy before it starts waiting', async () => {
    const onCopy = jest.fn(async () => {});
    render(connect({ onCopy }));
    await act(async () => { fireEvent.press(screen.getByTestId('onboarding-copy')); });
    expect(onCopy).toHaveBeenCalledWith(expect.stringContaining('npx'), 'message');
    expect(screen.getByText('Copied')).toBeTruthy();
    act(() => { jest.advanceTimersByTime(1_200); });
    expect(screen.getByTestId('onboarding-waiting')).toBeTruthy();
  });

  it('offers a way out once nobody answered, also after time spent in another app', async () => {
    render(connect());
    await act(async () => { fireEvent.press(screen.getByTestId('onboarding-share')); });
    expect(screen.getByText('It will send you a link. Tap it and you’re connected.')).toBeTruthy();
    // The phone slept in another app: timers stood still, the clock did not.
    jest.setSystemTime(Date.now() + NO_REPLY_MS);
    act(() => mockApp.change!('active'));
    expect(screen.getByText('Still nothing? It may be waiting for you to approve the command.')).toBeTruthy();
    expect(screen.getAllByText('Run it on the computer myself')).toHaveLength(1);
    fireEvent.press(screen.getByTestId('onboarding-run-myself'));
    expect(screen.getByText('npx -y @p697/clawket@3.1.25 pair --backend openclaw')).toBeTruthy();
    fireEvent.press(screen.getByTestId('onboarding-ask-assistant'));
    expect(screen.getByTestId('onboarding-waiting')).toBeTruthy();
  });

  it('starts coding agents and the local model in the terminal', () => {
    const view = render(connect({ backendKind: 'codex' }));
    expect(screen.queryByTestId('onboarding-ask-assistant')).toBeNull();
    expect(screen.getByTestId('onboarding-install')).toBeTruthy();
    view.rerender(connect({ backendKind: 'local-model' }));
    expect(screen.queryByTestId('onboarding-install')).toBeNull();
    fireEvent.press(screen.getByTestId('onboarding-local-model-engine-ollama'));
    expect(screen.getByText(/--engine ollama/)).toBeTruthy();
  });
});

describe('the code cells', () => {
  it('submit themselves on the sixth character', () => {
    const own = actions();
    render(connect({ actions: own }));
    const field = screen.getByTestId('onboarding-pairing-code');
    fireEvent.changeText(field, '12345');
    expect(own.onText).not.toHaveBeenCalled();
    fireEvent.changeText(field, '123456');
    expect(own.onText).toHaveBeenCalledWith({ kind: 'code', code: '123456' });
  });

  it('find the code in a pasted reply, and say when there is none', async () => {
    const own = actions();
    own.readClipboard.mockResolvedValueOnce('Done! The code is 482-913.').mockResolvedValueOnce('I ran it.');
    render(connect({ actions: own }));
    await act(async () => { fireEvent.press(screen.getByTestId('onboarding-paste')); });
    expect(own.onText).toHaveBeenCalledWith({ kind: 'code', code: '482913' });
    await act(async () => { fireEvent.press(screen.getByTestId('onboarding-paste')); });
    expect(own.onNothingFound).toHaveBeenCalledTimes(1);
    expect(own.onText).toHaveBeenCalledTimes(1);
  });

  it('never read the clipboard on their own', () => {
    const own = actions();
    render(<CodeScreen status={{ kind: 'idle' }} actions={own} />);
    expect(own.readClipboard).not.toHaveBeenCalled();
  });

  it.each([
    ['not_found', 'No such code. Check it once more.', 'Type again'],
    ['expired', 'This code has expired.', 'Ask for a new one'],
    ['used', 'This code has already been used.', 'Ask for a new one'],
    ['unrecognized', 'Couldn’t find this code. It may have expired, or belong to another agent.', 'Choose the agent'],
    ['computer', 'Your computer didn’t answer. Check that it’s awake.', 'Retry'],
    ['network', 'Couldn’t get online. Check your network.', 'Retry'],
    ['server', 'Something went wrong on our side.', 'Retry'],
  ] as const)('say %s in one sentence with one action', (kind, message, action) => {
    const own = actions();
    render(connect({ actions: own, status: failed(kind) }));
    expect(screen.getByTestId('onboarding-notice-message')).toHaveTextContent(message);
    expect(screen.getByTestId('onboarding-notice-action')).toHaveTextContent(action);
  });

  it('keep the space of a notice, so nothing moves when it appears', () => {
    const view = render(connect());
    const before = screen.getByTestId('onboarding-notice').props.style;
    view.rerender(connect({ status: failed('expired') }));
    expect(screen.getByTestId('onboarding-notice').props.style).toEqual(before);
  });

  it('try the same code on the Agent the person names', () => {
    const own = actions();
    render(<CodeScreen status={failed('unrecognized')} actions={own} />);
    fireEvent.press(screen.getByTestId('onboarding-notice-action'));
    fireEvent.press(screen.getByTestId('onboarding-pick-claude-code'));
    expect(own.onChooseAgent).toHaveBeenCalledWith('claude-code');
  });
});

describe('the stage', () => {
  it('waits out a quick answer, then stays through the smile', () => {
    const view = render(connect({ status: { kind: 'idle' } }));
    expect(screen.queryByTestId('onboarding-progress')).toBeNull();
    view.rerender(connect({ status: { kind: 'connecting', phase: 'pairing' }, stageNote: 'Connecting to Hermes instead' }));
    expect(screen.getByTestId('onboarding-stage-label')).toHaveTextContent('Connecting to Hermes instead');
    view.rerender(connect({ status: { kind: 'connecting', phase: 'ready' } }));
    expect(screen.getByTestId('onboarding-stage-label')).toHaveTextContent('Connected');
  });

  it('keeps one label while a dropped connection retries', () => {
    const own = actions();
    const view = render(connect({ actions: own, status: { kind: 'offline' } }));
    view.rerender(connect({ actions: own, status: { kind: 'connecting', phase: 'waiting_bridge' } }));
    expect(screen.getByTestId('onboarding-stage-label')).toHaveTextContent('Offline · reconnecting');
    fireEvent.press(screen.getByTestId('onboarding-reconnect'));
    expect(own.onRetry).toHaveBeenCalled();
  });
});

it('shows what an assistant does before asking anyone to install one', async () => {
  const onShare = jest.fn(async () => {});
  render(<NoAssistantScreen onShare={onShare} onBack={jest.fn()} />);
  act(() => { jest.advanceTimersByTime(7_000); });
  expect(screen.getByTestId('onboarding-sample-chat').props.accessibilityLabel).toContain('Watch my flight');
  expect(screen.queryByText(/npx/)).toBeNull();
  await act(async () => { fireEvent.press(screen.getByTestId('onboarding-share-install')); });
  expect(onShare).toHaveBeenCalledWith(expect.stringMatching(/https:\/\/docs\.openclaw\.ai\/install[\s\S]*https:\/\/hermes-agent\.nousresearch\.com/));
});
