import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { AppState, type AppStateStatus } from 'react-native';
import { NoticeCenter, type Push } from './notice-center';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (phrase: string) => phrase }) }));
jest.mock('expo', () => ({ requireOptionalNativeModule: () => null }));
jest.mock('expo-notifications', () => ({ getPermissionsAsync: jest.fn(), requestPermissionsAsync: jest.fn() }));

const settings = new Map<string, string>();
let changed: (state: AppStateStatus) => void;
beforeEach(() => {
  jest.useFakeTimers();
  settings.clear();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async name => settings.get(name) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (name, value) => { settings.set(name, value); });
  const allowed = { granted: true, canAskAgain: true } as Notifications.NotificationPermissionsStatus;
  jest.mocked(Notifications.requestPermissionsAsync).mockReset().mockResolvedValue(allowed);
  jest.mocked(Notifications.getPermissionsAsync).mockReset().mockResolvedValue(allowed);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    changed = listener;
    return { remove: jest.fn() } as never;
  });
});
afterEach(() => { jest.useRealTimers(); });

function setup() {
  const heard = new Map<string, () => void>();
  const push: Push = {
    available: true, environment: 'sandbox', prepare: async () => {}, rotate: jest.fn(), retain: jest.fn(async () => {}),
    clear: async () => {}, take: async () => [], addListener: (event, listener) => { heard.set(event, listener); return { remove() {} }; },
  };
  const center = new NoticeCenter(push);
  const page = jest.fn();
  return { center, page, arrive: () => heard.get('onArrived')!() };
}

test('a phone that can never be notified says which of the three reasons it is', () => {
  for (const why of ['build', 'google', 'googleUpdate'] as const) {
    expect(new NoticeCenter({ ...setup().center.push!, available: false, why }).now()).toMatchObject({ state: 'unavailable', why });
  }
  // A build without the module at all.
  expect(new NoticeCenter().now()).toMatchObject({ state: 'unavailable', why: 'build' });
});

test('asks once in the life of the app, and only when a computer could send something', async () => {
  const { center, page } = setup();
  await center.offer();
  expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  center.attach(page, true);
  jest.mocked(Notifications.requestPermissionsAsync).mockResolvedValue({ granted: false, canAskAgain: false } as never);
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ granted: false, canAskAgain: true } as never);
  await center.offer();
  expect(center.now().state).toBe('denied');
  await center.offer();
  expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
});

test('a test ends with what really happened', async () => {
  const { center, page, arrive } = setup();
  await center.change(true);
  center.try();
  expect(center.now().trial).toBe('offline');
  center.attach(page, true);
  center.try('desk');
  expect(page).toHaveBeenLastCalledWith({ t: 'push/try', n: 1, link: 'desk' });
  expect(center.now().trial).toBe('sending');
  center.answered({ n: 1, ok: false, why: 'No key yet' });
  expect(center.now().trial).toEqual({ why: 'No key yet' });

  center.try();
  center.answered({ n: 1, ok: true });
  expect(center.now().trial).toBe('sending');
  center.answered({ n: 2, ok: true });
  expect(center.now().trial).toBe('sent');
  arrive();
  expect(center.now().trial).toBe('arrived');
  jest.advanceTimersByTime(120_000);
  expect(center.now().trial).toBe('arrived');

  // It can be on the phone before the computer has said that it was sent.
  center.try();
  arrive();
  center.answered({ n: 3, ok: true });
  expect(center.now().trial).toBe('arrived');

  center.try();
  center.answered({ n: 4, ok: true });
  jest.advanceTimersByTime(20_000);
  expect(center.now().trial).toBe('silent');
  // Nobody can tell what iOS showed while the user was elsewhere.
  center.try();
  center.answered({ n: 5, ok: true });
  changed('background');
  jest.advanceTimersByTime(20_000);
  expect(center.now().trial).toBeUndefined();
});
