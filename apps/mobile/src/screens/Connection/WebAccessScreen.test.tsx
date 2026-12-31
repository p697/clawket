import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Camera } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import * as SecureStore from 'expo-secure-store';
import { checkDigits, newKey, ticket } from '../../web-access/channel';
import { joinRoom, type Guest, type Reply } from '../../web-access/guest';
import { WebAccessScreen } from './WebAccessScreen';

let mockNativePaste = false;
jest.mock('expo-clipboard', () => ({
  get isPasteButtonAvailable() {
    return mockNativePaste;
  },
  getStringAsync: jest.fn(),
  ClipboardPasteButton: (props: Record<string, unknown>) => require('react').createElement('Pressable', props),
}));

let mockChange: ((state: string) => void) | undefined;
jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  const host =
    (name: string) =>
    ({ children, style, ...props }: Record<string, unknown>) =>
      ReactRuntime.createElement(
        name,
        { ...props, style: typeof style === 'function' ? style({ pressed: false }) : style },
        children,
      );
  return {
    useWindowDimensions: () => ({ fontScale: 1 }),
    Platform: { OS: 'ios', select: (obj: Record<string, unknown>) => obj.ios ?? obj.default },
    View: host('View'),
    Text: host('Text'),
    ScrollView: host('ScrollView'),
    Pressable: host('Pressable'),
    Image: host('Image'),
    Switch: host('Switch'),
    I18nManager: { isRTL: false },
    AppState: {
      currentState: 'active',
      addEventListener: (_type: string, fn: typeof mockChange) => {
        mockChange = fn;
        return {
          remove: () => {
            mockChange = undefined;
          },
        };
      },
    },
    BackHandler: { addEventListener: () => ({ remove: jest.fn() }) },
    StyleSheet: {
      create: (styles: unknown) => styles,
      hairlineWidth: 1,
      flatten: (styles: unknown) => styles,
    },
  };
});
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args: Record<string, string> = {}) =>
      key.replace(/{{(\w+)}}/g, (_all, name) => args[name] ?? ''),
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 20, left: 0, right: 0 }),
}));
jest.mock('lucide-react-native', () => {
  const icon = () => null;
  return new Proxy({}, { get: () => icon });
});
jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { scheme: 'light', colors: {} } }) }));
jest.mock('../../components/ui/LoadingState', () => ({ LoadingState: () => null }));
jest.mock('../../components/ui/PlatformMark', () => ({ PlatformMark: () => null }));
jest.mock('../../components/ui/Banner', () => ({
  Banner: ({ message, testID }: { message: string; testID: string }) =>
    require('react').createElement('Text', { testID }, message),
}));
jest.mock('../../components/ui/ConfirmationModal', () => ({
  ConfirmationModal: ({ onConfirm }: { onConfirm: () => void }) =>
    require('react').createElement('Pressable', { testID: 'confirm-remove', onPress: onConfirm }),
}));
jest.mock('../../components/ui/Button', () => ({
  Button: ({ label, ...props }: { label: string }) =>
    require('react').createElement('Pressable', props, require('react').createElement('Text', {}, label)),
}));
jest.mock('../AccountSettings/AccountSettingsPageHeader', () => ({
  AccountSettingsPageHeader: ({ onBack }: { onBack: () => void }) =>
    require('react').createElement('Pressable', { testID: 'web-back', onPress: onBack }),
}));
jest.mock('../../connection/pairing/QRScannerScreen', () => ({
  QRScannerScreen: ({ onWebCode }: { onWebCode: (raw: string) => void }) =>
    require('react').createElement('Scanner', { testID: 'scanner', onWebCode }),
}));
jest.mock('../../web-access/guest', () => ({ joinRoom: jest.fn() }));

const desk = () => ({ code: '001234', key: newKey(), expires: Date.now() + 60000, machine: 'Office' });
const ok = (data: unknown): Reply => ({ data, status: 200 });
const choices = [
  { backend: 'codex', title: 'Garden' },
  { backend: 'pi', title: 'Atlas' },
];
const pageKey = newKey();
let saved: string | null;
let active: Guest;
let calls: jest.Mock;
let events: Parameters<typeof joinRoom>[2];

beforeEach(() => {
  jest.clearAllMocks();
  mockNativePaste = false;
  saved = null;
  let visits: unknown[] = [];
  calls = jest.fn(async (op: string) => {
    if (op === 'accept') return ok(desk());
    if (op === 'allow')
      visits = [
        { id: 'x'.repeat(43), code: checkDigits(pageKey), expires: Date.now() + 60000, write: false },
      ];
    if (op === 'revoke') visits = [];
    if (op === 'review') return ok({ machine: 'Office', choices, write: true, visits });
    return ok({});
  });
  active = { call: calls, close: jest.fn() };
  jest.mocked(joinRoom).mockImplementation((_key, _lane, handlers) => {
    events = handlers;
    queueMicrotask(() => handlers.opened(active));
    return active;
  });
  jest.mocked(Clipboard.getStringAsync).mockResolvedValue(ticket('visit', pageKey));
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async () => saved);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (_, raw) => {
    saved = raw;
  });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async () => {
    saved = null;
  });
});

it('never touches the clipboard on mount, scans a link, waits for confirmation, and only saves the controller', async () => {
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  const qr = ticket('enroll', newKey());
  fireEvent.press(await view.findByTestId('web-scan'));
  const scanner = await view.findByTestId('scanner');
  expect(Clipboard.getStringAsync).not.toHaveBeenCalled();
  act(() => scanner.props.onWebCode(qr));
  const button = await view.findByTestId('web-confirm');
  expect(view.getByText('Office')).toBeTruthy();
  expect(view.getByText('Atlas')).toBeTruthy();
  expect(saved).toBeNull();
  expect(calls.mock.calls.map((row) => row[0])).toEqual(['review']);
  fireEvent.press(button);
  await view.findByTestId('web-computer-0');
  expect(active.close).toHaveBeenCalledTimes(1);
  expect(saved).not.toContain('Atlas');
  expect(saved).not.toContain(qr);
  expect(calls.mock.calls.map((row) => row[0])).toEqual(['review', 'accept']);
});

it('uses only the selected system paste item and waits for consent before linking', async () => {
  mockNativePaste = true;
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  const button = await view.findByTestId('web-paste');
  expect(button.props.acceptedContentTypes).toEqual(['plain-text']);
  fireEvent.press(button, { type: 'image' });
  fireEvent.press(button, { type: 'text' });
  expect(joinRoom).not.toHaveBeenCalled();
  const key = newKey();
  fireEvent.press(button, { type: 'text', text: ticket('enroll', key) });
  await view.findByTestId('web-confirm');
  expect(view.getByText(checkDigits(key))).toBeTruthy();
  expect(view.getByTestId('web-digits').props.accessibilityLabel).toBe(checkDigits(key).split('').join(' '));
  expect(Clipboard.getStringAsync).not.toHaveBeenCalled();
  expect(calls.mock.calls.map(([op]) => op)).toEqual(['review']);
  expect(saved).toBeNull();
});

it('discards a delayed system paste from a previous foreground session', async () => {
  mockNativePaste = true;
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  const paste = (await view.findByTestId('web-paste')).props.onPress;
  act(() => mockChange?.('background'));
  act(() => mockChange?.('active'));
  await view.findByTestId('web-scan');
  act(() => paste({ type: 'text', text: ticket('enroll', newKey()) }));
  expect(joinRoom).not.toHaveBeenCalled();
  expect(Clipboard.getStringAsync).not.toHaveBeenCalled();
});

it('offers copy or scan for an empty or blocked clipboard, and checks the format only after a read', async () => {
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  jest.mocked(Clipboard.getStringAsync)
    .mockResolvedValueOnce('   ')
    .mockRejectedValueOnce(Error('read denied'))
    .mockResolvedValueOnce('not a code');
  for (const _ of [0, 1]) {
    fireEvent.press(await view.findByTestId('web-paste'));
    await view.findByText('Copy the connection code again or scan the QR code.');
    fireEvent.press(view.getByText('Try Again'));
  }
  fireEvent.press(await view.findByTestId('web-paste'));
  await view.findByText('Scan a code from Clawket Desktop or web.clawket.ai. Link a computer first.');
  expect(joinRoom).not.toHaveBeenCalled();
});

it('requires a choice, resets send on a scope change, and revokes one browser only after confirmation', async () => {
  saved = JSON.stringify([desk()]);
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  fireEvent.press(await view.findByTestId('web-paste'));
  const confirm = await view.findByTestId('web-confirm');
  expect(view.getByText(checkDigits(pageKey))).toBeTruthy();
  expect(view.getByTestId('web-digits').props.accessibilityLabel).toBe(checkDigits(pageKey).split('').join(' '));
  expect(confirm.props.disabled).toBe(true);
  fireEvent.press(view.getByTestId('web-choice-0'));
  const send = view.getByTestId('web-allow-write');
  expect(send.props.value).toBe(false);
  fireEvent(send, 'valueChange', true);
  expect(send.props.value).toBe(true);
  fireEvent.press(view.getByTestId('web-choice-1'));
  expect(send.props.value).toBe(false);
  fireEvent.press(confirm);
  const revoke = await view.findByTestId('web-revoke-0');
  expect(calls).toHaveBeenCalledWith('allow', {
    ticket: ticket('visit', pageKey),
    picks: [0, 1],
    write: false,
  });
  fireEvent.press(revoke);
  expect(calls).not.toHaveBeenCalledWith('revoke', expect.anything());
  fireEvent.press(view.getByTestId('confirm-remove'));
  await view.findByText('No active web sessions from this phone.');
  expect(calls).toHaveBeenCalledWith('revoke', { id: 'x'.repeat(43) });
  expect(saved).not.toBeNull();
  fireEvent.press(view.getByTestId('web-forget'));
  fireEvent.press(view.getByTestId('confirm-remove'));
  await view.findByTestId('web-success');
  expect(saved).toBeNull();
});
it('selects exactly one of two hosts and hides the send switch on a read-only delegation', async () => {
  const second = { ...desk(), machine: 'Studio' };
  saved = JSON.stringify([desk(), second]);
  calls.mockResolvedValueOnce(ok({ choices, visits: [], write: false }));
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  fireEvent.press(await view.findByTestId('web-paste'));
  await view.findByText('Choose a computer');
  expect(joinRoom).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('web-computer-1'));
  await view.findByTestId('web-confirm');
  expect(view.queryByTestId('web-allow-write')).toBeNull();
  expect(joinRoom).toHaveBeenCalledWith(second.key, 'phone', expect.anything());
  act(() => events.closed('offline'));
  expect(view.queryByText('Garden')).toBeNull();
  expect(view.getByTestId('web-problem')).toBeTruthy();
});

it('discards a delayed review after backgrounding and never replays an allow', async () => {
  saved = JSON.stringify([desk()]);
  let resolve!: (result: Reply) => void;
  calls.mockReturnValueOnce(
    new Promise<Reply>((done) => {
      resolve = done;
    }),
  );
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  fireEvent.press(await view.findByTestId('web-paste'));
  await waitFor(() => expect(calls).toHaveBeenCalledWith('review', {}));
  act(() => mockChange?.('background'));
  expect(active.close).toHaveBeenCalledTimes(1);
  act(() => mockChange?.('active'));
  await view.findByTestId('web-scan');
  await act(async () => {
    resolve(ok({ choices, write: true, visits: [] }));
  });
  expect(view.queryByTestId('web-confirm')).toBeNull();
  expect(calls).toHaveBeenCalledTimes(1);
});
it('stops before any network call on camera denial, an unlinked visit, or an arbitrary URL', async () => {
  jest.mocked(Camera.getCameraPermissionsAsync).mockResolvedValueOnce({
    granted: false,
    canAskAgain: false,
    status: 'denied',
    expires: 'never',
  } as Awaited<ReturnType<typeof Camera.getCameraPermissionsAsync>>);
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  fireEvent.press(await view.findByTestId('web-scan'));
  await view.findByText('Open Settings');
  fireEvent.press(view.getByTestId('web-back'));
  for (const value of [ticket('visit', pageKey), 'https://example.com/foreign']) {
    jest.mocked(Clipboard.getStringAsync).mockResolvedValueOnce(value);
    fireEvent.press(await view.findByTestId('web-paste'));
    await view.findByTestId('web-problem');
    fireEvent.press(view.getByTestId('web-back'));
  }
  await view.findByTestId('web-scan');
  expect(joinRoom).not.toHaveBeenCalled();
});

it('does not loop on a locked keychain when going back to Settings', async () => {
  const onBack = jest.fn();
  jest.mocked(SecureStore.getItemAsync).mockRejectedValue(Error('locked'));
  const view = render(<WebAccessScreen onBack={onBack} />);
  await view.findByTestId('web-problem');
  fireEvent.press(view.getByTestId('web-back'));
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(SecureStore.getItemAsync).toHaveBeenCalledTimes(1);
  expect(joinRoom).not.toHaveBeenCalled();
});

it('rechecks storage only when the person asks to try again', async () => {
  jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(Error('locked'));
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  fireEvent.press(await view.findByText('Try Again'));
  await view.findByTestId('web-scan');
  expect(SecureStore.getItemAsync).toHaveBeenCalledTimes(2);
  expect(joinRoom).not.toHaveBeenCalled();
});

it('ignores callbacks from the retired scanner after another computer opens', async () => {
  saved = JSON.stringify([desk()]);
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  fireEvent.press(await view.findByTestId('web-scan'));
  const stale = (await view.findByTestId('scanner')).props.onWebCode;
  act(() => mockChange?.('background'));
  act(() => mockChange?.('active'));
  fireEvent.press(await view.findByTestId('web-computer-0'));
  await view.findByTestId('web-forget');
  act(() => stale(ticket('enroll', newKey())));
  expect(joinRoom).toHaveBeenCalledTimes(1);
  expect(active.close).not.toHaveBeenCalled();
  expect(view.getByTestId('web-forget')).toBeTruthy();
});

it('clears a lost write and never repeats it on resume', async () => {
  saved = JSON.stringify([desk()]);
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  fireEvent.press(await view.findByTestId('web-paste'));
  fireEvent.press(await view.findByTestId('web-choice-0'));
  calls.mockRejectedValueOnce(Error('disconnected'));
  fireEvent.press(view.getByTestId('web-confirm'));
  await view.findByText('The connection was interrupted. Check access on your computer before trying again.');
  act(() => mockChange?.('background'));
  act(() => mockChange?.('active'));
  await view.findByTestId('web-scan');
  expect(view.queryByText('Garden')).toBeNull();
  expect(calls.mock.calls.map(([op]) => op)).toEqual(['review', 'allow']);
});

it('offers a fresh code after the computer confirms that the web code expired', async () => {
  saved = JSON.stringify([desk()]);
  const view = render(<WebAccessScreen onBack={jest.fn()} />);
  fireEvent.press(await view.findByTestId('web-paste'));
  fireEvent.press(await view.findByTestId('web-choice-0'));
  calls.mockResolvedValueOnce({ status: 409, data: { error: 'web_expired' } });
  fireEvent.press(view.getByTestId('web-confirm'));
  await view.findByText('Check that Clawket is open on your computer and use a fresh code.');
  expect(calls.mock.calls.map(([op]) => op)).toEqual(['review', 'allow']);
});
