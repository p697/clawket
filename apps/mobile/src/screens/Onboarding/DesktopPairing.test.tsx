import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { checkDigits } from '../../web-access/channel';
import { joinRoom, type Guest } from '../../web-access/guest';
import { DesktopPairing } from './DesktopPairing';

const key = 'ABCD'.repeat(8);
let mockBackground: (state: string) => void;
const mockConnect = jest.fn();
jest.mock('../../connection', () => ({
  getConnectionRuntime: () => ({ getSnapshot: () => ({ connections: [], activeState: 'idle' }) }),
  connectBackendPairingPayload: (input: unknown) => mockConnect(input),
}));
jest.mock('../../web-access/guest', () => ({ joinRoom: jest.fn() }));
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
jest.mock('lucide-react-native', () => ({ Circle: () => null, CircleCheck: () => null }));
jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { colors: {} } }) }));
jest.mock('../../components/ui/SetupPrimitives', () => ({ FlowHeader: () => null, PageIntro: () => null }));
jest.mock('../../components/ui/SettingsGroup', () => ({
  SettingsRow: 'Pressable', SettingsGroup: 'View', SettingsDivider: () => null,
}));
jest.mock('../../components/ui/PlatformMark', () => ({ PlatformMark: () => null }));
jest.mock('../../components/ui/Banner', () => ({ Banner: 'Text' }));
jest.mock('../../components/ui/LoadingState', () => ({ LoadingState: () => null }));
jest.mock('../../components/ui/Button', () => ({ Button: 'Pressable' }));

async function review(isPro: boolean) {
  mockConnect.mockReset().mockResolvedValue({ connectionId: 'sample' });
  const call = jest.fn(async (op: string, args?: Record<string, unknown>) => {
    if (op === 'desktop.list') return { status: 200, data: { code: checkDigits(key), items: [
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
  const view = render(<DesktopPairing pairingKey={key} isPro={isPro}
    onPro={jest.fn()} onDone={jest.fn()} onClose={jest.fn()} />);
  await view.findByTestId('desktop-agent-1');
  expect(mockConnect).not.toHaveBeenCalled();
  return { view, room, call };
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
});
it('Pro confirms the group and a failed first backend does not suppress the second', async () => {
  const { view, room } = await review(true);
  mockConnect.mockRejectedValueOnce(Error());
  fireEvent.press(view.getByTestId('desktop-confirm'));
  await waitFor(() => expect(room.close).toHaveBeenCalled());
  expect(mockConnect.mock.calls.map(([c]) => c.backendKind)).toEqual(['pi', 'codex']);
  expect(view.getByTestId('desktop-agent-0').props.subtitle).toBe('Connection failed');
  expect(view.getByTestId('desktop-agent-1').props.subtitle).toBe('Saved');
});
it('retires the ticket and ignores a retained confirm action after backgrounding', async () => {
  const { view, room, call } = await review(true);
  const submit = view.getByTestId('desktop-confirm').props.onPress;
  act(() => mockBackground('background'));
  act(() => submit());
  expect(room.close).toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(1);
});
