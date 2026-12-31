import { renderHook, waitFor } from '@testing-library/react-native';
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
const mockShell = { face: 'home' };
jest.mock('./page-disk', () => ({ pageStore: () => ({ shell: () => mockShell }) }));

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

test('warms the page only for a phone that opens into it and can run it', async () => {
  const os = Platform.OS;
  const version = Object.getOwnPropertyDescriptor(Platform, 'Version')!;
  Platform.OS = 'android';
  Object.defineProperty(Platform, 'Version', { value: 35, configurable: true });
  try {
    const { usePage } = require('./use-page') as typeof import('./use-page');
    const launch = async () => {
      const view = renderHook(usePage);
      expect(view.result.current).toBeUndefined();
      await waitFor(() => expect(view.result.current).not.toBeUndefined());
      view.unmount();
      return view.result.current;
    };
    mockShell.face = 'home';
    expect(await launch()).toEqual(page);
    expect(mockClient.warm).not.toHaveBeenCalled();

    mockShell.face = 'chats';
    mockClient.page.mockReturnValueOnce({ ...page, provider: '110.0' });
    expect(await launch()).toBeNull();
    expect(mockClient.warm).not.toHaveBeenCalled();

    mockClient.warm.mockImplementationOnce(() => { throw new Error('provider changing'); });
    expect(await launch()).toEqual(page);
    expect(mockClient.warm).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(Platform, 'Version', version);
    Platform.OS = os;
  }
});
