import { act, renderHook, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { Access, AskHost, FromHost } from '@clawket/inbox';
import { OpenQueue } from './open-queue';
import { useNotices } from './notices';

jest.mock('expo', () => {
  const push = {
    available: true, environment: 'sandbox', prepare: jest.fn(async () => undefined), retain: jest.fn(async () => undefined), rotate: jest.fn(),
    take: async () => [], addListener: () => ({ remove() {} }),
  };
  return { requireOptionalNativeModule: () => push };
});
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  addPushTokenListener: jest.fn(() => ({ remove() {} })), getDevicePushTokenAsync: jest.fn(),
}));
const push = requireOptionalNativeModule<{ prepare: jest.Mock; retain: jest.Mock; rotate: jest.Mock }>('ClawketPush')!;
const queue = new OpenQueue(() => undefined);
const link = { id: 'desk', name: 'Studio', key: '', room: 'sample', relay: 'https://relay.invalid', near: [], pub: '', invited: '' };
queue.setLinks([link]);
const unlocked: Access = { full: true, canAdd: true, rules: [] };
const settings = new Map<string, string>();
beforeEach(() => {
  jest.clearAllMocks();
  settings.clear();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async name => settings.get(name) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (name, value) => { settings.set(name, value); });
  jest.mocked(Notifications.getDevicePushTokenAsync).mockResolvedValue({ type: Platform.OS, data: 'example' });
  push.retain.mockResolvedValue(undefined);
  push.rotate.mockResolvedValue({ kid: 'test', key: 'fixture' });
});

function setup(enabled = true) {
  const sent: FromHost[] = [];
  const { result, rerender, unmount } = renderHook((access: Access) =>
    useNotices(queue, access, 'en', true, enabled, message => sent.push(message)), { initialProps: unlocked });
  const ask = async (message: Extract<AskHost, { t: 'push' | 'push/reg' }>) => {
    const start = sent.length;
    await act(async () => { result.current.receive({ v: 1, run: 'test', ask: '1', ...message }); });
    return sent.slice(start).find(item => item.t === 'answer');
  };
  return { result, rerender, unmount, ask, sent };
}

test('previews are opt-out after explicit notification permission and never ask again on a privacy change', async () => {
  const { result, ask, unmount } = setup();
  await waitFor(() => expect(result.current.can.notify).toBe('ask'));
  expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  await ask({ t: 'push', on: true });
  expect(result.current.can).toMatchObject({ notify: 'on', notifyBody: true });
  push.retain.mockClear();
  await ask({ t: 'push', on: true, body: false });
  expect(push.retain).toHaveBeenCalledWith([]);
  expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(result.current.can).toMatchObject({ notify: 'on', notifyBody: false });
  unmount();
  const restarted = setup();
  await waitFor(() => expect(restarted.result.current.can.notifyBody).toBe(false));
  expect(await restarted.ask({ t: 'push/reg', link: 'desk' })).toMatchObject({ ok: true, r: { on: true, body: false } });
  restarted.rerender({ full: false, canAdd: false, rules: [] });
  expect(push.retain).toHaveBeenLastCalledWith([]);
  expect(await restarted.ask({ t: 'push/reg', link: 'desk' })).toMatchObject({ ok: true, r: { on: false } });
  expect(push.rotate).toHaveBeenCalledTimes(1);
});

test('an address that iOS repeats while it registers does not start another registration', async () => {
  const { result, ask, sent } = setup();
  await ask({ t: 'push', on: true });
  await waitFor(() => expect(result.current.can.notify).toBe('on'));
  const heard = jest.mocked(Notifications.addPushTokenListener).mock.lastCall![0];
  const address = (data: string) => act(() => heard({ type: Platform.OS as 'ios', data }));
  jest.mocked(Notifications.getDevicePushTokenAsync).mockImplementation(async () => {
    address('example');
    return { type: Platform.OS as 'ios', data: 'example' };
  });
  await ask({ t: 'push/reg', link: 'desk' });
  address('example');
  await ask({ t: 'push/reg', link: 'desk' });
  expect(sent).not.toContainEqual({ t: 'push' });
  address('another');
  expect(sent.filter(message => message.t === 'push')).toHaveLength(1);
});

test('disabled builds cannot obtain a token or grant permissions', async () => {
  const { result, ask } = setup(false);
  expect(result.current.can.notify).toBe('no');
  expect(await ask({ t: 'push', on: true })).toMatchObject({ r: 'no' });
  expect(await ask({ t: 'push/reg', link: 'desk' })).toMatchObject({ r: null });
  expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(Notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
  expect(push.rotate).not.toHaveBeenCalled();
});
