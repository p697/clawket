import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import type { UiMessage } from '../../../types/chat';
import { ControlSize, FontSize, Motion, Radius, Space } from '../../../theme/tokens';
import { SUPPORTED_LOCALES } from '../../../i18n/supported-locales';
import { estimateTextWidth } from '../../../utils/text-width';
import { triggerSelectionHaptic } from '../../../services/haptics';
import {
  ThreadMessageActionsOverlay,
  type ThreadMessageActionsOverlayProps,
  type ThreadMessageSelection,
} from './ThreadMessageActionsOverlay';

let mockReducedMotion = false;
let mockFrame = { x: 0, y: 0, width: 393, height: 852 };
let mockInsets = { top: 59, bottom: 34, left: 0, right: 0 };
let mockRTL = false;
let mockFontScale = 1;
let mockLabels: Record<string, string> = {};
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaFrame: () => mockFrame,
  useSafeAreaInsets: () => mockInsets,
}));
jest.mock('../../../components/ui/PresentationSafeAreaProvider', () => ({
  PresentationSafeAreaProvider: ({ children }: React.PropsWithChildren) => children,
}));
const mockScrollTo = jest.fn();

jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  const host = (name: string) => ReactRuntime.forwardRef(
    ({ children, style, ...props }: Record<string, unknown>, ref: unknown) => ReactRuntime.createElement(
      name,
      { ...props, ref, style: typeof style === 'function' ? style({ pressed: false }) : style },
      children,
    ),
  );
  const ScrollView = ReactRuntime.forwardRef(
    ({ children, ...props }: Record<string, unknown>, ref: unknown) => {
      ReactRuntime.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }));
      return ReactRuntime.createElement('ScrollView', props, children);
    },
  );
  return {
    I18nManager: { get isRTL() { return mockRTL; } },
    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default },
    Modal: ({ children, visible, ...props }: Record<string, unknown>) => (
      visible ? ReactRuntime.createElement('Modal', props, children) : null
    ),
    Pressable: host('Pressable'),
    ScrollView,
    StyleSheet: {
      absoluteFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
      absoluteFillObject: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) => flattenStyle(style),
      hairlineWidth: 1,
    },
    Text: host('Text'),
    View: host('View'),
    useWindowDimensions: () => ({ width: mockFrame.width, height: mockFrame.height, scale: 3, fontScale: mockFontScale }),
  };
});

jest.mock('react-native-reanimated', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: { View },
    Easing: { cubic: 'cubic', out: (value: unknown) => ({ kind: 'out', value }) },
    runOnJS: (callback: (...args: unknown[]) => unknown) => callback,
    // Shared values change inside effects; re-render once so the rendered
    // style reflects them, the way the UI thread would on the next frame.
    useAnimatedStyle: (factory: () => unknown) => {
      const [, force] = ReactRuntime.useReducer((count: number) => count + 1, 0);
      const value = factory();
      ReactRuntime.useEffect(() => {
        if (JSON.stringify(factory()) !== JSON.stringify(value)) force();
      });
      return value;
    },
    useReducedMotion: () => mockReducedMotion,
    useSharedValue: (value: unknown) => ReactRuntime.useRef({ value }).current,
    withTiming: (value: unknown, _config: unknown, callback?: (finished: boolean) => void) => {
      callback?.(true);
      return value;
    },
  };
});

jest.mock('lucide-react-native', () => {
  const ReactRuntime = require('react');
  return new Proxy({}, {
    get: (_target, property) => (props: Record<string, unknown>) => (
      ReactRuntime.createElement(String(property), props)
    ),
  });
});

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => mockLabels[key] ?? key }),
}));

jest.mock('../../../theme', () => ({
  useAppTheme: () => ({
    theme: require('../../../theme/theme').buildTheme(
      'light',
      'light',
      require('../../../theme/accents').builtInAccents.iceBlue,
    ),
  }),
}));

jest.mock('../../../services/haptics', () => ({
  triggerLightImpact: jest.fn(),
  triggerSelectionHaptic: jest.fn(),
}));

function flattenStyle(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (!Array.isArray(value)) return value as Record<string, unknown>;
  return Object.assign({}, ...value.map(flattenStyle));
}

const message: UiMessage = { id: 'reply-1', role: 'assistant', text: 'Lifted reply' };
const anchor = { x: 0, y: 300, width: 393, height: 160 };
const MENU_CHROME = (Space.xs + 1) * 2; // Mocked 1x hairline border, included in the native content box.
const MENU_SIZE = { width: 250, height: 60 };
const TOP_BOUND = 59 + Space.sm;

function createSelection(overrides: Partial<ThreadMessageSelection> = {}): ThreadMessageSelection {
  return {
    messageId: message.id,
    role: 'assistant',
    anchor,
    remeasure: jest.fn((callback) => callback(anchor)),
    ...overrides,
  };
}

function createProps(overrides: Partial<ThreadMessageActionsOverlayProps> = {}): ThreadMessageActionsOverlayProps {
  return {
    selection: createSelection(),
    message,
    favorited: false,
    contentInset: Space.lg,
    renderMessage: jest.fn((target: UiMessage, width: number) => (
      React.createElement('Clone', { testID: 'clone-content', width }, target.text)
    )),
    onCopy: jest.fn(),
    onToggleFavorite: jest.fn(),
    onShare: jest.fn(),
    onClosed: jest.fn(),
    ...overrides,
  };
}

function layoutOverlay(view: ReturnType<typeof render>, contentHeight = 120) {
  const width = Number(flattenStyle(view.getByTestId('thread-message-actions-menu').props.style).width);
  act(() => {
    fireEvent(view.getByTestId('thread-message-actions-menu-content'), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: width - MENU_CHROME, height: MENU_SIZE.height - MENU_CHROME } },
    });
  });
  act(() => {
    fireEvent(view.getByTestId('clone-content').parent!, 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: view.getByTestId('clone-content').props.width, height: contentHeight } },
    });
  });
}

beforeEach(() => {
  mockReducedMotion = false;
  mockFontScale = 1;
  mockLabels = {};
  mockFrame = { x: 0, y: 0, width: 393, height: 852 };
  mockInsets = { top: 59, bottom: 34, left: 0, right: 0 };
  mockRTL = false;
  mockScrollTo.mockClear();
  jest.useRealTimers();
});

describe('ThreadMessageActionsOverlay', () => {
  it('stays hidden without a selection and offers copy, favorite, and share once lifted', () => {
    const props = createProps({ selection: null });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    expect(view.queryByTestId('thread-message-actions')).toBeNull();

    view.rerender(<ThreadMessageActionsOverlay {...props} selection={createSelection()} />);
    expect(view.getByTestId('thread-message-actions').props.accessibilityViewIsModal).toBe(true);
    expect(view.getByText('Copy')).toBeTruthy();
    expect(view.getByText('Favorite')).toBeTruthy();
    expect(view.getByText('Share')).toBeTruthy();
    expect(props.renderMessage).toHaveBeenCalledWith(message, 393, undefined);
    expect(view.queryByTestId('thread-message-quote')).toBeNull();
    // The menu waits for its measurements before it can receive touches.
    expect(view.getByTestId('thread-message-actions-menu').props.pointerEvents).toBe('none');
  });

  it('lands the clone on the original message and drops the menu below the bubble', () => {
    const view = render(<ThreadMessageActionsOverlay {...createProps()} />);
    layoutOverlay(view, 120);
    const clone = flattenStyle(view.getByTestId('thread-message-actions-message').props.style);
    // Bottom-aligned to the row so the shorter clone (no identity chrome) lands on the bubble.
    expect(clone).toMatchObject({ top: 300 + 160 - 120, start: 0, height: 120, width: 393, opacity: 1 });
    const menu = view.getByTestId('thread-message-actions-menu');
    expect(menu.props.pointerEvents).toBe('auto');
    const menuStyle = flattenStyle(menu.props.style);
    expect(menuStyle).toMatchObject({ top: 340 + 120 + Space.md, start: Space.lg, opacity: 1 });
    expect(menuStyle.transform).toEqual([{ translateY: 0 }, { scale: 1 }]);
    expect(mockScrollTo).not.toHaveBeenCalled();
    // The lifted message takes touches so its text can be selected there.
    expect(view.getByTestId('thread-message-actions-message').props.pointerEvents).toBe('auto');
  });

  it('grows a streaming clone downward and moves the menu with it', () => {
    const props = createProps();
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view, 120);
    const before = flattenStyle(view.getByTestId('thread-message-actions-message').props.style);
    expect(before).toMatchObject({ top: 340, height: 120 });
    act(() => {
      fireEvent(view.getByTestId('clone-content').parent!, 'layout', {
        nativeEvent: { layout: { x: 0, y: 0, width: 393, height: 180 } },
      });
    });
    const after = flattenStyle(view.getByTestId('thread-message-actions-message').props.style);
    expect(after).toMatchObject({ top: 340, height: 180 });
    expect(flattenStyle(view.getByTestId('thread-message-actions-menu').props.style).top).toBe(340 + 180 + Space.md);
  });

  it('keeps a tall message stationary by scrolling its clone and lets the clone scroll', () => {
    const tall = { x: 0, y: -300, width: 393, height: 800 };
    const view = render(<ThreadMessageActionsOverlay {...createProps({ selection: createSelection({ anchor: tall }) })} />);
    layoutOverlay(view, 800);
    const clone = view.getByTestId('thread-message-actions-message');
    expect(flattenStyle(clone.props.style).top).toBe(TOP_BOUND);
    expect(mockScrollTo).toHaveBeenCalledWith({ y: expect.any(Number), animated: false });
    expect(mockScrollTo.mock.calls[0][0].y).toBeGreaterThan(0);
    expect(clone.props.pointerEvents).toBe('auto');
    expect(view.UNSAFE_getAllByType(require('react-native').ScrollView)[0].props.scrollEnabled).toBe(true);
  });

  it('lays the three actions out as equal cells in one capsule', () => {
    const view = render(<ThreadMessageActionsOverlay {...createProps()} />);
    layoutOverlay(view);
    const menu = view.getByTestId('thread-message-actions-menu');
    const menuStyle = flattenStyle(menu.props.style);
    expect(menuStyle).toMatchObject({ borderRadius: Radius.full, padding: Space.xs });
    expect(menuStyle.width).toBe(250);
    expect(flattenStyle(view.getByTestId('thread-message-actions-menu-content').props.style)).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
    const cells = ['thread-message-copy', 'thread-message-favorite', 'thread-message-share']
      .map((id) => flattenStyle(view.getByTestId(id).props.style));
    for (const cell of cells) {
      expect(cell).toMatchObject({ width: 80, minHeight: ControlSize.floatingButton, borderRadius: Radius.full });
    }
    expect(view.getByTestId('thread-message-copy').props.accessibilityRole).toBe('button');
    expect(view.getByText('Copy').props.numberOfLines).toBe(1);
  });

  it('confirms copy inline, then closes on its own after the hold', () => {
    jest.useFakeTimers();
    const props = createProps();
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    fireEvent.press(view.getByTestId('thread-message-copy'));
    expect(props.onCopy).toHaveBeenCalledWith(message);
    expect(triggerSelectionHaptic).toHaveBeenCalled();
    expect(view.getByText('Copied')).toBeTruthy();
    expect(view.getByTestId('thread-message-favorite').props.disabled).toBe(true);
    expect(view.getByTestId('thread-message-share').props.disabled).toBe(true);
    // A second tap during the confirmation does nothing.
    fireEvent.press(view.getByTestId('thread-message-copy'));
    expect(props.onCopy).toHaveBeenCalledTimes(1);
    expect(props.onClosed).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(Motion.duration.slow * 2); });
    expect(props.selection?.remeasure).toHaveBeenCalled();
    expect(props.onClosed).toHaveBeenCalledTimes(1);
  });

  it('toggles favorite with a confirmation label in both directions', () => {
    jest.useFakeTimers();
    const props = createProps();
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    expect(view.getByTestId('thread-message-favorite').props.accessibilityState).toMatchObject({ selected: false });
    fireEvent.press(view.getByTestId('thread-message-favorite'));
    expect(props.onToggleFavorite).toHaveBeenCalledWith(message);
    expect(view.getByText('Favorited')).toBeTruthy();
    act(() => { jest.advanceTimersByTime(Motion.duration.slow * 2); });
    expect(props.onClosed).toHaveBeenCalledTimes(1);

    const favorited = createProps({ favorited: true, selection: createSelection({ messageId: 'reply-2' }), message: { ...message, id: 'reply-2' } });
    const second = render(<ThreadMessageActionsOverlay {...favorited} />);
    layoutOverlay(second);
    // The star carries the state; the visible label stays "Favorite" while
    // assistive technology hears the actual toggle direction.
    const favoriteCell = second.getByTestId('thread-message-favorite');
    expect(second.getByText('Favorite')).toBeTruthy();
    expect(favoriteCell.props.accessibilityLabel).toBe('Unfavorite');
    expect(favoriteCell.props.accessibilityState).toMatchObject({ selected: true });
    expect(second.UNSAFE_getByType('Star' as never).props.fill).toBeTruthy();
    fireEvent.press(favoriteCell);
    expect(second.getByText('Removed')).toBeTruthy();
  });

  it('corrects an optimistic favorite confirmation from the recorded outcome', async () => {
    jest.useFakeTimers();
    const recorded = createProps({
      onToggleFavorite: jest.fn(async () => ({ favorited: false, favoriteKey: 'key-1' })),
    });
    const recordedView = render(<ThreadMessageActionsOverlay {...recorded} />);
    layoutOverlay(recordedView);
    fireEvent.press(recordedView.getByTestId('thread-message-favorite'));
    expect(recordedView.getByText('Favorited')).toBeTruthy();
    await act(async () => { await Promise.resolve(); });
    expect(recordedView.getByText('Removed')).toBeTruthy();
    expect(recorded.onClosed).not.toHaveBeenCalled();

    const unscoped = createProps({
      selection: createSelection({ messageId: 'reply-3' }),
      message: { ...message, id: 'reply-3' },
      onToggleFavorite: jest.fn(async () => ({ favorited: false, favoriteKey: null })),
    });
    const unscopedView = render(<ThreadMessageActionsOverlay {...unscoped} />);
    layoutOverlay(unscopedView);
    fireEvent.press(unscopedView.getByTestId('thread-message-favorite'));
    await act(async () => { await Promise.resolve(); });
    // Nothing was recorded, so the overlay closes without claiming a favorite.
    expect(unscoped.onClosed).toHaveBeenCalledTimes(1);
    expect(unscopedView.queryByText('Favorited')).toBeNull();

    const failing = createProps({
      selection: createSelection({ messageId: 'reply-4' }),
      message: { ...message, id: 'reply-4' },
      onToggleFavorite: jest.fn(async () => { throw new Error('storage'); }),
    });
    const failingView = render(<ThreadMessageActionsOverlay {...failing} />);
    layoutOverlay(failingView);
    fireEvent.press(failingView.getByTestId('thread-message-favorite'));
    await act(async () => { await Promise.resolve(); });
    expect(failing.onClosed).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, '雨'])('quotes after closing and respects the selected passage %p', (passage) => {
    jest.useFakeTimers();
    const props = createProps({ onQuote: jest.fn() });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    expect(view.getByTestId('thread-message-quote').props.accessibilityLabel).toBe('Quote all');
    if (passage) {
      const quote = (props.renderMessage as jest.Mock).mock.calls.at(-1)[2];
      act(() => quote(passage));
    } else fireEvent.press(view.getByTestId('thread-message-quote'));
    expect(props.onClosed).toHaveBeenCalledTimes(1);
    expect(props.onQuote).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(Motion.duration.fast); });
    expect(props.onQuote).toHaveBeenCalledWith(message, passage);
    expect(props.onCopy).not.toHaveBeenCalled();
  });

  it('does not offer quote on a changing answer or an undelivered prompt', () => {
    const props = createProps({ onQuote: jest.fn(), message: { ...message, streaming: true } });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    expect(view.queryByTestId('thread-message-quote')).toBeNull();
    view.rerender(<ThreadMessageActionsOverlay {...props} message={{ ...message, role: 'user', delivery: 'held' }} />);
    expect(view.queryByTestId('thread-message-quote')).toBeNull();
  });

  it('hands share off only after the overlay has closed', () => {
    jest.useFakeTimers();
    const props = createProps();
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    fireEvent.press(view.getByTestId('thread-message-share'));
    expect(props.onClosed).toHaveBeenCalledTimes(1);
    expect(props.onShare).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(Motion.duration.fast); });
    expect(props.onShare).toHaveBeenCalledWith(message);
    const onClosed = props.onClosed as jest.Mock;
    const onShare = props.onShare as jest.Mock;
    expect(onClosed.mock.invocationCallOrder[0]).toBeLessThan(onShare.mock.invocationCallOrder[0]);
  });

  it('balances the full menu and opens the recipient picker only after closing the message', () => {
    jest.useFakeTimers();
    mockFrame.width = 320;
    const props = createProps({ onForward: jest.fn(), onQuote: jest.fn(), onBranch: jest.fn(), canBranch: () => true, onSchedule: jest.fn() });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    const menu = flattenStyle(view.getByTestId('thread-message-actions-menu').props.style);
    const button = view.getByTestId('thread-message-forward');
    expect(button.props.accessibilityLabel).toBe('Add to a draft in another chat');
    expect(view.getByText('Add to draft')).toBeTruthy();
    const cell = flattenStyle(button.props.style);
    expect(menu.borderRadius).toBe(Radius.card);
    expect(cell.width).toBeGreaterThanOrEqual(ControlSize.floatingButton);
    expect((Number(menu.width) - MENU_CHROME) / Number(cell.width)).toBe(4);
    fireEvent.press(button);
    expect(props.onClosed).toHaveBeenCalledTimes(1);
    expect(props.onForward).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(Motion.duration.fast); });
    expect(props.onForward).toHaveBeenCalledWith(message);
    expect(props.onQuote).not.toHaveBeenCalled();
    expect(props.onShare).not.toHaveBeenCalled();
  });

  it.each([{ streaming: true }, { toolName: 'Read' }, { delivery: 'sending' as const }])(
    'hides forwarding on incomplete or non-text output %p', update => {
      const props = createProps({ onForward: jest.fn(), message: { ...message, ...update } });
      const view = render(<ThreadMessageActionsOverlay {...props} />);
      layoutOverlay(view);
      expect(view.queryByTestId('thread-message-forward')).toBeNull();
    });

  it('returns the clone to the freshly measured row when the scrim is tapped', () => {
    const moved = { x: 0, y: 420, width: 393, height: 160 };
    const remeasure = jest.fn((callback) => callback(moved));
    const props = createProps({ selection: createSelection({ remeasure }) });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view, 120);
    fireEvent.press(view.getByTestId('thread-message-actions-scrim'));
    expect(remeasure).toHaveBeenCalledTimes(1);
    // Event handlers drive shared values without a React render; refresh the mocked styles.
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    const clone = flattenStyle(view.getByTestId('thread-message-actions-message').props.style);
    expect(clone).toMatchObject({ top: 420 + 160 - 120, height: 120, opacity: 1 });
    expect(flattenStyle(view.getByTestId('thread-message-actions-menu').props.style).opacity).toBe(0);
    expect(props.onClosed).toHaveBeenCalledTimes(1);
    // Repeated close requests are ignored while closing.
    fireEvent.press(view.getByTestId('thread-message-actions-scrim'));
    expect(remeasure).toHaveBeenCalledTimes(1);
  });

  it('fades out in place when the row is gone, off screen, or the clone was scroll-compensated', () => {
    const gone = createProps({ selection: createSelection({ remeasure: jest.fn((callback) => callback(null)) }) });
    const goneView = render(<ThreadMessageActionsOverlay {...gone} />);
    layoutOverlay(goneView, 120);
    fireEvent.press(goneView.getByTestId('thread-message-actions-scrim'));
    goneView.rerender(<ThreadMessageActionsOverlay {...gone} />);
    expect(flattenStyle(goneView.getByTestId('thread-message-actions-message').props.style).opacity).toBe(0);
    expect(gone.onClosed).toHaveBeenCalledTimes(1);

    const offscreen = createProps({ selection: createSelection({ remeasure: jest.fn((callback) => callback({ x: 0, y: 900, width: 393, height: 160 })) }) });
    const offscreenView = render(<ThreadMessageActionsOverlay {...offscreen} />);
    layoutOverlay(offscreenView, 120);
    fireEvent.press(offscreenView.getByTestId('thread-message-actions-scrim'));
    offscreenView.rerender(<ThreadMessageActionsOverlay {...offscreen} />);
    expect(flattenStyle(offscreenView.getByTestId('thread-message-actions-message').props.style).opacity).toBe(0);

    const tall = createProps({ selection: createSelection({ anchor: { x: 0, y: -300, width: 393, height: 800 } }) });
    const tallView = render(<ThreadMessageActionsOverlay {...tall} />);
    layoutOverlay(tallView, 800);
    fireEvent.press(tallView.getByTestId('thread-message-actions-scrim'));
    tallView.rerender(<ThreadMessageActionsOverlay {...tall} />);
    expect(flattenStyle(tallView.getByTestId('thread-message-actions-message').props.style).opacity).toBe(0);
    expect(tall.onClosed).toHaveBeenCalledTimes(1);
  });

  it('still closes when a re-measurement never calls back', () => {
    jest.useFakeTimers();
    const props = createProps({ selection: createSelection({ remeasure: jest.fn() }) });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    fireEvent.press(view.getByTestId('thread-message-actions-scrim'));
    expect(props.onClosed).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(Motion.duration.fast); });
    expect(props.onClosed).toHaveBeenCalledTimes(1);
  });

  it('disables copy and share for a message without text and closes when the message disappears', () => {
    const imageOnly: UiMessage = { id: 'image-1', role: 'user', imageUris: ['file://a.jpg'], text: '' };
    const props = createProps({ message: imageOnly, selection: createSelection({ messageId: imageOnly.id, role: 'user' }) });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    expect(view.getByTestId('thread-message-copy').props.disabled).toBe(true);
    expect(view.getByTestId('thread-message-share').props.disabled).toBe(true);
    expect(view.getByTestId('thread-message-favorite').props.disabled).toBe(false);
    fireEvent.press(view.getByTestId('thread-message-copy'));
    expect(props.onCopy).not.toHaveBeenCalled();

    view.rerender(<ThreadMessageActionsOverlay {...props} message={null} />);
    expect(props.onClosed).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('thread-message-actions')).toBeNull();
  });

  it('removes positional motion from the menu under reduced motion', () => {
    mockReducedMotion = true;
    const view = render(<ThreadMessageActionsOverlay {...createProps()} />);
    layoutOverlay(view);
    const menuStyle = flattenStyle(view.getByTestId('thread-message-actions-menu').props.style);
    expect(menuStyle.transform).toEqual([]);
    expect(menuStyle.opacity).toBe(1);
  });
});

describe('ThreadMessageActionsOverlay queued messages', () => {
  const queued: UiMessage = { id: 'usr_9_q1', role: 'user', text: 'Later please', delivery: 'queued' };

  function createQueuedProps(overrides: Partial<ThreadMessageActionsOverlayProps> = {}) {
    return createProps({
      message: queued,
      selection: createSelection({ messageId: queued.id, role: 'user' }),
      queuedActions: {
        canSendNow: false,
        editable: true,
        onSendNow: jest.fn(),
        onEdit: jest.fn(),
        onRemove: jest.fn(),
      },
      ...overrides,
    });
  }

  it('offers edit, remove, and copy for a queued message and hides favorite and share', () => {
    const view = render(<ThreadMessageActionsOverlay {...createQueuedProps()} />);
    expect(view.getByText('Edit')).toBeTruthy();
    expect(view.getByText('Remove')).toBeTruthy();
    expect(view.getByText('Copy')).toBeTruthy();
    expect(view.queryByText('Send now')).toBeNull();
    expect(view.queryByText('Favorite')).toBeNull();
    expect(view.queryByText('Share')).toBeNull();
  });

  it('keeps four ordinary buttons in one row and changes to two equal rows when text grows', () => {
    mockFrame.width = 320;
    const props = createQueuedProps();
    const actions = { ...props.queuedActions!, canSendNow: true };
    const view = render(<ThreadMessageActionsOverlay {...props} queuedActions={actions} />);
    layoutOverlay(view);
    const measure = () => {
      const menu = flattenStyle(view.getByTestId('thread-message-actions-menu').props.style);
      const cell = flattenStyle(view.getByTestId('thread-message-remove').props.style);
      return { columns: (Number(menu.width) - MENU_CHROME) / Number(cell.width), width: Number(cell.width) };
    };
    expect(measure().columns).toBe(4);
    mockFontScale = 1.35;
    view.rerender(<ThreadMessageActionsOverlay {...props} queuedActions={actions} />);
    layoutOverlay(view);
    expect(measure().columns).toBe(2);
    expect(measure().width).toBeGreaterThanOrEqual(80);
    expect(flattenStyle(view.getByText('Remove').props.style).fontSize).toBe(FontSize.caption);
    expect(view.getByText('Remove').props.numberOfLines).toBeUndefined();
    expect(actions.onSendNow).not.toHaveBeenCalled();
  });

  it('keeps paused actions scrollable at twice the text size in a short RTL window', () => {
    mockRTL = true;
    mockFrame = { x: 0, y: 0, width: 250, height: 180 };
    mockFontScale = 2;
    const props = createQueuedProps();
    const view = render(<ThreadMessageActionsOverlay {...props} queuedActions={{ ...props.queuedActions!, canSendNow: true }} />);
    layoutOverlay(view);
    fireEvent(view.getByTestId('thread-message-actions-menu-content'), 'layout', {
      nativeEvent: { layout: { width: 250 - Space.lg * 2 - MENU_CHROME, height: 200 } },
    });
    const menu = flattenStyle(view.getByTestId('thread-message-actions-menu').props.style);
    const cell = flattenStyle(view.getByTestId('thread-message-edit').props.style);
    expect(Number(cell.width) * 2 + MENU_CHROME).toBe(menu.width);
    expect(Number(menu.top) + Number(menu.height)).toBeLessThanOrEqual(180 - mockInsets.bottom - Space.sm);
    expect(view.UNSAFE_getAllByType(require('react-native').ScrollView)[1].props.showsVerticalScrollIndicator).toBe(true);
    expect(view.getByText('Send now').props.numberOfLines).toBeUndefined();
  });

  it.each(SUPPORTED_LOCALES.map(locale => locale.code))('fits queued and paused captions in %s with a stable copy confirmation', code => {
    jest.useFakeTimers();
    mockFrame.width = 320;
    mockFontScale = 1.35;
    mockRTL = code === 'ar';
    const common = require(`../../../i18n/locales/${code}/common.json`);
    const chat = require(`../../../i18n/locales/${code}/chat.json`);
    mockLabels = { Edit: common.Edit, Remove: common.Remove, Copy: common.Copy, Copied: chat.Copied, 'Send now': chat['Send now'] };
    const props = createQueuedProps();
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    const width = () => Number(flattenStyle(view.getByTestId('thread-message-actions-menu').props.style).width);
    for (const canSendNow of [false, true]) {
      view.rerender(<ThreadMessageActionsOverlay {...props} queuedActions={{ ...props.queuedActions!, canSendNow }} />);
      layoutOverlay(view);
      expect(width()).toBeLessThanOrEqual(mockFrame.width - Space.lg * 2);
      const cells = ['edit', 'remove', 'copy', ...(canSendNow ? ['send-now'] : [])].map(name =>
        flattenStyle(view.getByTestId('thread-message-' + name).props.style));
      expect(new Set(cells.map(cell => cell.width)).size).toBe(1);
      expect(cells.every(cell => Number(cell.minHeight) >= 44 && Number(cell.width) >= 44)).toBe(true);
      const available = Number(cells[0].width) - Space.xs * 2;
      for (const [key, label] of Object.entries(mockLabels)) {
        if (!canSendNow && key === 'Send now') continue;
        for (const word of label.split(/\s+/)) {
          expect(estimateTextWidth(word, FontSize.caption * mockFontScale)).toBeLessThanOrEqual(available);
        }
      }
    }
    const before = width();
    fireEvent.press(view.getByTestId('thread-message-copy'));
    expect(view.getByText(chat.Copied)).toBeTruthy();
    expect(width()).toBe(before);
    expect(props.queuedActions!.onSendNow).not.toHaveBeenCalled();
    view.unmount();
  });

  it('adds Send now while the queue is paused and hands each action off after closing', () => {
    jest.useFakeTimers();
    const props = createQueuedProps();
    const actions = props.queuedActions!;
    const view = render(<ThreadMessageActionsOverlay {...props} queuedActions={{ ...actions, canSendNow: true }} />);
    layoutOverlay(view);
    expect(view.getByText('Send now')).toBeTruthy();

    fireEvent.press(view.getByTestId('thread-message-send-now'));
    expect(triggerSelectionHaptic).toHaveBeenCalled();
    expect(props.onClosed).toHaveBeenCalledTimes(1);
    expect(actions.onSendNow).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(Motion.duration.fast); });
    expect(actions.onSendNow).toHaveBeenCalledWith(queued);

    const edit = render(<ThreadMessageActionsOverlay {...createQueuedProps({ queuedActions: actions })} />);
    layoutOverlay(edit);
    fireEvent.press(edit.getByTestId('thread-message-edit'));
    act(() => { jest.advanceTimersByTime(Motion.duration.fast); });
    expect(actions.onEdit).toHaveBeenCalledWith(queued);

    const remove = render(<ThreadMessageActionsOverlay {...createQueuedProps({ queuedActions: actions })} />);
    layoutOverlay(remove);
    fireEvent.press(remove.getByTestId('thread-message-remove'));
    act(() => { jest.advanceTimersByTime(Motion.duration.fast); });
    expect(actions.onRemove).toHaveBeenCalledWith(queued);
  });

  it('locks edit and remove while the queued message is already being delivered', () => {
    const props = createQueuedProps();
    const actions = { ...props.queuedActions!, editable: false, canSendNow: false };
    const view = render(<ThreadMessageActionsOverlay {...props}
      message={{ ...queued, delivery: 'sending' }} queuedActions={actions} />);
    layoutOverlay(view);
    expect(view.getByTestId('thread-message-edit').props.accessibilityState).toEqual({ disabled: true });
    expect(view.getByTestId('thread-message-remove').props.accessibilityState).toEqual({ disabled: true });
    fireEvent.press(view.getByTestId('thread-message-edit'));
    fireEvent.press(view.getByTestId('thread-message-remove'));
    expect(actions.onEdit).not.toHaveBeenCalled();
    expect(actions.onRemove).not.toHaveBeenCalled();
    expect(view.getByTestId('thread-message-copy').props.accessibilityState).toEqual({ disabled: false });
  });
});

test('hands a selected reply to a new conversation only after closing the overlay', () => {
  jest.useFakeTimers();
  const onBranch = jest.fn();
  const props = createProps({ onBranch, canBranch: () => true });
  const view = render(<ThreadMessageActionsOverlay {...props} />);
  layoutOverlay(view);
  fireEvent.press(view.getByTestId('thread-message-branch'));
  expect(onBranch).not.toHaveBeenCalled();
  act(() => { jest.advanceTimersByTime(Motion.duration.fast); });
  expect(onBranch).toHaveBeenCalledWith(props.message);
});

test('keeps five actions inside the viewport and lets longer labels wrap', () => {
  const props = createProps({ onBranch: jest.fn(), canBranch: () => true, onSchedule: jest.fn(), canSchedule: () => true });
  const view = render(<ThreadMessageActionsOverlay {...props} />);
  const style = flattenStyle(view.getByTestId('thread-message-branch').props.style);
  expect(Number(style.width) * 5 + MENU_CHROME).toBeLessThanOrEqual(393 - Space.lg * 2);
  expect(view.getByText('New session').props.numberOfLines).toBe(2);
});

describe('local presentation changes', () => {
  it.each([false, true])('uses four local edges and preserves confirmation across resize, RTL=%s', (rtl) => {
    jest.useFakeTimers();
    mockRTL = rtl;
    const props = createProps();
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    const clone = view.getByTestId('clone-content');
    fireEvent.press(view.getByTestId('thread-message-copy'));
    mockFrame = { x: 40, y: 0, width: 669, height: 951 };
    mockInsets = { top: 0, bottom: 21, left: 84, right: 12 };
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    expect(view.getByTestId('clone-content')).toBe(clone);
    expect(view.getByText('Copied')).toBeTruthy();
    const style = flattenStyle(view.getByTestId('thread-message-actions-message').props.style);
    const x = rtl ? 669 - Number(style.start) - Number(style.width) : Number(style.start);
    expect(x).toBeGreaterThanOrEqual(84);
    expect(x + Number(style.width)).toBeLessThanOrEqual(657);
    mockInsets = { ...mockInsets, left: 12, right: 84 };
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    act(() => { jest.advanceTimersByTime(Motion.duration.slow * 2); });
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    expect(props.onClosed).toHaveBeenCalledTimes(1);
    expect(flattenStyle(view.getByTestId('thread-message-actions-message').props.style).opacity).toBe(0);
    expect(props.onCopy).toHaveBeenCalledTimes(1);
  });

  it('rejects late old-width content measurements and keeps wrapped action targets at least 44 points', () => {
    const props = createProps({ onBranch: jest.fn(), canBranch: () => true, onSchedule: jest.fn() });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    const staleLayout = view.getByTestId('clone-content').parent!.props.onLayout;
    mockFrame = { x: 0, y: 0, width: 250, height: 180 };
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    const pending = flattenStyle(view.getByTestId('thread-message-actions-menu').props.style);
    expect(Number(pending.start) + Number(pending.width)).toBeLessThanOrEqual(250);
    expect(Number(pending.top) + Number(pending.height)).toBeLessThanOrEqual(180 - 34);
    layoutOverlay(view, 90);
    fireEvent(view.getByTestId('thread-message-actions-menu-content'), 'layout', {
      nativeEvent: { layout: { width: 250 - Space.lg * 2 - MENU_CHROME, height: 100 } },
    });
    const before = flattenStyle(view.getByTestId('thread-message-actions-message').props.style);
    act(() => staleLayout({ nativeEvent: { layout: { width: 393, height: 999 } } }));
    expect(flattenStyle(view.getByTestId('thread-message-actions-message').props.style)).toEqual(before);
    expect(Number(flattenStyle(view.getByTestId('thread-message-copy').props.style).width)).toBeGreaterThanOrEqual(44);
    expect(flattenStyle(view.getByTestId('thread-message-actions-menu-content').props.style).flexWrap).toBe('wrap');
    const menu = flattenStyle(view.getByTestId('thread-message-actions-menu').props.style);
    expect(Number(menu.top) + Number(menu.height)).toBeLessThanOrEqual(180 - 34 - Space.sm);
    expect(view.UNSAFE_getAllByType(require('react-native').ScrollView)[1].props.showsVerticalScrollIndicator).toBe(true);
    mockFrame = { x: 0, y: 0, width: 951, height: 669 };
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    const expanded = flattenStyle(view.getByTestId('thread-message-actions-menu').props.style);
    expect(Number(expanded.start) + Number(expanded.width)).toBeLessThanOrEqual(951);
    expect(Number(expanded.top) + Number(expanded.height)).toBeLessThanOrEqual(669 - 34);
  });

  it('fades when the window changes while closing measurement is pending', () => {
    let complete!: (frame: typeof anchor) => void;
    const props = createProps({ selection: createSelection({ remeasure: callback => { complete = callback; } }) });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    fireEvent.press(view.getByTestId('thread-message-actions-scrim'));
    mockFrame = { x: 0, y: 0, width: 951, height: 669 };
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    act(() => complete(anchor));
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    expect(flattenStyle(view.getByTestId('thread-message-actions-message').props.style).opacity).toBe(0);
    expect(props.onClosed).toHaveBeenCalledTimes(1);
  });

  it('does not animate a manually scrolled clone back to its row', () => {
    const props = createProps();
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    fireEvent(view.UNSAFE_getAllByType(require('react-native').ScrollView)[0], 'scroll', { nativeEvent: { contentOffset: { y: 24 } } });
    fireEvent.press(view.getByTestId('thread-message-actions-scrim'));
    view.rerender(<ThreadMessageActionsOverlay {...props} />);
    expect(flattenStyle(view.getByTestId('thread-message-actions-message').props.style).opacity).toBe(0);
  });

  it('retires a pending favorite when a different message replaces the selection', async () => {
    jest.useFakeTimers();
    let fail!: (reason: Error) => void;
    const props = createProps({ onToggleFavorite: () => new Promise((_resolve, reject) => { fail = reject; }) });
    const view = render(<ThreadMessageActionsOverlay {...props} />);
    layoutOverlay(view);
    fireEvent.press(view.getByTestId('thread-message-favorite'));
    const next = { ...props, selection: createSelection({ messageId: 'next' }), message: { ...message, id: 'next' } };
    view.rerender(<ThreadMessageActionsOverlay {...next} />);
    await act(async () => { fail(new Error('late failure')); await Promise.resolve(); });
    act(() => { jest.advanceTimersByTime(Motion.duration.slow * 2); });
    expect(props.onClosed).not.toHaveBeenCalled();
    expect(view.getByText('Favorite')).toBeTruthy();
  });
});
