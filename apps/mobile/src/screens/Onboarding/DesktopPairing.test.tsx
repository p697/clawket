import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { checkDigits } from '../../web-access/channel';
import type { ConnectionRuntimeSnapshot } from '../../connection';
import { joinRoom, type Guest } from '../../web-access/guest';
import { DesktopPairing } from './DesktopPairing';

const key = 'ABCD'.repeat(8);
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
  Text: 'Text', View: 'View', ScrollView: 'ScrollView', StyleSheet: { create: (x: unknown) => x, flatten: (x: unknown) => x },
  Platform: { OS: 'ios', select: (x: any) => x.ios },
  AppState: { addEventListener: (_: string, fn: typeof mockBackground) => {
    mockBackground = fn;
    return { remove: jest.fn() };
  } },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (s: string) => s }) }));
jest.mock('lucide-react-native', () => ({ Circle: () => null, CircleCheck: () => null, CircleAlert: () => null, Clock: () => null }));
jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('../../components/ui/SetupPrimitives', () => ({ FlowHeader: () => null, PageIntro: () => null }));
jest.mock('../../components/ui/SettingsGroup', () => ({
  SettingsRow: 'Pressable', SettingsGroup: 'View', SettingsDivider: () => null,
}));
jest.mock('../../components/ui/PlatformMark', () => ({ PlatformMark: () => null }));
jest.mock('../../components/ui/Banner', () => ({ Banner: ({ message }: { message: string }) => require('react').createElement('Text', null, message) }));
jest.mock('../../components/ui/LoadingState', () => ({ LoadingState: () => null }));
jest.mock('../../components/ui/Button', () => ({ Button: 'Pressable' }));

async function review(isPro: boolean, follow = false) {
  mockSnapshot = { connections: [], activeState: 'idle' } as unknown as ConnectionRuntimeSnapshot;
  mockFollow.mockReset();
  mockConnect.mockReset().mockResolvedValue({ connectionId: 'sample' });
  const call = jest.fn(async (op: string, args?: Record<string, unknown>) => {
    if (op === 'desktop.list') return { status: 200, data: { code: checkDigits(key), follow, items: [
      { backend: 'pi', title: 'Demo' }, { backend: 'codex', title: '' },
    ] } };
    const b = args?.index === 0 ? 'pi' : 'codex';
    return { status: 200, data: { qr: JSON.stringify({ v: 2, k: 'cp', b,
      s: 'https://' + b + '-registry.clawket.ai', g: 'fixture', a: 'temporary' }) } };
  });
  const room: Guest = { call, close: jest.fn() };
  jest.mocked(joinRoom).mockImplementation((_key, _lane, handlers) => {
    queueMicrotask(() => handlers.opened(room));
    return room;
  });
  const actions = { onPro: jest.fn(), onDone: jest.fn(), onClose: jest.fn(), onOpenChat: jest.fn() };
  const screen = () => <DesktopPairing pairingKey={key} isPro={isPro} snapshot={mockSnapshot} {...actions} />;
  const view = render(screen());
  const refresh = () => view.rerender(screen());
  const goOnline = () => {
    mockSnapshot = { activeState: 'ready', activeConnectionId: 'sample',
      connections: [{ id: 'sample', backendKind: 'codex' }] } as unknown as ConnectionRuntimeSnapshot;
    refresh();
  };
  await view.findByTestId('desktop-agent-1');
  expect(mockConnect).not.toHaveBeenCalled();
  return { view, room, call, goOnline, refresh, ...actions };
}

it('reviews all scopes but consumes only the last free choice', async () => {
  const { view, room, call } = await review(false);
  expect(view.getByTestId('desktop-confirm').props.disabled).toBe(true);
  fireEvent.press(view.getByTestId('desktop-agent-0'));
  fireEvent.press(view.getByTestId('desktop-agent-1'));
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
  await view.findByText('You can chat when saved agents come online.');
  goOnline();
  expect(view.getByTestId('desktop-agent-1').props.subtitle).toBe('Online');
  expect(view.getByTestId('desktop-finish').props.label).toBe('Open chat');
  expect(onOpenChat).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(onOpenChat).toHaveBeenCalledWith({ connectionId: 'sample', backendKind: 'codex' });
  expect(onDone).not.toHaveBeenCalled();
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
  expect(view.getByText('Generate a new code only for the agents that failed to connect.')).toBeTruthy();
  goOnline();
  expect(view.getByTestId('desktop-agent-0').props.subtitle).toBe('Connection failed');
  expect(view.getByTestId('desktop-agent-1').props.subtitle).toBe('Online');
  expect(view.getByTestId('desktop-finish').props.label).toBe('View chats');
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onOpenChat).not.toHaveBeenCalled();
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
  expect(view.queryByText('Check that Clawket is open on your computer and use a fresh code.')).toBeNull();
  fireEvent.press(view.getByTestId('desktop-finish'));
  expect(mockConnect).toHaveBeenCalledTimes(2);
  expect(onDone).toHaveBeenCalledTimes(1);
});
it('retires the ticket and ignores a retained confirm action after backgrounding', async () => {
  const { view, room, call } = await review(true);
  const submit = view.getByTestId('desktop-confirm').props.onPress;
  act(() => mockBackground('background'));
  act(() => submit());
  expect(room.close).toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
});
