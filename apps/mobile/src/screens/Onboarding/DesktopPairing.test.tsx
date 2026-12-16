import React from 'react';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { checkDigits } from '../../web-access/channel';
import type { ConnectionRuntimeSnapshot } from '../../connection';
import { joinRoom, type Guest } from '../../web-access/guest';
import { DesktopPairing } from './DesktopPairing';

const key = 'ABCD'.repeat(8);
const newCode = 'At the bottom left, open 设备与连接 → 连接手机. Choose your agents and click 生成配对码.';
let mockHeight = 667;
let mockFontScale = 1;
let mockBackground: (state: string) => void;
const mockConnect = jest.fn();
const mockFollow = jest.fn();
let mockSnapshot: ConnectionRuntimeSnapshot;
jest.mock('../../connection', () => ({
  getConnectionRuntime: () => ({ getSnapshot: () => mockSnapshot }),
  connectBackendPairingPayload: (input: unknown) => mockConnect(input),
}));
jest.mock('../../web-access/guest', () => ({ joinRoom: jest.fn() }));
jest.mock('../../web-access/desktop-sync', () => ({ followDesktop: (...args: unknown[]) => mockFollow(...args) }));
jest.mock('react-native', () => ({
  Switch: 'Switch',
  Text: 'Text', View: 'View', ScrollView: 'ScrollView', StyleSheet: { create: (x: unknown) => x, flatten: (x: unknown) => x },
  Platform: { OS: 'ios', select: (x: any) => x.ios },
  useWindowDimensions: () => ({ height: mockHeight, fontScale: mockFontScale }),
  AppState: { addEventListener: (_: string, fn: typeof mockBackground) => {
    mockBackground = fn;
    return { remove: jest.fn() };
  } },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (s: string, data: Record<string, string> = {}) => s.replace(/\{\{(\w+)\}\}/g, (_, name) => String(data[name])),
}) }));
jest.mock('react-native-reanimated', () => ({
  __esModule: true, default: { View: 'View' }, FadeIn: { duration: () => undefined }, useReducedMotion: () => true,
}));
jest.mock('lucide-react-native', () => ({ Circle: () => null, CircleCheck: () => null, CircleAlert: () => null, Clock: () => null }));
jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('../../components/ui/SetupPrimitives', () => ({
  FlowHeader: () => null,
  PageIntro: ({ title, titleAccessibilityLabel, description }: Record<string, string>) =>
    require('react').createElement('View', null,
      require('react').createElement('Text', { accessibilityLabel: titleAccessibilityLabel }, title),
      require('react').createElement('Text', null, description)),
}));
jest.mock('../../components/ui/SettingsGroup', () => ({
  SettingsRow: ({ trailing, ...props }: { trailing?: React.ReactNode }) =>
    require('react').createElement('Pressable', props, trailing),
  SettingsGroup: 'View', SettingsDivider: () => null,
}));
jest.mock('../../components/ui/PlatformMark', () => ({ PlatformMark: () => null, PlatformDisc: () => null }));
jest.mock('../../components/ui/AgentAvatar', () => ({ AgentAvatar: 'AgentAvatar' }));
jest.mock('../../components/ui/Banner', () => ({ Banner: ({ message }: { message: string }) => require('react').createElement('Text', null, message) }));
jest.mock('../../components/ui/LoadingState', () => ({ LoadingState: () => null }));
jest.mock('../../components/ui/Button', () => ({ Button: 'Pressable' }));

async function review(isPro: boolean, follow = false, secondPi?: string) {
  mockSnapshot = { connections: [], activeState: 'idle' } as unknown as ConnectionRuntimeSnapshot;
  mockFollow.mockReset();
  mockConnect.mockReset().mockResolvedValue({ connectionId: 'sample' });
  const call = jest.fn(async (op: string, args?: Record<string, unknown>) => {
    if (op === 'desktop.list') return { status: 200, data: { code: checkDigits(key), follow, items: [
      { backend: 'pi', title: 'Demo' }, secondPi ? { backend: 'pi', title: secondPi } : { backend: 'codex', title: '' },
    ] } };
    const b = args?.index === 0 || secondPi ? 'pi' : 'codex';
    return { status: 200, data: { qr: JSON.stringify({ v: 2, k: 'cp', b,
      s: 'https://' + b + '-registry.clawket.ai', g: 'fixture', a: 'temporary' }) } };
  });
  const room: Guest = { call, close: jest.fn() };
  jest.mocked(joinRoom).mockImplementation((_key, _lane, handlers) => {
    queueMicrotask(() => handlers.opened(room));
    return room;
  });
  const actions = { onPro: jest.fn(), onDone: jest.fn(), onClose: jest.fn(), onOpenChat: jest.fn(), onNewCode: jest.fn() };
  const screen = () => <DesktopPairing pairingKey={key} isPro={isPro} snapshot={mockSnapshot} {...actions} />;
  const view = render(screen());
  const refresh = () => view.rerender(screen());
  const goOnline = () => {
    mockSnapshot = { activeState: 'ready', activeConnectionId: 'sample', roster: [],
      connections: [{ id: 'sample', backendKind: 'codex' }] } as unknown as ConnectionRuntimeSnapshot;
    refresh();
  };
  await view.findByTestId('desktop-agent-1');
  const spoken = view.getByText(checkDigits(key)).props.accessibilityLabel;
  expect(spoken).toBe('The six digits are for comparison only. ' + checkDigits(key).split('').join(' '));
  expect(spoken).not.toContain(key);
  expect(mockConnect).not.toHaveBeenCalled();
  return { view, room, call, goOnline, refresh, ...actions };
}

it('reviews all scopes but consumes only the last free choice', async () => {
  const { view, room, call } = await review(false);
  expect(view.getByTestId('desktop-confirm').props.disabled).toBe(true);
  expect(view.getByText(/match those on your own computer/)).toBeTruthy();
  expect(view.getByText(/Choose one agent for free/)).toBeTruthy();
  fireEvent.press(view.getByTestId('desktop-agent-0'));
  expect(view.getByTestId('desktop-confirm').props.label).toBe('Connect Pi');
  fireEvent.press(view.getByTestId('desktop-agent-1'));
  expect(view.getByTestId('desktop-confirm').props.label).toBe('Connect Codex');
  expect(call.mock.calls).toEqual([['desktop.list']]);
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await waitFor(() => expect(room.close).toHaveBeenCalled());
  expect(call.mock.calls).toEqual([['desktop.list'], ['desktop.invite', { index: 1 }]]);
  expect(mockConnect.mock.calls[0][0].backendKind).toBe('codex');
  expect(view.queryByTestId('desktop-agent-0')).toBeNull();
  expect(view.getByTestId('desktop-agent-1').props.onPress).toBeUndefined();
  expect(view.getByTestId('desktop-agent-1').props.accessibilityLabel).toBe('Codex, Saved');
  expect(view.getByTestId('desktop-finish').props.label).toBe('View chats');
});
it('offers an explicit first conversation as the one saved agent becomes ready', async () => {
  const { view, goOnline, onOpenChat, onDone } = await review(false);
  fireEvent.press(view.getByTestId('desktop-agent-1'));
  fireEvent.press(view.getByTestId('desktop-confirm'));
  const savedHint = 'Tap “View chats”, then open a saved agent to try connecting.';
  await view.findByText(savedHint);
  goOnline();
  expect(view.queryByText(savedHint)).toBeNull();
  expect(view.getByTestId('desktop-agent-1').props.accessibilityLabel).toBe('Codex, Online');
  expect(view.getByText('Online')).toBeTruthy();
  expect(view.getByTestId('desktop-finish').props.label).toBe('Open chat');
  expect(onOpenChat).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(onOpenChat).toHaveBeenCalledWith({ connectionId: 'sample', backendKind: 'codex' });
  expect(onDone).not.toHaveBeenCalled();
});
function withRecipient(overrides: Record<string, unknown> = {}, source = 'live') {
  const agent = { agentId: 'kite', connectionId: 'sample', name: 'Kite', emoji: '🪁', isMain: true,
    mainSessionKey: 'main', ...overrides };
  mockSnapshot = { ...mockSnapshot, roster: [{
    source, connection: mockSnapshot.connections[0],
    agents: [{ agent: { ...agent, agentId: 'side', isMain: false, name: 'Other' } }, { agent }],
  }] } as unknown as ConnectionRuntimeSnapshot;
}

it('shows the first chat recipient from the same live connection without delaying or repeating the claim', async () => {
  const { view, call, goOnline, refresh, onOpenChat } = await review(false);
  fireEvent.press(view.getByTestId('desktop-agent-1'));
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await view.findByTestId('desktop-finish');
  goOnline();
  const row = () => view.getByTestId('desktop-agent-1');
  for (const source of ['cache', 'watch']) {
    withRecipient({}, source);
    refresh();
    expect(row().props.accessibilityLabel).toBe('Codex, Online');
  }
  withRecipient({ connectionId: 'other' });
  refresh();
  expect(row().props.accessibilityLabel).toBe('Codex, Online');
  withRecipient();
  refresh();
  expect(row().props.accessibilityLabel).toBe('Kite, Codex, Online');
  expect(within(row()).getByText('Kite')).toBeTruthy();
  expect(within(row()).getByText('Codex')).toBeTruthy();
  expect(view.queryByText('Other')).toBeNull();
  expect(onOpenChat).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(onOpenChat).toHaveBeenCalledWith({
    connectionId: 'sample', backendKind: 'codex', reviewedChat: { agentId: 'kite', sessionKey: 'main' },
  });
  expect(call.mock.calls).toEqual([['desktop.list'], ['desktop.invite', { index: 1 }]]);
});

it.each([{ agentId: 'new' }, { mainSessionKey: 'changed' }])('returns to chats if the displayed destination changes %p', async change => {
  const { view, goOnline, refresh, onOpenChat, onDone } = await review(false);
  fireEvent.press(view.getByTestId('desktop-agent-1'));
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await view.findByTestId('desktop-finish');
  goOnline();
  withRecipient({ name: 'Codex' });
  refresh();
  expect(view.getByTestId('desktop-agent-1').props.accessibilityLabel).toBe('Codex, Online');
  expect(view.getAllByText('Codex')).toHaveLength(1);
  withRecipient(change);
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(onDone).toHaveBeenCalledTimes(1);
});

it.each([{ activeConnectionId: 'other' }, { recovering: true }, { activeState: 'offline' },
  { connections: [{ id: 'sample', backendKind: 'hermes' }] },
])('does not open a stale chat after a runtime change %p', async (change) => {
  const { view, goOnline, onOpenChat, onDone } = await review(false);
  fireEvent.press(view.getByTestId('desktop-agent-1'));
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await view.findByTestId('desktop-finish');
  goOnline();
  mockSnapshot = { ...mockSnapshot, ...change } as ConnectionRuntimeSnapshot;
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(onDone).toHaveBeenCalledTimes(1);
});
it('offers a fresh code after all claims fail, without replaying them', async () => {
  const { view, onOpenChat, onClose, onDone } = await review(false);
  mockConnect.mockRejectedValueOnce(Error());
  fireEvent.press(view.getByTestId('desktop-agent-1'));
  fireEvent.press(view.getByTestId('desktop-confirm'));
  expect((await view.findByTestId('desktop-finish')).props.label).toBe('Use a new code');
  expect(view.queryByTestId('desktop-new-code')).toBeNull();
  expect(view.getByText(newCode)).toBeTruthy();
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});
it('Pro confirms the group and a failed first backend does not suppress the second', async () => {
  const { view, room, goOnline, onOpenChat, onDone } = await review(true);
  mockConnect.mockRejectedValueOnce(Error());
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await waitFor(() => expect(room.close).toHaveBeenCalled());
  expect(mockConnect.mock.calls.map(([c]) => c.backendKind)).toEqual(['pi', 'codex']);
  expect(view.getByTestId('desktop-agent-0').props.subtitle).toBe('Connection failed');
  expect(view.getByTestId('desktop-agent-1').props.subtitle).toBe('Saved');
  expect(view.getByText('On your computer, click 重新选择 Agent. Select only the agents that failed here, then click 生成配对码.')).toBeTruthy();
  goOnline();
  expect(view.getByTestId('desktop-agent-0').props.subtitle).toBe('Connection failed');
  expect(view.getByTestId('desktop-agent-1').props.subtitle).toBe('Online');
  expect(view.getByTestId('desktop-finish').props.label).toBe('View chats');
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onOpenChat).not.toHaveBeenCalled();
});
it('offers a fresh setup for just the failed product without replaying the ticket', async () => {
  const { view, call, room, onNewCode, onDone, onOpenChat } = await review(true, true);
  mockConnect.mockResolvedValueOnce({ connectionId: 'pi-1' }).mockRejectedValueOnce(Error());
  fireEvent.press(view.getByTestId('desktop-confirm'));
  const retry = await view.findByTestId('desktop-new-code');
  expect(retry.props.label).toBe('Use a new code');
  expect(view.getByText('On your computer, click 重新选择 Agent, select only Codex, then click 生成配对码.')).toBeTruthy();
  expect(view.getByTestId('desktop-finish').props.label).toBe('View chats');
  expect(room.close).toHaveBeenCalledTimes(1);
  fireEvent.press(retry);
  expect(onNewCode).toHaveBeenCalledTimes(1);
  expect(onDone).not.toHaveBeenCalled();
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(mockFollow).not.toHaveBeenCalled();
  expect(mockConnect).toHaveBeenCalledTimes(2);
  expect(call.mock.calls).toEqual([['desktop.list'], ['desktop.invite', { index: 0 }], ['desktop.invite', { index: 1 }]]);
});

it('keeps ticket ordinals on the matching rows, not in the instruction to use a new ticket', async () => {
  const { view } = await review(true, false, 'Demo');
  mockConnect.mockRejectedValueOnce(Error());
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await view.findByTestId('desktop-new-code');
  expect(view.getByTestId('desktop-agent-0').props.accessibilityLabel).toBe('Pi #1 · Demo, Connection failed');
  expect(view.getByTestId('desktop-agent-1').props.accessibilityLabel).toBe('Pi #2 · Demo, Saved');
  expect(view.getByText('On your computer, click 重新选择 Agent. Select only the agents that failed here, then click 生成配对码.')).toBeTruthy();
});

it('keeps group statuses scoped to each active or watched agent without choosing one', async () => {
  const { view, refresh } = await review(true);
  mockConnect.mockResolvedValueOnce({ connectionId: 'pi-1' }).mockResolvedValueOnce({ connectionId: 'codex-2' });
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await view.findByTestId('desktop-finish');
  mockSnapshot = {
    activeState: 'ready', activeConnectionId: 'codex-2', watchedConnections: [{ connectionId: 'pi-1' }],
    connections: [{ id: 'pi-1', backendKind: 'pi' }, { id: 'codex-2', backendKind: 'codex' }],
  } as unknown as ConnectionRuntimeSnapshot;
  refresh();
  expect(view.getByTestId('desktop-agent-0').props.subtitle).toBe('Online');
  expect(view.getByTestId('desktop-agent-1').props.subtitle).toBe('Online');
  mockSnapshot = { ...mockSnapshot, watchedConnections: [] };
  refresh();
  expect(view.getByTestId('desktop-agent-0').props.subtitle).toBe('Saved');
  expect(view.getByTestId('desktop-agent-1').props.subtitle).toBe('Online');
  expect(view.getByTestId('desktop-finish').props.label).toBe('View chats');
});
it('keeps all completed claims and reports a failed Pro sync separately', async () => {
  const { view, onDone } = await review(true, true);
  mockFollow.mockRejectedValueOnce(Error('unavailable'));
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await view.findByText('Connections saved. Could not set up sync for new agents.');
  expect(mockFollow).toHaveBeenCalledTimes(1);
  expect(view.queryByText(newCode)).toBeNull();
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(mockConnect).toHaveBeenCalledTimes(2);
  expect(onDone).toHaveBeenCalledTimes(1);
});
it('keeps the chosen project beside the button when one product has several destinations', async () => {
  const { view } = await review(false, true, 'Winter');
  const actions = within(view.getByTestId('desktop-actions'));
  fireEvent.press(view.getByTestId('desktop-agent-0'));
  expect(actions.getByText('Demo')).toBeTruthy();
  fireEvent.press(view.getByTestId('desktop-agent-1'));
  expect(actions.queryByText('Demo')).toBeNull();
  expect(actions.getByText('Winter')).toBeTruthy();
  expect(actions.getByTestId('desktop-confirm').props.accessibilityLabel).toBe('Connect Pi · Winter');
});

it('does not renumber a duplicate when a free user chooses only the second item', async () => {
  const { view, call } = await review(false, true, 'Demo');
  expect(view.getByTestId('desktop-agent-0').props.title).toBe('Pi #1 · Demo');
  fireEvent.press(view.getByTestId('desktop-agent-1'));
  expect(view.getByTestId('desktop-confirm').props.label).toBe('Connect Pi #2');
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await view.findByTestId('desktop-finish');
  expect(view.getByTestId('desktop-agent-1').props.title).toBe('Pi #2 · Demo');
  expect(view.queryByTestId('desktop-agent-0')).toBeNull();
  expect(call.mock.calls).toEqual([['desktop.list'], ['desktop.invite', { index: 1 }]]);
  expect(mockFollow).not.toHaveBeenCalled();
});

it('keeps sync next to confirmation, including when both actions need to scroll', async () => {
  const { view, refresh, call } = await review(true, true);
  const inside = () => within(view.getByTestId('desktop-review-scroll')).queryByTestId('desktop-actions');
  const actions = () => within(view.getByTestId('desktop-actions'));
  expect(inside()).toBeNull();
  expect(actions().getByTestId('desktop-confirm').props.label).toBe('Connect selected (2)');
  const toggle = actions().getByTestId('desktop-sync');
  expect(toggle.props.value).toBe(true);
  expect(toggle.props.accessibilityLabel).toBe('Sync new agents from this computer');
  fireEvent(toggle, 'valueChange', false);
  fireEvent.press(view.getByTestId('desktop-agent-0'));
  expect(actions().queryByTestId('desktop-sync')).toBeNull();
  expect(actions().getByTestId('desktop-confirm').props.label).toBe('Connect Codex');
  fireEvent.press(view.getByTestId('desktop-agent-0'));
  expect(actions().getByTestId('desktop-sync').props.value).toBe(false);
  try {
    mockHeight = 375;
    refresh();
    expect(inside()).toBeTruthy();
    mockHeight = 667;
    mockFontScale = 2;
    refresh();
    expect(inside()).toBeTruthy();
    expect(actions().getByTestId('desktop-sync').props.value).toBe(false);
  } finally {
    mockHeight = 667;
    mockFontScale = 1;
  }
  fireEvent.press(actions().getByTestId('desktop-confirm'));
  await view.findByTestId('desktop-finish');
  expect(call.mock.calls).toEqual([['desktop.list'], ['desktop.invite', { index: 1 }], ['desktop.invite', { index: 0 }]]);
  expect(mockFollow).not.toHaveBeenCalled();
});

it('shows the active destination and progress without requesting the next invite early', async () => {
  const { view, call } = await review(true);
  let finish!: (value: { connectionId: string }) => void;
  mockConnect.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await waitFor(() => expect(mockConnect).toHaveBeenCalledTimes(1));
  expect(view.getByText(/1 \/ 2 Pi · Demo/)).toBeTruthy();
  expect(call.mock.calls).toEqual([['desktop.list'], ['desktop.invite', { index: 0 }]]);
  await act(async () => finish({ connectionId: 'pi-1' }));
  await view.findByTestId('desktop-finish');
  expect(view.queryByTestId('desktop-progress')).toBeNull();
  expect(view.queryByTestId('desktop-new-code')).toBeNull();
  expect(mockConnect).toHaveBeenCalledTimes(2);
});

it('retires the ticket and ignores a retained confirm action after backgrounding', async () => {
  const { view, room, call } = await review(true);
  const submit = view.getByTestId('desktop-confirm').props.onPress;
  act(() => mockBackground('background'));
  expect(view.getByText('Connection failed')).toBeTruthy();
  expect(view.getByText(newCode)).toBeTruthy();
  expect(view.queryByTestId('desktop-confirm')).toBeNull();
  act(() => submit());
  expect(room.close).toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
});
