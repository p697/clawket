import { act, renderHook, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { useInterfaceChoice } from './interface-choice';

const root = 'file:///app/client/';
const mockNative = { prepareStorage: jest.fn(), page: jest.fn() };
const mockEnabled = jest.fn();
jest.mock('expo', () => ({ requireOptionalNativeModule: () => mockNative }));
jest.mock('../config/public', () => ({ isClientEnabled: () => mockEnabled() }));
jest.mock('../i18n', () => ({ t: (key: string) => key }));

beforeEach(() => {
  jest.clearAllMocks();
  mockEnabled.mockReturnValue(true);
  mockNative.page.mockReturnValue({ root, uri: root + 'index.html' });
});

test('honors an old-interface choice and persists changes only on explicit switches', async () => {
  jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce('classic');
  const { result } = renderHook(useInterfaceChoice);
  await waitFor(() => expect(result.current.choice?.current).toBe('classic'));
  expect(mockNative.prepareStorage).toHaveBeenCalledTimes(1);
  act(() => result.current.choose('new'));
  expect(result.current.choice?.current).toBe('new');
  act(() => result.current.choose('classic'));
  expect(AsyncStorage.setItem).toHaveBeenNthCalledWith(1, 'clawket.interface.v1', 'new');
  expect(AsyncStorage.setItem).toHaveBeenNthCalledWith(2, 'clawket.interface.v1', 'classic');
  act(() => result.current.fallback());
  expect(result.current.choice?.page).toBeUndefined();
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(2);
  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

test('never enters a missing or old WebView, even when the new interface was requested', async () => {
  mockNative.page.mockReturnValue(null);
  jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce('new');
  const { result } = renderHook(useInterfaceChoice);
  await waitFor(() => expect(result.current.choice).toEqual({ current: 'classic' }));
  act(() => result.current.choose('new'));
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(mockNative.prepareStorage).not.toHaveBeenCalled();
});

test('a store build never looks at the choice, native bundle or page files', () => {
  mockEnabled.mockReturnValue(false);
  const { result } = renderHook(useInterfaceChoice);
  expect(result.current.choice).toEqual({ current: 'classic' });
  expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  expect(mockNative.page).not.toHaveBeenCalled();
});
