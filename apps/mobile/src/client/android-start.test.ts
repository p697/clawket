import { renderHook, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

const root = 'file:///android_asset/client/';
const page = { root, uri: root + 'index.html', provider: '124.0' };
const mockClient = { page: jest.fn(() => page), warm: jest.fn() };
const mockSplash = {
  setOptions: jest.fn(),
  preventAutoHideAsync: jest.fn().mockResolvedValue(true),
  hide: jest.fn(),
};
jest.mock('expo', () => ({ requireOptionalNativeModule: () => mockClient }));
jest.mock('expo-splash-screen', () => mockSplash);
jest.mock('../config/public', () => ({ isClientEnabled: () => true }));
jest.mock('../i18n', () => ({ t: (key: string) => key }));

test('never waits on storage or an unavailable startup API indefinitely', async () => {
  jest.useFakeTimers();
  try {
    for (const missing of [false, true]) {
      mockSplash.hide.mockClear();
      if (missing) mockSplash.preventAutoHideAsync.mockRejectedValueOnce(new Error('unavailable'));
      jest.isolateModules(() => {
        require('./android-start');
      });
      await Promise.resolve();
      expect(mockSplash.hide).toHaveBeenCalledTimes(missing ? 1 : 0);
      jest.advanceTimersByTime(2_000);
      expect(mockSplash.hide).toHaveBeenCalledTimes(1);
    }
  } finally {
    jest.useRealTimers();
  }
});

test('waits for a real page load, releases on warmup failure and always hides once', () => {
  for (const failed of [false, true]) {
    mockSplash.hide.mockClear();
    jest.isolateModules(() => {
      const start = require('./android-start') as typeof import('./android-start');
      start.warm({ warm() { if (failed) throw new Error('WebView unavailable'); } });
      expect(mockSplash.hide).toHaveBeenCalledTimes(failed ? 1 : 0);
      start.show();
      start.show();
    });
    expect(mockSplash.hide).toHaveBeenCalledTimes(1);
  }
});

test('only warms a supported new interface, without holding a launch or overriding the previous interface', async () => {
  const os = Platform.OS;
  const version = Object.getOwnPropertyDescriptor(Platform, 'Version')!;
  Platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', { value: 35, configurable: true });
  mockSplash.hide.mockClear();
  try {
    const { useInterfaceChoice } = require('./interface-choice') as typeof import('./interface-choice');
    expect(mockSplash.setOptions).toHaveBeenCalledWith({ duration: 0 });
    jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce('classic');
    const old = renderHook(useInterfaceChoice);
    await waitFor(() => expect(old.result.current.choice?.current).toBe('classic'));
    expect(mockSplash.hide).toHaveBeenCalledTimes(1);
    expect(mockClient.warm).not.toHaveBeenCalled();
    old.unmount();

    jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce('classic');
    mockClient.page.mockReturnValueOnce({ ...page, provider: '110.0' });
    const unavailable = renderHook(useInterfaceChoice);
    await waitFor(() => expect(unavailable.result.current.choice).toEqual({ current: 'classic' }));
    expect(mockClient.warm).not.toHaveBeenCalled();
    unavailable.unmount();

    jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce('new');
    mockClient.warm.mockImplementationOnce(() => { throw new Error('provider changing'); });
    const chosen = renderHook(useInterfaceChoice);
    await waitFor(() => expect(chosen.result.current.choice?.current).toBe('new'));
    expect(mockClient.warm).toHaveBeenCalledTimes(1);
    expect(mockSplash.hide).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(Platform, 'Version', version);
    Platform.OS = os;
  }
});
