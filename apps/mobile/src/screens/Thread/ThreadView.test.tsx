// Keep the real confirmation flow; native presentation measurement has its own boundary test.
jest.mock('../../components/ui/PresentationSafeAreaProvider', () => ({
  PresentationSafeAreaProvider: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
// Keep the real attachment components; native file/share behavior has its own focused tests.
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' }, FileMode: { WriteOnly: 1 },
  Directory: jest.fn(), File: jest.fn(),
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn().mockResolvedValue(false), shareAsync: jest.fn() }));
jest.mock('./useChatGeometryQa', () => {
  Object.defineProperty(globalThis, '__DEV__', { configurable: true, writable: true, value: true });
  return jest.requireActual('./useChatGeometryQa');
});
jest.mock('../../components/ui/Sheet', () => ({ Sheet: ({ visible, children, footer, titleContent, ...props }: any) => visible ? React.createElement(require('react-native').View, props, titleContent, children, footer) : null }));
import React from 'react';
import { composerDraftStorage } from '../../services/composer-drafts';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { Keyboard } from 'react-native';
import { CAPABILITY_MATRIX, type Capabilities } from '@clawket/agent-protocol';
import { builtInAccents } from '../../theme/accents';
import { buildTheme } from '../../theme/theme';
import { ControlSize, FontSize, HitSize, Motion, Radius, Space } from '../../theme/tokens';
import { DEFAULT_CHAT_APPEARANCE } from '../../features/chat-appearance/defaults';
import { resolveChatChromeAppearance } from '../../features/chat-appearance/resolver';
import { CHAT_PHOTO_SERVICE, chatWallpaperDriftScrims, chatWallpaperPalettes } from '../../theme/chat-wallpaper';
import type { SharedValue } from 'react-native-reanimated';
import type { ComposerHandle } from '../../components/ui/Composer';
import type { UiMessage } from '../../types/chat';
import { preserveHydratedMessageKeys } from '../../chat/historyMergePolicy';
import { ThreadView, resolveThreadHeaderHeight, type ThreadCopy, type ThreadViewProps } from './ThreadView';
import type { ThreadRunCard } from './model';
import { messageMetaSpacer } from '../../components/chat/MessageMeta';
import { WorkspaceContext } from '../../navigation/workspace-context';

it('keeps the editor, draft and timeline when the available pane changes without sending or navigating', () => {
  const { FlashList } = require('@shopify/flash-list');
  const { Composer } = require('../../components/ui/Composer');
  const { StyleSheet } = require('react-native');
  const props = createProps({ input: '保留中文草稿' });
  const tree = (paneWidth: number | undefined, constrainContent = false) => <WorkspaceContext.Provider value={{ paneWidth, constrainContent }}><ThreadView {...props} /></WorkspaceContext.Provider>;
  const view = render(tree(894, true));
  const input = view.getByTestId('thread-screen-composer-input');
  const list = view.UNSAFE_getByType(FlashList);
  const composer = () => view.UNSAFE_getByType(Composer);
  expect(StyleSheet.flatten(composer().props.style).width).toBe(760 - Space.lg * 2);
  view.rerender(tree(656, true));
  expect(StyleSheet.flatten(composer().props.style).width).toBe(656 - Space.lg * 2);
  for (const width of [390, undefined, 894]) {
    view.rerender(tree(width, width === 894));
    expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
    expect(view.UNSAFE_getByType(FlashList)).toBe(list);
    expect(composer().props.value).toBe('保留中文草稿');
    if (width !== 894) {
      expect(StyleSheet.flatten(composer().props.style)).toMatchObject({ marginHorizontal: Space.md });
      expect(StyleSheet.flatten(composer().props.style).width).toBeUndefined();
      expect(StyleSheet.flatten(composer().props.style).alignSelf).toBeUndefined();
    }
  }
  expect(props.onSend).not.toHaveBeenCalled();
  expect(props.onBack).not.toHaveBeenCalled();
  expect(props.onChangeInput).not.toHaveBeenCalled();
});

it.each(['ios', 'android'])('uses the stable platform keyboard padding container with its safe-area offset on %s', (platform) => {
  const { Platform } = require('react-native');
  const previous = Platform.OS;
  Platform.OS = platform;
  try {
    const view = render(<ThreadView {...createProps({ bottomInset: 24 })} />);
    const avoidingType = platform === 'ios' ? require('react-native').KeyboardAvoidingView
      : require('../../components/chat/AndroidChatKeyboardAvoider').AndroidChatKeyboardAvoider;
    const avoiding = view.UNSAFE_getByType(avoidingType);
    expect(avoiding.props.behavior).toBe('padding');
    expect(avoiding.props.keyboardVerticalOffset).toBe(Space.md - Math.max(24, Space.lg));
  } finally {
    Platform.OS = previous;
  }
});

it.each(['ios', 'android'])('keeps the same avoider, editor and timeline across send and keyboard-related React commits on %s', (platform) => {
  const { Platform } = require('react-native');
  const KeyboardAvoidingView = platform === 'ios' ? require('react-native').KeyboardAvoidingView
    : require('../../components/chat/AndroidChatKeyboardAvoider').AndroidChatKeyboardAvoider;
  const { FlashList } = require('@shopify/flash-list');
  const previous = Platform.OS;
  Platform.OS = platform;
  try {
    const props = createProps({ bottomInset: 24 });
    const view = render(<ThreadView {...props} />);
    const avoider = view.UNSAFE_getByType(KeyboardAvoidingView);
    const input = view.getByTestId('thread-screen-composer-input');
    const list = view.UNSAFE_getByType(FlashList);
    fireEvent.press(view.getByTestId('thread-screen-composer-primary'));
    expect(props.onSend).toHaveBeenCalledTimes(1);
    // Native keyboard geometry is device-tested; this guards React reconciliation
    // when a send clears the draft and the keyboard/safe area changes concurrently.
    view.rerender(<ThreadView {...props} input="" isRunning bottomInset={0} />);
    expect(view.UNSAFE_getByType(KeyboardAvoidingView)).toBe(avoider);
    expect(avoider.props.behavior).toBe('padding');
    expect(avoider.props.enabled).not.toBe(false);
    expect(avoider.props.keyboardVerticalOffset).toBe(Space.md - Space.lg);
    expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
    expect(view.UNSAFE_getByType(FlashList)).toBe(list);
    view.rerender(<ThreadView {...props} input="Next draft" isRunning={false} />);
    expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
    expect(view.UNSAFE_getByType(require('../../components/ui/Composer').Composer).props.value).toBe('Next draft');
    fireEvent.changeText(input, 'Edited draft');
    expect(props.onChangeInput).toHaveBeenLastCalledWith('Edited draft');
    expect(view.UNSAFE_getByType(FlashList)).toBe(list);
    expect(avoider.props.keyboardVerticalOffset).toBe(Space.md - Math.max(24, Space.lg));
    expect(props.onSend).toHaveBeenCalledTimes(1);
    view.unmount();
  } finally { Platform.OS = previous; }
});

it('reserves the user clock with nonbreaking whitespace, never another visible time', () => {
  for (const hasStatus of [false, true]) {
    const spacer = messageMetaSpacer('22:51', hasStatus);
    expect(spacer).not.toMatch(/[0-9:]/);
    expect(spacer.slice(1).split('\u2060')).toEqual([
      '\u2007', '\u2007', '\u2007', '\u2008', '\u2007', '\u2007',
      ...(hasStatus ? ['\u2007', '\u2007', '\u2007'] : []),
    ]);
  }
});

let mockAccent: 'mono' | 'iceBlue' = 'iceBlue';
let mockScheme: 'light' | 'dark' = 'light';
let mockReducedMotion = false;
let mockPacedText: string | undefined;
let mockRenderMessageClone = false;
let mockNativeMarkdownDeferred = false;
const mockNativeMarkdownJobs: Array<() => void> = [];
let mockRecycledTimelineMessageId: string | null = null;
let mockHistoryWindowTracker: any = null;
let mockHistoryWindowRows: number[] = [];
const mockScrollToEnd = jest.fn();
const mockScrollToIndex = jest.fn();
/** Geometry the FlashList mock reports from its imperative handle. */
const mockListLayout = { content: 0, viewport: 0 };
let mockHistoryGeometry: { first: number; offset: number; header: number; positions: number[] } | null = null;
const mockScrollToOffset = jest.fn(({ offset }: { offset: number }) => {
  if (mockHistoryGeometry) mockHistoryGeometry.offset = offset;
});
const originalRaf = global.requestAnimationFrame;
const originalCancelRaf = global.cancelAnimationFrame;
beforeAll(() => {
  global.requestAnimationFrame = (callback) => setTimeout(() => callback(0), 16) as unknown as number;
  global.cancelAnimationFrame = (id) => clearTimeout(id);
});
afterAll(() => {
  global.requestAnimationFrame = originalRaf;
  global.cancelAnimationFrame = originalCancelRaf;
});

jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  const host = (name: string) => ReactRuntime.forwardRef(
    ({ children, style, ...props }: Record<string, unknown>, ref: unknown) => ReactRuntime.createElement(
      name,
      {
        ...props,
        ref,
        style: typeof style === 'function' ? style({ pressed: false }) : style,
      },
      children,
    ),
  );
  return {
    ...require('../../../__mocks__/native-animated'),
    DynamicColorIOS: (variants: unknown) => ({ dynamic: variants }),
    AppState: { currentState: 'active', addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
    Keyboard: { dismiss: jest.fn() },
    AccessibilityInfo: { announceForAccessibility: jest.fn() },
    I18nManager: { isRTL: false },
    KeyboardAvoidingView: host('NativeKeyboardAvoidingView'),
    PanResponder: { create: (config: Record<string, unknown>) => ({ panHandlers: { __config: config } }) },
    BackHandler: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
    useWindowDimensions: () => ({ width: 393, height: 852, scale: 3, fontScale: 1 }),
    Linking: {
      openURL: jest.fn(),
    },
    Platform: {
      OS: 'ios',
      select: (values: Record<string, unknown>) => values.ios ?? values.default,
    },
    Image: host('Image'),
    Modal: ({ visible, children, ...props }: any) => visible
      ? ReactRuntime.createElement('Modal', props, children) : null,
    ActivityIndicator: host('ActivityIndicator'),
    RefreshControl: host('RefreshControl'),
    Pressable: host('Pressable'),
    StyleSheet: {
      absoluteFill: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
      },
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) => flattenStyle(style),
      hairlineWidth: 1,
    },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    ScrollView: host('ScrollView'),
  };
});

// Tokens the copy under test fills in; others stay visible as keys.
const mockInterpolatedTokens = new Set(['count', 'percent', 'name', 'detail', 'first', 'second', 'minutes', 'seconds', 'hours', 'text', 'summary']);
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => key === 'Yesterday' ? require(`../../i18n/locales/${options?.lng === 'zh-Hans' ? 'zh-Hans' : String(options?.lng || 'en').split('-')[0]}/common.json`).Yesterday : key.replace(/\{\{(\w+)\}\}/g, (match, token: string) => (mockInterpolatedTokens.has(token) ? String(options?.[token] ?? '') : match)) }),
}));

jest.mock('react-native-enriched-markdown', () => {
  const ReactRuntime = require('react');
  const { Text } = require('react-native');
  return {
    EnrichedMarkdownText: ({ markdown, ...props }: { markdown: string }) => {
      // Android's native view retains its painted text while its executor
      // parses new props. Detaching a view prevents that work painting again.
      const [painted, setPainted] = ReactRuntime.useState(mockNativeMarkdownDeferred ? '' : markdown);
      ReactRuntime.useLayoutEffect(() => {
        if (!mockNativeMarkdownDeferred) return;
        let attached = true;
        mockNativeMarkdownJobs.push(() => { if (attached) setPainted(markdown); });
        return () => { attached = false; };
      }, [markdown]);
      return ReactRuntime.createElement(Text, { ...props, markdown }, mockNativeMarkdownDeferred ? painted : markdown);
    },
  };
});

// The UI-thread follow is unit-tested beside its hook; here it records what the timeline asks of it.
const mockUiFollow = { bind: jest.fn(() => true), glide: jest.fn(), snap: jest.fn(), stop: jest.fn() };
const mockQaGeometry = { enable: jest.fn(), sample: jest.fn((receive: (value: unknown) => void) => receive({})), bindingRevision: () => 0 };
let mockUiFollowCallbacks: { onSettled: (generation: number) => void; onUnavailable: () => void } | null = null;
jest.mock('./useUiThreadFollow', () => ({
  useUiThreadFollow: (callbacks: NonNullable<typeof mockUiFollowCallbacks>) => {
    mockUiFollowCallbacks = callbacks;
    return { ...mockUiFollow, qaGeometry: mockQaGeometry };
  },
}));

// The word pacer is unit-tested in src/chat; here the stream renders as it arrives.
jest.mock('../../chat/useSmoothedStreamText', () => ({
  useSmoothedStreamText: (text: string) => mockPacedText ?? text,
}));

jest.mock('../../components/chat/AndroidChatKeyboardAvoider', () => {
  const ReactRuntime = require('react');
  return { AndroidChatKeyboardAvoider: ReactRuntime.forwardRef(({ children, ...props }: any, ref: any) =>
    ReactRuntime.createElement(require('react-native').View, { ...props, ref }, children)) };
});

jest.mock('react-native-keyboard-controller', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    KeyboardAvoidingView: ReactRuntime.forwardRef(
      ({ children, ...props }: Record<string, unknown>, ref: unknown) => ReactRuntime.createElement(
        View,
        { ...props, ref },
        children,
      ),
    ),
  };
});

jest.mock('@shopify/flash-list', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    FlashList: ReactRuntime.forwardRef(({
      data = [],
      renderItem,
      ListHeaderComponent,
      ListFooterComponent,
      ...props
    }: {
      data?: unknown[];
      renderItem: (info: { item: unknown; index: number; target: string }) => React.ReactNode;
      ListHeaderComponent?: React.ReactNode;
      ListFooterComponent?: React.ReactNode;
      drawDistance?: number;
    }, ref: unknown) => {
      // Like FlashList, one stable handle per list instance; follow corrections
      // reach the same scroll spy through the native scroll view.
      ReactRuntime.useImperativeHandle(ref, () => ({
        scrollToEnd: mockScrollToEnd,
        scrollToIndex: mockScrollToIndex,
        getNativeScrollRef: () => ({ scrollToEnd: mockScrollToEnd }),
        getChildContainerDimensions: () => ({ width: 393, height: mockListLayout.content }),
        getWindowSize: () => ({ width: 393, height: mockListLayout.viewport }),
        getFirstVisibleIndex: () => mockHistoryGeometry?.first ?? 0,
        getLayout: (index: number) => mockHistoryGeometry?.positions[index] === undefined
          ? undefined : { y: mockHistoryGeometry.positions[index], height: Math.max(1,
            (mockHistoryGeometry.positions[index + 1] ?? mockListLayout.content) - mockHistoryGeometry.positions[index]!) },
        getFirstItemOffset: () => mockHistoryGeometry?.header ?? 0,
        getAbsoluteLastScrollOffset: () => mockHistoryGeometry?.offset ?? 0,
        computeVisibleIndices: () => ({ startIndex: mockHistoryGeometry?.first ?? 0, endIndex: mockHistoryGeometry?.first ?? 0 }),
        scrollToOffset: mockScrollToOffset,
      }), []);
      if (mockHistoryWindowTracker && mockHistoryGeometry) {
        // FlashList processes new layouts/drawDistance at its old manager offset.
        // Its public scrollToOffset only moves native; it does not prepare rows.
        mockHistoryWindowTracker.drawDistance = props.drawDistance ?? mockHistoryWindowTracker.drawDistance;
        const positions = mockHistoryGeometry.positions;
        mockHistoryWindowTracker.updateScrollOffset(mockHistoryGeometry.offset, null, {
          getWindowsSize: () => ({ width: 393, height: mockListLayout.viewport }),
          isHorizontal: () => false,
          getLayoutSize: () => ({ width: 393, height: mockListLayout.content }),
          getVisibleLayouts: (start: number, end: number) => {
            const { ConsecutiveNumbers } = require('@shopify/flash-list/dist/recyclerview/helpers/ConsecutiveNumbers');
            const visible = positions.map((y, index) => ({ y, index })).filter(({ y, index }) =>
              y < end && (positions[index + 1] ?? mockListLayout.content) > start);
            return visible.length ? new ConsecutiveNumbers(visible[0]!.index, visible.at(-1)!.index) : ConsecutiveNumbers.EMPTY;
          },
        });
        mockHistoryWindowRows = mockHistoryWindowTracker.getEngagedIndices().toArray();
      }
      return ReactRuntime.createElement(
      View,
      { ...props, data },
      // FlashList mounts the header before its cells. Rows added to the end
      // must not give the header a new child index and remount its date.
      ListHeaderComponent,
      ...data.map((item, index) => ({ item, index })).filter(({ index }) => !mockHistoryWindowTracker || mockHistoryWindowRows.includes(index))
        .filter(({ item }) => !mockRecycledTimelineMessageId
        || (item as { message?: UiMessage }).message?.id === mockRecycledTimelineMessageId)
        .map(({ item, index }, holder) => ReactRuntime.createElement(
        ReactRuntime.Fragment,
        { key: mockRecycledTimelineMessageId ? `recycled:${holder}` : (item as { key?: string }).key ?? index },
        renderItem({ item, index, target: 'Cell' }),
      )),
      ListFooterComponent,
    ); }),
  };
});

jest.mock('react-native-reanimated', () => {
  const { Text, View } = require('react-native');
  // Like Reanimated's builders, each modifier returns its own copy, so one
  // component's duration never leaks into another's.
  type LayoutAnimationMock = {
    name: string;
    durationMs?: number;
    easingValue?: unknown;
    reduceMotionMode?: string;
    duration(durationMs: number): LayoutAnimationMock;
    easing(easingValue: unknown): LayoutAnimationMock;
    reduceMotion(reduceMotionMode: string): LayoutAnimationMock;
    delay(): LayoutAnimationMock;
    withInitialValues(): LayoutAnimationMock;
  };
  const createLayoutAnimation = (name: string, fields: Partial<LayoutAnimationMock> = {}): LayoutAnimationMock => ({
    name,
    durationMs: undefined,
    easingValue: undefined,
    reduceMotionMode: undefined,
    ...fields,
    duration(durationMs: number) { return createLayoutAnimation(name, { ...this, durationMs }); },
    easing(easingValue: unknown) { return createLayoutAnimation(name, { ...this, easingValue }); },
    delay() { return this; },
    withInitialValues() { return this; },
    reduceMotion(reduceMotionMode: string) { return createLayoutAnimation(name, { ...this, reduceMotionMode }); },
  });
  return {
    __esModule: true,
    default: {
      Text,
      View,
      createAnimatedComponent: (Component: React.ComponentType<unknown>) => Component,
    },
    cancelAnimation: jest.fn(),
    Easing: {
      cubic: 'cubic',
      ease: 'ease',
      linear: 'linear',
      quad: 'quad',
      inOut: (value: unknown) => value,
      out: (value: unknown) => ({ kind: 'out', value }),
      bezier: (...points: number[]) => ({ kind: 'bezier', points }),
    },
    FadeIn: createLayoutAnimation('FadeIn'),
    FadeInDown: createLayoutAnimation('FadeInDown'),
    FadeOut: createLayoutAnimation('FadeOut'),
    LinearTransition: createLayoutAnimation('LinearTransition'),
    ReduceMotion: {
      Always: 'always',
      Never: 'never',
      System: 'system',
    },
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useAnimatedProps: (factory: () => unknown) => factory(),
    useFrameCallback: () => ({ setActive: jest.fn(), isActive: false, callbackId: -1 }),
    useReducedMotion: () => mockReducedMotion,
    useSharedValue: (value: unknown) => ({ value }),
    withDelay: jest.fn((_delay: number, value: unknown) => value),
    withRepeat: jest.fn((value: unknown) => value),
    withSequence: jest.fn((...values: unknown[]) => values.at(-1)),
    withSpring: jest.fn((value: unknown) => value),
    withTiming: jest.fn((value: unknown) => value),
  };
});

jest.mock('lucide-react-native', () => {
  const ReactRuntime = require('react');
  const icon = (name: string) => (props: Record<string, unknown>) => ReactRuntime.createElement(name, props);
  return new Proxy({}, {
    get: (_target, property) => icon(String(property)),
  });
});

jest.mock('../../theme', () => ({
  useAppTheme: () => ({
    theme: buildTheme(mockScheme, mockScheme, builtInAccents[mockAccent]),
    accentId: mockAccent,
  }),
}));

jest.mock('../../components/chat/PendingImageBar', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    PendingImageBar: (props: Record<string, unknown>) => ReactRuntime.createElement(
      View,
      { ...props, testID: 'thread-pending-attachments' },
    ),
  };
});

jest.mock('../../components/chat/SlashSuggestions', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    SlashSuggestions: (props: Record<string, unknown>) => ReactRuntime.createElement(
      View,
      { ...props, testID: 'thread-slash-suggestions' },
    ),
  };
});

jest.mock('../../components/chat/ToolDetailModal', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    ToolDetailModal: (props: Record<string, unknown>) => props.visible
      ? ReactRuntime.createElement(View, { ...props, testID: 'thread-tool-detail' })
      : null,
  };
});

jest.mock('./components/SwipeReply', () => ({
  SwipeReply: ({ children, message, onReply }: any) => require('react').createElement('View', {
    testID: 'swipe-reply-' + message.id, onSwipe: onReply && (() => onReply(message)),
  }, children),
}));
jest.mock('./components/ThreadMessageActionsOverlay', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    ThreadMessageActionsOverlay: (props: Record<string, unknown>) => props.selection
      ? ReactRuntime.createElement(View, { ...props, testID: 'thread-message-actions' },
        mockRenderMessageClone ? (props.renderMessage as Function)(props.message, 393,
          props.onQuote ? (text: string) => (props.onQuote as Function)(props.message, text) : undefined) : null)
      : null,
  };
});

jest.mock('../../services/haptics', () => ({
  triggerLightImpact: jest.fn(),
  triggerMediumImpact: jest.fn(),
  triggerSelectionHaptic: jest.fn(),
}));

function flattenStyle(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (!Array.isArray(value)) return value as Record<string, unknown>;
  return Object.assign({}, ...value.map(flattenStyle));
}

const copy: ThreadCopy = {
  back: 'Back',
  settings: 'Agent settings',
  openSessions: 'Open sessions',
  add: 'Add',
  voice: 'Voice input',
  stopVoice: 'Stop voice input',
  listening: 'Listening…',
  send: 'Send',
  stop: 'Stop',
  queueSend: 'Send after this reply',
  queued: 'Queued',
  sending: 'Sending…',
  notSent: 'Not sent',
  heldHint: 'Not sent · tap to review',
  sent: 'Sent',
  delivered: 'Delivered',
  reconnect: 'Reconnect',
  offline: 'Offline · reconnecting',
  thinking: 'Thinking…',
  loadingHistory: 'Loading history',
  locked: 'Multiple agents require Pro',
  viewPro: 'View Pro',
  retry: 'Retry',
  file: 'File',
  tool: 'Tool',
  toolRunning: 'Running',
  toolCompleted: 'Completed',
  toolFailed: 'Failed',
  approvalTitle: 'Allow exec?',
  approvalError: 'Could not update this request. Try again.',
  pairApprovalDetail: 'Allow this device to connect to OpenClaw?',
  device: 'Device',
  node: 'Node',
  allow: 'Allow',
  reject: 'Reject',
  allowed: 'Allowed',
  denied: 'Denied',
  expired: 'Expired',
  logs: 'Logs',
  placeholder: 'Message',
  formatEmpty: (name) => `Start a conversation with ${name}`,
  formatAttachments: (count) => `${count} attachments`,
  formatPhotoPosition: (index, count) => `Photo ${index} of ${count}`,
  formatRunDetail: (status, time) => time ? `${status} · ${time}` : status,
};

function createProps(overrides: Partial<ThreadViewProps> = {}): ThreadViewProps {
  return {
    agentId: 'atlas',
    agentName: 'Atlas',
    sessionKey: 'agent:atlas:main',
    model: 'Sonnet',
    capabilities: { ...CAPABILITY_MATRIX.openclaw },
    state: { kind: 'ready' },
    messages: [{ id: 'message-1', role: 'assistant', text: 'Ready to help.' }],
    input: 'Ship it',
    isRunning: false,
    canSend: true,
    copy,
    onBack: jest.fn(),
    onOpenSessionPanel: jest.fn(),
    onOpenSettings: jest.fn(),
    onChangeInput: jest.fn(),
    onSend: jest.fn((beforeAccept: () => void) => beforeAccept()),
    onCancel: jest.fn(),
    onOpenAddMenu: jest.fn(),
    onVoice: jest.fn(),
    onRetry: jest.fn(),
    onOpenPaywall: jest.fn(),
    onErrorAction: jest.fn(),
    onLoadMoreHistory: jest.fn(),
    onOpenAttachments: jest.fn(),
    onResolveApproval: jest.fn(),
    ...overrides,
  };
}

it('records real Thread layout/size/scroll and recycled React cells only after explicit QA Start', () => {
  const { AppState, Platform } = require('react-native');
  const application = require('expo-application');
  const previousId = application.applicationId, previousState = AppState.currentState;
  const platform = Platform.OS, optIn = process.env.EXPO_PUBLIC_CHAT_GEOMETRY_QA_CACHE;
  const api = (globalThis as any).__CLAWKET_CHAT_GEOMETRY_QA__;
  Platform.OS = 'android'; process.env.EXPO_PUBLIC_CHAT_GEOMETRY_QA_CACHE = '1';
  Object.defineProperty(application, 'applicationId', { configurable: true, value: 'com.p697.clawket.qa' });
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  try {
    const props = createProps({ qaGeometryActive: true });
    const view = render(<ThreadView {...props} />);
    const list = view.getByTestId('thread-screen-timeline');
    expect(api.read().viewport.events).toEqual([]);
    act(() => { expect(api.start()).toBe('started'); });
    fireEvent(list, 'layout', { nativeEvent: { layout: { width: 393, height: 400 } } });
    fireEvent(list, 'contentSizeChange', 393, 800);
    fireEvent(list, 'commitLayoutEffect');
    fireEvent(list, 'scrollBeginDrag', { nativeEvent: { contentOffset: { y: 40 }, contentSize: { height: 800 }, layoutMeasurement: { height: 400 } } });
    fireEvent.scroll(list, { nativeEvent: { contentOffset: { y: 41 }, contentSize: { height: 800 }, layoutMeasurement: { height: 400 } } });
    const before = api.read().viewport.sequence;
    view.rerender(<ThreadView {...props} messages={[{ id: 'new-private-reply', role: 'assistant', text: 'new-private-text' }, ...props.messages]} />);
    const snapshot = api.read();
    expect(snapshot.viewport.events.map((event: any) => event.kind)).toEqual(expect.arrayContaining([
      'viewport_layout', 'content_size', 'layout_begin', 'layout_commit', 'drag_begin', 'reader_scroll', 'cell_mount',
    ]));
    expect(snapshot.viewport.sequence).toBeGreaterThan(before);
    expect(snapshot.viewport.initialIncomplete).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain('new-private');
    view.unmount();
    expect(api.read().status).toBe('stopped');
  } finally {
    api.stop(); Platform.OS = platform;
    Object.defineProperty(application, 'applicationId', { configurable: true, value: previousId });
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: previousState });
    if (optIn === undefined) delete process.env.EXPO_PUBLIC_CHAT_GEOMETRY_QA_CACHE;
    else process.env.EXPO_PUBLIC_CHAT_GEOMETRY_QA_CACHE = optIn;
  }
});

/**
 * One withTiming call per row entrance: a reply rises over `duration.normal`
 * (eased out cubically); a sent row's flight counts once, by its Y curve.
 */
function isEntranceTiming([target, options]: unknown[]): boolean {
  const config = options as { duration?: number; easing?: { kind?: string; value?: unknown; points?: number[] } } | undefined;
  if (target !== 1 || !config) return false;
  if (config.duration === Motion.duration.normal) return config.easing?.kind === 'out' && config.easing.value === 'cubic';
  return config.duration === Motion.send.duration && config.easing?.kind === 'bezier'
    && config.easing.points?.[1] === Motion.send.curveY[1];
}

describe('ThreadView', () => {

  it.each(['codex', 'openclaw', 'hermes'] as const)('keeps %s permissions in the model sheet without a header warning', (backend) => {
    const callbacks = createProps({ capabilities: { ...CAPABILITY_MATRIX[backend] }, onOpenModelPicker: jest.fn() });
    const view = render(<ThreadView {...callbacks} />);
    expect(view.queryByTestId('thread-permissions')).toBeNull();
    expect(view.getByTestId('thread-model-picker')).toBeTruthy();
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(false);
    expect(view.queryByTestId('thread-screen-header-pill-warning')).toBeNull();
    expect(view.getByTestId('thread-screen-header-pill').props.accessibilityLabel).toBe('Agent settings');
  });

  it('shows one actionable settings notice only while settings are unconfirmed and preserves the draft', () => {
    const onReviewRuntimeSettings = jest.fn();
    const props = createProps({ canSend: false, onReviewRuntimeSettings });
    const view = render(<ThreadView {...props} />);
    expect(view.getByText('Confirm settings before sending.')).toBeTruthy();
    fireEvent.press(view.getByTestId('thread-settings-unconfirmed-action'));
    expect(onReviewRuntimeSettings).toHaveBeenCalledTimes(1);
    expect(props.onSend).not.toHaveBeenCalled();
    expect(props.onChangeInput).not.toHaveBeenCalled();
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(true);
    view.rerender(<ThreadView {...props} permissionsNeedConfirmation />);
    expect(view.getByText('Choose permissions again before sending.')).toBeTruthy();
    expect(view.queryByText('Confirm settings before sending.')).toBeNull();
    fireEvent.press(view.getByTestId('thread-settings-unconfirmed-action'));
    expect(onReviewRuntimeSettings).toHaveBeenCalledTimes(2);
    expect(props.onSend).not.toHaveBeenCalled();
    view.rerender(<ThreadView {...props} canSend onReviewRuntimeSettings={undefined} />);
    expect(view.queryByTestId('thread-settings-unconfirmed')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(false);
  });

  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockHistoryGeometry = null;
    mockScrollToOffset.mockClear();
    mockScrollToIndex.mockClear();
    mockAccent = 'iceBlue';
    mockScheme = 'light';
    mockPacedText = undefined;
    mockReducedMotion = false;
    mockRenderMessageClone = false;
    mockNativeMarkdownDeferred = false;
    mockNativeMarkdownJobs.length = 0;
    mockRecycledTimelineMessageId = null;
    mockHistoryWindowTracker = null;
    mockHistoryWindowRows = [];
    require('react-native').Linking.openURL.mockClear();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
    });
  });

  afterEach(() => {
    mockAccent = 'iceBlue';
    jest.useRealTimers();
    consoleErrorSpy.mockRestore();
  });

  it.each(['light', 'dark'] as const)('keeps the %s plain chat, provenance and input together', (scheme) => {
    mockScheme = scheme;
    mockAccent = 'mono';
    const theme = buildTheme(scheme, scheme, builtInAccents.mono);
    const props = createProps({
      agentPlatform: 'codex', agentName: 'Codex', sessionTitle: 'Train', isMainSession: false,
      projectName: 'Illustration', connectionLabel: 'Codex · Studio', input: 'Draft',
      messages: [
        { id: 'question', role: 'user', text: 'Question' },
        { id: 'short', role: 'assistant', text: 'Short answer.' },
        { id: 'long', role: 'assistant', text: 'Long text. '.repeat(40) },
      ],
    });
    const view = render(<ThreadView {...props} />);
    const style = (id: string) => flattenStyle(view.getByTestId(id).props.style);
    expect(view.getByText('Train')).toBeTruthy();
    expect(view.getByTestId('thread-screen-header-pill-subtitle').props.children).toBe('Codex · Illustration · Studio');
    view.rerender(<ThreadView {...props} agentNumber={2} />);
    expect(view.getByTestId('thread-screen-header-pill-subtitle').props.children).toBe('Codex #2 · Illustration · Studio');
    view.rerender(<ThreadView {...props} agentNumber={2} sessionNumber={3} />);
    expect(view.getByTestId('thread-screen-header-pill').props.accessibilityLabel).toContain('Train #3, Codex #2');
    expect(flattenStyle(view.getByTestId('thread-screen-header-pill-number').props.style).flexShrink).toBe(0);
    view.rerender(<ThreadView {...props} agentNumber={2} />);
    expect(view.queryByTestId('thread-screen-header-pill-number')).toBeNull();
    view.rerender(<ThreadView {...props} isMainSession agentNumber={2} />);
    expect(view.getByText('Codex #2')).toBeTruthy();
    view.rerender(<ThreadView {...props} />);
    expect(style('thread-bubble-short')).toMatchObject({ backgroundColor: theme.colors.surface, borderBottomLeftRadius: Radius.bubbleJoined });
    expect(style('thread-bubble-long')).toMatchObject({ backgroundColor: theme.colors.canvas, maxWidth: '100%' });
    expect(style('thread-bubble-question').backgroundColor).toBe(chatWallpaperPalettes.mono[scheme].outgoing);
    expect(view.queryByTestId('thread-bubble-question-tail')).toBeNull();
    expect(style('thread-screen-composer-body').backgroundColor).toBe(theme.colors.surface);
    const input = view.getByTestId('thread-screen-composer-input');
    view.rerender(<ThreadView {...props} interactionAttention="input" pendingAttachments={[
      { uri: 'file:///one.jpg', base64: 'YQ==', mimeType: 'image/jpeg', fileName: 'one.jpg' },
    ]} />);
    expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
    expect(input.props.defaultValue).toBe('Draft');
    expect(view.getByTestId('thread-screen-header-pill-subtitle').props.children).toBe('Agent needs your input');
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('searches the visible outline, reads a section and finds the original row even after prepending history', () => {
    mockAccent = 'mono';
    const text = 'Introduction\n# One\n' + 'A'.repeat(100) + '\n## Second\nSpecific text.';
    // The controller supplies newest first. FlashList renders in reading order.
    const props = createProps({ topInset: Space.xl, messages: [
      { id: 'reply', role: 'assistant', text }, { id: 'ask', role: 'user', text: 'Question' },
    ] });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-screen-outline'));
    const sheet = () => view.getByTestId('thread-outline-sheet');
    const search = () => view.getByTestId('thread-outline-search-input');
    fireEvent.changeText(search(), 'specific');
    expect(sheet().props.title).toBe('Search results');
    expect(view.getByLabelText('Search results 1').props.accessibilityRole).toBe('header');
    expect(view.queryByText('One')).toBeNull();
    expect(within(view.getByTestId('thread-outline-list')).getByText('Specific text.')).toBeTruthy();
    expect(view.getByText('Specific').props.style).toBeTruthy();
    fireEvent.changeText(search(), '');
    expect(sheet().props.title).toBe('Chat outline');
    expect(view.queryByLabelText('Search results 1')).toBeNull();
    fireEvent.press(view.getByText('Second'));
    expect(view.getByTestId('thread-outline-section').props.markdown).toBe('## Second\nSpecific text.');
    act(() => sheet().props.headerLeading.props.onPress());
    expect(search().props.defaultValue).toBe('');
    fireEvent.press(view.getByText('Second'));
    view.rerender(<ThreadView {...props} messages={[...props.messages, { id: 'older', role: 'user', text: 'Prepend' }]} />);
    const finish = sheet().props.onAfterClose;
    const rows = view.getByTestId('thread-screen-timeline').props.data;
    const keys = rows.map((row: { key: string }) => row.key);
    expect(keys).toEqual(['message:older', 'message:ask', 'message:reply']);
    const index = keys.indexOf('message:reply');
    fireEvent.press(view.getByTestId('thread-outline-locate'));
    act(() => finish());
    expect(mockScrollToIndex).toHaveBeenCalledWith({
      index, animated: false, viewPosition: 0, viewOffset: -resolveThreadHeaderHeight(Space.xl) - Space.lg,
    });
    expect(view.queryByTestId('thread-outline-sheet')).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('follows the measured line of a late match without changing Markdown, drafts, motion or history access', async () => {
    mockReducedMotion = true;
    const text = '## First\n' + 'first '.repeat(130) + '\n## Second\nMaps for Picnic.\n## Last\nReturn.';
    const props = createProps({ input: 'Tea', messages: [{ id: 'answer', role: 'assistant', text }] });
    const view = render(<ThreadView {...props} />);
    expect(view.getByTestId('thread-screen-outline').props.accessibilityLabel).toBe('Search messages or sections');
    fireEvent.press(view.getByTestId('thread-screen-outline'));
    expect(view.getByTestId('thread-outline-search-input').props.maxLength).toBe(256);
    fireEvent.changeText(view.getByTestId('thread-outline-search-input'), 'picnic');
    expect(view.getByLabelText('Search results 1')).toBeTruthy();
    const finish = view.getByTestId('thread-outline-sheet').props.onAfterClose;
    fireEvent.press(view.getByText('Second'));
    expect(view.queryByTestId('thread-outline-section')).toBeNull();
    act(() => finish());
    const first = mockScrollToIndex.mock.calls[0][0];
    expect(first).toMatchObject({ animated: false, index: 0 });
    const probe = view.getByTestId('thread-find-measure', { includeHiddenElements: true });
    expect(probe.props.children.props.markdown).toBe(text.slice(0, text.indexOf('Picnic') + 6));
    await act(async () => probe.props.onLayout({ nativeEvent: { layout: { height: 1024 } } }));
    expect(mockScrollToIndex).toHaveBeenCalledTimes(2);
    expect(mockScrollToIndex.mock.calls[1][0].viewOffset).toBeGreaterThan(700);
    expect(mockScrollToIndex.mock.calls[1][0]).toMatchObject({ animated: false, index: 0 });
    expect(view.getByTestId('thread-find-line', { includeHiddenElements: true })).toBeTruthy();
    expect(view.getByTestId('thread-markdown-answer').props.markdown).toBe(text);
    expect(require('react-native').AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith('Maps for Picnic.');
    expect(view.getByTestId('thread-screen-composer-input').props.defaultValue).toBe('Tea');
    expect(props.onLoadMoreHistory).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
    expect(props.onChangeInput).not.toHaveBeenCalled();
    fireEvent(view.getByTestId('thread-screen-timeline'), 'scrollBeginDrag');
    expect(view.queryByTestId('thread-find-line', { includeHiddenElements: true })).toBeNull();
  });

  it('returns to a sent quote after manual reading even in a short chat with a draft', () => {
    // ThreadView receives the controller's newest-first messages, then
    // renders them in reading order. The later reply must never be a hit.
    const props = createProps({ historyScope: 'market', input: 'Tea', messages: [
      { id: 'second', role: 'assistant', text: 'North gate again.' },
      { id: 'ask', role: 'user', renderKey: 'local', text: '> North gate\n\nBefore noon?' },
      { id: 'first', role: 'assistant', text: 'North gate. North gate.' },
    ] });
    const view = render(<ThreadView {...props} />);
    expect(view.queryByTestId('thread-screen-outline')).toBeNull();
    fireEvent.press(view.getByTestId('user-message-lookup-local'));
    expect(mockScrollToIndex.mock.calls[0][0]).toMatchObject({ index: 0 });
    expect(view.getByText('1 / 2')).toBeTruthy();
    fireEvent(view.getByTestId('thread-screen-timeline'), 'scrollBeginDrag');
    fireEvent.press(view.getByTestId('thread-find-earlier'));
    expect(mockScrollToIndex.mock.calls[1][0]).toMatchObject({ index: 0 });
    expect(view.getByText('2 / 2')).toBeTruthy();
    fireEvent(view.getByTestId('thread-screen-timeline'), 'scrollBeginDrag');
    fireEvent.press(view.getByTestId('thread-find-return'));
    expect(mockScrollToIndex.mock.calls[2][0]).toMatchObject({ index: 1 });
    expect(view.queryByTestId('thread-find-bar')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-input').props.defaultValue).toBe('Tea');
    expect(props.onLoadMoreHistory).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
    expect(props.onChangeInput).not.toHaveBeenCalled();
  });

  it('keeps quote lookups in the visible read-only chat and leaves unmatched text in place', () => {
    const props = createProps({ historyScope: 'one',
      capabilities: { ...CAPABILITY_MATRIX.hermes, chat: false }, readOnlyFooter: <></>, messages: [
        { id: 'later', role: 'assistant', text: 'North gate' },
        { id: 'from', role: 'user', text: 'From Kite\n> sunset\n\nAgreed?' },
        { id: 'lost', role: 'user', text: '> North gate\n\nWhere?' },
        { id: 'ask', role: 'user', text: '> sunset\n\nAt the lake?' },
        { id: 'answer', role: 'assistant', text: 'Meet before sunset.' },
      ] });
    const view = render(<ThreadView {...props} />);
    expect(view.queryByTestId('user-message-lookup-from')).toBeNull();
    expect(view.queryByTestId('thread-screen-composer')).toBeNull();
    fireEvent.press(view.getByTestId('user-message-lookup-lost'));
    expect(view.getByText('No earlier match')).toBeTruthy();
    expect(view.queryByTestId('thread-find-return')).toBeNull();
    expect(mockScrollToIndex).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('thread-find-close'));
    fireEvent.press(view.getByTestId('user-message-lookup-ask'));
    expect(view.getByTestId('thread-find-return')).toBeTruthy();
    expect(view.queryByTestId('thread-find-earlier')).toBeNull();
    view.rerender(<ThreadView {...props} messages={props.messages.filter(row => row.id !== 'ask')} />);
    expect(view.queryByTestId('thread-find-bar')).toBeNull();
    view.rerender(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('user-message-lookup-ask'));
    view.rerender(<ThreadView {...props} historyScope="two" />);
    expect(view.queryByTestId('thread-find-bar')).toBeNull();
    expect(props.onLoadMoreHistory).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('keeps search in its chat and steps both ways in the same reply without returning to its opening', async () => {
    const body = '![map](https://example.test/map.png)\n\n' + '河边'.repeat(180) + 'Meet the Lantern keeper.';
    const text = '## First\nLantern festival.\n## Second\n' + body;
    const props = createProps({ historyScope: 'a', input: 'Tea', chatFontSize: 20, messages: [{ id: 'answer', role: 'assistant', text }] });
    const view = render(<ThreadView {...props} />);
    const open = () => fireEvent.press(view.getByTestId('thread-screen-outline'));
    const search = () => view.getByTestId('thread-outline-search-input');
    const pick = () => {
      const finish = view.getByTestId('thread-outline-sheet').props.onAfterClose;
      fireEvent.press(view.getByLabelText(/Second.*1 \/ 2$/));
      act(() => finish());
    };
    open();
    fireEvent.changeText(search(), 'lantern');
    pick();
    const measure = () => view.getByTestId('thread-find-measure', { includeHiddenElements: true });
    expect(measure().props.children.props.markdownStyle.paragraph.fontSize).toBe(20);
    expect(measure().props.children.props.markdown).toContain('![](#)');
    expect(measure().props.children.props.markdown).not.toContain('example.test');
    expect(view.getByTestId('thread-markdown-answer').props.markdown).toContain(body);
    expect(mockScrollToIndex.mock.calls[0][0].animated).toBe(false);
    await act(async () => measure().props.onLayout({ nativeEvent: { layout: { height: 832 } } }));
    expect(mockScrollToIndex.mock.calls[1][0].animated).toBe(true);
    expect(view.getByText('1 / 2')).toBeTruthy();
    const controls = within(view.getByTestId('thread-screen-reading-controls'));
    expect(controls.getByTestId('thread-find-bar')).toBeTruthy();
    expect(controls.getByTestId('thread-screen-scroll-to-bottom-container', { includeHiddenElements: true })).toBeTruthy();
    fireEvent.press(view.getByTestId('thread-find-earlier'));
    expect(view.getByText('2 / 2')).toBeTruthy();
    expect(mockScrollToIndex).toHaveBeenCalledTimes(2);
    await act(async () => measure().props.onLayout({ nativeEvent: { layout: { height: 65 } } }));
    expect(mockScrollToIndex).toHaveBeenCalledTimes(3);
    expect(mockScrollToIndex.mock.calls[2][0].viewOffset).toBeLessThan(0);
    fireEvent.press(view.getByTestId('thread-find-later'));
    expect(view.getByText('1 / 2')).toBeTruthy();
    fireEvent.press(view.getByTestId('thread-find-edit'));
    expect(search().props.defaultValue).toBe('lantern');
    pick();
    fireEvent.press(view.getByTestId('thread-find-close'));
    expect(view.queryByTestId('thread-find-bar')).toBeNull();
    open();
    expect(search().props.defaultValue).toBe('');
    fireEvent.changeText(search(), 'lantern');
    pick();
    view.rerender(<ThreadView {...props} historyScope="b" />);
    expect(view.queryByTestId('thread-find-bar')).toBeNull();
    open();
    expect(search().props.defaultValue).toBe('');
    expect(props.onChangeInput).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('honors read-only access and cancels delayed positioning for a locked or replaced source', async () => {
    const props = createProps({ historyScope: 'one', messages: [{ id: 'reply', role: 'assistant', text: 'reading '.repeat(55) + 'end' }],
      capabilities: { ...CAPABILITY_MATRIX.hermes, chat: false }, readOnlyFooter: <></> });
    const view = render(<ThreadView {...props} />);
    expect(view.queryByTestId('thread-screen-composer')).toBeNull();
    fireEvent.press(view.getByTestId('thread-screen-outline'));
    fireEvent.changeText(view.getByTestId('thread-outline-search-input'), 'end');
    const finish = view.getByTestId('thread-outline-sheet').props.onAfterClose;
    fireEvent.press(view.getByText('end'));
    act(() => finish());
    const measure = view.getByTestId('thread-find-measure', { includeHiddenElements: true }).props.onLayout;
    view.rerender(<ThreadView {...props} state={{ kind: 'locked' }} />);
    expect(view.queryByTestId('thread-screen-outline')).toBeNull();
    view.rerender(<ThreadView {...props} historyScope="two" />);
    await act(async () => measure({ nativeEvent: { layout: { height: 1030 } } }));
    expect(mockScrollToIndex).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('thread-find-line', { includeHiddenElements: true })).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('lets an explicit return to the latest message cancel a measured jump still awaiting native scrolling', async () => {
    let settled!: () => void;
    mockScrollToIndex.mockReturnValueOnce(new Promise<void>(resolve => { settled = resolve; }));
    const props = createProps({ messages: [{ id: 'reply', role: 'assistant', text: 'guide '.repeat(90) + 'river' }] });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-screen-outline'));
    fireEvent.changeText(view.getByTestId('thread-outline-search-input'), 'river');
    const finish = view.getByTestId('thread-outline-sheet').props.onAfterClose;
    fireEvent.press(view.getByText('river'));
    act(() => finish());
    const measure = view.getByTestId('thread-find-measure', { includeHiddenElements: true }).props.onLayout;
    act(() => measure({ nativeEvent: { layout: { height: 1030 } } }));
    view.rerender(<ThreadView {...props} scrollToBottomRequestAt={5} />);
    await act(async () => settled());
    expect(mockScrollToIndex).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('thread-find-line', { includeHiddenElements: true })).toBeNull();
    expect(props.onLoadMoreHistory).not.toHaveBeenCalled();
  });

  it('discards a reading sheet on scope changes and keeps previews outside its index', () => {
    const props = createProps({ historyScope: 'one', messages: [{ id: 'reply', role: 'assistant', text: 'reading '.repeat(55) }] });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-screen-outline'));
    const delayedDismiss = view.getByTestId('thread-outline-sheet').props.onAfterClose;
    fireEvent.press(view.getByTestId('thread-outline-entry-message:reply'));
    view.rerender(<ThreadView {...props} historyScope="two" />);
    expect(view.queryByTestId('thread-outline-sheet')).toBeNull();
    fireEvent.press(view.getByTestId('thread-screen-outline'));
    act(() => delayedDismiss());
    expect(view.getByTestId('thread-outline-sheet')).toBeTruthy();
    expect(mockScrollToIndex).not.toHaveBeenCalled();
    view.rerender(<ThreadView {...props} sessionPreview={{ hasHiddenHistory: true, onMain: jest.fn(), onUpgrade: jest.fn() }} />);
    expect(view.queryByTestId('thread-screen-outline')).toBeNull();
    expect(mockScrollToIndex).not.toHaveBeenCalled();
  });

  it('shows the companion loader and honest footer copy while a preview is pending', () => {
    const props = createProps({
      state: { kind: 'loading' }, messages: [],
      sessionPreview: { loading: true, hasHiddenHistory: false, onUpgrade: jest.fn(), onMain: jest.fn() },
    });
    const view = render(<ThreadView {...props} />);
    expect(view.getByTestId('thread-history-loading')).toBeTruthy();
    expect(view.queryByText('Latest messages · read-only preview')).toBeNull();
    expect(view.queryByTestId('session-preview-history')).toBeNull();
    expect(view.queryByTestId('thread-screen-timeline')).toBeNull();
  });

  it.each(['light', 'dark'] as const)('shows a read-only preview and explicit upgrade in %s mode', (scheme) => {
    mockScheme = scheme;
    const onUpgrade = jest.fn();
    const onMain = jest.fn();
    const props = createProps({
      sessionPreview: { hasHiddenHistory: true, onUpgrade, onMain },
      messages: [{ id: 'visible', role: 'assistant', text: 'Visible preview' }],
    });
    const view = render(<ThreadView {...props} />);
    expect(view.getByText('Visible preview')).toBeTruthy();
    expect(view.queryByTestId('thread-composer')).toBeNull();
    expect(view.getByTestId('session-preview-history')).toBeTruthy();
    fireEvent.press(view.getByTestId('session-preview-upgrade'));
    expect(onUpgrade).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByLabelText('Back to main chat'));
    expect(onMain).toHaveBeenCalledTimes(1);
    view.rerender(<ThreadView {...props} sessionPreview={{ hasHiddenHistory: false, onUpgrade, onMain }} />);
    expect(view.queryByTestId('session-preview-history')).toBeNull();
    expect(view.getByTestId('session-preview-footer')).toBeTruthy();
    expect(view.getByText('Upgrade to Pro')).toBeTruthy();
    expect(view.queryByText('View Pro')).toBeNull();
    fireEvent.press(view.getByLabelText('Unlock conversation'));
    expect(onUpgrade).toHaveBeenCalledTimes(2);
  });

  it('opens actionable reply diagnostics without polluting the transcript', () => {
    const dismiss = jest.fn();
    const view = render(<ThreadView {...createProps({
      sendFailure: 'Model authentication failed. Sign in again on your computer.',
      sendFailureDetails: 'OAuth session expired. Run claude auth login.',
      onDismissSendFailure: dismiss,
    })} />);
    expect(view.queryByTestId('reply-failure-diagnostic')).toBeNull();
    fireEvent.press(view.getByTestId('thread-screen-send-error-action'));
    expect(view.getByTestId('reply-failure-diagnostic').props.children).toContain('claude auth login');
    expect(view.getByText('Ready to help.')).toBeTruthy();
    view.unmount();
  });

  it('keeps local file diagnostics distinct from a failed reply and leaves the next draft alone', () => {
    const props = createProps({
      sendFailure: 'Not sent · Unable to attach file', sendFailureDetails: 'file unavailable',
      input: 'Next draft', onDismissSendFailure: jest.fn(),
    });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-screen-send-error-action'));
    expect(view.getByTestId('reply-failure-details').props.title).toBe('Details');
    expect(view.getByTestId('reply-failure-diagnostic').props.children).toBe('file unavailable');
    expect(props.onChangeInput).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
    view.rerender(<ThreadView {...props} sendFailure={null} sendFailureDetails={null} />);
    expect(view.queryByTestId('reply-failure-diagnostic')).toBeNull();
  });

  it.each(['light', 'dark'] as const)('keeps the %s timeline and editable draft mounted through reconnect', (scheme) => {
    mockScheme = scheme;
    const props = createProps();
    const view = render(<ThreadView {...props} />);
    const input = view.getByTestId('thread-screen-composer-input');
    mockScrollToEnd.mockClear();
    view.rerender(<ThreadView {...props} state={{ kind: 'reconnecting' }} />);
    expect(view.getByText('Reconnecting…')).toBeTruthy();
    expect(view.getByText('Ready to help.')).toBeTruthy();
    expect(view.queryByTestId('thread-screen-error')).toBeNull();
    expect(view.queryByTestId('thread-screen-offline')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
    expect(input.props.editable).toBe(true);
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(true);
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    view.rerender(<ThreadView {...props} />);
    expect(view.queryByText('Reconnecting…')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(false);
    view.unmount();
  });

  it.each(['light', 'dark'] as const)('renders readable time groups and refreshes midnight labels in %s', (scheme) => {
    mockScheme = scheme;
    jest.useFakeTimers();
    const timestampMs = new Date(2026, 8, 7, 23, 59).getTime();
    jest.setSystemTime(timestampMs);
    const props = createProps({ locale: 'zh-Hans', chatAppearance: {
      ...DEFAULT_CHAT_APPEARANCE, background: { ...DEFAULT_CHAT_APPEARANCE.background, kind: 'pattern' },
    }, messages: [
      { id: 'timed', role: 'user', text: 'Hello', timestampMs },
    ] });
    const view = render(<ThreadView {...props} />);
    const label = () => view.getByTestId('thread-date:message:timed');
    const palette = chatWallpaperPalettes.iceBlue[scheme];
    // A centred service pill over the wallpaper, Telegram style.
    expect(flattenStyle(label().props.style)).toMatchObject({ backgroundColor: palette.service, borderRadius: Radius.full, alignSelf: 'center' });
    expect(flattenStyle(within(label()).getByText('23:59').props.style)).toMatchObject({ color: palette.onService, textAlign: 'center' });
    act(() => jest.advanceTimersByTime(60_000));
    expect(within(label()).getByText('昨天 23:59')).toBeTruthy();
    view.rerender(<ThreadView {...props} locale="de" />);
    expect(within(label()).getByText('Gestern 23:59')).toBeTruthy();
    view.unmount();
  });

  it.each(['light', 'dark'] as const)('deep-renders canonical thread chrome in %s mode', (scheme) => {
    mockScheme = scheme;
    const props = createProps({
      topInset: Space.xl,
      bottomInset: Space.lg,
    });
    const view = render(<ThreadView {...props} />);
    const theme = buildTheme(scheme, scheme, builtInAccents.iceBlue);

    expect(flattenStyle(view.getByTestId('thread-screen').props.style)).toMatchObject({
      flex: 1,
      backgroundColor: theme.colors.canvas,
    });
    // No wallpaper or glass is mounted for a fresh install.
    expect(flattenStyle(view.getByTestId('thread-screen-header-pill').props.style)).toMatchObject({
      borderRadius: Radius.full,
      backgroundColor: theme.colors.surface,
    });
    expect(view.queryByTestId('chat-background-layer-pattern')).toBeNull();
    // Idle reads "Online"; context left lives in the model sheet.
    expect(view.getByText('Online')).toBeTruthy();
    expect(view.queryByText('Context remaining: 54%')).toBeNull();
    expect(view.getByTestId('thread-markdown-message-1').props.markdownStyle.paragraph.fontSize)
      .toBe(FontSize.body);
    expect(view.getByTestId('thread-screen-timeline').props.inverted).toBeUndefined();
    // Chronological and top-anchored: a short conversation reads down from the
    // header; the list still opens on its newest row, clamped to the real end.
    const timeline = view.getByTestId('thread-screen-timeline');
    expect(timeline.props.maintainVisibleContentPosition).toBeUndefined();
    expect(timeline.props.initialScrollIndex).toBe(timeline.props.data.length - 1);
    expect(timeline.props.initialScrollIndexParams.viewOffset).toBeGreaterThan(100_000);
  });

  it.each(['light', 'dark'] as const)('updates manufacturer artwork and preserves model capability in %s mode', (scheme) => {
    mockScheme = scheme;
    const props = createProps({ model: 'openrouter/anthropic/claude-sonnet-4-6', onOpenModelPicker: jest.fn(), input: '' });
    const view = render(<ThreadView {...props} />);
    expect(view.getByTestId('thread-model-icon').props.source).toBe(402);
    expect(view.getByTestId('thread-model-label').props.children).toBe('Sonnet 4.6');
    expect(view.getByTestId('thread-model-label').props.numberOfLines).toBe(1);
    expect(view.getByTestId('thread-model-picker').props.accessibilityLabel).toBe('Model settings: Sonnet 4.6');
    expect(view.getByTestId('thread-model-icon').props.accessible).toBe(false);
    fireEvent.press(view.getByTestId('thread-model-picker'));
    expect(props.onOpenModelPicker).toHaveBeenCalledTimes(1);
    // A draft keeps the room: only the model's mark stays in the chip.
    view.rerender(<ThreadView {...props} input="Hello" />);
    expect(view.queryByTestId('thread-model-label')).toBeNull();
    expect(view.getByTestId('thread-model-icon')).toBeTruthy();
    view.rerender(<ThreadView {...props} />);
    view.rerender(<ThreadView {...props} model="openai/gpt-5.4" modelDisplayName="GPT 5.4" />);
    expect(view.getByTestId('thread-model-label').props.children).toBe('5.4');
    expect(view.getByTestId('thread-model-icon').props.source).toBe(401);
    view.rerender(<ThreadView {...props} model="custom/private-model" />);
    expect(view.getByTestId('thread-model-icon').props.color).toBe(buildTheme(scheme, scheme, builtInAccents.iceBlue).colors.inkSecondary);
    view.rerender(<ThreadView {...props} capabilities={{ ...props.capabilities, models: false }} />);
    expect(view.queryByTestId('thread-model-picker')).toBeNull();
  });

  it('reads Online in the accent while idle and gives transient states priority', () => {
    const props = createProps({ onOpenModelPicker: jest.fn() });
    const view = render(<ThreadView {...props} />);
    const subtitle = () => view.getByTestId('thread-screen-header-pill-subtitle');
    expect(subtitle().props.children).toBe('Online');
    expect(flattenStyle(subtitle().props.style).color).not.toBe(buildTheme('light', 'light', builtInAccents.iceBlue).colors.inkSecondary);
    expect(flattenStyle(view.getByTestId('thread-screen-header-pill').props.style).height).toBe(ControlSize.pill);
    view.rerender(<ThreadView {...props} isRunning />);
    expect(view.queryByText('Online')).toBeNull();
    expect(view.getByTestId('thread-screen-header-pill-working')).toBeTruthy();
    view.rerender(<ThreadView {...props} state={{ kind: 'reconnecting' }} />);
    expect(view.queryByText('Online')).toBeNull();
    expect(view.getByText('Reconnecting…')).toBeTruthy();
    view.rerender(<ThreadView {...props} state={{ kind: 'offline' }} />);
    expect(view.queryByText('Online')).toBeNull();
    view.rerender(<ThreadView {...props} />);
    expect(subtitle().props.children).toBe('Online');
  });

  it('uses the saved text size and stamps replies with their time instead of a model label', () => {
    const view = render(<ThreadView {...createProps({
      chatFontSize: 20,
      showAgentAvatar: false,
      model: 'Current model',
      messages: [{ id: 'recorded', role: 'assistant', text: 'Earlier reply', modelLabel: 'Original model', timestampMs: Date.now() }],
    })} />);
    expect(view.queryByText('Original model')).toBeNull();
    expect(view.queryByText('Current model')).toBeNull();
    expect(view.getByTestId('thread-markdown-recorded').props.markdownStyle.paragraph.fontSize).toBe(20);
    expect(view.getByTestId('thread-message-recorded').props.accessibilityLabel).toBe('Earlier reply');
    expect(view.getByTestId('thread-meta-recorded')).toBeTruthy();
    expect(view.queryByTestId('thread-meta-recorded-status')).toBeNull();
    expect(view.queryByText('Atlas', { includeHiddenElements: true })).toBeTruthy();
  });

  it('shows waiting for input without a working animation, and no row for a reply with no words', () => {
    const messages: UiMessage[] = [{ id: 'streaming', role: 'assistant', text: '', streaming: true }, { id: 'sent', role: 'user', text: 'Ask me' }];
    const view = render(<ThreadView {...createProps({ messages, isRunning: true, interactionAttention: 'input' })} />);
    expect(view.getByText('Agent needs your input')).toBeTruthy();
    expect(view.queryByTestId('thread-message-streaming')).toBeNull();
    expect(view.queryByTestId('thread-screen-header-pill-working')).toBeNull();
    expect(view.getByTestId('thread-message-sent')).toBeTruthy();
    view.rerender(<ThreadView {...createProps({ messages, isRunning: true, interactionAttention: null })} />);
    expect(view.queryByTestId('thread-message-streaming')).toBeNull();
    expect(view.getByTestId('thread-screen-header-pill-working')).toBeTruthy();
  });

  it('draws nothing for the reply until its first words while the header says the Agent is working', () => {
    const sent: UiMessage = { id: 'usr_1', role: 'user', text: 'Hello', timestampMs: Date.now() };
    const messageActions = { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const view = render(<ThreadView {...createProps({ messages: [sent], isRunning: true, activityLabel: null, input: '', messageActions })} />);
    // Never a pill or an empty bubble in the conversation (owner decision 2026-10-05).
    expect(view.queryByTestId('thread-message-streaming')).toBeNull();
    expect(view.queryByTestId('thread-bubble-streaming')).toBeNull();
    expect(view.getByTestId('thread-message-usr_1').props.onLongPress).toBeDefined();
    // The header turns its ring and says it too, as the approved motion prototype does; no avatar badge.
    expect(view.getByTestId('thread-screen-header-pill-working')).toBeTruthy();
    expect(view.getByTestId('thread-screen-header-pill-subtitle').props.children).toBe('Thinking…');
    expect(view.queryByTestId('thread-screen-header-pill-avatar-working')).toBeNull();

    view.rerender(<ThreadView {...createProps({ messages: [sent], isRunning: true, activityLabel: 'Using exec…', input: '' })} />);
    expect(view.getByTestId('thread-screen-header-pill-subtitle').props.children).toBe('Using exec…');

    const streaming: UiMessage = { id: 'streaming', role: 'assistant', text: 'Partial **bo', streaming: true };
    view.rerender(<ThreadView {...createProps({ messages: [streaming, sent], isRunning: true, input: '' })} />);
    expect(view.getAllByTestId('thread-bubble-streaming')).toHaveLength(1);
    expect(view.getByTestId('thread-screen-header-pill-subtitle').props.children).toBe('Typing…');
    expect(flattenStyle(view.getByTestId('thread-bubble-streaming').props.style).borderRadius).toBe(Radius.bubble);
    expect(view.getByTestId('thread-markdown-streaming').props.streamingAnimation).toBe(true);
    // Open syntax is terminated while streaming so styling never flickers, and
    // no cursor glyph is appended to absorb the native tail fade.
    expect(view.getByTestId('thread-markdown-streaming').props.markdown).toBe('Partial **bo**');
    expect(view.queryByTestId('thread-stream-cursor-streaming', { includeHiddenElements: true })).toBeNull();

    const settled: UiMessage = { id: 'assistant-9', role: 'assistant', text: 'Partial **bold**', timestampMs: Date.now() };
    view.rerender(<ThreadView {...createProps({ messages: [settled, sent], isRunning: false })} />);
    expect(view.getByTestId('thread-markdown-assistant-9').props.streamingAnimation).toBe(false);
    expect(view.getByTestId('thread-markdown-assistant-9').props.markdown).toBe('Partial **bold**');

    view.rerender(<ThreadView {...createProps({ messages: [sent], isRunning: false })} />);
    expect(view.queryByTestId('thread-message-streaming')).toBeNull();
    // A locked thread shows neither a row nor the dock for the run.
    view.rerender(<ThreadView {...createProps({ messages: [sent], isRunning: true, state: { kind: 'locked' }, input: '' })} />);
    expect(view.queryByTestId('thread-message-streaming')).toBeNull();
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
  });

  it.each([false, true])('keeps the dock down while the newest prompt is still leaving (image-only: %s)', (imageOnly) => {
    jest.useFakeTimers();
    try {
      const prompt: UiMessage = { id: 'pending-prompt', role: 'user', text: imageOnly ? '' : 'Hello',
        ...(imageOnly ? { imageUris: ['file:///qa.png'] } : {}) };
      const props = createProps({ messages: [prompt], input: '', isRunning: true,
        unconfirmedMessageIds: new Set([prompt.id]), runAcknowledged: false });
      const view = render(<ThreadView {...props} />);
      act(() => jest.advanceTimersByTime(1_500));
      // The prompt's own clock says it is still sending; "Thinking" would come too early.
      expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
      view.rerender(<ThreadView {...props} runAcknowledged />);
      expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Thinking…')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('raises the dock for real tool activity while a send acknowledgement is delayed', () => {
    const prompt: UiMessage = { id: 'pending-prompt', role: 'user', text: 'Hello' };
    const tool: UiMessage = { id: 'tool', role: 'tool', text: '', toolName: 'exec', toolArgs: JSON.stringify({ command: 'npm test' }), toolStatus: 'running' };
    const props = createProps({ messages: [tool, prompt], input: '', isRunning: true, unconfirmedMessageIds: new Set([prompt.id]) });
    const view = render(<ThreadView {...props} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Running npm test')).toBeTruthy();
    expect(view.queryByTestId('thread-message-tool')).toBeNull();
  });

  it('raises the dock for a recovered run that is thinking and keeps it for a queued follow-up', () => {
    jest.useFakeTimers();
    try {
      const prompt: UiMessage = { id: 'accepted-prompt', role: 'user', text: 'Hello' };
      const props = createProps({ messages: [prompt], input: '', isRunning: true });
      const view = render(<ThreadView {...props} />);
      expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
      act(() => jest.advanceTimersByTime(1_000));
      expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Thinking…')).toBeTruthy();
      view.rerender(<ThreadView {...props}
        messages={[{ id: 'queued', role: 'user', text: 'Next', delivery: 'queued' }, prompt]}
        unconfirmedMessageIds={new Set(['queued'])} />);
      expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Thinking…')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('slides the dock\'s next step in from below, never its first words', () => {
    const prompt: UiMessage = { id: 'accepted-prompt', role: 'user', text: 'Hello' };
    const step = (id: string, command: string, toolStatus: UiMessage['toolStatus'] = 'running'): UiMessage => (
      { id, role: 'tool', text: '', toolName: 'exec', toolArgs: JSON.stringify({ command }), toolStatus });
    const props = createProps({ messages: [step('a', 'npm ci'), prompt], input: '', isRunning: true });
    const view = render(<ThreadView {...props} />);
    const motion = () => view.getByTestId('thread-screen-work-dock-title-motion');
    view.rerender(<ThreadView {...props} />);
    expect(motion().props.entering).toBeUndefined();
    const second = [step('b', 'npm test'), step('a', 'npm ci', 'success'), prompt];
    view.rerender(<ThreadView {...props} messages={second} />);
    const entering = motion().props.entering as () => { initialValues: unknown };
    expect(entering().initialValues).toEqual({ opacity: 0, transform: [{ translateY: Motion.step.rise }] });
    // A re-render on the same step, such as its elapsed time ticking, does not replay it.
    view.rerender(<ThreadView {...props} messages={[...second]} />);
    expect(motion().props.entering).toBe(entering);
    // Reduced motion: the words fade in place.
    mockReducedMotion = true;
    view.rerender(<ThreadView {...props} messages={[step('c', 'npm run lint'), step('b', 'npm test', 'success'), step('a', 'npm ci', 'success'), prompt]} />);
    expect(motion().props.entering).toMatchObject({ name: 'FadeIn', durationMs: Motion.step.duration });
  });

  it('turns send into a dimmed stop while the message is still leaving', () => {
    const onCancel = jest.fn();
    const prompt: UiMessage = { id: 'pending-prompt', role: 'user', text: 'Hello' };
    const props = createProps({ messages: [prompt], input: '', isRunning: false, sendInFlight: true, onCancel });
    const view = render(<ThreadView {...props} />);
    const primary = () => view.getByTestId('thread-screen-composer-primary');
    // No run to stop yet: Stop is already there, inert and dimmed, never a grey flash or the mic.
    expect(primary().props.accessibilityLabel).toBe('Stop');
    expect(primary().props.accessibilityState).toEqual({ disabled: true });
    expect(view.queryByTestId('thread-screen-composer-voice')).toBeNull();
    const surface = flattenStyle(view.getByTestId('thread-screen-composer-primary-surface').props.style);
    expect(surface.opacity).toBe(0.4);
    expect(surface.backgroundColor).toBe(buildTheme(mockScheme, mockScheme, builtInAccents.iceBlue).colors.ink);
    // The run starts: the same Stop becomes live.
    view.rerender(<ThreadView {...props} isRunning sendInFlight={false} />);
    expect(primary().props.accessibilityState).toEqual({ disabled: false });
    expect(flattenStyle(view.getByTestId('thread-screen-composer-primary-surface').props.style).opacity).toBe(1);
    fireEvent.press(primary());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it.each(['light', 'dark'] as const)('lets me inspect one %s uncertain send and keep typing without repeating its status', scheme => {
    mockScheme = scheme;
    mockAccent = 'mono';
    mockReducedMotion = scheme === 'dark';
    const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions')
      .mockReturnValue({ width: 320, height: 568, scale: 2, fontScale: 2 });
    const pending: UiMessage = { id: 'first', role: 'user', text: 'Check the market', sendUncertain: true };
    const detail = 'This message may have arrived. Check the chat before sending it again.';
    const props = createProps({
      messages: [pending], sendFailure: detail, sendReceiptMessageId: pending.id,
      sendFailureDetails: 'Connection ended before acknowledgement', input: 'Next draft',
    });
    try {
      const view = render(<ThreadView {...props} />);
      const composer = view.getByTestId('thread-screen-composer-input');
      const caption = () => view.getByTestId('thread-unconfirmed-first');
      expect(view.getAllByLabelText('Send unconfirmed')).toHaveLength(1);
      expect(view.getByTestId('thread-meta-first-status', { includeHiddenElements: true }).props).toMatchObject({
        accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants',
      });
      expect(view.getByTestId('thread-message-first').props.accessibilityLabel).toBe(pending.text);
      expect(view.queryByTestId('thread-screen-send-error')).toBeNull();
      expect(caption().props.accessibilityRole).toBe('button');
      expect(caption().props.accessibilityState.expanded).toBe(false);
      expect(flattenStyle(caption().props.style)).toMatchObject({ minHeight: HitSize.md, maxWidth: '100%' });
      const label = view.getByText('Send unconfirmed');
      expect(label.props.numberOfLines).toBeUndefined();
      expect(flattenStyle(label.props.style).flexShrink).toBe(1);
      expect(view.queryByText(detail)).toBeNull();
      fireEvent.press(caption());
      expect(caption().props.accessibilityState.expanded).toBe(true);
      expect(view.getAllByText(detail)).toHaveLength(1);
      const note = view.getByTestId('thread-unconfirmed-note-first');
      if (mockReducedMotion) expect(note.props.entering).toBeUndefined();
      else expect(note.props.entering.durationMs).toBe(Motion.duration.fast);
      fireEvent.press(caption());
      expect(view.queryByText(detail)).toBeNull();
      expect(view.getByTestId('thread-screen-composer-input')).toBe(composer);
      expect(composer.props.editable).toBe(true);
      expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(false);
      fireEvent.press(caption());
      fireEvent.press(view.getByTestId('thread-unconfirmed-details-first'));
      expect(view.getByTestId('reply-failure-details').props.title).toBe('Details');
      expect(view.getByTestId('reply-failure-diagnostic').props.children).toBe(props.sendFailureDetails);
      view.rerender(<ThreadView {...props} sessionPreview={{ hasHiddenHistory: true, onMain: jest.fn(), onUpgrade: jest.fn() }} />);
      expect(view.queryByTestId('reply-failure-diagnostic')).toBeNull();
      expect(view.queryByTestId('thread-unconfirmed-details-first')).toBeNull();
      expect(view.queryByTestId('thread-screen-send-error')).toBeNull();
      view.rerender(<ThreadView {...props} messages={[{ ...pending, sendUncertain: false }]} />);
      expect(view.queryByTestId('thread-screen-send-error')).toBeNull();
      expect(view.queryByTestId('thread-unconfirmed-first')).toBeNull();
      expect(view.queryByTestId('reply-failure-diagnostic')).toBeNull();
      expect(props.onChangeInput).not.toHaveBeenCalled();
      expect(props.onSend).not.toHaveBeenCalled();
      expect(props.onRetry).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      dimensions.mockRestore();
    }
  });

  it('keeps a recorded receipt on its own message across similar sends and removes the caption on an exact update', () => {
    const pending: UiMessage = { id: 'original', role: 'user', text: 'Same', sendUncertain: true, idempotencyKey: 'old' };
    const newest: UiMessage = { id: 'new', role: 'user', text: 'Same', idempotencyKey: 'new' };
    const reply: UiMessage = { id: 'answer', role: 'assistant', text: 'Done' };
    const props = createProps({ messages: [reply, newest, pending], runAcknowledged: true, input: 'Another draft' });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-unconfirmed-original'));
    expect(view.getByTestId('thread-meta-new-status').props.accessibilityLabel).toBe('Delivered');
    expect(view.queryByTestId('thread-unconfirmed-new')).toBeNull();
    const recorded = { ...pending, bridgeRecordedRunId: 'recorded' };
    const detail = 'Your computer received this message. It’s unclear whether the Agent started working on it. Check progress before sending again.';
    view.rerender(<ThreadView {...props} messages={[reply, newest, recorded]} sendReceiptMessageId="original" sendFailure={detail} />);
    expect(view.getAllByLabelText('Computer received it · Progress unknown')).toHaveLength(1);
    expect(view.getAllByText(detail)).toHaveLength(1);
    expect(view.queryByText('Send unconfirmed')).toBeNull();
    expect(view.queryByTestId('thread-screen-send-error')).toBeNull();
    expect(view.queryByTestId('thread-unconfirmed-details-original')).toBeNull();
    view.rerender(<ThreadView {...props} messages={[reply, newest, { ...pending, sendUncertain: false }]} />);
    expect(view.queryByTestId('thread-unconfirmed-original')).toBeNull();
    expect(view.queryByText(detail)).toBeNull();
    expect(props.onSend).not.toHaveBeenCalled();
    expect(props.onChangeInput).not.toHaveBeenCalled();
  });

  it('resets disclosure state on a recycled row or a different connection with the same conversation and id', () => {
    const one: UiMessage = { id: 'one', role: 'user', text: 'First', sendUncertain: true };
    const two: UiMessage = { id: 'two', role: 'user', text: 'Next', sendUncertain: true };
    const props = createProps({ messages: [two, one], historyScope: 'before' });
    mockRecycledTimelineMessageId = one.id;
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-unconfirmed-one'));
    expect(view.getByTestId('thread-unconfirmed-note-one')).toBeTruthy();
    mockRecycledTimelineMessageId = two.id;
    view.rerender(<ThreadView {...props} messages={[two, one]} />);
    expect(view.getByTestId('thread-unconfirmed-two').props.accessibilityState.expanded).toBe(false);
    fireEvent.press(view.getByTestId('thread-unconfirmed-two'));
    view.rerender(<ThreadView {...props} historyScope="after" />);
    expect(view.getByTestId('thread-unconfirmed-two').props.accessibilityState.expanded).toBe(false);
  });

  it('keeps the uncertain caption outside an attachment album and independent from a newer failure and the paused queue', () => {
    const image: UiMessage = { id: 'image', role: 'user', text: '', imageUris: ['file://one.jpg'], sendUncertain: true };
    const held: UiMessage = { id: 'held', role: 'user', text: 'Hold', delivery: 'held' };
    const props = createProps({ messages: [held, image], sendFailure: 'Message too large to send' });
    const view = render(<ThreadView {...props} />);
    expect(view.getByTestId('thread-screen-send-error')).toBeTruthy();
    expect(view.getByText('Not sent')).toBeTruthy();
    expect(view.queryByText('Not sent · tap to review')).toBeNull();
    expect(view.queryByTestId('thread-unconfirmed-held')).toBeNull();
    expect(view.getByTestId('thread-meta-image-status', { includeHiddenElements: true }).props.accessible).toBe(false);
    expect(view.queryByTestId('thread-bubble-image')).toBeNull();
    expect(within(view.getByTestId('thread-message-image')).queryByTestId('thread-unconfirmed-image')).toBeNull();
    fireEvent.press(view.getByTestId('thread-unconfirmed-image'));
    expect(props.onOpenAttachments).not.toHaveBeenCalled();
    fireEvent.press(view.getByLabelText('Photo 1 of 1'));
    expect(props.onOpenAttachments).toHaveBeenCalledWith(image, 0);
    const queue = { canSendNow: true, onSendNow: jest.fn(), onEdit: jest.fn(), onRemove: jest.fn() };
    view.rerender(<ThreadView {...props} sendFailure="Message not sent. Check your connection."
      heldFailureId={held.id} onDismissSendFailure={jest.fn()}
      messageActions={{ onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() }} queuedMessageActions={queue} />);
    expect(view.getByTestId('thread-held-held')).toHaveTextContent('Not sent · tap to review');
    expect(view.getByTestId('thread-unconfirmed-image').props.accessibilityState.expanded).toBe(true);
    fireEvent.press(view.getByTestId('thread-screen-send-error-action'));
    expect(view.getByTestId('thread-message-actions').props.message.id).toBe(held.id);
    expect(queue.onSendNow).not.toHaveBeenCalled();
    expect(props.onChangeInput).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('marks the user’s own messages with Telegram-style delivery glyphs', () => {
    const now = Date.now();
    const turn: UiMessage = { id: 'usr_9', role: 'user', text: 'Ping', timestampMs: now };
    const view = render(<ThreadView {...createProps({
      messages: [turn],
      isRunning: true,
      input: '',
      unconfirmedMessageIds: new Set(['usr_9']),
    })} />);
    expect(view.getByTestId('thread-meta-usr_9-status').props.accessibilityLabel).toBe('Sending…');
    expect(view.getByTestId('thread-message-usr_9').props.accessibilityLabel).toBe('Ping · Sending…');

    view.rerender(<ThreadView {...createProps({ messages: [turn], isRunning: true, input: '', unconfirmedMessageIds: new Set() })} />);
    expect(view.getByTestId('thread-meta-usr_9-status').props.accessibilityLabel).toBe('Sent');

    view.rerender(<ThreadView {...createProps({ messages: [turn], isRunning: true, input: '', runAcknowledged: true })} />);
    expect(view.getByTestId('thread-meta-usr_9-status').props.accessibilityLabel).toBe('Delivered');
    expect(view.getByTestId('thread-message-usr_9').props.accessibilityLabel).toBe('Ping · Delivered');

    const reply: UiMessage = { id: 'a1', role: 'assistant', text: 'Pong', timestampMs: now };
    view.rerender(<ThreadView {...createProps({ messages: [reply, turn] })} />);
    expect(view.getByTestId('thread-meta-usr_9-status').props.accessibilityLabel).toBe('Delivered');
    expect(view.queryByTestId('thread-meta-a1-status')).toBeNull();

    // Attachment-only sends carry the meta as a row below the gallery.
    const photo: UiMessage = { id: 'usr_10', role: 'user', text: '', imageUris: ['file:///a.jpg'], timestampMs: now };
    view.rerender(<ThreadView {...createProps({ messages: [photo, reply, turn], runAcknowledged: true })} />);
    expect(view.queryByTestId('thread-bubble-usr_10')).toBeNull();
    expect(view.getByTestId('thread-meta-usr_10-status').props.accessibilityLabel).toBe('Delivered');
  });

  it.each(['android', 'ios'])('raises CJK words within the user’s bubble only on Android, leaving its clock in place on %s', (platform) => {
    const { Platform } = require('react-native');
    const previous = Platform.OS;
    Platform.OS = platform;
    try {
      const now = Date.now();
      const zh: UiMessage = { id: 'usr_zh', role: 'user', text: '在吗？', timestampMs: now };
      const en: UiMessage = { id: 'usr_en', role: 'user', text: 'Reply with one word: ok', timestampMs: now };
      const view = render(<ThreadView {...createProps({ messages: [en, zh] })} />);
      const words = (id: string, text: string) => flattenStyle(
        within(view.getByTestId(`thread-bubble-${id}`)).getByText(text, { exact: false }).props.style,
      );
      // Android CJK lines sit about 0.08 em low; iOS centers every line (device measure 2026-10-01).
      expect(words('usr_zh', '在吗？').transform)
        .toEqual(platform === 'android' ? [{ translateY: -FontSize.body * 0.08 }] : undefined);
      expect(words('usr_en', 'Reply with one word: ok').transform).toBeUndefined();
      expect(flattenStyle(view.getByTestId('thread-meta-usr_zh').props.style).transform).toBeUndefined();
      view.unmount();
    } finally { Platform.OS = previous; }
  });

  it('keeps hydrated scheduled results still and slides in only a digest that arrives while reading', () => {
    const { withTiming } = require('react-native-reanimated') as { withTiming: jest.Mock };
    withTiming.mockClear();
    // The entrance is the only timing that drives a shared value to 1 over the normal duration
    // with the ease-out curve; the scroll button animates to 0 here and the header fade is shorter.
    const entranceCalls = () => withTiming.mock.calls.filter(isEntranceTiming);
    const now = new Date(new Date().setHours(12, 0, 0, 0)).getTime();
    const card = (id: string, updatedAt: number): ThreadRunCard => ({
      id, kind: 'cron', jobId: id, agentId: 'atlas', title: `Job ${id}`, status: 'succeeded',
      statusLabel: 'Succeeded', timeLabel: '11:00 AM', updatedAt,
    });
    const reply: UiMessage = { id: 'a0', role: 'assistant', text: 'Earlier', timestampMs: now - 3_600_000 };
    const view = render(<ThreadView {...createProps({ messages: [reply], runCards: [card('one', now - 5_400_000)] })} />);
    // Cache hydration lands with the first frame: full size, no offset, no timing.
    const hydrated = flattenStyle(view.getByTestId('thread-entrance-cron:one').props.style);
    expect(hydrated).toMatchObject({ opacity: 1, transform: [{ translateY: 0 }] });
    expect(entranceCalls()).toHaveLength(0);
    withTiming.mockClear();

    // A result after the reply starts a new digest, which slides in.
    view.rerender(<ThreadView {...createProps({ messages: [reply], runCards: [card('two', now - 60_000), card('one', now - 5_400_000)] })} />);
    expect(flattenStyle(view.getByTestId('thread-entrance-cron:two').props.style)).toMatchObject({ opacity: 1 });
    expect(entranceCalls()).toHaveLength(1);

    // The next result of the same day joins that line's count.
    withTiming.mockClear();
    view.rerender(<ThreadView {...createProps({ messages: [reply], runCards: [
      card('three', now - 30_000), card('two', now - 60_000), card('one', now - 5_400_000),
    ] })} />);
    expect(view.getByTestId('thread-cron:two').props.accessibilityLabel).toContain('scheduled tasks');
    expect(view.queryByTestId('thread-entrance-cron:three')).toBeNull();
    expect(entranceCalls()).toHaveLength(0);

    // A burst is a reconciliation and lands still.
    view.rerender(<ThreadView {...createProps({ messages: [reply], runCards: [
      card('six', now - 1), card('five', now - 2), card('four', now - 3), card('three', now - 30_000),
      card('two', now - 60_000), card('one', now - 5_400_000),
    ] })} />);
    expect(entranceCalls()).toHaveLength(0);
  });

  it('arms an entrance only for rows that arrive at the tail after mount', () => {
    const older: UiMessage = { id: 'a0', role: 'assistant', text: 'Earlier' };
    const view = render(<ThreadView {...createProps({ messages: [older] })} />);
    expect(flattenStyle(view.getByTestId('thread-entrance-a0').props.style).opacity).toBe(1);

    const sent: UiMessage = { id: 'usr_2', role: 'user', text: 'New' };
    view.rerender(<ThreadView {...createProps({ messages: [sent, older], isRunning: true, input: '' })} />);
    // The new message is drawn at the start of its flight from its first frame (A+ motion),
    // never in place first; the history stays in full view and nothing stands for the reply yet.
    expect(flattenStyle(view.getByTestId('thread-entrance-usr_2').props.style).opacity).toBeCloseTo(Motion.send.startOpacity);
    expect(view.queryByTestId('thread-entrance-streaming')).toBeNull();
    expect(flattenStyle(view.getByTestId('thread-entrance-a0').props.style).opacity).toBe(1);

    // History paged in above the reader never animates.
    const paged: UiMessage = { id: 'h0', role: 'user', text: 'Long ago' };
    view.rerender(<ThreadView {...createProps({ messages: [sent, older, paged], isRunning: true, input: '' })} />);
    expect(flattenStyle(view.getByTestId('thread-entrance-h0').props.style).opacity).toBe(1);
  });

  it.each([['openclaw', 'light'], ['openclaw', 'dark'], ['hermes', 'light'], ['hermes', 'dark']] as const)('explains a sustained %s outage in %s, preserves the draft and recovers automatically', (backend, scheme) => {
    mockScheme = scheme;
    const onRetry = jest.fn();
    const onManage = jest.fn();
    const failureProps = createProps({
      capabilities: { ...CAPABILITY_MATRIX[backend] },
      state: { kind: 'offline' },
      connectionFailure: { scope: backend, name: 'My computer', onManage },
      onRetry,
    });
    const view = render(<ThreadView {...failureProps} />);
    expect(view.getByText('My computer')).toBeTruthy();
    expect(view.getByText('Check your network and make sure the remote service is running.')).toBeTruthy();
    expect(view.queryByText('Ready to help.')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-input').props.defaultValue).toBe('Ship it');
    fireEvent.press(view.getByTestId('thread-connection-unavailable-retry'));
    fireEvent.press(view.getByTestId('thread-connection-unavailable-manage'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onManage).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByTestId('thread-connection-unavailable-saved'));
    expect(view.getByText('Ready to help.')).toBeTruthy();
    expect(view.queryByTestId('thread-connection-unavailable')).toBeNull();
    view.rerender(<ThreadView {...failureProps} state={{ kind: 'ready' }} />);
    expect(view.getByText('Ready to help.')).toBeTruthy();
    view.rerender(<ThreadView {...failureProps} />);
    expect(view.queryByTestId('thread-connection-unavailable')).toBeNull();
    expect(view.getByText('Ready to help.')).toBeTruthy();
    expect(view.getByTestId('thread-screen-offline')).toBeTruthy();
  });

  it.each(['openclaw', 'hermes'] as const)('keeps the already-read %s timeline during network loss without hiding new-scope or permission failures', (backend) => {
    const props = createProps({ capabilities: { ...CAPABILITY_MATRIX[backend] },
      connectionFailure: { scope: backend, name: 'Computer' }, sessionKey: 'read', onRetry: jest.fn() });
    const view = render(<ThreadView {...props} state={{ kind: 'ready' }} />);
    view.rerender(<ThreadView {...props} state={{ kind: 'error', code: 'network', message: 'Offline' }} />);
    expect(view.getByText('Ready to help.')).toBeTruthy();
    expect(view.queryByTestId('thread-connection-unavailable')).toBeNull();
    view.rerender(<ThreadView {...props} state={{ kind: 'error', code: 'pairing_expired', message: 'Pair again' }} />);
    expect(view.getByTestId('thread-connection-unavailable')).toBeTruthy();
    view.rerender(<ThreadView {...props} state={{ kind: 'offline' }} connectionFailure={{ scope: backend, name: 'Computer', message: 'Paused' }} />);
    expect(view.getByTestId('thread-connection-unavailable')).toBeTruthy();
    view.rerender(<ThreadView {...props} sessionKey="different" state={{ kind: 'offline' }} />);
    expect(view.getByTestId('thread-connection-unavailable')).toBeTruthy();
  });

  it.each(['openclaw', 'hermes'] as const)('shows paused %s history and its scoped draft read-only', async backend => {
    const read = jest.spyOn(composerDraftStorage, 'getComposerDraft').mockResolvedValueOnce('Saved text').mockResolvedValue(null);
    const savedConversation = { connectionId: backend, agentId: 'main', sessionKey: 'read' };
    const props = createProps({
      capabilities: { ...CAPABILITY_MATRIX[backend] },
      connectionFailure: { scope: backend, name: 'My computer', message: 'Paused' },
      savedConversation, sessionKey: 'read', state: { kind: 'offline' }, onRetry: jest.fn(),
    });
    const view = render(<ThreadView {...props} />);
    expect(await view.findByText('Saved text')).toBeTruthy();
    expect(read).toHaveBeenCalledWith('main', 'read', backend);
    expect(view.getByText('Ready to help.')).toBeTruthy();
    expect(view.queryByTestId('thread-connection-unavailable')).toBeNull();
    expect(view.queryByTestId('thread-screen-composer-input')).toBeNull();
    view.rerender(<ThreadView {...props} savedConversation={{ ...savedConversation, connectionId: 'other' }} />);
    expect(view.queryByText('Saved text')).toBeNull();
    view.rerender(<ThreadView {...props} savedConversation={undefined} />);
    expect(view.getByTestId('thread-connection-unavailable')).toBeTruthy();
    read.mockRestore();
  });

  it('shows only a known connection timestamp and keeps timeout guidance neutral', () => {
    const props = createProps({
      state: { kind: 'error', code: 'timeout', message: 'Connection timed out' },
      connectionFailure: { scope: 'first', name: 'Computer', lastReadyAt: 1_700_000_000_000 },
      onRetry: jest.fn(),
    });
    const view = render(<ThreadView {...props} />);
    expect(view.getByText('Last connected: {{time}}')).toBeTruthy();
    expect(view.getByText('Connection unavailable')).toBeTruthy();
    expect(view.queryByText('Connection timed out')).toBeNull();
    fireEvent.press(view.getByTestId('thread-connection-unavailable-retry'));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    view.rerender(<ThreadView {...props} connectionFailure={{ scope: 'first', name: 'Computer', lastReadyAt: null }} />);
    expect(view.queryByText('Last connected: {{time}}')).toBeNull();
  });

  it('keeps saved messages readable under a Connecting header while the first connection is made, with sending off', () => {
    const props = createProps();
    const view = render(<ThreadView {...props} state={{ kind: 'reconnecting', connecting: true }} />);
    expect(view.getByText('Ready to help.')).toBeTruthy();
    expect(view.getByText('Connecting')).toBeTruthy();
    expect(view.queryByText('Reconnecting…')).toBeNull();
    view.rerender(<ThreadView {...props} state={{ kind: 'reconnecting' }} />);
    expect(view.getByText('Reconnecting…')).toBeTruthy();
    expect(view.queryByText('Connecting')).toBeNull();
  });

  it('keeps the recovery grace quiet and scopes saved-message dismissal to the connection', () => {
    const props = createProps({ connectionFailure: { name: 'Computer', scope: 'first' }, onRetry: jest.fn() });
    const view = render(<ThreadView {...props} state={{ kind: 'reconnecting' }} />);
    expect(view.queryByTestId('thread-connection-unavailable')).toBeNull();
    expect(view.getByText('Ready to help.')).toBeTruthy();
    view.rerender(<ThreadView {...props} state={{ kind: 'offline' }} />);
    fireEvent.press(view.getByTestId('thread-connection-unavailable-saved'));
    view.rerender(<ThreadView {...props} state={{ kind: 'offline' }} connectionFailure={{ name: 'Other computer', scope: 'second' }} messages={[]} />);
    expect(view.getByTestId('thread-connection-unavailable')).toBeTruthy();
    expect(view.queryByTestId('thread-connection-unavailable-saved')).toBeNull();
  });

  it('preserves actionable pairing errors and a paused connection in the full failure page', () => {
    const onErrorAction = jest.fn();
    const props = createProps({
      connectionFailure: { name: 'Computer', scope: 'first' },
      state: { kind: 'error', code: 'pairing_expired', message: 'Pairing expired, pair again', actionLabel: 'Pair again' },
      onErrorAction,
    });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-connection-unavailable-retry'));
    expect(onErrorAction).toHaveBeenCalledWith(props.state);
    expect(view.queryByTestId('thread-screen-error')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState).toEqual({ disabled: true });
    view.rerender(<ThreadView {...props} state={{ kind: 'offline' }} connectionFailure={{ name: 'Computer', scope: 'first', message: 'Connection paused' }} />);
    expect(view.getByText('Connection paused')).toBeTruthy();
    expect(view.queryByText('Check your network and make sure the remote service is running.')).toBeNull();
  });

  it.each(['light', 'dark'] as const)('offers two editable choices on a writable empty %s thread', scheme => {
    mockScheme = scheme;
    mockReducedMotion = scheme === 'dark';
    const choose = jest.fn();
    const props = createProps({
      state: { kind: 'empty' }, messages: [], input: '', canSend: false, onChooseStarter: choose,
    });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    const content = view.getByTestId('thread-starter-space');
    if (mockReducedMotion) expect(content.props.entering).toBeUndefined();
    else expect(content.props.entering).toBeDefined();
    expect(view.getByText('Pick a suggestion to edit before sending.')).toBeTruthy();
    fireEvent.press(view.getByText('What can you help me with?'));
    expect(choose).toHaveBeenCalledWith('What can you help me with?');
    const next = view.getByTestId('thread-starter-1').props.onPress;
    view.rerender(<ThreadView {...props} input="My edits" />);
    act(() => next({}));
    expect(choose).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('thread-starter-0')).toBeNull();
    expect(view.getByTestId('thread-screen-timeline')).toBe(timeline);
    view.rerender(<ThreadView {...props} />);
    fireEvent.press(view.getByText('Help me make a plan'));
    expect(choose).toHaveBeenLastCalledWith('Help me make a plan');
    expect(props.onChangeInput).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it.each([true, false])('waits for the loader to leave before showing the empty hint or starters (choices %s)', choices => {
    jest.useFakeTimers();
    const props = createProps({
      state: { kind: 'loading' }, messages: [], input: '', onChooseStarter: choices ? jest.fn() : undefined,
    });
    const view = render(<ThreadView {...props} />);
    const input = view.getByTestId('thread-screen-composer-input');
    act(() => { jest.advanceTimersByTime(Motion.loadingGrace + 1); });
    view.rerender(<ThreadView {...props} state={{ kind: 'empty' }} />);
    expect(view.getByTestId('thread-history-loading', { includeHiddenElements: true })).toBeTruthy();
    expect(view.queryByTestId('thread-screen-empty', { includeHiddenElements: true })).toBeNull();
    expect(view.getByTestId('thread-screen-composer-input')).toBe(input);

    act(() => { jest.advanceTimersByTime(Motion.loadingExit + 1); });
    expect(view.queryByTestId('thread-history-loading', { includeHiddenElements: true })).toBeNull();
    expect(view.getByTestId('thread-screen-empty')).toBeTruthy();
    expect(Boolean(view.queryByTestId('thread-starter-0'))).toBe(choices);
    expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('leaves the empty hint when wrapped suggestions do not fit, then restores them on resize', () => {
    const props = createProps({ state: { kind: 'empty' }, messages: [], input: '', onChooseStarter: jest.fn() });
    const view = render(<ThreadView {...props} />);
    const pane = view.getByTestId('thread-starter-space');
    fireEvent(pane, 'layout', { nativeEvent: { layout: { height: 310 } } });
    fireEvent(view.getByTestId('thread-starter-content'), 'layout', { nativeEvent: { layout: { height: 260 } } });
    fireEvent(pane, 'layout', { nativeEvent: { layout: { height: 190 } } });
    expect(view.getByText('Start a conversation with Atlas')).toBeTruthy();
    expect(view.queryByTestId('thread-starter-0')).toBeNull();
    fireEvent(pane, 'layout', { nativeEvent: { layout: { height: 340 } } });
    expect(view.getByTestId('thread-starter-0')).toBeTruthy();
    expect(props.onChooseStarter).not.toHaveBeenCalled();
  });

  it('keeps suggestions out of restricted, busy, occupied, or interrupted chats', () => {
    const props = createProps({ state: { kind: 'empty' }, messages: [], input: '', onChooseStarter: jest.fn() });
    const view = render(<ThreadView {...props} />);
    const cases: Partial<ThreadViewProps>[] = [
      { input: ' ' }, { selectedSkill: <></> }, { keyboardVisible: true }, { voiceState: 'listening' },
      { pendingAttachments: [{ uri: 'file:///mine.png', base64: 'AA', mimeType: 'image/png' }] },
      { sendInFlight: true }, { questionPending: true }, { interactionAttention: 'approval' },
      { sendFailure: 'Error' }, { isRunning: true }, { onReviewRuntimeSettings: jest.fn() },
      { capabilities: { ...props.capabilities, chat: false } }, { readOnlyFooter: <></> },
      { sessionPreview: { hasHiddenHistory: false, onUpgrade: jest.fn(), onMain: jest.fn() } },
      { sessionKey: 'agent:atlas:cron:daily' }, { state: { kind: 'ready' } },
      { state: { kind: 'locked' } }, { state: { kind: 'offline' } }, { state: { kind: 'loading' } },
    ];
    for (const item of cases) {
      view.rerender(<ThreadView {...props} {...item} />);
      expect(view.queryByTestId('thread-starter-0')).toBeNull();
    }
    expect(props.onChooseStarter).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('only invites a first message in the empty conversation when it can be sent here', () => {
    const props = createProps({
      state: { kind: 'empty' }, messages: [], input: '', onChooseStarter: jest.fn(),
    });
    const view = render(<ThreadView {...props} />);
    expect(view.getByTestId('thread-starter-0')).toBeTruthy();
    const restricted: Partial<ThreadViewProps>[] = [
      { capabilities: { ...props.capabilities, chat: false } },
      { readOnlyFooter: <></> },
      { sessionPreview: { hasHiddenHistory: false, onUpgrade: jest.fn(), onMain: jest.fn() } },
      { sessionKey: 'agent:atlas:cron:daily' },
    ];
    for (const access of restricted) {
      view.rerender(<ThreadView {...props} {...access} />);
      expect(view.getByText('No messages yet')).toBeTruthy();
      expect(view.queryByText('Start a conversation with Atlas')).toBeNull();
      expect(view.queryByTestId('thread-starter-0')).toBeNull();
    }
    view.rerender(<ThreadView {...props} />);
    expect(view.queryByText('No messages yet')).toBeNull();
    expect(view.getByTestId('thread-starter-0')).toBeTruthy();
    expect(props.onChooseStarter).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('renders loading, empty, error, offline-cache, and locked permission states', () => {
    const loading = render(<ThreadView {...createProps({ state: { kind: 'loading' } })} />);
    expect(loading.getByTestId('thread-history-loading')).toBeTruthy();
    expect(loading.getByTestId('thread-history-loading').props.accessibilityRole).toBe('progressbar');
    expect(loading.queryAllByTestId(/thread-history-skeleton-/)).toHaveLength(0);
    loading.unmount();

    const empty = render(<ThreadView {...createProps({ state: { kind: 'empty' }, messages: [] })} />);
    expect(empty.getByTestId('thread-screen-empty')).toBeTruthy();
    expect(empty.getByText('Start a conversation with Atlas')).toBeTruthy();
    empty.unmount();

    const onErrorAction = jest.fn();
    const error = render(<ThreadView {...createProps({
      state: {
        kind: 'error',
        code: 'timeout',
        message: 'Connection timed out',
        actionLabel: 'Retry',
      },
      onErrorAction,
    })} />);
    expect(error.getByText('Connection timed out')).toBeTruthy();
    expect(error.getByText('Ready to help.')).toBeTruthy();
    fireEvent.press(error.getByTestId('thread-screen-error-action'));
    expect(onErrorAction).toHaveBeenCalledWith(expect.objectContaining({ code: 'timeout' }));
    error.unmount();

    const onRetry = jest.fn();
    const offline = render(<ThreadView {...createProps({
      state: { kind: 'offline' },
      onRetry,
    })} />);
    // The header pill states offline once; the floating capsule only carries the action.
    expect(offline.getAllByText('Offline · reconnecting')).toHaveLength(1);
    expect(offline.getByTestId('thread-screen-offline-action').props.accessibilityLabel)
      .toBe('Offline · reconnecting, Reconnect');
    expect(offline.getByText('Reconnect')).toBeTruthy();
    expect(offline.getByText('Ready to help.')).toBeTruthy();
    expect(offline.getByTestId('thread-screen-composer-input').props.editable).toBe(true);
    expect(offline.getByTestId('thread-screen-composer-primary').props.accessibilityState)
      .toEqual({ disabled: true });
    fireEvent.press(offline.getByTestId('thread-screen-offline-action'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    offline.unmount();

    const onOpenPaywall = jest.fn();
    const locked = render(<ThreadView {...createProps({
      state: { kind: 'locked' },
      onOpenPaywall,
    })} />);
    expect(locked.getByTestId('thread-screen-locked')).toBeTruthy();
    expect(locked.queryByTestId('thread-screen-composer')).toBeNull();
    fireEvent.press(locked.getByText('View Pro'));
    expect(onOpenPaywall).toHaveBeenCalledTimes(1);
  });

  it.each([
    'Model authentication failed. Sign in again on your computer.',
    'The model account has insufficient credits or quota.',
    'The model is rate limited. Try again shortly.',
    "The agent couldn't complete this reply. Please try again.",
    'Session reset',
    'Context compacted',
  ])('localizes cold or cached fixed system notices without rewriting conversation text: %s', (text) => {
    const translated = `localized:${text}`;
    const translation = jest.spyOn(require('react-i18next'), 'useTranslation').mockReturnValue({
      t: (key: string) => key === text ? translated : key,
    });
    try {
      const messages: UiMessage[] = [
        { id: 'historical-user', role: 'user', text },
        { id: 'historical-assistant', role: 'assistant', text },
        { id: 'codex-turn-error:cold-native-turn', role: 'system', text },
        { id: 'ordinary-system', role: 'system', text: 'Connection restored' },
      ];
      const view = render(<ThreadView {...createProps({ messages })} />);
      expect(view.getAllByText(translated)).toHaveLength(1);
      expect(view.getByTestId('thread-markdown-historical-assistant').props.markdown).toBe(text);
      const userText = view.getByTestId('thread-bubble-historical-user')
        .findAllByType(require('react-native').Text)
        .find(node => Array.isArray(node.props.children) && node.props.children[0] === text);
      // The inline metadata spacer is another child; the message itself is exact.
      expect(userText?.props.children[0]).toBe(text);
      expect(view.getByText('Connection restored')).toBeTruthy();
      expect(messages[2]).toEqual({ id: 'codex-turn-error:cold-native-turn', role: 'system', text });
      view.unmount();
    } finally {
      translation.mockRestore();
    }
  });

  it.each(['ready', 'empty'] as const)('offers a local older-history retry without auto-looping or disturbing the %s composer', kind => {
    const onRetryHistory = jest.fn();
    const props = createProps({ state: { kind }, messages: kind === 'empty' ? [] : [{ id: 'current', role: 'user', text: 'Keep reading' }],
      historyLoadMoreError: true, onRetryHistory });
    const view = render(<ThreadView {...props} />);
    expect(view.getByTestId('thread-screen-history-retry')).toBeTruthy();
    expect(view.getByText('Could not load older messages')).toBeTruthy();
    const retryLabel = 'Could not load older messages · Retry';
    expect(view.getByTestId('thread-screen-history-retry').props.accessibilityLabel).toBe(retryLabel);
    expect(view.getByTestId('thread-screen-timeline').props.refreshControl.props.accessibilityLabel).toBe(retryLabel);
    expect(view.getByTestId('thread-screen-timeline').props.onStartReached).toBeUndefined();
    fireEvent.press(view.getByTestId('thread-screen-history-retry'));
    expect(onRetryHistory).toHaveBeenCalledTimes(1);
    expect(props.onSend).not.toHaveBeenCalled();
    expect(props.onChangeInput).not.toHaveBeenCalled();
    view.rerender(<ThreadView {...props} loadingMoreHistory />);
    expect(view.getByTestId('thread-screen-timeline').props.refreshControl.props.accessibilityLabel).toBe('Load earlier messages');
    expect(view.getByTestId('thread-screen-history-retry').props.accessibilityLabel).toBe(props.copy.loadingHistory);
    view.rerender(<ThreadView {...props} historyLoadMoreError={false} />);
    expect(view.queryByTestId('thread-screen-history-retry')).toBeNull();
    act(() => {
      view.getByTestId('thread-screen-timeline').props.onScrollBeginDrag();
      view.getByTestId('thread-screen-timeline').props.onStartReached();
    });
    expect(props.onLoadMoreHistory).toHaveBeenCalledTimes(1);
  });

  it('routes header, composer, history, run, attachment, and approval interactions', () => {
    const onBack = jest.fn();
    const onOpenSessionPanel = jest.fn();
    const onOpenSettings = jest.fn();
    const onChangeInput = jest.fn();
    const onSend = jest.fn();
    const onOpenAddMenu = jest.fn();
    const onVoice = jest.fn();
    const onPasteFiles = jest.fn();
    const onPasteFailed = jest.fn();
    const onLoadMoreHistory = jest.fn();
    const onOpenAttachments = jest.fn();
    const onResolveApproval = jest.fn();
    const messages: UiMessage[] = [
      {
        id: 'approval-1',
        role: 'tool',
        text: '',
        approval: {
          id: 'request-1',
          command: 'npm test',
          expiresAtMs: Date.now() + 60_000,
          status: 'pending',
        },
      },
      {
        id: 'tool-1',
        role: 'tool',
        text: '',
        toolName: 'exec',
        toolStatus: 'running',
        toolArgs: '{"command":"npm test"}',
        toolDetail: 'Running tests',
        toolStartedAt: 100,
      },
      { id: 'system-1', role: 'system', text: 'Connection restored' },
      { id: 'assistant-1', role: 'assistant', text: 'Working now', streaming: true },
      { id: 'user-1', role: 'user', text: '', imageUris: ['file://one.jpg'] },
    ];
    const view = render(<ThreadView {...createProps({
      messages,
      onBack,
      onOpenSessionPanel,
      onOpenSettings,
      onChangeInput,
      onSend,
      onOpenAddMenu,
      onVoice,
      onPasteFiles,
      onPasteFailed,
      onLoadMoreHistory,
      onOpenAttachments,
      onResolveApproval,
    })} />);

    expect(view.getByTestId('thread-markdown-assistant-1').props.streamingAnimation).toBe(true);
    // No synthetic cursor: the native tail fade is the only streaming signal.
    expect(view.queryByTestId(
      'thread-stream-cursor-assistant-1',
      { includeHiddenElements: true },
    )).toBeNull();

    fireEvent.press(view.getByTestId('thread-screen-back'));
    fireEvent.press(view.getByTestId('thread-screen-header-pill'));
    fireEvent.press(view.getByTestId('thread-screen-sessions'));
    fireEvent.changeText(view.getByTestId('thread-screen-composer-input'), 'New draft');
    const pastedFile = {
      uri: 'file:///tmp/pasted.pdf',
      fileName: 'pasted.pdf',
      fileSize: 512,
      type: 'application/pdf',
    };
    fireEvent(view.getByTestId('thread-screen-composer-input'), 'paste', null, [pastedFile]);
    fireEvent(view.getByTestId('thread-screen-composer-input'), 'paste', 'native error', []);
    fireEvent.press(view.getByTestId('thread-screen-composer-add'));
    expect(view.queryByTestId('thread-screen-composer-voice')).toBeNull();
    fireEvent.press(view.getByTestId('thread-screen-composer-primary'));
    view.getByTestId('thread-screen-timeline').props.onScrollBeginDrag();
    view.getByTestId('thread-screen-timeline').props.onStartReached();
    fireEvent.press(view.getByTestId('thread-receipt-assistant-1'));
    fireEvent.press(view.getByTestId('thread-run-tool-1'));
    fireEvent.press(view.getByLabelText('Photo 1 of 1'));
    fireEvent.press(view.getByTestId('thread-approval-approval-1-primary'));
    fireEvent(view.getByTestId('thread-approval-approval-1-primary'), 'longPress');
    expect(onResolveApproval.mock.calls).toEqual([['request-1', 'allow-once']]);
    fireEvent.press(view.getByTestId('approval-always-confirm'));
    fireEvent.press(view.getByTestId('thread-approval-approval-1-secondary'));

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onOpenSessionPanel).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onChangeInput).toHaveBeenCalledWith('New draft');
    expect(onPasteFiles).toHaveBeenCalledWith([pastedFile]);
    expect(onPasteFailed).toHaveBeenCalledTimes(1);
    expect(onOpenAddMenu).toHaveBeenCalledTimes(1);
    const emptyComposer = render(<ThreadView {...createProps({ input: '', onVoice })} />);
    fireEvent.press(emptyComposer.getByTestId('thread-screen-composer-voice'));
    expect(onVoice).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onLoadMoreHistory).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('thread-tool-detail').props).toMatchObject({
      name: 'exec',
      status: 'running',
      args: '{"command":"npm test"}',
      detail: 'Running tests',
      startedAtMs: 100,
    });
    expect(onOpenAttachments).toHaveBeenCalledWith(messages[4], 0);
    expect(onResolveApproval.mock.calls).toEqual([
      ['request-1', 'allow-once'],
      ['request-1', 'allow-always'],
      ['request-1', 'deny'],
    ]);
  });

  it('invites a note after a quote without hiding the active voice state', () => {
    const props = createProps({ input: '', quotedReply: <></>, onVoice: jest.fn() });
    const view = render(<ThreadView {...props} />);
    const placeholder = () => view.getByTestId('thread-screen-composer-input').props.placeholder;
    expect(placeholder()).toBe('Add a comment…');
    expect(view.getByTestId('thread-screen-composer-voice-input-target').props.pointerEvents).toBe('auto');
    view.rerender(<ThreadView {...props} voiceState="listening" />);
    expect(view.getByText('Listening…')).toBeTruthy();
    expect(view.getByTestId('thread-screen-composer-input', { includeHiddenElements: true }).props.placeholder).toBe('Listening…');
    view.rerender(<ThreadView {...props} quotedReply={undefined} />);
    expect(placeholder()).toBe('Type or hold to talk');
    view.rerender(<ThreadView {...props} quotedReply={undefined} onVoice={undefined} />);
    expect(placeholder()).toBe('Message');
  });

  it('shows dictation progress in the composer and keeps a stop control while listening', () => {
    const onVoice = jest.fn();
    const level = { value: 0.5 } as SharedValue<number>;
    // Listening is the first dictation state; the microphone starts behind it without a preparing state.
    const view = render(<ThreadView {...createProps({ input: '', onVoice, voiceState: 'listening', voiceLevel: level })} />);
    expect(view.getByText('Listening…')).toBeTruthy();
    expect(view.queryByText('Preparing voice input…')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-voice').props.accessibilityState.busy).toBe(false);

    view.rerender(<ThreadView {...createProps({ input: 'Dictated draft', onVoice, voiceState: 'listening', voiceLevel: level })} />);
    const input = view.getByTestId('thread-screen-composer-input', { includeHiddenElements: true });
    expect(view.getByText('Listening…')).toBeTruthy();
    expect(input.props.editable).toBe(false);
    expect(view.queryByTestId('thread-screen-composer-primary')).toBeNull();
    fireEvent.press(view.getByTestId('thread-screen-composer-voice-stop'));
    expect(onVoice).toHaveBeenCalledTimes(1);

    view.rerender(<ThreadView {...createProps({ input: 'Dictated draft', onVoice, voiceState: 'transcribing', voiceLevel: level })} />);
    expect(view.getByTestId('thread-screen-composer-voice').props.accessibilityState.busy).toBe(true);
    expect(view.queryByTestId('thread-screen-composer-voice-stop')).toBeNull();

    view.rerender(<ThreadView {...createProps({ input: 'Dictated draft', onVoice, voiceState: 'idle', voiceLevel: level })} />);
    expect(view.getByTestId('thread-screen-composer-input').props.placeholder).toBe('Message');
    expect(view.getByTestId('thread-screen-composer-input').props.editable).toBe(true);
    expect(view.queryByTestId('thread-screen-composer-voice-stop')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-primary')).toBeTruthy();

    // Without a voice handler the state is ignored and the ordinary placeholder stays.
    view.rerender(<ThreadView {...createProps({ input: '', onVoice: undefined, voiceState: 'listening' })} />);
    expect(view.getByTestId('thread-screen-composer-input').props.placeholder).toBe('Message');
    expect(view.queryByTestId('thread-screen-composer-voice-stop')).toBeNull();
  });

  it('renders pair requests behind pairRequests without the exec long-press action', () => {
    const onResolveApproval = jest.fn();
    const view = render(<ThreadView {...createProps({
      messages: [
        {
          id: 'pair-device',
          role: 'system',
          text: '',
          approval: {
            kind: 'pair',
            id: 'device-request',
            target: 'device',
            displayName: 'Lucy’s iPhone',
            platform: 'ios',
            receivedAtMs: 100,
            status: 'pending',
          },
        },
        {
          id: 'pair-node',
          role: 'system',
          text: '',
          approval: {
            kind: 'pair',
            id: 'node-request',
            target: 'node',
            displayName: null,
            platform: null,
            receivedAtMs: 101,
            status: 'pending',
          },
        },
      ],
      onResolveApproval,
    })} />);

    expect(view.getByText('Lucy’s iPhone')).toBeTruthy();
    expect(view.getByText('Node')).toBeTruthy();
    expect(view.getAllByText(copy.pairApprovalDetail)).toHaveLength(2);
    const allow = view.getByTestId('thread-approval-pair-device-primary');
    expect(allow.props.onLongPress).toBeUndefined();
    fireEvent.press(allow);
    fireEvent.press(view.getByTestId('thread-approval-pair-node-secondary'));
    expect(onResolveApproval.mock.calls).toEqual([
      ['device-request', 'approve', 'device'],
      ['node-request', 'reject', 'node'],
    ]);

    view.rerender(<ThreadView {...createProps({
      capabilities: { ...CAPABILITY_MATRIX.openclaw, pairRequests: false },
      messages: [{
        id: 'pair-hidden',
        role: 'system',
        text: '',
        approval: {
          kind: 'pair',
          id: 'hidden',
          target: 'device',
          displayName: 'Hidden phone',
          platform: null,
          receivedAtMs: 102,
          status: 'pending',
        },
      }],
    })} />);
    expect(view.queryByTestId('thread-approval-pair-hidden')).toBeNull();
  });

  it('shows a low-sensitivity retry message and keeps failed pair requests actionable', () => {
    const onResolveApproval = jest.fn();
    const view = render(<ThreadView {...createProps({
      messages: [{
        id: 'pair-failed',
        role: 'system',
        text: '',
        approval: {
          kind: 'pair',
          id: 'failed-request',
          target: 'device',
          displayName: 'Lucy’s iPhone',
          platform: 'ios',
          receivedAtMs: 103,
          status: 'pending',
          resolutionError: true,
        },
      }],
      onResolveApproval,
    })} />);

    expect(view.getByText('Could not update this request. Try again.')).toBeTruthy();
    const allow = view.getByTestId('thread-approval-pair-failed-primary');
    expect(allow.props.accessibilityState).toEqual({ disabled: false, busy: false });
    fireEvent.press(allow);
    expect(onResolveApproval).toHaveBeenCalledWith('failed-request', 'approve', 'device');
  });

  it('renders compaction as a temporary system event row', () => {
    const view = render(<ThreadView {...createProps({
      compactionNotice: 'Compacting context...',
    })} />);
    expect(view.getByTestId('thread-screen-compaction')).toBeTruthy();
    expect(view.getByText('Compacting context...')).toBeTruthy();

    view.rerender(<ThreadView {...createProps({ compactionNotice: null })} />);
    expect(view.queryByTestId('thread-screen-compaction')).toBeNull();
  });

  it('keeps avatar initials scoped to the agent when the header decorates a sub-session name', () => {
    const view = render(<ThreadView {...createProps({
      agentName: 'Atlas Agent',
      sessionTitle: 'Research',
      isMainSession: false,
    })} />);

    expect(view.getByText('Atlas Agent · Research')).toBeTruthy();
    expect(view.getByTestId('thread-screen-header-pill-avatar').props.accessibilityLabel)
      .toBe('Atlas Agent');
  });

  it('names a product Agent by its computer and shortens it before the session title', () => {
    const view = render(<ThreadView {...createProps({
      agentName: 'Codex · Lucy的Mac mini',
      agentPlatform: 'codex',
      sessionTitle: '修复 Claude 当前模型读取',
      isMainSession: false,
    })} />);

    // A 393-point window leaves the title line 201 points: the computer keeps 40% of it.
    expect(view.getByText('Lucy的M… · 修复 Claude 当前模型读取')).toBeTruthy();
    expect(view.getByTestId('thread-screen-header-pill-avatar').props.accessibilityLabel)
      .toBe('Codex · Lucy的Mac mini');
    // The Thread's own width decides, as in a split workspace.
    fireEvent(view.getByTestId('thread-screen'), 'layout', { nativeEvent: { layout: { width: 440, height: 956 } } });
    expect(view.getByText('Lucy的Mac… · 修复 Claude 当前模型读取')).toBeTruthy();
  });

  it('replaces session content without overlapping fade layers', () => {
    const view = render(<ThreadView {...createProps({ sessionKey: 'session-a' })} />);
    for (const sessionKey of ['session-b', 'session-a', 'session-b']) {
      view.rerender(<ThreadView {...createProps({ sessionKey })} />);
      const content = view.getByTestId('thread-screen-session-content');
      expect(content.props.entering).toBeUndefined();
      expect(content.props.exiting).toBeUndefined();
      expect(view.getAllByTestId('thread-screen-timeline')).toHaveLength(1);
    }
  });

  it('leaves initial Markdown placement to FlashList and coalesces later measurements', () => {
    jest.useFakeTimers();
    const message: UiMessage = { id: 'table', role: 'assistant', text: '| City | Weather |\n|---|---|\n| Hangzhou | Sunny |' };
    const view = render(<ThreadView {...createProps({ messages: [message] })} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    const markdown = view.getByTestId('thread-markdown-table');
    mockScrollToEnd.mockClear();
    for (const height of [200, 540, 520, 600]) {
      act(() => {
        timeline.props.onLayout({ nativeEvent: { layout: { height: 800 } } });
        timeline.props.onContentSizeChange(400, height);
      });
    }
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    expect(timeline.props.maintainVisibleContentPosition).toBeUndefined();
    fireEvent(timeline, 'load', { elapsedTimeInMs: 10 });
    for (const height of [1000, 1540, 1520, 1600]) fireEvent(timeline, 'contentSizeChange', 400, height);
    fireEvent(timeline, 'layout', { nativeEvent: { layout: { height: 700 } } });
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(20));
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    fireEvent(timeline, 'contentSizeChange', 400, 1600);
    fireEvent(timeline, 'layout', { nativeEvent: { layout: { height: 700 } } });
    act(() => jest.advanceTimersByTime(20));
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('thread-markdown-table')).toBe(markdown);
    expect(markdown.props.streamingAnimation).toBe(false);
  });

  it('keeps the native table mounted when authoritative history replaces its cache row', () => {
    const cached: UiMessage = { id: 'cached-table', renderKey: 'table-row', historyMessageId: 'server-table', role: 'assistant', text: '| City | Weather |\n|---|---|\n| Hangzhou | Sunny |' };
    const props = createProps({ messages: [cached] });
    const view = render(<ThreadView {...props} />);
    const markdown = view.getByTestId('thread-markdown-cached-table');
    const canonical = { ...cached, id: 'canonical-table', renderKey: undefined, text: cached.text.replace('Sunny', 'Cloudy') };
    view.rerender(<ThreadView {...props} messages={preserveHydratedMessageKeys([cached], [canonical])} />);
    expect(view.getByTestId('thread-markdown-canonical-table')).toBe(markdown);
    expect(markdown.props.markdown).toContain('Cloudy');
    expect(view.getAllByTestId(/^thread-markdown-/)).toHaveLength(1);
  });

  it.each([[12, 24], [1, 8]])('never paints assistant %s inside a recycled row for assistant %s while native parsing waits', (oldNumber, nextNumber) => {
    mockNativeMarkdownDeferred = true;
    const oldMessage: UiMessage = { id: `assistant-${oldNumber}`, role: 'assistant', text: `QA_HIST_${oldNumber}` };
    const nextMessage: UiMessage = { id: `assistant-${nextNumber}`, role: 'assistant', text: `QA_HIST_${nextNumber}` };
    const messages = [oldMessage, nextMessage];
    // FlashList first lays out the prepended page at its old offset, then
    // reuses that same holder for the restored reading window. Both messages
    // stay in data; only the engaged window changes.
    mockRecycledTimelineMessageId = oldMessage.id;
    const props = createProps({ messages });
    const view = render(<ThreadView {...props} />);
    act(() => mockNativeMarkdownJobs.splice(0).forEach(job => job()));
    expect(view.getByText(oldMessage.text)).toBeTruthy();
    const oldNative = view.getByTestId(`thread-markdown-${oldMessage.id}`);
    mockRecycledTimelineMessageId = nextMessage.id;
    view.rerender(<ThreadView {...props} messages={[...messages]} />);
    const nextNative = view.getByTestId(`thread-markdown-${nextMessage.id}`);
    expect(view.queryByText(oldMessage.text)).toBeNull();
    expect(nextNative).not.toBe(oldNative);
    act(() => mockNativeMarkdownJobs.splice(0).forEach(job => job()));
    expect(view.getByText(nextMessage.text)).toBeTruthy();
    view.unmount();
  });

  it('keeps native parser identity across same-message stream completion and history aliases', () => {
    mockNativeMarkdownDeferred = true;
    const stream: UiMessage = { id: 'stream-native', historyMessageId: 'native-reply', renderKey: 'stable-reply', role: 'assistant', text: 'First words', streaming: true };
    mockRecycledTimelineMessageId = stream.id;
    const props = createProps({ messages: [stream], isRunning: true });
    const view = render(<ThreadView {...props} />);
    act(() => mockNativeMarkdownJobs.splice(0).forEach(job => job()));
    const native = view.getByTestId(`thread-markdown-${stream.id}`);
    const final = { ...stream, id: 'final-native', text: 'First words complete', streaming: false };
    mockRecycledTimelineMessageId = final.id;
    view.rerender(<ThreadView {...props} messages={[final]} isRunning={false} />);
    expect(view.getByTestId(`thread-markdown-${final.id}`)).toBe(native);
    act(() => mockNativeMarkdownJobs.splice(0).forEach(job => job()));
    expect(view.getByText(final.text)).toBeTruthy();
    const history = { ...final, id: 'history-native', renderKey: undefined };
    mockRecycledTimelineMessageId = history.id;
    view.rerender(<ThreadView {...props} messages={preserveHydratedMessageKeys([final], [history])} isRunning={false} />);
    expect(view.getByTestId(`thread-markdown-${history.id}`)).toBe(native);
    expect(view.getByText(history.text)).toBeTruthy();
    view.unmount();
  });

  it.each(['drag', 'session', 'composer', 'unmount'])('cancels a pending layout correction on %s', (action) => {
    jest.useFakeTimers();
    const tool: UiMessage = { id: 'tool', role: 'tool', text: '', toolName: 'bash', toolStatus: 'success' };
    const props = createProps({ input: 'First\nSecond\nThird', messages: [tool, { ...tool, id: 'other-tool' }] });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    fireEvent(timeline, 'load', { elapsedTimeInMs: 10 });
    mockScrollToEnd.mockClear();
    fireEvent(timeline, 'contentSizeChange', 400, 2000);
    if (action === 'drag') fireEvent(timeline, 'scrollBeginDrag');
    if (action === 'session') view.rerender(<ThreadView {...props} sessionKey="another-session" />);
    if (action === 'composer') fireEvent.press(view.getByTestId('thread-screen-composer-expand'));
    if (action === 'unmount') view.unmount();
    act(() => jest.advanceTimersByTime(20));
    expect(mockScrollToEnd).not.toHaveBeenCalled();
  });

  it('renders dated subagent and Cron cards without treating tool details as sessions', () => {
    const onOpenRunSession = jest.fn();
    const onOpenCronRun = jest.fn();
    const onOpenRunLogs = jest.fn();
    const newer = new Date(2026, 8, 5, 11).getTime();
    const older = new Date(2026, 8, 4, 23).getTime();
    const view = render(<ThreadView {...createProps({
      locale: 'en-US',
      messages: [{
        id: 'tool-details',
        role: 'tool',
        text: '',
        timestampMs: newer + 1,
        toolName: 'read',
        toolStatus: 'success',
        toolDetail: 'package.json',
      }],
      runCards: [
        {
          id: 'agent:atlas:subagent:worker',
          kind: 'subagent',
          sessionKey: 'agent:atlas:subagent:worker',
          agentId: 'atlas',
          title: 'Release worker',
          status: 'streaming',
          statusLabel: 'Running',
          timeLabel: '11:00 AM',
          updatedAt: newer,
        },
        {
          id: 'nightly-run',
          kind: 'cron',
          sessionKey: 'agent:atlas:cron:nightly',
          jobId: 'nightly',
          agentId: 'atlas',
          title: 'Nightly report',
          status: 'failed',
          statusLabel: 'Failed',
          timeLabel: '11:00 PM',
          updatedAt: older,
          canOpenLogs: true,
          cronRun: { ts: older, jobId: 'nightly', action: 'finished', status: 'error', sessionKey: 'agent:atlas:cron:nightly' },
        },
        {
          id: 'hermes-digest-run',
          kind: 'cron',
          jobId: 'hermes-digest',
          agentId: 'atlas',
          title: 'Hermes digest',
          status: 'succeeded',
          statusLabel: 'Succeeded',
          timeLabel: '10:55 AM',
          updatedAt: newer - 300_000,
        },
      ],
      onOpenRunSession,
      onOpenCronRun,
      onOpenRunLogs,
    })} />);

    expect(view.getByTestId(
      'thread-subagent-run-agent:atlas:subagent:worker-detail',
    ).props.children).toEqual(expect.arrayContaining(['11:00 AM']));
    // Scheduled results are one quiet line per day; a single run opens its result directly.
    fireEvent.press(view.getByTestId('thread-cron:hermes-digest-run'));
    expect(view.getByTestId('thread-run-result')).toBeTruthy();
    expect(view.getAllByTestId(/^thread-date:/)).toHaveLength(3);
    // Only the failure's own word is red.
    expect(flattenStyle(view.getByText('Failed').props.style))
      .toMatchObject({ color: buildTheme('light', 'light', builtInAccents.iceBlue).colors.bad });

    fireEvent.press(view.getByTestId('thread-subagent-run-agent:atlas:subagent:worker'));
    expect(onOpenRunSession).toHaveBeenCalledWith(
      'agent:atlas:subagent:worker',
      'atlas',
      'subagent',
    );

    // A Cron card with its run record opens the execution record, never a thread
    // (owner decision 2026-09-19); the record sheet decides whether a session opens.
    // A failed run keeps its ways forward, so its line opens the sheet first.
    const pressInRuns = (testID: string) => {
      fireEvent.press(view.getByTestId('thread-cron:nightly-run'));
      const { onAfterClose } = view.getByTestId('thread-cron-runs').props;
      expect(view.queryByTestId('thread-cron-rerun')).toBeNull();
      fireEvent.press(view.getByTestId(testID));
      expect(view.queryByTestId('thread-cron-runs')).toBeNull();
      act(() => onAfterClose());
    };
    pressInRuns('thread-cron-run-nightly-run');
    expect(onOpenCronRun).toHaveBeenCalledWith(expect.objectContaining({
      id: 'nightly-run',
      cronRun: expect.objectContaining({ jobId: 'nightly' }),
    }));
    expect(onOpenRunSession).toHaveBeenCalledTimes(1);

    fireEvent.press(view.getByTestId('thread-receipt:tool-details-chip'));
    fireEvent.press(view.getByTestId('thread-run-tool-details'));
    expect(view.getByTestId('thread-tool-detail').props.detail).toBe('package.json');
    expect(onOpenRunSession).toHaveBeenCalledTimes(1);

    // There is no Run again without the backend's run.
    pressInRuns('thread-cron-logs');
    expect(onOpenRunLogs).toHaveBeenCalledWith('nightly', 'atlas');
  });

  it('folds a day\'s scheduled results into one line and runs a failed task again from its sheet', async () => {
    const onRerunCron = jest.fn<Promise<unknown>, [ThreadRunCard]>().mockResolvedValue(undefined);
    const day = new Date(2026, 8, 5).getTime();
    const run = (id: string, hour: number, status: ThreadRunCard['status']): ThreadRunCard => ({
      id, kind: 'cron', jobId: id, agentId: 'atlas', title: id, status, runnable: true,
      statusLabel: status === 'failed' ? 'Failed' : 'Succeeded', timeLabel: `${hour}:00`, updatedAt: day + hour * 3_600_000,
    });
    const view = render(<ThreadView {...createProps({
      messages: [{ id: 'reply', role: 'assistant', text: 'Morning', timestampMs: day + 6 * 3_600_000 }],
      runCards: [run('release-duty', 11, 'failed'), run('guard', 8, 'succeeded'), run('daily', 7, 'succeeded')],
      onRerunCron,
    })} />);
    const keys = view.getByTestId('thread-screen-timeline').props.data.map((row: { key: string }) => row.key);
    // Three results hours apart share one line under one day label.
    expect(keys.filter((key: string) => key.startsWith('cron:'))).toEqual(['cron:daily']);
    fireEvent.press(view.getByTestId('thread-cron:daily'));
    expect(['daily', 'guard', 'release-duty'].map((id) => view.getByTestId(`thread-cron-run-${id}`))).toHaveLength(3);
    expect(view.queryByTestId('thread-cron-logs')).toBeNull();
    await act(async () => { fireEvent.press(view.getByTestId('thread-cron-rerun')); });
    expect(onRerunCron).toHaveBeenCalledWith(expect.objectContaining({ id: 'release-duty' }));
    expect(view.getByTestId('thread-cron-rerun').props.accessibilityState).toEqual({ disabled: true, busy: false });
    expect(view.getByText('Run started')).toBeTruthy();
  });

  it('names the scheduled task under a message it delivered, and nothing under the others', () => {
    const now = new Date(2026, 8, 5, 8).getTime();
    const view = render(<ThreadView {...createProps({
      messages: [
        { id: 'plain', role: 'assistant', text: 'You asked, so here is the answer.', timestampMs: now + 120_000 },
        { id: 'delivered', role: 'assistant', text: 'Two meetings and one parcel today.', timestampMs: now + 60_000 },
      ],
      runCards: [{ id: 'run', kind: 'cron', jobId: 'briefing', agentId: 'atlas', title: 'Briefing', status: 'succeeded',
        statusLabel: 'Succeeded', timeLabel: '8:00', updatedAt: now, summary: 'Two meetings and one parcel today.' }],
    })} />);
    expect(view.getByTestId('thread-origin-delivered').props.numberOfLines).toBe(1);
    expect(view.queryByTestId('thread-origin-plain')).toBeNull();
  });

  describe('a lost connection', () => {
    const notice = { status: 'Computer is offline', line: 'Computer is offline · Last seen 22:14', steps: ['Wake it', 'Restart Clawket'] };
    const young = { notice: null, status: null };

    it('stays silent while it is young, then says why once above a working composer', () => {
      const onRetry = jest.fn();
      const base = createProps({ state: { kind: 'reconnecting' }, canSend: true, onRetry });
      const view = render(<ThreadView {...base} outage={young} />);
      expect(view.queryByTestId('thread-screen-outage')).toBeNull();
      expect(view.queryByText('Reconnecting…')).toBeNull();
      expect(view.getByText('Ready to help.')).toBeTruthy();

      view.rerender(<ThreadView {...base} state={{ kind: 'offline' }} outage={{ notice, status: notice.status }}
        connectionFailure={{ scope: 'one', name: 'Computer' }} />);
      expect(view.getByTestId('thread-screen-outage').props.accessibilityLabel).toBe(notice.line);
      expect(view.getByText(notice.status)).toBeTruthy();
      // The history stays; neither the page card nor the floating pill repeats it.
      expect(view.getByText('Ready to help.')).toBeTruthy();
      expect(view.queryByTestId('thread-connection-unavailable')).toBeNull();
      expect(view.queryByTestId('thread-screen-offline')).toBeNull();
      expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(false);

      fireEvent.press(view.getByTestId('thread-screen-outage'));
      const { onAfterClose } = view.getByTestId('outage-sheet').props;
      expect(view.getByText('Wake it')).toBeTruthy();
      fireEvent.press(view.getByTestId('outage-sheet-retry'));
      act(() => onAfterClose());
      expect(onRetry).toHaveBeenCalledTimes(1);

      view.rerender(<ThreadView {...base} state={{ kind: 'ready' }} outage={null} />);
      expect(view.queryByTestId('thread-screen-outage')).toBeNull();
    });
  });

  describe('the first minute', () => {
    const empty = () => createProps({ messages: [], runCards: [], state: { kind: 'empty' }, input: '' });

    it('sends a starter with one tap, once', () => {
      const onSendStarter = jest.fn();
      const view = render(<ThreadView {...empty()} firstMinute="new" onSendStarter={onSendStarter} onChooseStarter={jest.fn()} />);
      expect(view.queryByTestId('thread-starters')).toBeNull();
      fireEvent.press(view.getByTestId('thread-assistant-starter-1'));
      fireEvent.press(view.getByTestId('thread-assistant-starter-1'));
      expect(onSendStarter).toHaveBeenCalledTimes(1);
      expect(onSendStarter).toHaveBeenCalledWith('Send me a morning briefing every day at 8', expect.any(Function));
    });

    it.each(['loading', 'over'] as const)('offers nothing when it is %s', firstMinute => {
      const view = render(<ThreadView {...empty()} firstMinute={firstMinute} onSendStarter={jest.fn()} onChooseStarter={jest.fn()} />);
      expect(view.queryByTestId('thread-assistant-starters')).toBeNull();
      expect(view.queryByTestId('thread-starters')).toBeNull();
    });
  });

  it('reads a scheduled run session without a composer', () => {
    // The stable cron session behind "View full conversation" is a transcript to read,
    // not a conversation to continue (owner decision 2026-09-19).
    const cron = render(<ThreadView {...createProps({ sessionKey: 'agent:atlas:cron:nightly', isMainSession: false })} />);
    expect(cron.queryByTestId('thread-screen-composer-region')).toBeNull();
    cron.unmount();
    const main = render(<ThreadView {...createProps({ sessionKey: 'agent:atlas:main' })} />);
    expect(main.getByTestId('thread-screen-composer-region')).toBeTruthy();
  });

  it('binds the controller composer handle to the canonical input', () => {
    const composerRef = React.createRef<ComposerHandle>();
    const onChangeInput = jest.fn();
    const view = render(<ThreadView {...createProps({ composerRef, onChangeInput })} />);

    expect(composerRef.current).toEqual(expect.objectContaining({
      focus: expect.any(Function),
      blur: expect.any(Function),
      clear: expect.any(Function),
    }));
    act(() => composerRef.current?.clear());
    expect(onChangeInput).toHaveBeenCalledWith('');
    expect(view.getByTestId('thread-screen-composer-input')).toBeTruthy();
  });

  it('renders assistant Markdown with shared styles and routes links through chat Markdown', () => {
    const { Linking } = require('react-native');
    const view = render(<ThreadView {...createProps({
      messages: [
        {
          id: 'assistant-markdown',
          role: 'assistant',
          text: '**Ready** — [open docs](https://example.com/docs)',
        },
        {
          id: 'user-plain',
          role: 'user',
          text: '**Keep this literal**',
        },
      ],
    })} />);

    const markdown = view.getByTestId('thread-markdown-assistant-markdown');
    expect(markdown.props).toMatchObject({
      flavor: 'github',
      markdown: '**Ready** — [open docs](https://example.com/docs)',
      // A long press in the list belongs to the message actions; text is selected on the lifted clone.
      selectable: false,
      streamingAnimation: false,
    });
    expect(markdown.props.markdownStyle.paragraph.fontSize).toBe(FontSize.body);
    expect(view.queryByTestId('thread-markdown-user-plain')).toBeNull();

    act(() => markdown.props.onLinkPress({ url: 'https://example.com/docs' }));
    expect(Linking.openURL).toHaveBeenCalledWith('https://example.com/docs');
  });

  it.each(['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'local-model'] as const)(
    'folds only user text on %s, retaining attachments, delivery metadata and the native full message', backend => {
      const message: UiMessage = { id: 'long-prompt', renderKey: 'local-prompt', role: 'user', text: 'A wrapped long prompt. '.repeat(100), timestampMs: 1_700_000_000_000,
        imageUris: ['file://photo.jpg'], fileAttachments: [{ uri: 'file://notes.txt', fileName: 'notes.txt', mimeType: 'text/plain' }] };
      const props = createProps({ capabilities: { ...CAPABILITY_MATRIX[backend] }, messages: [message, { id: 'long-reply', role: 'assistant', text: message.text }] });
      const view = render(<ThreadView {...props} />);
      fireEvent(view.getByTestId('user-message-measure-local-prompt', { includeHiddenElements: true }), 'textLayout', { nativeEvent: { lines: new Array(7).fill({}) } });
      expect(view.getByTestId('user-message-text-local-prompt').props.numberOfLines).toBe(6);
      expect(view.getByTestId('thread-meta-long-prompt')).toBeTruthy();
      expect(view.getByTestId('thread-file-long-prompt-0')).toBeTruthy();
      expect(view.getByTestId('thread-attachments-long-prompt')).toBeTruthy();
      expect(view.getByTestId('thread-markdown-long-reply').props.markdown).toBe(message.text);
      expect(props.messages[0].text).toBe(message.text);
      fireEvent.press(view.getByTestId('user-message-toggle-local-prompt'), { stopPropagation: jest.fn() });
      expect(view.getByTestId('user-message-text-local-prompt').props.numberOfLines).toBeUndefined();
      view.rerender(<ThreadView {...props} messages={[{ ...message, id: 'backend-echo' }, props.messages[1]]} />);
      expect(view.getByTestId('user-message-text-local-prompt').props.numberOfLines).toBeUndefined();
      view.unmount();
    },
  );

  it('offers the native quote action only on a selectable lifted answer', () => {
    mockRenderMessageClone = true;
    const message: UiMessage = { id: 'selected', role: 'assistant', text: 'First. Selected. Last.' };
    const messageActions = { onCopy: jest.fn(), onQuote: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const view = render(<ThreadView {...createProps({ messages: [message], messageActions })} />);
    expect(view.getByTestId('thread-markdown-selected').props.contextMenuItems).toBeUndefined();
    fireEvent(view.getByTestId('thread-message-selected'), 'longPress');
    const overlay = view.getByTestId('thread-message-actions');
    const lifted = within(overlay).getByTestId('thread-markdown-selected');
    expect(lifted.props.selectable).toBe(true);
    expect(lifted.props.contextMenuItems).toHaveLength(1);
    expect(lifted.props.contextMenuItems[0].text).toBe('Quote selection');
    act(() => lifted.props.contextMenuItems[0].onPress({ text: 'Selected.', selection: { start: 7, end: 16 } }));
    expect(messageActions.onQuote).toHaveBeenCalledWith(message, 'Selected.');
    expect(messageActions.onCopy).not.toHaveBeenCalled();
    view.unmount();
  });

  it('keeps the lifted user clone in the current disclosure state, with full-text actions and accessible expansion', () => {
    mockRenderMessageClone = true;
    const message: UiMessage = { id: 'long-lift', role: 'user', text: 'Full original prompt. '.repeat(100) };
    const messageActions = { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const view = render(<ThreadView {...createProps({ messages: [message], messageActions })} />);
    fireEvent(view.getByTestId('user-message-measure-long-lift', { includeHiddenElements: true }), 'textLayout', { nativeEvent: { lines: new Array(7).fill({}) } });
    expect(view.getByTestId('thread-message-long-lift').props.accessible).toBe(false);
    fireEvent(view.getByTestId('user-message-text-long-lift'), 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } });
    let overlay = view.getByTestId('thread-message-actions');
    expect(within(overlay).getByTestId('user-message-text-long-lift').props.numberOfLines).toBe(6);
    expect(within(overlay).getByTestId('user-message-text-long-lift').props.selectable).toBe(true);
    expect(overlay.props.message.text).toBe(message.text);
    act(() => overlay.props.onClosed());
    fireEvent.press(view.getByTestId('user-message-toggle-long-lift'), { stopPropagation: jest.fn() });
    fireEvent(view.getByTestId('thread-message-long-lift'), 'longPress');
    overlay = view.getByTestId('thread-message-actions');
    expect(within(overlay).getByTestId('user-message-text-long-lift').props.numberOfLines).toBeUndefined();
    expect(within(overlay).getByTestId('user-message-toggle-long-lift').props.disabled).toBe(true);
    view.unmount();
  });

  it('routes a reply swipe to the quote action and suspends it while a message is lifted', () => {
    const message: UiMessage = { id: 'swipe', role: 'assistant', text: 'Bring a jacket' };
    const messageActions = { onQuote: jest.fn(), onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const props = createProps({ messages: [message], messageActions });
    const view = render(<ThreadView {...props} />);
    fireEvent(view.getByTestId('swipe-reply-swipe'), 'swipe');
    expect(messageActions.onQuote).toHaveBeenCalledWith(message);
    expect(messageActions.onShare).not.toHaveBeenCalled();
    fireEvent(view.getByTestId('thread-message-swipe'), 'longPress');
    expect(view.getByTestId('thread-message-actions')).toBeTruthy();
    expect(view.getByTestId('swipe-reply-swipe').props.onSwipe).toBeUndefined();
    expect(messageActions.onQuote).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('pauses automatic bottom following before the reader expands a prompt', () => {
    jest.useFakeTimers();
    const message: UiMessage = { id: 'reading-long', role: 'user', text: 'Reading a long prompt. '.repeat(100) };
    const view = render(<ThreadView {...createProps({ messages: [message] })} />);
    act(() => jest.advanceTimersByTime(1000));
    mockScrollToEnd.mockClear();
    fireEvent(view.getByTestId('user-message-measure-reading-long', { includeHiddenElements: true }), 'textLayout', { nativeEvent: { lines: new Array(7).fill({}) } });
    fireEvent.press(view.getByTestId('user-message-toggle-reading-long'), { stopPropagation: jest.fn() });
    const list = view.UNSAFE_getByType(require('@shopify/flash-list').FlashList);
    act(() => list.props.onContentSizeChange(393, 2000));
    act(() => jest.advanceTimersByTime(1000));
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    expect(view.getByTestId('user-message-text-reading-long').props.numberOfLines).toBeUndefined();
    view.unmount();
  });

  it('keeps an attachment-only message visible and clickable', () => {
    const onOpenAttachments = jest.fn();
    const message: UiMessage = {
      id: 'attachment-only',
      role: 'assistant',
      text: '',
      imageUris: ['file://one.jpg', 'file://two.jpg'],
    };
    const view = render(<ThreadView {...createProps({
      messages: [message],
      onOpenAttachments,
    })} />);

    expect(view.queryByTestId('thread-bubble-attachment-only')).toBeNull();
    expect(view.getByLabelText('2 attachments')).toBeTruthy();
    fireEvent.press(view.getByLabelText('Photo 2 of 2'));
    expect(onOpenAttachments).toHaveBeenCalledWith(message, 1);
  });

  it('lays every attached photo out as one album and opens the viewer at the tapped photo', () => {
    const onOpenAttachments = jest.fn();
    const messageActions = { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const uris = Array.from({ length: 6 }, (_, index) => `file://shot-${index}.jpg`);
    const message: UiMessage = {
      id: 'album-6',
      role: 'user',
      text: 'Here are the final screenshots.',
      imageUris: uris,
      // Known sizes lay out synchronously; portrait screenshots pack three per row.
      imageMetas: uris.map((uri) => ({ uri, width: 1179, height: 2556 })),
    };
    const view = render(<ThreadView {...createProps({
      messages: [message],
      onOpenAttachments,
      messageActions,
    })} />);

    // Content width is the 393-point window minus the 16-point row insets; the album takes 76% of it.
    const albumWidth = Math.round((393 - Space.lg * 2) * 0.76);
    const album = view.getByTestId('thread-attachments-album-6');
    expect(flattenStyle(album.props.style)).toMatchObject({
      width: albumWidth,
      alignSelf: 'flex-end',
      borderRadius: Radius.bubble,
      overflow: 'hidden',
    });
    const tiles = uris.map((_, index) => view.getByTestId(`thread-attachments-album-6-${index}`));
    expect(tiles).toHaveLength(6);
    const frames = tiles.map((tile) => flattenStyle(tile.props.style));
    // Two rows of three: no photo is dropped, the row spans the album, and rows stack below each other.
    expect(new Set(frames.map((frame) => frame.top)).size).toBe(2);
    expect(frames.slice(0, 3).reduce((sum, frame) => sum + (frame.width as number), 0) + 3 * 2).toBe(albumWidth);
    expect(frames[3].top).toBe((frames[0].height as number) + 3);
    expect(flattenStyle(album.props.style).height).toBe((frames[3].top as number) + (frames[3].height as number));

    fireEvent.press(view.getByLabelText('Photo 5 of 6'));
    expect(onOpenAttachments).toHaveBeenCalledWith(message, 4);
    // A long press on a photo still lifts the message actions, like the bubble does.
    fireEvent(tiles[2], 'longPress');
    expect(view.getByTestId('thread-message-actions').props.selection.messageId).toBe(message.id);
  });

  it('shows a lone photo at its own aspect ratio instead of a square thumbnail', () => {
    const wide: UiMessage = {
      id: 'wide-1',
      role: 'assistant',
      text: '',
      imageUris: ['file://chart.png'],
      imageMetas: [{ uri: 'file://chart.png', width: 1600, height: 900 }],
    };
    const tall: UiMessage = {
      id: 'tall-1',
      role: 'user',
      text: '',
      imageUris: ['file://shot.png'],
      imageMetas: [{ uri: 'file://shot.png', width: 1179, height: 2556 }],
    };
    const view = render(<ThreadView {...createProps({ messages: [wide, tall] })} />);
    const albumWidth = Math.round((393 - Space.lg * 2) * 0.76);
    const wideFrame = flattenStyle(view.getByTestId('thread-attachments-wide-1').props.style);
    expect(wideFrame).toMatchObject({ width: albumWidth, alignSelf: 'flex-start' });
    expect(wideFrame.height).toBeLessThan(albumWidth);
    const tallFrame = flattenStyle(view.getByTestId('thread-attachments-tall-1').props.style);
    expect(tallFrame.height).toBe(Math.round(albumWidth * 1.25));
    expect(tallFrame.width).toBeLessThan(albumWidth);
    expect(tallFrame.alignSelf).toBe('flex-end');
  });

  it('renders files separately from the image gallery for text, file-only, and mixed messages', () => {
    const view = render(<ThreadView {...createProps({
      messages: [
        {
          id: 'custom-file',
          role: 'user',
          text: 'Summarize this spec',
          fileAttachments: [{
            mimeType: 'application/pdf',
            fileName: 'spec.pdf',
            uri: 'file:///spec.pdf',
          }],
        },
        {
          id: 'file-only',
          role: 'assistant',
          text: '',
          fileAttachments: [{ mimeType: 'text/plain' }],
        },
        {
          id: 'mixed',
          role: 'user',
          text: '',
          imageUris: ['file:///photo.png'],
          fileAttachments: [{ mimeType: 'text/plain', fileName: 'notes.txt' }],
        },
      ],
    })} />);

    // The nested invisible metadata reservation follows the visible body.
    expect(view.getByText(/^Summarize this spec/)).toBeTruthy();
    expect(view.getByText('spec.pdf')).toBeTruthy();
    expect(view.getByText('File')).toBeTruthy();
    expect(view.getByText('notes.txt')).toBeTruthy();
    expect(view.queryByTestId('thread-attachments-custom-file')).toBeNull();
    expect(view.queryByTestId('thread-attachments-file-only')).toBeNull();
    expect(view.getByTestId('thread-attachments-mixed')).toBeTruthy();
    expect(view.getByTestId('thread-file-custom-file-0').props.onPress).toBeUndefined();
    expect(view.getByTestId('thread-file-file-only-0').props.onPress).toBeUndefined();
  });

  it('does not repeat the restored document name below its existing compact label', () => {
    const view = render(<ThreadView {...createProps({ messages: [{
      id: 'document-echo', role: 'user', text: 'Read this\n\n📎 notes.txt',
      fileAttachments: [{ fileName: 'notes.txt', mimeType: 'text/plain' }],
    }] })} />);
    expect(view.getByText(/^Read this/)).toBeTruthy();
    expect(view.queryByTestId('thread-file-document-echo-0')).toBeNull();
  });

  it('wires pending attachments, slash commands, favorites, and message actions', () => {
    const onOpenPendingAttachment = jest.fn();
    const onRemovePendingAttachment = jest.fn();
    const onPickImage = jest.fn();
    const onTakePhoto = jest.fn();
    const onChooseFile = jest.fn();
    const onSelectSlashCommand = jest.fn();
    const onDismissSlashSuggestions = jest.fn();
    const messageActions = { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const message: UiMessage = {
      id: 'favorite-1',
      role: 'assistant',
      text: 'Keep this answer',
    };
    const command = {
      key: 'status',
      command: '/status',
      description: 'Show session status',
      action: 'send' as const,
    };
    const view = render(<ThreadView {...createProps({
      messages: [message],
      input: '/st',
      favoriteMessageIds: new Set([message.id]),
      messageActions,
      pendingAttachments: [{
        uri: 'file://pending.jpg',
        base64: 'preview',
        mimeType: 'image/jpeg',
      }],
      canAddMoreAttachments: true,
      onOpenPendingAttachment,
      onRemovePendingAttachment,
      onPickImage,
      onTakePhoto,
      onChooseFile,
      slashSuggestions: [command],
      showSlashSuggestions: true,
      onSelectSlashCommand,
      onDismissSlashSuggestions,
    })} />);

    const pending = view.getByTestId('thread-pending-attachments');
    expect(pending.props).toMatchObject({ canAddMore: true, attachDisabled: false });
    act(() => pending.props.onOpenPreview(0));
    act(() => pending.props.onRemove(0));
    act(() => pending.props.onPickImage());
    act(() => pending.props.onTakePhoto());
    act(() => pending.props.onChooseFile());
    expect(onOpenPendingAttachment).toHaveBeenCalledWith(0);
    expect(onRemovePendingAttachment).toHaveBeenCalledWith(0);
    expect(onPickImage).toHaveBeenCalledTimes(1);
    expect(onTakePhoto).toHaveBeenCalledTimes(1);
    expect(onChooseFile).toHaveBeenCalledTimes(1);

    const slash = view.getByTestId('thread-slash-suggestions');
    expect(slash.props.suggestions).toEqual([command]);
    act(() => slash.props.onSelect(command));
    expect(onSelectSlashCommand).toHaveBeenCalledWith(command);
    fireEvent.press(view.getByTestId('thread-screen-dismiss-slash-suggestions'));
    expect(onDismissSlashSuggestions).toHaveBeenCalledTimes(1);

    // Thinking moved into the model sheet (A+ composer).
    expect(view.queryByTestId('thread-screen-thinking-level')).toBeNull();
    expect(view.getByTestId(`thread-favorite-${message.id}`)).toBeTruthy();
    expect(view.queryByTestId('thread-message-actions')).toBeNull();
    const { triggerLightImpact } = require('../../services/haptics');
    triggerLightImpact.mockClear();
    fireEvent(view.getByTestId(`thread-message-${message.id}`), 'longPress');
    expect(triggerLightImpact).toHaveBeenCalledTimes(1);
    expect(require('react-native').Keyboard.dismiss).toHaveBeenCalled();
    const overlay = view.getByTestId('thread-message-actions');
    expect(overlay.props.selection).toMatchObject({ messageId: message.id, role: 'assistant', anchor: null });
    expect(typeof overlay.props.selection.remeasure).toBe('function');
    expect(overlay.props.message).toBe(message);
    expect(overlay.props.favorited).toBe(true);
    expect(overlay.props.contentInset).toBe(Space.lg);
    expect(overlay.props.onCopy).toBe(messageActions.onCopy);
    expect(overlay.props.onToggleFavorite).toBe(messageActions.onToggleFavorite);
    expect(overlay.props.onShare).toBe(messageActions.onShare);
    // A stale measurement closure reports nothing instead of the wrong frame.
    const measured = jest.fn();
    overlay.props.selection.remeasure(measured);
    expect(measured).toHaveBeenCalledWith(null);
    act(() => overlay.props.onClosed());
    expect(view.queryByTestId('thread-message-actions')).toBeNull();
  });

  it('rejects a long-press measurement delivered after the cell was recycled', () => {
    const first: UiMessage = { id: 'measure-old', role: 'assistant', text: 'Old row' };
    const next: UiMessage = { id: 'measure-new', role: 'assistant', text: 'New row' };
    const pending: Array<(x: number, y: number, width: number, height: number) => void> = [];
    const node = { measureInWindow: jest.fn(callback => pending.push(callback)) };
    const props = createProps({ messages: [first, next], messageActions: { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() } });
    mockRecycledTimelineMessageId = first.id;
    const view = render(<ThreadView {...props} />, { createNodeMock: element => (element.props as { testID?: string }).testID?.startsWith('thread-message-measure-') ? node : null });
    fireEvent(view.getByTestId('thread-message-measure-old'), 'longPress');
    expect(pending).toHaveLength(1);
    mockRecycledTimelineMessageId = next.id;
    view.rerender(<ThreadView {...props} input="rerender" />);
    act(() => pending[0](0, 300, 393, 120));
    expect(view.queryByTestId('thread-message-actions')).toBeNull();
    mockRecycledTimelineMessageId = null;
  });

  it('rejects a close measurement delivered after its row unmounted', () => {
    const message: UiMessage = { id: 'measure-retire', role: 'assistant', text: 'Retired row' };
    const pending: Array<(x: number, y: number, width: number, height: number) => void> = [];
    const node = { measureInWindow: jest.fn(callback => pending.push(callback)) };
    const props = createProps({ messages: [message], messageActions: { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() } });
    const view = render(<ThreadView {...props} />, { createNodeMock: element => (element.props as { testID?: string }).testID === 'thread-message-measure-retire' ? node : null });
    fireEvent(view.getByTestId('thread-message-measure-retire'), 'longPress');
    act(() => pending[0](0, 300, 393, 120));
    const measured = jest.fn();
    view.getByTestId('thread-message-actions').props.selection.remeasure(measured);
    view.unmount();
    act(() => pending[1](0, 300, 393, 120));
    expect(measured).toHaveBeenCalledWith(null);
  });

  it('lifts only the message block into the actions overlay and drops identity chrome', () => {
    const messageActions = { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const message: UiMessage = { id: 'reply-1', role: 'assistant', text: 'Lifted reply', modelLabel: 'Recorded model' };
    const view = render(<ThreadView {...createProps({
      messages: [message],
      showAgentAvatar: true,
      messageActions,
      favoriteMessageIds: new Set([message.id]),
    })} />);
    // The optional signature shows the name only; the model label is gone for good.
    expect(view.getAllByText('Atlas').length).toBeGreaterThan(1);
    expect(view.queryByText('Recorded model')).toBeNull();
    fireEvent(view.getByTestId(`thread-message-${message.id}`), 'longPress');
    const overlay = view.getByTestId('thread-message-actions');
    const clone = render(<>{overlay.props.renderMessage(message, 320)}</>);
    expect(clone.queryByText('Atlas')).toBeNull();
    expect(clone.queryByText('Recorded model')).toBeNull();
    expect(clone.getByTestId(`thread-bubble-${message.id}`)).toBeTruthy();
    expect(clone.getByTestId(`thread-favorite-${message.id}`)).toBeTruthy();
    // Telegram style: the lifted message is where text can be selected.
    expect(clone.getByTestId(`thread-markdown-${message.id}`).props.selectable).toBe(true);
    expect(view.getByTestId(`thread-markdown-${message.id}`).props.selectable).toBe(false);
    // The row owns no vertical padding: the timeline rhythm lives outside the
    // measured row, so the clone and the list row share one geometry.
    const cloneTree = clone.toJSON();
    if (!cloneTree || Array.isArray(cloneTree)) throw new Error('Expected one cloned message root');
    const cloneStyle = flattenStyle(cloneTree.props.style);
    expect(cloneStyle).toMatchObject({ width: 320, paddingHorizontal: Space.lg });
    expect(cloneStyle.paddingTop).toBeUndefined();
    expect(cloneStyle.paddingBottom).toBeUndefined();
    expect(cloneStyle.paddingVertical).toBeUndefined();
  });

  it('checks for another recipient only on long press and omits an empty forward menu action', () => {
    const canForward = jest.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const onForward = jest.fn();
    const view = render(<ThreadView {...createProps({
      messages: [{ id: 'first-reply', role: 'assistant', text: 'Hello' }],
      messageActions: { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn(), onForward, canForward },
    })} />);
    expect(canForward).not.toHaveBeenCalled();
    const open = () => fireEvent(view.getByTestId('thread-message-first-reply'), 'longPress');
    open();
    const menu = () => view.getByTestId('thread-message-actions');
    expect(menu().props.onForward).toBeUndefined();
    act(() => menu().props.onClosed());
    open();
    expect(menu().props.onForward).toBe(onForward);
    expect(canForward).toHaveBeenCalledTimes(2);
    expect(onForward).not.toHaveBeenCalled();
  });

  it('does not arm the long-press gesture or overlay without message actions', () => {
    const message: UiMessage = { id: 'plain-1', role: 'user', text: 'No menu here' };
    const view = render(<ThreadView {...createProps({ messages: [message] })} />);
    const row = view.getByTestId(`thread-message-${message.id}`);
    expect(row.props.onLongPress).toBeUndefined();
    expect(row.props.accessibilityRole).toBeUndefined();
    expect(row.props.accessibilityActions).toBeUndefined();
    expect(view.queryByTestId('thread-message-actions')).toBeNull();
  });

  it('exposes the message actions to assistive technology as a long-press action', () => {
    const messageActions = { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const message: UiMessage = { id: 'a11y-1', role: 'assistant', text: 'Reachable reply' };
    const view = render(<ThreadView {...createProps({ messages: [message], messageActions })} />);
    const row = view.getByTestId(`thread-message-${message.id}`);
    expect(row.props.accessibilityActions).toEqual([{ name: 'longpress' }]);
    act(() => row.props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } }));
    expect(view.queryByTestId('thread-message-actions')).toBeNull();
    act(() => row.props.onAccessibilityAction({ nativeEvent: { actionName: 'longpress' } }));
    expect(view.getByTestId('thread-message-actions').props.selection.messageId).toBe(message.id);
  });

  it('closes the actions overlay when the session changes', () => {
    const messageActions = { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const message: UiMessage = { id: 'switch-1', role: 'user', text: 'Before switch' };
    const view = render(<ThreadView {...createProps({ messages: [message], messageActions })} />);
    fireEvent(view.getByTestId(`thread-message-${message.id}`), 'longPress');
    expect(view.getByTestId('thread-message-actions').props.selection.role).toBe('user');
    view.rerender(<ThreadView {...createProps({ messages: [message], messageActions, sessionKey: 'agent:atlas:other' })} />);
    expect(view.queryByTestId('thread-message-actions')).toBeNull();
  });

  it('reviews only the held item that failed preflight, without sending or editing another draft', () => {
    const dismiss = jest.fn();
    const queue = { canSendNow: true, onSendNow: jest.fn(), onEdit: jest.fn(), onRemove: jest.fn() };
    const first: UiMessage = { id: 'earlier', role: 'user', text: 'Same text', delivery: 'held' };
    const second: UiMessage = { ...first, id: 'newer' };
    const props = createProps({
      messages: [second, first], input: 'My next draft', heldFailureId: first.id,
      messageActions: { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn(), onForward: jest.fn(), canForward: () => true },
      queuedMessageActions: queue,
      sendFailure: 'Message not sent. Check your connection.', onDismissSendFailure: dismiss,
    });
    const row = { measureInWindow: jest.fn(callback => callback(0, 170, 393, 90)) };
    const view = render(<ThreadView {...props} />, {
      createNodeMock: element => (element.props as { testID?: string }).testID === 'thread-message-earlier' ? row : null,
    });
    const review = view.getByTestId('thread-screen-send-error-action');
    expect(review.props.accessibilityLabel).toBe('Message not sent. Check your connection. Review message');
    expect(view.getByTestId('thread-screen-send-error-dismiss').props.accessibilityLabel).toBe('Close');
    view.rerender(<ThreadView {...props} copy={{ ...copy, close: 'Dismiss notice' }} />);
    expect(view.getByTestId('thread-screen-send-error-dismiss').props.accessibilityLabel).toBe('Dismiss notice');
    fireEvent.press(review);
    const overlay = view.getByTestId('thread-message-actions');
    expect(row.measureInWindow).toHaveBeenCalledTimes(1);
    expect(overlay.props.selection).toEqual({
      messageId: first.id, role: 'user', anchor: { x: 0, y: 170, width: 393, height: 90 }, remeasure: expect.any(Function), forwardable: false,
    });
    expect(overlay.props.onForward).toBeUndefined();
    expect(overlay.props.message).toEqual(first);
    expect(overlay.props.queuedActions).toMatchObject({ editable: true, canSendNow: true });
    const reviewCopy = overlay.props.renderMessage(first, 393);
    act(() => overlay.props.onClosed());
    fireEvent.press(view.getByTestId('thread-screen-send-error-dismiss'));
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('thread-message-actions')).toBeNull();
    expect(queue.onSendNow).not.toHaveBeenCalled();
    expect(queue.onEdit).not.toHaveBeenCalled();
    expect(queue.onRemove).not.toHaveBeenCalled();
    expect(props.onChangeInput).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
    // A recycled cell for an identical prompt may no longer own the review anchor.
    mockRecycledTimelineMessageId = second.id;
    view.rerender(<ThreadView {...props} messages={[second, first]} />);
    fireEvent.press(view.getByTestId('thread-screen-send-error-action'));
    expect(view.getByTestId('thread-message-actions').props.selection).toEqual({
      messageId: first.id, role: 'user', anchor: null, remeasure: null, forwardable: false,
    });
    expect(view.getByTestId('thread-message-actions').props.onForward).toBeUndefined();
    expect(row.measureInWindow).toHaveBeenCalledTimes(1);
    act(() => view.getByTestId('thread-message-actions').props.onClosed());
    mockRecycledTimelineMessageId = null;
    view.rerender(<ThreadView {...props} messages={[second]} />);
    expect(view.queryByTestId('thread-screen-send-error')).toBeNull();
    view.rerender(<ThreadView {...props} messages={[{ ...first, delivery: 'sending' }]} />);
    expect(view.queryByTestId('thread-screen-send-error')).toBeNull();
    view.rerender(<ThreadView {...props} queuedMessageActions={undefined} />);
    expect(view.queryByTestId('thread-screen-send-error')).toBeNull();
    expect(view.queryByText('Not sent · tap to review')).toBeNull();
    expect(view.getAllByText('Not sent')).toHaveLength(2);
    // A second render becomes the testing library's current root for fireEvent.
    const lifted = render(<>{reviewCopy}</>);
    expect(lifted.queryByText('Not sent')).toBeNull();
    expect(lifted.queryByText('Not sent · tap to review')).toBeNull();
    const spacer = lifted.getByText('Not sent · tap to review', { includeHiddenElements: true });
    expect(flattenStyle(spacer.props.style).opacity).toBe(0);
  });

  it('offers a single accessible review control for a held photo without taking over the album', () => {
    const photo: UiMessage = { id: 'pic', role: 'user', text: '', delivery: 'held', imageUris: ['file:///pic.png'] };
    const queue = { canSendNow: false, onSendNow: jest.fn(), onEdit: jest.fn(), onRemove: jest.fn() };
    const view = render(<ThreadView {...createProps({
      messages: [photo],
      messageActions: { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() },
      queuedMessageActions: queue,
    })} />);
    const button = view.getByTestId('thread-held-pic');
    expect(button.props.accessibilityRole).toBe('button');
    expect(button.props.accessibilityLabel).toBe(copy.heldHint);
    expect(view.queryByTestId('thread-meta-pic-status')).toBeNull();
    expect(view.getByTestId('thread-meta-pic-status', { includeHiddenElements: true }).props.accessible).toBe(false);
    expect(view.getByTestId('thread-message-pic').props.accessible).toBe(false);
    fireEvent.press(button);
    expect(view.getByTestId('thread-message-actions').props.selection.messageId).toBe(photo.id);
    expect(queue.onSendNow).not.toHaveBeenCalled();
  });

  it('keeps queued messages at full opacity with inline status and opens their actions on tap', () => {
    const messageActions = { onCopy: jest.fn(), onToggleFavorite: jest.fn(), onShare: jest.fn() };
    const queuedMessageActions = {
      canSendNow: false,
      onSendNow: jest.fn(),
      onEdit: jest.fn(),
      onRemove: jest.fn(),
    };
    const sent: UiMessage = { id: 'sent-1', role: 'user', text: 'Already sent', timestampMs: 1_000 };
    const queued: UiMessage = { id: 'usr_2_q1', role: 'user', text: 'Later please', delivery: 'queued' };
    const view = render(<ThreadView {...createProps({
      messages: [queued, sent],
      isRunning: true,
      input: 'draft',
      canSend: true,
      onCancel: jest.fn(),
      messageActions,
      queuedMessageActions,
    })} />);

    // The clock keeps its slot. Only the visible action reads the state.
    expect(view.queryByTestId('thread-meta-usr_2_q1-status')).toBeNull();
    expect(view.getByTestId('thread-meta-usr_2_q1-status', { includeHiddenElements: true }).props.accessible).toBe(false);
    expect(view.getByTestId('thread-message-usr_2_q1').props.accessibilityLabel).toBe('Later please');
    expect(view.getByTestId('thread-queued-usr_2_q1')).toHaveTextContent('Queued');
    expect(view.getByTestId('thread-queued-usr_2_q1').props.accessibilityLabel).toBe('Queued');
    expect(view.queryByTestId('thread-delivery-caption-sent-1')).toBeNull();
    expect(flattenStyle(view.getByTestId('thread-delivery-usr_2_q1').props.style).opacity ?? 1).toBe(1);
    expect(flattenStyle(view.getByTestId('thread-delivery-sent-1').props.style).opacity ?? 1).toBe(1);
    // The draft exposes both Stop and the queue Send while the run is active.
    expect(view.getByTestId('thread-screen-composer-stop')).toBeTruthy();
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityLabel).toBe('Send after this reply');

    // A plain tap opens the same lifted menu as a long press, with queue actions attached.
    expect(view.getByTestId('thread-message-sent-1').props.onPress).toBeUndefined();
    fireEvent.press(view.getByTestId('thread-queued-usr_2_q1'));
    expect(view.getByTestId('thread-message-actions').props.queuedActions).toMatchObject({ canSendNow: false, editable: true });
    expect(queuedMessageActions.onSendNow).not.toHaveBeenCalled();
    act(() => view.getByTestId('thread-message-actions').props.onClosed());
    fireEvent.press(view.getByTestId('thread-message-usr_2_q1'));
    const overlay = view.getByTestId('thread-message-actions');
    expect(overlay.props.selection).toMatchObject({ messageId: queued.id, role: 'user' });
    expect(overlay.props.queuedActions).toMatchObject({ canSendNow: false, editable: true });
    act(() => overlay.props.queuedActions.onEdit(queued));
    expect(queuedMessageActions.onEdit).toHaveBeenCalledWith(queued);
    act(() => overlay.props.onClosed());

    // Paused and sending states change the glyph and lock editing while sending.
    view.rerender(<ThreadView {...createProps({
      messages: [{ ...queued, delivery: 'held' }, sent],
      messageActions,
      queuedMessageActions: { ...queuedMessageActions, canSendNow: true },
    })} />);
    expect(view.queryByTestId('thread-meta-usr_2_q1-status')).toBeNull();
    expect(view.getByTestId('thread-meta-usr_2_q1-status', { includeHiddenElements: true }).props.accessible).toBe(false);
    expect(view.getByTestId('thread-message-usr_2_q1').props.accessibilityLabel).toBe('Later please');
    expect(view.getByTestId('thread-held-usr_2_q1').props.accessibilityLabel).toBe(copy.heldHint);
    expect(view.getByTestId('thread-held-usr_2_q1')).toHaveTextContent('Not sent · tap to review');
    fireEvent.press(view.getByTestId('thread-message-usr_2_q1'));
    expect(view.getByTestId('thread-message-actions').props.queuedActions).toMatchObject({ canSendNow: true, editable: true });
    act(() => view.getByTestId('thread-message-actions').props.onClosed());

    view.rerender(<ThreadView {...createProps({
      messages: [{ ...queued, delivery: 'sending' }, sent],
      messageActions,
      queuedMessageActions: { ...queuedMessageActions, canSendNow: true },
    })} />);
    expect(view.getByTestId('thread-meta-usr_2_q1-status').props.accessibilityLabel).toBe('Sending…');
    expect(view.queryByTestId('thread-queued-usr_2_q1')).toBeNull();
    fireEvent.press(view.getByTestId('thread-message-usr_2_q1'));
    expect(view.getByTestId('thread-message-actions').props.queuedActions).toMatchObject({ canSendNow: false, editable: false });
    act(() => view.getByTestId('thread-message-actions').props.onClosed());

    // Without queue actions a queued bubble is inert on tap and has no overlay actions.
    view.rerender(<ThreadView {...createProps({ messages: [queued, sent], messageActions })} />);
    expect(view.getByTestId('thread-message-usr_2_q1').props.onPress).toBeUndefined();
    expect(view.queryByTestId('thread-queued-usr_2_q1')).toBeNull();
    expect(view.getByText('Queued')).toBeTruthy();
    fireEvent(view.getByTestId('thread-message-usr_2_q1'), 'longPress');
    expect(view.getByTestId('thread-message-actions').props.queuedActions).toBeUndefined();
  });

  it('keeps the Hermes pending-image bar usable without a file chooser', () => {
    const onPickImage = jest.fn();
    const onTakePhoto = jest.fn();
    const view = render(<ThreadView {...createProps({
      capabilities: { ...CAPABILITY_MATRIX.hermes },
      pendingAttachments: [{
        uri: 'file://pending.png',
        base64: 'preview',
        mimeType: ' Image/PNG ',
      }],
      canAddMoreAttachments: true,
      onOpenPendingAttachment: jest.fn(),
      onRemovePendingAttachment: jest.fn(),
      onPickImage,
      onTakePhoto,
    })} />);

    const pending = view.getByTestId('thread-pending-attachments');
    expect(pending.props.onPickImage).toBe(onPickImage);
    expect(pending.props.onTakePhoto).toBe(onTakePhoto);
    expect(pending.props.onChooseFile).toBeUndefined();
  });

  it('keeps both working labels and the stop control consistent through a streamed answer and a new draft', () => {
    const prompt: UiMessage = { id: 'ask', role: 'user', text: 'Plan a weekend.', timestampMs: Date.now() - 3000 };
    const partial: UiMessage = { id: 'streaming', role: 'assistant', text: 'Day one.', streaming: true };
    const props = createProps({ input: '', messages: [prompt], isRunning: true });
    const view = render(<ThreadView {...props} />);
    const pending = { pending: true, label: 'Requesting stop…', action: 'Requesting stop…' };
    const acknowledged = { pending: false, label: 'Stop requested', action: 'Request stop again' };
    const expectStatus = (label: string) => {
      expect(view.getByTestId('thread-screen-header-pill-subtitle').props.children).toBe(label);
      expect(within(view.getByTestId('thread-screen-work-dock')).getByText(label)).toBeTruthy();
    };
    view.rerender(<ThreadView {...props} messages={[partial, prompt]} stopping={pending} />);
    expectStatus('Requesting stop…');
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(true);
    view.rerender(<ThreadView {...props} input="Near home." messages={[partial, prompt]} stopping={pending} />);
    expect(view.getByTestId('thread-screen-composer-stop').props.accessibilityState.disabled).toBe(true);
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(false);
    view.rerender(<ThreadView {...props} input="Near home." messages={[partial, prompt]} stopping={acknowledged} />);
    expectStatus('Stop requested');
    expect(view.getByTestId('thread-screen-composer-stop').props.accessibilityLabel).toBe('Request stop again');
    fireEvent.press(view.getByTestId('thread-screen-composer-stop'));
    expect(props.onCancel).toHaveBeenCalledTimes(1);
    expect(props.onSend).not.toHaveBeenCalled();
    view.rerender(<ThreadView {...props} messages={[partial, prompt]} />);
    expect(view.queryByText('Stop requested')).toBeNull();
    expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityLabel).toBe(copy.stop);
  });

  it('shows a stop action during a run and suppresses unsupported controls by capability', () => {
    const onCancel = jest.fn();
    const running = render(<ThreadView {...createProps({
      input: '',
      isRunning: true,
      activityLabel: 'Using exec…',
      onCancel,
    })} />);
    // Header subtitle and the reply placeholder both carry the live activity.
    expect(running.getAllByText('Using exec…').length).toBeGreaterThanOrEqual(1);
    fireEvent.press(running.getByTestId('thread-screen-composer-primary'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    running.unmount();

    const capabilities: Capabilities = {
      ...CAPABILITY_MATRIX.openclaw,
      abort: false,
      attachments: false,
      execApproval: false,
      models: false,
      sessions: false,
      skills: false,
    };
    const onOpenSessionPanel = jest.fn();
    const unsupported = render(<ThreadView {...createProps({
      capabilities,
      messages: [{
        id: 'approval-hidden',
        role: 'tool',
        text: '',
        approval: {
          id: 'approval-hidden',
          command: 'whoami',
          expiresAtMs: Date.now() + 60_000,
          status: 'pending',
        },
      }],
      onOpenSessionPanel,
      onOpenAddMenu: undefined,
      isRunning: true,
      input: '',
    })} />);
    expect(unsupported.queryByTestId('thread-screen-composer-add')).toBeNull();
    expect(unsupported.getByTestId('thread-screen-composer-input').type).toBe('TextInput');
    expect(unsupported.queryByTestId('thread-approval-approval-hidden')).toBeNull();
    expect(unsupported.queryByText('Sonnet')).toBeNull();
    expect(unsupported.queryByTestId('thread-screen-sessions')).toBeNull();
    expect(unsupported.getByTestId('thread-screen-header-pill').props.onPress).toBeDefined();
    expect(unsupported.getByTestId('thread-screen-composer-primary').props.accessibilityState)
      .toEqual({ disabled: true });
  });

  it.each(['ios', 'android'])('shows history progress immediately and reserves native refreshing for the actual %s pull', platform => {
    const { Platform } = require('react-native');
    const previous = Platform.OS;
    Platform.OS = platform;
    try {
      const props = createProps();
      const view = render(<ThreadView {...props} />);
      const list = view.UNSAFE_getByType(require('@shopify/flash-list').FlashList);
      const input = view.getByTestId('thread-screen-composer-input');
      const refresh = () => view.getByTestId('thread-screen-timeline').props.refreshControl.props;
      expect(refresh().accessibilityLabel).toBe('Load earlier messages');
      expect(refresh().refreshing).toBe(false);
      view.rerender(<ThreadView {...props} loadingMoreHistory />);
      // Programmatic native refreshing moves iOS's offset; prefetch spins only in the control.
      expect(refresh().refreshing).toBe(false);
      expect(refresh().accessibilityLabel).toBe('Load earlier messages');
      expect(view.getByTestId('thread-screen-history-load').props.accessibilityLabel).toBe(props.copy.loadingHistory);
      expect(view.getByTestId('thread-screen-history-load').props.accessibilityState.busy).toBe(true);
      act(() => { refresh().onRefresh(); });
      expect(refresh().refreshing).toBe(true);
      expect(refresh().accessibilityLabel).toBe(props.copy.loadingHistory);
      expect(refresh().accessibilityState).toEqual({ busy: true });
      expect(props.onLoadMoreHistory).not.toHaveBeenCalled();
      expect(view.queryByTestId('thread-screen-history-more')).toBeNull();
      const top = Number(flattenStyle(list.props.contentContainerStyle).paddingTop);
      if (platform === 'android') {
        expect(view.queryByTestId('thread-screen-history-load')).toBeNull();
        expect(refresh().progressViewOffset + 64 - 40).toBeGreaterThanOrEqual(top);
        expect(refresh().progressViewOffset + 64).toBeLessThanOrEqual(top + ControlSize.floatingButton);
      } else {
        expect(refresh().progressViewOffset).toBe(top);
        expect(view.getByTestId('thread-screen-history-load').props.disabled).toBe(true);
      }
      expect(view.UNSAFE_getByType(require('@shopify/flash-list').FlashList)).toBe(list);
      expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
      view.rerender(<ThreadView {...props} />);
      expect(refresh().accessibilityLabel).toBe('Load earlier messages');
      expect(view.getByTestId('thread-screen-history-load').props.accessibilityState.busy).toBe(false);
      act(() => { refresh().onRefresh(); });
      expect(props.onLoadMoreHistory).toHaveBeenCalledTimes(1);
      view.rerender(<ThreadView {...props} onLoadMoreHistory={undefined} />);
      const exhaustedRefresh = view.getByTestId('thread-screen-timeline').props.refreshControl;
      if (platform === 'android') {
        expect(exhaustedRefresh.props.enabled).toBe(false);
        expect(exhaustedRefresh.props.onRefresh).toBeUndefined();
        expect(exhaustedRefresh.props.accessibilityLabel).toBe('');
        expect(exhaustedRefresh.props.accessibilityState).toEqual({ disabled: true, busy: false });
        expect(exhaustedRefresh.props.importantForAccessibility).toBe('no');
      } else expect(exhaustedRefresh).toBeUndefined();
      expect(view.queryByTestId('thread-screen-history-load')).toBeNull();
      view.unmount();
    } finally { Platform.OS = previous; }
  });

  it('keeps idle Android history silent on a first message and a restricted preview', () => {
    const { Platform } = require('react-native');
    const previous = Platform.OS;
    Platform.OS = 'android';
    try {
      const view = render(<ThreadView {...createProps({
        state: { kind: 'empty' }, messages: [], onLoadMoreHistory: undefined,
      })} />);
      const refresh = () => view.getByTestId('thread-screen-timeline').props.refreshControl.props;
      expect(refresh().enabled).toBe(false);
      expect(refresh().accessibilityLabel).toBe('');
      expect(refresh().importantForAccessibility).toBe('no');
      expect(view.getByText('Start a conversation with Atlas')).toBeTruthy();
      view.rerender(<ThreadView {...createProps({
        sessionPreview: { hasHiddenHistory: true, onUpgrade: jest.fn(), onMain: jest.fn() },
      })} />);
      expect(refresh().enabled).toBe(false);
      expect(refresh().onRefresh).toBeUndefined();
      expect(refresh().accessibilityLabel).toBe('');
      expect(refresh().importantForAccessibility).toBe('no');
      expect(view.getByTestId('session-preview-history')).toBeTruthy();
      view.unmount();
    } finally { Platform.OS = previous; }
  });

  it.each(['openclaw', 'hermes', 'codex', 'claude-code', 'pi'] as const)(
    'retains the Android scroll host when the final %s history page disables pulling', backend => {
      const { Platform } = require('react-native');
      const { FlashList } = require('@shopify/flash-list');
      const previous = Platform.OS;
      Platform.OS = 'android';
      const props = createProps({ capabilities: CAPABILITY_MATRIX[backend] });
      const view = render(<ThreadView {...props} />);
      try {
        const list = view.UNSAFE_getByType(FlashList);
        const input = view.getByTestId('thread-screen-composer-input');
        const refreshType = list.props.refreshControl.type;
        // RN's Android ScrollView replaces its native host when this wrapper
        // disappears, even though the FlashList instance remains mounted.
        view.rerender(<ThreadView {...props} onLoadMoreHistory={undefined} />);
        const exhausted = view.UNSAFE_getByType(FlashList).props.refreshControl;
        expect(exhausted).toBeDefined();
        expect(exhausted.type).toBe(refreshType);
        expect(exhausted.props.enabled).toBe(false);
        expect(exhausted.props.refreshing).toBe(false);
        expect(exhausted.props.onRefresh).toBeUndefined();
        expect(exhausted.props.accessibilityLabel).toBe('');
        expect(exhausted.props.accessibilityState).toEqual({ disabled: true, busy: false });
        expect(exhausted.props.importantForAccessibility).toBe('no');
        expect(view.getByText('Ready to help.')).toBeTruthy();
        expect(view.queryByTestId('thread-screen-history-load')).toBeNull();
        expect(view.UNSAFE_getByType(FlashList)).toBe(list);
        expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
        expect(props.onLoadMoreHistory).not.toHaveBeenCalled();
        // A later head read can restore the cursor without replacing the host.
        view.rerender(<ThreadView {...props} />);
        const resumed = view.UNSAFE_getByType(FlashList).props.refreshControl;
        expect(resumed.type).toBe(refreshType);
        expect(resumed.props.enabled).toBe(true);
        expect(resumed.props.accessibilityLabel).toBe('Load earlier messages');
        expect(resumed.props.importantForAccessibility).toBe('auto');
        expect(resumed.props.accessibilityState).toEqual({ busy: false });
        expect(resumed.props.onRefresh).toEqual(expect.any(Function));
        expect(view.UNSAFE_getByType(FlashList)).toBe(list);
      } finally {
        view.unmount();
        Platform.OS = previous;
      }
    });

  it('shows a slow page before controller loading propagates and joins a pull to the same read', async () => {
    let complete!: () => void;
    const page = new Promise<void>(resolve => { complete = resolve; });
    const props = createProps({ onLoadMoreHistory: jest.fn(() => page) });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-screen-history-load'));
    const button = () => view.getByTestId('thread-screen-history-load');
    const refresh = () => view.getByTestId('thread-screen-timeline').props.refreshControl.props;
    expect(button().props.accessibilityState.busy).toBe(true);
    expect(button().props.accessibilityLabel).toBe(props.copy.loadingHistory);
    expect(refresh().refreshing).toBe(false);
    act(() => { refresh().onRefresh(); });
    expect(refresh().refreshing).toBe(true);
    expect(props.onLoadMoreHistory).toHaveBeenCalledTimes(1);
    await act(async () => { complete(); await page; });
    expect(button().props.accessibilityState.busy).toBe(false);
    expect(refresh().refreshing).toBe(false);
  });

  it.each(['openclaw', 'hermes', 'codex', 'claude-code', 'pi'] as const)(
    'keeps the reader in place when a manual %s page grows a short conversation', backend => {
      jest.useFakeTimers();
      const props = createProps({ capabilities: CAPABILITY_MATRIX[backend],
        messages: [{ id: 'newest', role: 'user', text: 'Keep this row visible' }] });
      const view = render(<ThreadView {...props} />);
      const timeline = view.getByTestId('thread-screen-timeline');
      const input = view.getByTestId('thread-screen-composer-input');
      mockListLayout.content = 300;
      mockListLayout.viewport = 600;
      fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
      act(() => timeline.props.onCommitLayoutEffect());
      mockScrollToEnd.mockClear();
      // A tap is an earlier-reading intent even without a drag event.
      fireEvent.press(view.getByTestId('thread-screen-history-load'));
      expect(props.onLoadMoreHistory).toHaveBeenCalledTimes(1);
      view.rerender(<ThreadView {...props} messages={[
        { id: 'older', role: 'user', text: 'Earlier page' }, ...props.messages,
      ]} />);
      mockListLayout.content = 900;
      act(() => { timeline.props.onContentSizeChange(393, 900); timeline.props.onCommitLayoutEffect(); });
      act(() => jest.advanceTimersByTime(50));
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
    });

  it.each(['openclaw', 'hermes', 'codex', 'claude-code', 'pi'] as const)(
    'preserves a stable %s message screen position when paging removes the first date separator, without chaining pages', async backend => {
      jest.useFakeTimers();
      let complete!: () => void;
      const page = new Promise<void>(resolve => { complete = resolve; });
      const onLoadMoreHistory = jest.fn().mockImplementationOnce(() => page).mockResolvedValue(undefined);
      const stamp = new Date('2026-10-03T10:14:00Z').getTime();
      const props = createProps({ capabilities: CAPABILITY_MATRIX[backend], onLoadMoreHistory, messages: [
        { id: '26', role: 'assistant', text: 'Reply 26', timestampMs: stamp + 1000 },
        { id: '25', role: 'user', text: 'Read 25', timestampMs: stamp },
      ] });
      mockHistoryGeometry = { first: 0, offset: 100, header: 80, positions: [0, 60, 220] };
      mockListLayout.content = 900;
      mockListLayout.viewport = 600;
      const view = render(<ThreadView {...props} />);
      const timeline = () => view.getByTestId('thread-screen-timeline');
      fireEvent(timeline(), 'load', { elapsedTimeInMs: 5 });
      act(() => timeline().props.onCommitLayoutEffect());
      const previousDate = timeline().props.data[0].key;
      act(() => {
        timeline().props.onScrollBeginDrag();
        timeline().props.onScroll({ nativeEvent: { contentSize: { height: 900 },
          layoutMeasurement: { height: 600 }, contentOffset: { y: 100 } } });
        timeline().props.onStartReached();
      });
      expect(timeline().props.maintainVisibleContentPosition).toEqual({ disabled: true });
      view.rerender(<ThreadView {...props} messages={[...props.messages,
        { id: '09', role: 'user', text: 'Earlier 09', timestampMs: stamp - 1000 },
      ]} />);
      expect(timeline().props.data.some((row: { key: string }) => row.key === previousDate)).toBe(false);
      mockHistoryGeometry.positions = [0, 60, 2060, 2220];
      mockListLayout.content = 2900;
      mockScrollToEnd.mockClear();
      act(() => { timeline().props.onContentSizeChange(393, 2900); timeline().props.onCommitLayoutEffect(); });
      act(() => timeline().props.onCommitLayoutEffect()); // Commit the prepared drawing window.
      expect(mockHistoryGeometry.positions[2]! + mockHistoryGeometry.header - mockHistoryGeometry.offset).toBe(40);
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 2100, animated: false });
      await act(async () => { complete(); await page; });
      act(() => { timeline().props.onStartReached(); timeline().props.onStartReached(); jest.advanceTimersByTime(50); });
      expect(onLoadMoreHistory).toHaveBeenCalledTimes(1);
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      // The composer and list retain their original instances.
      expect(view.getAllByTestId('thread-screen-timeline')).toHaveLength(1);
      mockHistoryGeometry.first = 2;
      await act(async () => { timeline().props.onScrollBeginDrag(); timeline().props.onStartReached(); });
      expect(onLoadMoreHistory).toHaveBeenCalledTimes(2);
      act(() => {
        timeline().props.onMomentumScrollEnd({ nativeEvent: { contentSize: { height: 2900 },
          layoutMeasurement: { height: 600 }, contentOffset: { y: 2300 } } });
      });
      mockScrollToOffset.mockClear();
      view.rerender(<ThreadView {...props} messages={[
        { id: '27', role: 'assistant', text: 'New reply', timestampMs: stamp + 2000 }, ...props.messages,
      ]} />);
      mockListLayout.content = 3200;
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).not.toHaveBeenCalled(); // Returning to bottom retires the reading anchor.
    });

  it.each([0, -8, 8, -1000, 1000])('prepares FlashList target rows and waits for reachable native size before both history page corrections (velocity %s)', velocity => {
    const { RVEngagedIndicesTrackerImpl } = require('@shopify/flash-list/dist/recyclerview/helpers/EngagedIndicesTracker');
    mockHistoryWindowTracker = new RVEngagedIndicesTrackerImpl();
    // Exercise the installed SDK median and projection, including projections
    // beyond either content edge; the temporary window must still be bounded.
    for (let n = 0; n < 5; n++) mockHistoryWindowTracker.updateScrollOffset(0, { x: 0, y: velocity }, {
      getWindowsSize: () => ({ width: 393, height: 600 }), isHorizontal: () => false,
      getLayoutSize: () => ({ width: 393, height: 1000 }),
      getVisibleLayouts: () => require('@shopify/flash-list/dist/recyclerview/helpers/ConsecutiveNumbers').ConsecutiveNumbers.EMPTY,
    });
    const stamp = new Date('2026-10-03T10:14:00Z').getTime();
    const messages = (start: number, count: number): UiMessage[] => Array.from({ length: count }, (_, n) => ({
      id: `history-${start + count - n - 1}`, role: n % 2 ? 'user' : 'assistant',
      text: `History body ${start + count - n - 1}`, timestampMs: stamp + (start + count - n - 1) * 1000,
    }));
    let current = messages(48, 32);
    const props = createProps({ capabilities: CAPABILITY_MATRIX.codex, messages: current });
    mockHistoryGeometry = { first: 0, offset: 0, header: 80, positions: Array.from({ length: 33 }, (_, n) => n * 180) };
    mockListLayout.content = 6020;
    mockListLayout.viewport = 600;
    const originalScroll = mockScrollToOffset.getMockImplementation()!;
    const commands: Array<{ offset: number; prepared: boolean }> = [];
    mockScrollToOffset.mockImplementation(({ offset }) => {
      const positions = mockHistoryGeometry!.positions;
      const required = positions.map((y, index) => ({ y: y + mockHistoryGeometry!.header, index }))
        .filter(({ y, index }) => y < offset + 600 && (positions[index + 1] ?? mockListLayout.content) + mockHistoryGeometry!.header > offset);
      commands.push({ offset, prepared: required.every(({ index }) => mockHistoryWindowRows.includes(index)) });
      mockHistoryGeometry!.offset = offset;
    });
    const view = render(<ThreadView {...props} />);
    try {
      const timeline = () => view.getByTestId('thread-screen-timeline');
      const scroll = (offset: number, height: number) => ({ nativeEvent: { contentSize: { height },
        layoutMeasurement: { height: 600 }, contentOffset: { y: offset } } });
      act(() => {
        timeline().props.onScrollBeginDrag(scroll(0, 6020));
        timeline().props.onScroll(scroll(0, 6020));
        timeline().props.onStartReached();
      });
      let nativeHeight = 6020;
      for (const [start, count] of [[16, 32], [0, 16]] as const) {
        current = [...current, ...messages(start, count)];
        mockHistoryGeometry.positions = Array.from({ length: current.length + 1 }, (_, n) => n * 180);
        mockListLayout.content = nativeHeight + count * 180;
        view.rerender(<ThreadView {...props} messages={current} />);
        const before = commands.length;
        act(() => timeline().props.onCommitLayoutEffect());
        expect(commands).toHaveLength(before); // The old native child would clamp the command.
        expect(timeline().props.drawDistance).toBeGreaterThan(250);
        expect(timeline().props.drawDistance).toBeLessThanOrEqual(16 * 600);
        expect(mockHistoryWindowRows.length).toBeLessThanOrEqual(96);
        act(() => timeline().props.onCommitLayoutEffect()); // Prepared React window, still old native size.
        expect(commands).toHaveLength(before);
        nativeHeight = mockListLayout.content;
        act(() => timeline().props.onContentSizeChange(393, nativeHeight));
        expect(commands).toHaveLength(before + 1);
        expect(commands.at(-1)!.prepared).toBe(true); // Installed FlashList tracker has every target row.
        const target = commands.at(-1)!.offset;
        act(() => timeline().props.onScroll(scroll(target, nativeHeight)));
        expect(timeline().props.drawDistance).toBe(250); // Explicitly restore the SDK baseline after ACK.
        if (Math.abs(velocity) <= 8) {
          const visible = mockHistoryGeometry.positions.map((y, index) => ({ y: y + 80, index }))
            .filter(({ y, index }) => y < target + 600 && (mockHistoryGeometry!.positions[index + 1] ?? mockListLayout.content) + 80 > target);
          expect(visible.every(({ index }) => mockHistoryWindowRows.includes(index))).toBe(true);
        }
        act(() => timeline().props.onScrollBeginDrag(scroll(target, nativeHeight)));
      }
    } finally {
      view.unmount();
      mockScrollToOffset.mockImplementation(originalScroll);
    }
  });

  it('retires the prepared window on a fresh old-child drag and fences its old commit before sending the new reader target', () => {
    const stamp = new Date('2026-10-03T10:14:00Z').getTime();
    const props = createProps({ capabilities: CAPABILITY_MATRIX.codex, messages: [
      { id: '26', role: 'assistant', text: 'Reply 26', timestampMs: stamp + 1000 },
      { id: '25', role: 'user', text: 'Read 25', timestampMs: stamp },
    ] });
    mockHistoryGeometry = { first: 0, offset: 0, header: 80, positions: [0, 60, 220] };
    mockListLayout.content = 2100;
    mockListLayout.viewport = 600;
    const view = render(<ThreadView {...props} />);
    const timeline = () => view.getByTestId('thread-screen-timeline');
    const scroll = (offset: number, height: number) => ({ nativeEvent: { contentSize: { height },
      layoutMeasurement: { height: 600 }, contentOffset: { y: offset } } });
    try {
      act(() => {
        timeline().props.onScrollBeginDrag(scroll(0, 2100));
        timeline().props.onScroll(scroll(0, 2100));
        timeline().props.onStartReached();
      });
      view.rerender(<ThreadView {...props} messages={[...props.messages,
        { id: '09', role: 'user', text: 'Earlier 09', timestampMs: stamp - 1000 },
      ]} />);
      mockHistoryGeometry.positions = [0, 60, 2060, 2220];
      mockListLayout.content = 4900;
      act(() => timeline().props.onCommitLayoutEffect());
      const oldPreparedCommit = timeline().props.onCommitLayoutEffect;
      expect(timeline().props.drawDistance).toBeGreaterThan(250);
      act(() => timeline().props.onScrollBeginDrag(scroll(100, 2100)));
      expect(timeline().props.drawDistance).toBe(250);
      act(() => oldPreparedCommit()); // Cannot acknowledge a retired preparation epoch.
      act(() => timeline().props.onContentSizeChange(393, 4900));
      expect(mockScrollToOffset).not.toHaveBeenCalled();
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 2100, animated: false });
      // The new finger moved forward 100 in the old child's space; keep its Y.
      expect(mockHistoryGeometry.positions[2]! + 80 - mockHistoryGeometry.offset).toBe(40);
    } finally { view.unmount(); }
  });

  it.each(['rows', 'pixels'] as const)('bounds the %s cost of history window preparation without leaving a page permanently pending', budget => {
    const stamp = new Date('2026-10-03T10:14:00Z').getTime();
    const props = createProps({ capabilities: CAPABILITY_MATRIX.codex, messages: [
      { id: '26', role: 'assistant', text: 'Reply 26', timestampMs: stamp + 1000 },
      { id: '25', role: 'user', text: 'Read 25', timestampMs: stamp },
    ] });
    mockHistoryGeometry = { first: 0, offset: 0, header: 80, positions: [0, 60, 220] };
    mockListLayout.content = 2100;
    mockListLayout.viewport = 600;
    const view = render(<ThreadView {...props} />);
    const timeline = () => view.getByTestId('thread-screen-timeline');
    const scroll = (offset: number, height: number) => ({ nativeEvent: { contentSize: { height },
      layoutMeasurement: { height: 600 }, contentOffset: { y: offset } } });
    try {
      act(() => { timeline().props.onScrollBeginDrag(scroll(0, 2100)); timeline().props.onScroll(scroll(0, 2100)); timeline().props.onStartReached(); });
      const count = budget === 'rows' ? 100 : 1;
      const gap = budget === 'rows' ? 2000 : 30_000;
      const earlier: UiMessage[] = Array.from({ length: count }, (_, n) => ({ id: `earlier-${count - n}`,
        role: 'user', text: `Earlier ${count - n}`, timestampMs: stamp - 1000 - n }));
      view.rerender(<ThreadView {...props} messages={[...props.messages, ...earlier]} />);
      mockHistoryGeometry.positions = [0, ...Array.from({ length: count }, (_, n) => 60 + n * gap / count), gap + 60, gap + 220];
      mockListLayout.content = 2100 + gap;
      act(() => timeline().props.onCommitLayoutEffect());
      expect(timeline().props.drawDistance).toBe(250);
      expect(mockScrollToOffset).not.toHaveBeenCalled();
      act(() => timeline().props.onContentSizeChange(393, 2100 + gap));
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: gap, animated: false });
      expect(timeline().props.drawDistance).toBe(250);
      act(() => timeline().props.onScroll(scroll(gap, 2100 + gap)));
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
    } finally { view.unmount(); }
  });

  it.each(['scope', 'bottom'] as const)('retires a prepared history window on %s before an old callback can move native', action => {
    const stamp = new Date('2026-10-03T10:14:00Z').getTime();
    const props = createProps({ capabilities: CAPABILITY_MATRIX.codex, messages: [
      { id: '26', role: 'assistant', text: 'Reply 26', timestampMs: stamp + 1000 },
      { id: '25', role: 'user', text: 'Read 25', timestampMs: stamp },
    ] });
    mockHistoryGeometry = { first: 0, offset: 0, header: 80, positions: [0, 60, 220] };
    mockListLayout.content = 2100;
    mockListLayout.viewport = 600;
    const view = render(<ThreadView {...props} />);
    const timeline = () => view.getByTestId('thread-screen-timeline');
    const scroll = { nativeEvent: { contentSize: { height: 2100 },
      layoutMeasurement: { height: 600 }, contentOffset: { y: 0 } } };
    try {
      act(() => { timeline().props.onScrollBeginDrag(scroll); timeline().props.onScroll(scroll); timeline().props.onStartReached(); });
      view.rerender(<ThreadView {...props} messages={[...props.messages,
        { id: '09', role: 'user', text: 'Earlier 09', timestampMs: stamp - 1000 },
      ]} />);
      mockHistoryGeometry.positions = [0, 60, 2060, 2220];
      mockListLayout.content = 4900;
      act(() => timeline().props.onCommitLayoutEffect());
      const oldCommit = timeline().props.onCommitLayoutEffect;
      const oldSize = timeline().props.onContentSizeChange;
      expect(timeline().props.drawDistance).toBeGreaterThan(250);
      if (action === 'scope') view.rerender(<ThreadView {...props} sessionKey="different-session" historyScope="different-scope" />);
      else fireEvent.press(view.getByTestId('thread-screen-scroll-to-bottom'));
      act(() => { oldCommit(); oldSize(393, 4900); });
      expect(mockScrollToOffset).not.toHaveBeenCalled();
      expect(timeline().props.drawDistance).toBe(250);
    } finally { view.unmount(); }
  });

  it('bounds estimate preparation epochs and allows a same-height committed child instead of holding paging forever', () => {
    const stamp = new Date('2026-10-03T10:14:00Z').getTime();
    const props = createProps({ capabilities: CAPABILITY_MATRIX.codex, messages: [
      { id: '26', role: 'assistant', text: 'Reply 26', timestampMs: stamp + 1000 },
      { id: '25', role: 'user', text: 'Read 25', timestampMs: stamp },
    ] });
    mockHistoryGeometry = { first: 0, offset: 0, header: 80, positions: [0, 60, 220] };
    mockListLayout.content = 2020;
    mockListLayout.viewport = 600;
    const view = render(<ThreadView {...props} />);
    const timeline = () => view.getByTestId('thread-screen-timeline');
    const scroll = { nativeEvent: { contentSize: { height: 2100 },
      layoutMeasurement: { height: 600 }, contentOffset: { y: 0 } } };
    try {
      act(() => { timeline().props.onScrollBeginDrag(scroll); timeline().props.onScroll(scroll); timeline().props.onStartReached(); });
      view.rerender(<ThreadView {...props} messages={[...props.messages,
        { id: '09', role: 'user', text: 'Earlier 09', timestampMs: stamp - 1000 },
      ]} />);
      mockHistoryGeometry.positions = [0, 60, 1000, 1220];
      act(() => timeline().props.onCommitLayoutEffect());
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).not.toHaveBeenCalled();
      // New rows and corrected estimates can leave the total unchanged.
      act(() => timeline().props.onContentSizeChange(393, 2100));
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 940, animated: false });
      act(() => timeline().props.onScroll({ nativeEvent: { ...scroll.nativeEvent, contentOffset: { y: 940 } } }));
      expect(timeline().props.drawDistance).toBe(250);
      act(() => timeline().props.onScrollBeginDrag({ nativeEvent: { ...scroll.nativeEvent, contentOffset: { y: 940 } } }));
      view.rerender(<ThreadView {...props} messages={[...props.messages,
        { id: '09', role: 'user', text: 'Earlier 09', timestampMs: stamp - 1000 },
        { id: '01', role: 'user', text: 'Earlier 01', timestampMs: stamp - 2000 },
      ]} />);
      for (let n = 0; n < 5; n++) {
        mockHistoryGeometry.positions = [0, 60, 2060, 3060 + n * 100, 3220 + n * 100];
        mockListLayout.content = 5000 + n * 100;
        act(() => timeline().props.onCommitLayoutEffect());
        act(() => timeline().props.onCommitLayoutEffect());
      }
      expect(timeline().props.drawDistance).toBe(250); // Four preparations, then bounded fallback.
      expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
      act(() => timeline().props.onContentSizeChange(393, 5480));
      expect(mockScrollToOffset).toHaveBeenCalledTimes(2);
    } finally { view.unmount(); }
  });

  it.each([
    { backend: 'codex', missingBeginLayout: false }, { backend: 'openclaw', missingBeginLayout: false },
    { backend: 'hermes', missingBeginLayout: false }, { backend: 'codex', missingBeginLayout: true },
    { backend: 'openclaw', missingBeginLayout: true }, { backend: 'hermes', missingBeginLayout: true },
  ] as const)('keeps a fresh reader gesture after a same-height prepend: $backend missingLayout=$missingBeginLayout', ({ backend, missingBeginLayout }) => {
    jest.useFakeTimers();
    const stamp = new Date('2026-10-04T10:14:00Z').getTime();
    const props = createProps({ capabilities: CAPABILITY_MATRIX[backend], messages: [
      { id: '26', role: 'assistant', text: 'Reply 26', timestampMs: stamp + 1000 },
      { id: '25', role: 'user', text: 'Read 25', timestampMs: stamp },
    ] });
    mockHistoryGeometry = { first: 0, offset: 0, header: 80, positions: [0, 60, 220] };
    mockListLayout.content = 2020;
    mockListLayout.viewport = 600;
    const view = render(<ThreadView {...props} />);
    const timeline = () => view.getByTestId('thread-screen-timeline');
    const scroll = (offset: number) => ({ nativeEvent: { contentSize: { height: 2100 },
      layoutMeasurement: { height: 600 }, contentOffset: { y: offset } } });
    try {
      act(() => { timeline().props.onScrollBeginDrag(scroll(0)); timeline().props.onScroll(scroll(0)); });
      view.rerender(<ThreadView {...props} messages={[...props.messages,
        { id: '09', role: 'user', text: 'Earlier 09', timestampMs: stamp - 1000 },
      ]} />);
      mockHistoryGeometry.positions = [0, 60, 1000, 1220];
      act(() => timeline().props.onCommitLayoutEffect());
      act(() => timeline().props.onCommitLayoutEffect());
      act(() => timeline().props.onContentSizeChange(393, 2100));
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 940, animated: false });
      act(() => { timeline().props.onScroll(scroll(940)); timeline().props.onScrollEndDrag(scroll(940)); });
      act(() => jest.advanceTimersByTime(160));

      if (missingBeginLayout) mockHistoryGeometry.positions = [];
      act(() => timeline().props.onScrollBeginDrag(scroll(940)));
      if (missingBeginLayout) mockHistoryGeometry.positions = [0, 60, 1000, 1220];
      mockHistoryGeometry.offset = 900;
      act(() => timeline().props.onScroll(scroll(900)));
      mockHistoryGeometry.positions = [0, 80, 1020, 1240];
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 920, animated: false });
      // Reader 25 moved from Y=140 to Y=180 before the layout converged;
      // the layout correction keeps that new position, not the old drag's Y.
      expect(mockHistoryGeometry.positions[2]! + 80 - mockHistoryGeometry.offset).toBe(180);
    } finally { view.unmount(); mockHistoryGeometry = null; }
  });

  it.each([false, true])('preserves 25 when an old zero-offset end-drag arrives between the prepend commit and native size growth (fresh old-child drag: %s)', freshDrag => {
    jest.useFakeTimers();
    const originalScroll = mockScrollToOffset.getMockImplementation()!;
    let nativeMaximum = 1500;
    mockScrollToOffset.mockImplementation(({ offset }) => {
      if (mockHistoryGeometry) mockHistoryGeometry.offset = Math.min(offset, nativeMaximum);
    });
    const stamp = new Date('2026-10-03T10:14:00Z').getTime();
    const props = createProps({ capabilities: CAPABILITY_MATRIX.codex, messages: [
      { id: '26', role: 'assistant', text: 'Reply 26', timestampMs: stamp + 1000 },
      { id: '25', role: 'user', text: 'Read 25', timestampMs: stamp },
    ] });
    mockHistoryGeometry = { first: 0, offset: 0, header: 80, positions: [0, 60, 220] };
    mockListLayout.content = 2100;
    mockListLayout.viewport = 600;
    const view = render(<ThreadView {...props} />);
    try {
      const timeline = () => view.getByTestId('thread-screen-timeline');
      const scroll = (offset: number, height = 2100) => ({ nativeEvent: { contentSize: { height },
        layoutMeasurement: { height: 600 }, contentOffset: { y: offset } } });
      fireEvent(timeline(), 'load', { elapsedTimeInMs: 5 });
      act(() => timeline().props.onCommitLayoutEffect());
      act(() => {
        timeline().props.onScrollBeginDrag(scroll(0));
        timeline().props.onScroll(scroll(0));
        timeline().props.onStartReached();
      });
      view.rerender(<ThreadView {...props} messages={[...props.messages,
        { id: '09', role: 'user', text: 'Earlier 09', timestampMs: stamp - 1000 },
      ]} />);
      mockHistoryGeometry.positions = [0, 60, 2060, 2220];
      mockListLayout.content = 4900;
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).not.toHaveBeenCalled(); // The old child must not receive this command.
      // The gesture reached the old page head before its response; its delayed
      // release still carries offset 0 and the old native content height.
      mockHistoryGeometry.first = 0;
      mockHistoryGeometry.offset = 0;
      act(() => timeline().props.onScrollEndDrag(scroll(0)));
      act(() => jest.advanceTimersByTime(160));
      if (freshDrag) {
        act(() => timeline().props.onScrollBeginDrag(scroll(0)));
        act(() => timeline().props.onScroll(scroll(0)));
      }
      nativeMaximum = 4300;
      // Native onScroll can report the grown child before onContentSizeChange;
      // that must not make the latter discard the pending same-target retry.
      act(() => timeline().props.onScroll(scroll(0, 4900)));
      act(() => timeline().props.onContentSizeChange(393, 4900));
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 2000, animated: false });
      expect(mockHistoryGeometry.positions[2]! + mockHistoryGeometry.header - mockHistoryGeometry.offset).toBe(140);
      act(() => timeline().props.onScroll(scroll(2000, 4900)));
      act(() => timeline().props.onScrollEndDrag(scroll(0)));
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 2000, animated: false });
      expect(props.onLoadMoreHistory).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      mockScrollToOffset.mockImplementation(originalScroll);
      jest.useRealTimers();
    }
  });

  it.each([false, true])('waits for reachable Android native sizing and preserves delayed old-geometry settlement: settled=%s', settled => {
    jest.useFakeTimers();
    const originalScroll = mockScrollToOffset.getMockImplementation()!;
    let nativeMaximum = 1500;
    mockScrollToOffset.mockImplementation(({ offset }) => {
      if (mockHistoryGeometry) mockHistoryGeometry.offset = Math.min(offset, nativeMaximum);
    });
    const stamp = new Date('2026-10-03T10:14:00Z').getTime();
    const props = createProps({ capabilities: CAPABILITY_MATRIX.codex, messages: [
      { id: '26', role: 'assistant', text: 'Reply 26', timestampMs: stamp + 1000 },
      { id: '25', role: 'user', text: 'Read 25', timestampMs: stamp },
    ] });
    mockHistoryGeometry = { first: 0, offset: 100, header: 80, positions: [0, 60, 220] };
    mockListLayout.content = 2100;
    mockListLayout.viewport = 600;
    const view = render(<ThreadView {...props} />);
    try {
      const timeline = () => view.getByTestId('thread-screen-timeline');
      const scroll = (offset: number, height = 2100) => ({ nativeEvent: { contentSize: { height },
        layoutMeasurement: { height: 600 }, contentOffset: { y: offset } } });
      fireEvent(timeline(), 'load', { elapsedTimeInMs: 5 });
      act(() => timeline().props.onCommitLayoutEffect());
      act(() => {
        timeline().props.onScrollBeginDrag();
        timeline().props.onScroll(scroll(100));
        timeline().props.onStartReached();
      });
      view.rerender(<ThreadView {...props} messages={[...props.messages,
        { id: '09', role: 'user', text: 'Earlier 09', timestampMs: stamp - 1000 },
      ]} />);
      mockHistoryGeometry.positions = [0, 60, 2060, 2220];
      mockListLayout.content = 4900; // FlashList's JS layout is ahead of Android's content View.
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).not.toHaveBeenCalled();
      expect(mockHistoryGeometry.offset).toBe(100);
      mockHistoryGeometry.first = 1;
      act(() => timeline().props.onScroll(scroll(100))); // Still inside the drag's settle window.
      if (settled) {
        act(() => timeline().props.onScrollEndDrag(scroll(100)));
        act(() => jest.advanceTimersByTime(160)); // Settling old geometry retains the reading anchor.
      }
      nativeMaximum = 4300;
      act(() => timeline().props.onContentSizeChange(393, 4900));
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
      expect(mockHistoryGeometry.positions[2]! + mockHistoryGeometry.header - mockHistoryGeometry.offset).toBe(40);
      expect(timeline().props.maintainVisibleContentPosition).toEqual({ disabled: true });
      if (!settled) {
        act(() => timeline().props.onScroll(scroll(2100, 4900))); // The final target is acknowledged.
        mockHistoryGeometry.offset = 100;
        act(() => timeline().props.onScrollEndDrag(scroll(100))); // A delayed old-child end-drag follows it.
        act(() => jest.advanceTimersByTime(160));
        mockHistoryGeometry.positions = [0, 60, 2460, 2620];
        mockListLayout.content = 5300;
        act(() => timeline().props.onCommitLayoutEffect());
        expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 2500, animated: false });
        expect(mockHistoryGeometry.positions[2]! + mockHistoryGeometry.header - mockHistoryGeometry.offset).toBe(40);
      }
    } finally {
      view.unmount();
      mockScrollToOffset.mockImplementation(originalScroll);
      jest.useRealTimers();
    }
  });

  it('keeps following without paging when a short conversation reaches its top on a layout change', () => {
    jest.useFakeTimers();
    const props = createProps({ messages: [{ id: 'newest', role: 'user', text: 'Run the tests' }] });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 300;
    mockListLayout.viewport = 600;
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    act(() => timeline.props.onCommitLayoutEffect());
    // The work dock rising moves the viewport; FlashList reports its top again.
    act(() => { timeline.props.onStartReached(); });
    expect(props.onLoadMoreHistory).not.toHaveBeenCalled();
    mockScrollToEnd.mockClear();
    view.rerender(<ThreadView {...props} messages={[{ id: 'reply', role: 'assistant', text: 'All green.' }, ...props.messages]} />);
    mockListLayout.content = 700;
    act(() => { timeline.props.onContentSizeChange(393, 700); timeline.props.onCommitLayoutEffect(); });
    act(() => jest.advanceTimersByTime(50));
    expect(mockScrollToEnd).toHaveBeenCalled();
  });

  it('does not resume bottom following when a pull settles before a slow page reaches a short list', () => {
    jest.useFakeTimers();
    const props = createProps({ loadingMoreHistory: true });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 300;
    mockListLayout.viewport = 600;
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'scrollBeginDrag');
    fireEvent(timeline, 'scrollEndDrag', { nativeEvent: {
      contentSize: { width: 393, height: 300 }, layoutMeasurement: { width: 393, height: 600 },
      contentOffset: { x: 0, y: 0 },
    } });
    act(() => jest.advanceTimersByTime(150));
    mockScrollToEnd.mockClear();
    // The page arrives after the finger/momentum has stopped.
    view.rerender(<ThreadView {...props} loadingMoreHistory={false} />);
    mockListLayout.content = 900;
    act(() => { timeline.props.onContentSizeChange(393, 900); timeline.props.onCommitLayoutEffect(); });
    act(() => jest.advanceTimersByTime(50));
    expect(mockScrollToEnd).not.toHaveBeenCalled();
  });

  it('expires a pending approval at its deadline without a controller refresh', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-05T00:00:00.000Z'));
    const view = render(<ThreadView {...createProps({
      messages: [{
        id: 'approval-deadline',
        role: 'tool',
        text: '',
        approval: {
          id: 'approval-deadline',
          command: 'npm test',
          expiresAtMs: Date.now() + 1_000,
          status: 'pending',
        },
      }],
    })} />);

    expect(view.getByTestId('thread-approval-approval-deadline').props.accessibilityState)
      .toEqual({ disabled: false });
    act(() => {
      jest.advanceTimersByTime(1_000);
    });
    expect(view.getByTestId('thread-approval-approval-deadline').props.accessibilityState)
      .toEqual({ disabled: true });
    expect(view.getByText('Expired')).toBeTruthy();
    expect(view.queryByTestId('thread-approval-approval-deadline-primary')).toBeNull();
    expect(view.queryByTestId('thread-approval-approval-deadline-secondary')).toBeNull();
  });

  it('keeps settled exec approvals as compact records without actions', () => {
    const settled = (id: string, status: 'allowed' | 'denied'): UiMessage => ({
      id,
      role: 'tool',
      text: '',
      approval: {
        id: `${id}-request`,
        command: `echo ${id}`,
        reason: 'Needed to verify the build',
        expiresAtMs: null,
        status,
      },
    });
    const view = render(<ThreadView {...createProps({
      messages: [settled('approval-allowed', 'allowed'), settled('approval-denied', 'denied')],
      onResolveApproval: jest.fn(),
    })} />);

    expect(view.getByText('Allowed')).toBeTruthy();
    expect(view.getByText('Denied')).toBeTruthy();
    expect(view.getByText('echo approval-allowed')).toBeTruthy();
    expect(view.queryByText('Needed to verify the build')).toBeNull();
    for (const id of ['approval-allowed', 'approval-denied']) {
      expect(view.getByTestId(`thread-approval-${id}`).props.accessibilityState).toEqual({ disabled: true });
      expect(view.queryByTestId(`thread-approval-${id}-primary`)).toBeNull();
      expect(view.queryByTestId(`thread-approval-${id}-secondary`)).toBeNull();
    }
  });

  it('does not invent a deadline for a backend-managed approval', () => {
    jest.useFakeTimers();
    const view = render(<ThreadView {...createProps({ messages: [{ id: 'approval-native', role: 'tool', text: '',
      approval: { id: 'approval-native', command: 'test', expiresAtMs: null, status: 'pending' } }] })} />);
    act(() => { jest.advanceTimersByTime(60_000); });
    expect(view.getByTestId('thread-approval-approval-native').props.accessibilityState).toEqual({ disabled: false });
    expect(view.queryByText('Expired')).toBeNull();
  });

  it.each([
    ['exec', 'Future matching commands will not ask again.'],
    ['plugin', 'This plugin action will not ask again.'],
  ] as const)('says what a permanent %s approval covers', (kind, message) => {
    const view = render(<ThreadView {...createProps({ onResolveApproval: jest.fn(), messages: [{ id: 'consent', role: 'system', text: '',
      approval: { kind, id: 'request', command: 'Send an email', category: 'permissions', expiresAtMs: null, status: 'pending' } }] })} />);
    fireEvent(view.getByTestId('thread-approval-consent-primary'), 'longPress');
    expect(view.getByText(message)).toBeTruthy();
  });

  it.each(['openclaw', 'hermes'] as const)('confirms permanent approval and discards stale consent for %s', (backend) => {
    const resolve = jest.fn();
    const approval: Exclude<NonNullable<UiMessage['approval']>, { kind: 'pair' }> = {
      id: 'first-request', command: 'npm test', expiresAtMs: null, status: 'pending',
      decisions: ['allow-once', 'allow-always', 'deny'],
    };
    const message: UiMessage = { id: 'consent', role: 'tool', text: '', approval };
    const props = createProps({ capabilities: { ...CAPABILITY_MATRIX[backend], execApproval: true },
      messages: [message], onResolveApproval: resolve });
    const view = render(<ThreadView {...props} />);
    const open = () => fireEvent(view.getByTestId('thread-approval-consent-primary'), 'longPress');
    open();
    expect(resolve).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('approval-always-cancel'));
    expect(view.queryByTestId('approval-always-confirm')).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    open();
    view.rerender(<ThreadView {...props} messages={[{ ...message,
      approval: { ...approval, id: 'replacement-request' } }]} />);
    expect(view.queryByTestId('approval-always-confirm')).toBeNull();
    open();
    view.rerender(<ThreadView {...props} messages={[{ ...message,
      approval: { ...approval, id: 'replacement-request', status: 'allowed' } }]} />);
    expect(view.queryByTestId('approval-always-confirm')).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    view.rerender(<ThreadView {...props} messages={[{ ...message,
      approval: { ...approval, decisions: ['allow-once', 'deny'] } }]} />);
    expect(view.getByTestId('thread-approval-consent-primary').props.onLongPress).toBeUndefined();
  });
});

it('moves a finished turn into a receipt on its last reply that opens the work record and each step', () => {
  const prompt: UiMessage = { id: 'ask', role: 'user', text: 'Check the repo' };
  const first: UiMessage = { id: 'a', role: 'tool', text: '', toolName: 'bash', toolArgs: JSON.stringify({ command: 'git status' }), toolStatus: 'success' };
  const second: UiMessage = { ...first, id: 'b', toolArgs: JSON.stringify({ command: 'git log' }) };
  const answer: UiMessage = { id: 'answer', role: 'assistant', text: 'The tree is clean.' };
  const props = createProps({ messages: [answer, second, first, prompt] });
  const view = render(<ThreadView {...props} />);
  const timeline = () => view.getByTestId('thread-screen-timeline');
  // The calls leave the conversation; the reply carries what the turn did.
  expect(timeline().props.data.map((item: any) => item.key)).toEqual(['message:ask', 'message:answer']);
  expect(within(view.getByTestId('thread-receipt-answer')).getByText('Ran 2 commands')).toBeTruthy();
  expect(view.queryByTestId('thread-run-a')).toBeNull();
  mockScrollToEnd.mockClear();
  const dismiss = jest.spyOn(Keyboard, 'dismiss');

  fireEvent.press(view.getByTestId('thread-receipt-answer'));
  expect(view.getByTestId('work-record-sheet').props.title).toBe('Work record');
  // The sheet never opens beneath the composer's keyboard.
  expect(dismiss).toHaveBeenCalled();
  dismiss.mockRestore();
  expect(view.getByTestId('thread-run-a')).toBeTruthy();
  expect(view.getByTestId('thread-run-b')).toBeTruthy();
  expect(mockScrollToEnd).not.toHaveBeenCalled();

  // The record follows the turn through updates: a new call, a replaced id.
  view.rerender(<ThreadView {...props} messages={[answer, { ...first, id: 'c' }, second, first, prompt]} />);
  expect(view.getByTestId('thread-run-c')).toBeTruthy();
  fireEvent.press(view.getByTestId('thread-run-a'));
  expect(view.getByTestId('thread-tool-detail').props).toMatchObject({
    args: JSON.stringify({ command: 'git status' }),
    stackBehavior: 'push',
  });
});

it('names Codex js calls by their titles in the work dock, the work record and the step details', () => {
  jest.useFakeTimers();
  try {
    const prompt: UiMessage = { id: 'ask', role: 'user', text: '再帮我看一眼现在状态怎么样了？' };
    const js = (id: string, title: string, toolStatus: UiMessage['toolStatus']): UiMessage => ({
      id, role: 'tool', text: '', toolName: 'js', toolStatus,
      toolArgs: JSON.stringify({ code: 'await cua.getState();', title }),
    });
    const props = createProps({ isRunning: true, messages: [js('b', '刷新审核状态', 'running'), js('a', '查看当前浏览器页面', 'success'), prompt] });
    const view = render(<ThreadView {...props} />);
    act(() => jest.advanceTimersByTime(1_000));
    // A running call reads as its title, not "Using js".
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('刷新审核状态')).toBeTruthy();
    expect(view.queryByText('Using js')).toBeNull();

    // The turn said nothing: its receipt stands in a bubble of its own.
    view.rerender(<ThreadView {...props} isRunning={false} messages={[js('b', '刷新审核状态', 'success'), js('a', '查看当前浏览器页面', 'success'), prompt]} />);
    fireEvent.press(view.getByTestId('thread-receipt:a-chip'));
    const row = within(view.getByTestId('thread-run-a'));
    expect(row.getByText('查看当前浏览器页面')).toBeTruthy();
    expect(view.getByTestId('thread-run-a').props.accessibilityLabel).toBe('查看当前浏览器页面, js');
    fireEvent.press(view.getByTestId('thread-run-a'));
    expect(view.getByTestId('thread-tool-detail').props).toMatchObject({ name: 'js', stepTitle: '查看当前浏览器页面' });
  } finally {
    jest.useRealTimers();
  }
});

it('reads a failed step as an ordinary step whose status says Failed, never in red', () => {
  const prompt: UiMessage = { id: 'ask', role: 'user', text: 'Check CI' };
  const ok: UiMessage = { id: 'a', role: 'tool', text: '', toolName: 'exec', toolArgs: JSON.stringify({ command: 'gh pr view 50' }), toolStatus: 'success' };
  const failed: UiMessage = { ...ok, id: 'b', toolArgs: JSON.stringify({ command: 'gh pr checks 50' }), toolStatus: 'error', toolDetail: 'Error: checks failed' };
  const view = render(<ThreadView {...createProps({ messages: [failed, ok, prompt] })} />);
  const keys = () => view.getByTestId('thread-screen-timeline').props.data.map((item: any) => item.key);
  const theme = buildTheme(mockScheme, mockScheme, builtInAccents.iceBlue).colors;
  // Nothing was said: the receipt stands in the Agent's own bubble, never a centred pill.
  expect(keys()).toEqual(['message:ask', 'receipt:a']);
  // A turn that ended on a failed step names the failure in the same quiet ink (owner decisions 2026-10-06, 2026-12-14).
  const chip = view.getByTestId('thread-receipt:a-chip');
  expect(chip.props.accessibilityLabel).toBe('Work record: Ran 2 commands · 1 step failed');
  expect(view.getByTestId('thread-receipt:a-chip-glyph').type).toBe('Layers');
  expect(view.getByTestId('thread-receipt:a-chip-glyph').props.color).not.toBe(theme.bad);
  fireEvent.press(chip);
  // The failed step reads like the others: its command, then "Failed" where a duration would be.
  const row = within(view.getByTestId('thread-run-b'));
  expect(row.getByText('gh pr checks 50')).toBeTruthy();
  expect(row.queryByText('Error: checks failed')).toBeNull();
  expect(flattenStyle(row.getByText('Failed').props.style).color).toBe(theme.inkTertiary);
  expect(view.getByTestId('thread-run-b').props.accessibilityLabel).toContain('Failed');

  // Words said before a final failed step carry the same ordinary receipt.
  const trying: UiMessage = { id: 'trying', role: 'assistant', text: 'Checking CI.' };
  view.rerender(<ThreadView {...createProps({ messages: [failed, trying, prompt] })} />);
  expect(keys()).toEqual(['message:ask', 'message:trying']);
  expect(view.getByTestId('thread-receipt-trying').props.accessibilityLabel).toBe('Work record: Ran a command · 1 step failed');
});

it('reads a finished turn from where it ended down to where it started', () => {
  const at = (minute: number) => new Date(2026, 9, 6, 9, minute).getTime();
  const ask: UiMessage = { id: 'ask', role: 'user', text: 'Check CI', timestampMs: at(21) };
  const a: UiMessage = { id: 'a', role: 'tool', text: '', toolName: 'exec', toolArgs: JSON.stringify({ command: 'gh pr view 50' }), toolStatus: 'success', timestampMs: at(22) };
  const b: UiMessage = { ...a, id: 'b', toolArgs: JSON.stringify({ command: 'gh pr checks 50' }), timestampMs: at(23) };
  const answer: UiMessage = { id: 'answer', role: 'assistant', text: 'CI is green.', timestampMs: at(25) };
  const view = render(<ThreadView {...createProps({ locale: 'en-US', messages: [answer, b, a, ask] })} />);
  fireEvent.press(view.getByTestId('thread-receipt-answer'));
  const order = within(view.getByTestId('work-record-sheet')).getAllByTestId(/^(thread-run-|work-said-|work-timeline-)/)
    .map((node) => node.props.testID);
  expect(order).toEqual(['work-timeline-end', 'thread-run-b', 'thread-run-a', 'work-timeline-start']);
  expect(within(view.getByTestId('work-timeline-end')).getByText('Finished')).toBeTruthy();
  expect(within(view.getByTestId('work-timeline-end')).getByText('09:25')).toBeTruthy();
  expect(within(view.getByTestId('thread-run-b')).getByText('09:23')).toBeTruthy();
  expect(within(view.getByTestId('work-timeline-start')).getByText('09:21')).toBeTruthy();
  expect(view.queryByTestId('work-timeline-now')).toBeNull();

  // A finished turn never left a step running: one stopped mid-run reads as having no result.
  const stopped: UiMessage = { ...a, id: 'stopped', toolStatus: 'running', timestampMs: at(24) };
  view.rerender(<ThreadView {...createProps({ locale: 'en-US', messages: [answer, stopped, b, a, ask] })} />);
  const row = within(view.getByTestId('thread-run-stopped'));
  expect(row.getByText('Result unavailable')).toBeTruthy();
  expect(row.queryByText('Now')).toBeNull();
});

describe('work dock', () => {
  const prompt: UiMessage = { id: 'ask', role: 'user', text: 'Fix the tests' };
  const read: UiMessage = { id: 'r', role: 'tool', text: '', toolName: 'read', toolArgs: JSON.stringify({ path: 'a.ts' }), toolStatus: 'success' };
  const said: UiMessage = { id: 'said', role: 'assistant', text: 'Found it.' };
  const run: UiMessage = { id: 'x', role: 'tool', text: '', toolName: 'exec', toolArgs: JSON.stringify({ command: 'npm test' }), toolStatus: 'running' };
  const keys = (view: ReturnType<typeof render>) => view.getByTestId('thread-screen-timeline').props.data.map((item: any) => item.key);
  beforeEach(() => { jest.useFakeTimers(); mockInterpolatedTokens.add('time'); });
  afterEach(() => { jest.useRealTimers(); mockInterpolatedTokens.delete('time'); });

  it('rises at the turn\'s first step, names it and opens every step so far', () => {
    const props = createProps({ isRunning: true, messages: [run, said, read, prompt] });
    const view = render(<ThreadView {...props} />);
    const dock = view.getByTestId('thread-screen-work-dock');
    expect(within(dock).getByText('Running npm test')).toBeTruthy();
    expect(within(dock).getByText('Step 2')).toBeTruthy();
    expect(view.getByTestId('thread-screen-work-dock-working')).toBeTruthy();
    // Steps and the narration before them never enter the conversation, and nothing stands for the reply before its words.
    expect(keys(view)).toEqual(['message:ask']);

    fireEvent.press(dock);
    const panel = within(view.getByTestId('work-panel'));
    expect(panel.getByText('“Found it.”')).toBeTruthy();
    // The in-tree panel outranks the timeline (1), header (2) and expanded composer (3): iOS drew bubbles over it.
    // A standard sheet like the work record: grabber, swipe and close button come with it.
    expect(view.getByTestId('work-panel').props).toMatchObject({ snapPoints: ['62%', '92%'], closeAccessibilityLabel: 'Close' });
    expect(view.getByTestId('thread-run-x')).toBeTruthy();
    fireEvent.press(view.getByTestId('thread-run-r'));
    expect(view.getByTestId('thread-tool-detail').props).toMatchObject({ args: JSON.stringify({ path: 'a.ts' }) });
    act(() => view.getByTestId('work-panel').props.onClose());
    expect(view.queryByTestId('work-panel')).toBeNull();

    // The turn ends: the dock leaves and the last reply carries the receipt.
    const done: UiMessage = { id: 'done', role: 'assistant', text: 'All green.' };
    view.rerender(<ThreadView {...props} isRunning={false} messages={[done, { ...run, toolStatus: 'success' }, said, read, prompt]} />);
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
    expect(view.getByTestId('thread-receipt-done')).toBeTruthy();
  });

  it('keeps the dock clock, step number and completed grace when only same-run guidance is inserted', () => {
    const start = Date.parse('2026-10-04T00:00:00Z');
    jest.setSystemTime(start + 95_000);
    const main = { ...prompt, turnId: 'native-turn', idempotencyKey: 'main-key', timestampMs: start };
    const first = { ...read, turnId: 'native-turn' };
    const second = { ...run, turnId: 'native-turn', toolStartedAt: start + 60_000 };
    const identity = { scope: {}, sessionKey: 'agent:atlas:main', runId: 'bridge-run', turnId: 'native-turn', inputMessageId: main.id, inputMessageKey: 'main-key', startedAt: start };
    const props = createProps({ isRunning: true, messages: [second, said, first, main], runWorkIdentity: identity } as Partial<ThreadViewProps>);
    const view = render(<ThreadView {...props} />);
    act(() => jest.advanceTimersByTime(1_000));
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 2 · Elapsed 1:36')).toBeTruthy();
    const guide: UiMessage = { id: 'guide-1', role: 'user', text: 'Keep going', turnId: 'native-turn', timestampMs: Date.now() };
    view.rerender(<ThreadView {...props} messages={[guide, second, said, first, main]} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 2 · Elapsed 1:36')).toBeTruthy();
    expect(keys(view).some((key: string) => key.startsWith('tools:'))).toBe(false);
    act(() => jest.advanceTimersByTime(1_000));
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 2 · Elapsed 1:37')).toBeTruthy();
    view.rerender(<ThreadView {...props} messages={[{ ...guide, id: 'guide-2' }, guide, second, said, first, main]} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 2 · Elapsed 1:37')).toBeTruthy();
  });

  it('keeps a proven run clock on a partial page without promoting its guide to the original input', () => {
    const start = Date.parse('2026-10-04T00:00:00Z');
    jest.setSystemTime(start + 95_000);
    const guide: UiMessage = { id: 'guide', role: 'user', text: 'Continue', turnId: 'native-turn', timestampMs: Date.now() };
    const current = { ...run, turnId: 'native-turn' };
    const identity = { scope: {}, sessionKey: 'agent:atlas:main', runId: 'bridge-run', turnId: 'native-turn', inputMessageId: 'unloaded-main', startedAt: start };
    const props = createProps({ isRunning: true, messages: [guide, current], runWorkIdentity: identity } as Partial<ThreadViewProps>);
    const view = render(<ThreadView {...props} />);
    act(() => jest.advanceTimersByTime(1_000));
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 1 · Elapsed 1:36')).toBeTruthy();
    view.rerender(<ThreadView {...props} messages={[guide, current, { ...prompt, id: 'unloaded-main', turnId: 'native-turn', timestampMs: start - 10_000 }]} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 1 · Elapsed 1:36')).toBeTruthy();
    view.rerender(<ThreadView {...props} sessionKey='another-session' runWorkIdentity={{ ...identity, scope: {}, sessionKey: 'another-session', runId: 'other-run', turnId: 'other-turn', inputMessageId: 'new-main', startedAt: Date.now() }} messages={[{ ...current, turnId: 'other-turn' }, { ...prompt, id: 'new-main', timestampMs: Date.now() }]} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Running npm test')).toBeTruthy();
  });

  it('keeps current approval attention on a partial run without assigning the request to its native turn', () => {
    const start = Date.parse('2026-10-04T00:00:00Z');
    jest.setSystemTime(start + 95_000);
    const current = { ...run, turnId: 'native-turn' };
    const identity = { scope: {}, sessionKey: 'agent:atlas:main', runId: 'bridge-run', turnId: 'native-turn', inputMessageId: 'unloaded-main', startedAt: start };
    const approval: UiMessage = { id: 'approval_partial', role: 'system', text: '',
      approval: { id: 'partial-request', kind: 'exec', command: 'rm -rf build', status: 'pending', expiresAtMs: null } };
    const props = createProps({ isRunning: true, messages: [approval, current], runWorkIdentity: identity });
    const view = render(<ThreadView {...props} />);
    const dock = view.getByTestId('thread-screen-work-dock');
    expect(within(dock).getByText('Waiting for your approval')).toBeTruthy();
    expect(within(dock).getByText('Review')).toBeTruthy();
    expect(view.getByTestId('thread-approval-approval_partial')).toBeTruthy();
    const list = view.getByTestId('thread-screen-timeline');
    fireEvent(list, 'load', { elapsedTimeInMs: 10 });
    fireEvent(list, 'scrollBeginDrag');
    fireEvent.scroll(list, scrollEvent(800));
    mockScrollToEnd.mockClear();
    fireEvent.press(dock);
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    expect(approval.turnId).toBeUndefined();
    view.rerender(<ThreadView {...props} messages={[{ ...approval, approval: { ...approval.approval!, status: 'allowed' } }, current]} />);
    expect(view.queryByText('Review')).toBeNull();
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Running npm test')).toBeTruthy();
    act(() => jest.advanceTimersByTime(1_000));
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 1 · Elapsed 1:36')).toBeTruthy();
    view.rerender(<ThreadView {...props} sessionKey='another-session' runWorkIdentity={{ ...identity, scope: {}, sessionKey: 'another-session', runId: 'other-run', turnId: 'other-turn', inputMessageId: 'other-main', startedAt: Date.now() }} messages={[{ ...current, turnId: 'other-turn' }]} />);
    expect(view.queryByText('Review')).toBeNull();
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Running npm test')).toBeTruthy();
  });

  it.each(['expired', 'resolved', 'unsupported', 'pair'] as const)('does not revive %s approval attention on a partial run', (kind) => {
    const start = Date.parse('2026-10-04T00:00:00Z');
    jest.setSystemTime(start);
    const identity = { scope: {}, sessionKey: 'agent:atlas:main', runId: 'bridge-run', turnId: 'native-turn', inputMessageId: 'unloaded-main', startedAt: start };
    const approval: UiMessage = { id: 'approval_inactive', role: 'system', text: '', approval: kind === 'pair'
      ? { kind: 'pair', id: 'pair-request', target: 'device', displayName: null, platform: null, receivedAtMs: start, status: 'pending' }
      : { kind: 'exec', id: 'inactive-request', command: 'rm -rf build', status: kind === 'resolved' ? 'denied' : 'pending', expiresAtMs: kind === 'expired' ? start : null } };
    const view = render(<ThreadView {...createProps({ isRunning: true, runWorkIdentity: identity, messages: [approval, { ...run, turnId: 'native-turn' }], capabilities: { ...CAPABILITY_MATRIX.openclaw, execApproval: kind !== 'unsupported' } })} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Running npm test')).toBeTruthy();
    act(() => jest.advanceTimersByTime(1_000));
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Running npm test')).toBeTruthy();
    expect(view.queryByText('Review')).toBeNull();
  });

  it('restarts work presentation for a different execution and retires it at terminal completion', () => {
    const start = Date.parse('2026-10-04T00:00:00Z');
    jest.setSystemTime(start + 95_000);
    const main = { ...prompt, turnId: 'turn-a', timestampMs: start };
    const current = { ...run, turnId: 'turn-a' };
    const scope = {};
    const identity = { scope, sessionKey: 'agent:atlas:main', runId: 'run-a', turnId: 'turn-a', inputMessageId: main.id, startedAt: start };
    const props = createProps({ isRunning: true, messages: [current, main], runWorkIdentity: identity });
    const view = render(<ThreadView {...props} />);
    act(() => jest.advanceTimersByTime(1_000));
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 1 · Elapsed 1:36')).toBeTruthy();
    const next = { ...prompt, id: 'next', turnId: 'turn-b', timestampMs: Date.now() };
    const nextTool = { ...run, id: 'next-tool', turnId: 'turn-b' };
    const nextIdentity = { ...identity, runId: 'run-b', turnId: 'turn-b', inputMessageId: next.id, startedAt: Date.now() };
    view.rerender(<ThreadView {...props} messages={[nextTool, next, current, main]} runWorkIdentity={nextIdentity} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Running npm test')).toBeTruthy();
    act(() => jest.advanceTimersByTime(1_000));
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Step 1 · Elapsed 0:01')).toBeTruthy();
    view.rerender(<ThreadView {...props} isRunning={false} runWorkIdentity={undefined} messages={[{ id: 'final', role: 'assistant', text: 'Done', turnId: 'turn-b' }, { ...nextTool, toolStatus: 'success' }, next, current, main]} />);
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
    expect(view.getByTestId('thread-receipt-final')).toBeTruthy();
  });

  it('waits for the sent message to land, and a turn that finished by then never raises it', () => {
    const view = render(<ThreadView {...createProps({ messages: [] })} />);
    const sentAt = Date.now();
    view.rerender(<ThreadView {...createProps({ isRunning: true, messageSubmittedAt: sentAt, messages: [run, prompt] })} />);
    act(() => jest.advanceTimersByTime(400));
    // The reply entrance hold: the sent message lands before anything about the reply.
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
    const done: UiMessage = { id: 'done', role: 'assistant', text: 'Done.' };
    view.rerender(<ThreadView {...createProps({ isRunning: false, messageSubmittedAt: sentAt, messages: [done, { ...run, toolStatus: 'success' }, prompt] })} />);
    act(() => jest.advanceTimersByTime(1_000));
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
    expect(view.getByTestId('thread-receipt-done')).toBeTruthy();
  });

  it('rises once the Agent has thought for a second and stays through its reply', () => {
    const props = createProps({ isRunning: true, messages: [prompt] });
    const view = render(<ThreadView {...props} />);
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
    act(() => jest.advanceTimersByTime(1_000));
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Thinking…')).toBeTruthy();
    view.rerender(<ThreadView {...props} messages={[{ id: 'streaming', role: 'assistant', text: 'Here is', streaming: true }, prompt]} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Replying…')).toBeTruthy();
    view.rerender(<ThreadView {...props} isRunning={false} messages={[{ id: 'final', role: 'assistant', text: 'Here is the plan.' }, prompt]} />);
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
  });

  it('never rises for a quick reply that speaks within the second', () => {
    const props = createProps({ isRunning: true, messages: [{ id: 'streaming', role: 'assistant', text: 'Sure', streaming: true }, prompt] });
    const view = render(<ThreadView {...props} />);
    act(() => jest.advanceTimersByTime(3_000));
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
    expect(view.getByTestId('thread-bubble-streaming')).toBeTruthy();
  });

  it('turns amber for a pending approval at once and takes the reader back to the card', () => {
    const approval: UiMessage = {
      id: 'approval_1', role: 'system', text: '',
      approval: { id: '1', kind: 'exec', command: 'rm -rf build', status: 'pending', expiresAtMs: null },
    };
    const view = render(<ThreadView {...createProps({ isRunning: true, messages: [approval, run, prompt] })} />);
    const dock = view.getByTestId('thread-screen-work-dock');
    expect(within(dock).getByText('Waiting for your approval')).toBeTruthy();
    expect(within(dock).getByText('rm -rf build')).toBeTruthy();
    expect(within(dock).getByText('Review')).toBeTruthy();
    expect(view.getByTestId('thread-screen-work-dock-attention')).toBeTruthy();
    expect(view.getByTestId('thread-approval-approval_1')).toBeTruthy();

    const list = view.getByTestId('thread-screen-timeline');
    fireEvent(list, 'load', { elapsedTimeInMs: 10 });
    fireEvent(list, 'scrollBeginDrag');
    fireEvent.scroll(list, scrollEvent(800));
    mockScrollToEnd.mockClear();
    fireEvent.press(dock);
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('work-panel')).toBeNull();
  });

  it('lists the turn newest first, from what runs now down to where it started', () => {
    const asked: UiMessage = { ...prompt, timestampMs: new Date(2026, 9, 6, 9, 21).getTime() };
    const view = render(<ThreadView {...createProps({ isRunning: true, locale: 'en-US', messages: [run, said, read, asked] })} />);
    fireEvent.press(view.getByTestId('thread-screen-work-dock'));
    const order = within(view.getByTestId('work-panel')).getAllByTestId(/^(thread-run-|work-said-|work-timeline-)/)
      .map((node) => node.props.testID);
    expect(order).toEqual(['thread-run-x', 'work-said-said', 'thread-run-r', 'work-timeline-start']);
    expect(within(view.getByTestId('thread-run-x')).getByText('Now')).toBeTruthy();
    const start = within(view.getByTestId('work-timeline-start'));
    expect(start.getByText('Started')).toBeTruthy();
    expect(start.getByText('You: “Fix the tests”')).toBeTruthy();
    expect(start.getByText('09:21')).toBeTruthy();
  });

  it('keeps what runs now at the top, even a step that started before later ones finished', () => {
    const waiting: UiMessage = { ...run, id: 'login', toolArgs: JSON.stringify({ command: 'npm login' }) };
    const later: UiMessage = { ...run, id: 'checks', toolArgs: JSON.stringify({ command: 'gh pr checks 50' }), toolStatus: 'success' };
    const view = render(<ThreadView {...createProps({ isRunning: true, messages: [later, waiting, prompt] })} />);
    fireEvent.press(view.getByTestId('thread-screen-work-dock'));
    const order = within(view.getByTestId('work-panel')).getAllByTestId(/^(thread-run-|work-said-|work-timeline-)/)
      .map((node) => node.props.testID);
    expect(order).toEqual(['thread-run-login', 'thread-run-checks', 'work-timeline-start']);
    expect(within(view.getByTestId('thread-run-login')).getByText('Now')).toBeTruthy();
  });

  it('starts the timeline at what the dock says between steps', () => {
    const view = render(<ThreadView {...createProps({ isRunning: true, messages: [{ ...run, toolStatus: 'success' }, prompt] })} />);
    fireEvent.press(view.getByTestId('thread-screen-work-dock'));
    const now = within(view.getByTestId('work-timeline-now'));
    expect(now.getByText('Thinking…')).toBeTruthy();
    expect(now.getByText('Now')).toBeTruthy();
    expect(within(view.getByTestId('thread-run-x')).queryByText('Now')).toBeNull();
  });

  it('glides rows to make room at the top and holds the reader\'s place further down, with no new-steps chip', () => {
    const props = createProps({ isRunning: true, messages: [run, prompt] });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-screen-work-dock'));
    const scroll = () => view.getByTestId('work-panel-scroll');
    const motion = (id: string) => view.getByTestId(`work-motion-${id}`);
    // At the top an arrival pushes the rest down: they glide, so the view need not hold anything.
    expect(scroll().props.maintainVisibleContentPosition).toBeUndefined();
    expect(motion('x').props.layout).toMatchObject({ name: 'LinearTransition', durationMs: Motion.duration.normal });
    act(() => scroll().props.onScroll({ nativeEvent: { contentOffset: { y: 200 } } }));
    // Reading further down, the view keeps the reader's rows still and nothing glides.
    expect(scroll().props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
    expect(motion('x').props.layout).toBeUndefined();
    const next: UiMessage = { ...run, id: 'y', toolArgs: JSON.stringify({ command: 'npm run lint' }) };
    view.rerender(<ThreadView {...props} messages={[next, { ...run, toolStatus: 'success' }, prompt]} />);
    expect(view.queryByText('1 new step')).toBeNull();
    act(() => scroll().props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } }));
    expect(scroll().props.maintainVisibleContentPosition).toBeUndefined();
  });

  it('crosses "Thinking…" with the step that starts and fades it back in when the step ends', () => {
    const done = { ...run, toolStatus: 'success' as const };
    const props = createProps({ isRunning: true, messages: [done, prompt] });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-screen-work-dock'));
    const now = () => view.getByTestId('work-motion-now');
    // Shown when the panel opened: it stays still.
    expect(now().props.entering).toBeUndefined();
    expect(now().props.exiting).toMatchObject({ name: 'FadeOut', durationMs: Motion.duration.fast });
    const next: UiMessage = { ...run, id: 'y', toolArgs: JSON.stringify({ command: 'npm run lint' }) };
    view.rerender(<ThreadView {...props} messages={[next, done, prompt]} />);
    expect(view.queryByTestId('work-timeline-now')).toBeNull();
    const entering = view.getByTestId('work-motion-y').props.entering as () => { initialValues: unknown };
    expect(entering().initialValues).toEqual({ opacity: 0, transform: [{ translateY: -Motion.step.rise }] });
    view.rerender(<ThreadView {...props} messages={[{ ...next, toolStatus: 'success' }, done, prompt]} />);
    expect(now().props.entering).toMatchObject({ name: 'FadeIn', durationMs: Motion.step.duration });
    // The finished step changes its glyph and time in a quick fade where it stands.
    const settled = within(view.getByTestId('thread-run-y')).getByText('npm run lint');
    expect(settled).toBeTruthy();
  });

  it('fades a receipt in when it lands under a reply already on screen, never one that arrives with its reply', () => {
    const answer: UiMessage = { id: 'answer', role: 'assistant', text: 'All green.' };
    const done = { ...run, toolStatus: 'success' as const };
    const props = createProps({ messages: [answer, prompt] });
    const view = render(<ThreadView {...props} />);
    view.rerender(<ThreadView {...props} messages={[answer, done, prompt]} />);
    expect(view.getByTestId('thread-receipt-answer-motion').props.entering).toMatchObject({ name: 'FadeIn', durationMs: Motion.duration.normal });
    view.unmount();

    const fresh = render(<ThreadView {...createProps({ messages: [answer, done, prompt] })} />);
    expect(fresh.getByTestId('thread-receipt-answer-motion').props.entering).toBeUndefined();
    fresh.unmount();

    mockReducedMotion = true;
    try {
      const still = render(<ThreadView {...props} />);
      still.rerender(<ThreadView {...props} messages={[answer, done, prompt]} />);
      expect(still.getByTestId('thread-receipt-answer-motion').props.entering).toBeUndefined();
    } finally {
      mockReducedMotion = false;
    }
  });

  it('keeps one row for a step whose live row history replaces under another id', () => {
    const props = createProps({ isRunning: true, messages: [{ ...run, id: 'toolcall_x', toolStatus: 'success' }, prompt] });
    const view = render(<ThreadView {...props} />);
    fireEvent.press(view.getByTestId('thread-screen-work-dock'));
    const next: UiMessage = { ...run, id: 'toolcall_y', toolArgs: JSON.stringify({ command: 'npm run lint' }) };
    view.rerender(<ThreadView {...props} messages={[next, { ...run, id: 'toolcall_x', toolStatus: 'success' }, prompt]} />);
    expect(view.getByTestId('work-motion-toolcall_y').props.entering).toBeDefined();
    // History brings the finished step back as a result row: the same row, which does not enter again.
    view.rerender(<ThreadView {...props} messages={[{ ...next, id: 'toolresult_y', toolStatus: 'success' }, { ...run, id: 'toolcall_x', toolStatus: 'success' }, prompt]} />);
    expect(view.getByTestId('work-motion-toolresult_y').props.entering).toBeUndefined();
  });

  it('makes way for a waiting question and shrinks to one line while typing', () => {
    const props = createProps({ isRunning: true, messages: [run, prompt] });
    const view = render(<ThreadView {...props} />);
    expect(view.getByTestId('thread-screen-work-dock-subtitle')).toBeTruthy();
    view.rerender(<ThreadView {...props} keyboardVisible />);
    expect(view.getByTestId('thread-screen-work-dock')).toBeTruthy();
    expect(view.queryByTestId('thread-screen-work-dock-subtitle')).toBeNull();
    view.rerender(<ThreadView {...props} questionPending />);
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
  });

  it('keeps the running turn open while the connection is down and takes it up again with the run', () => {
    const props = createProps({ isRunning: true, messages: [run, prompt] });
    const view = render(<ThreadView {...props} />);
    expect(view.getByTestId('thread-screen-work-dock')).toBeTruthy();
    // The controller clears the run while the connection is down; the turn stays open.
    view.rerender(<ThreadView {...props} isRunning={false} state={{ kind: 'offline' }} />);
    const dock = view.getByTestId('thread-screen-work-dock');
    expect(within(dock).getByText('Connection lost. Reconnecting…')).toBeTruthy();
    expect(within(dock).getByText('The Agent may still be working on your computer')).toBeTruthy();
    // Its steps stay out of the conversation: no receipt while the run may go on.
    expect(keys(view)).toEqual(['message:ask']);
    // The connection returns with the run: the dock names the step again at once.
    view.rerender(<ThreadView {...props} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Running npm test')).toBeTruthy();
    // It returns without the run: the turn ended and its receipt takes the steps.
    view.rerender(<ThreadView {...props} isRunning={false} state={{ kind: 'reconnecting' }} />);
    expect(view.getByTestId('thread-screen-work-dock')).toBeTruthy();
    view.rerender(<ThreadView {...props} isRunning={false} state={{ kind: 'ready' }} />);
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
    expect(keys(view)).toEqual(['message:ask', 'receipt:x']);
  });

  it('opens a dock that was not up yet when the connection drops mid-turn', () => {
    const props = createProps({ isRunning: true, messages: [prompt] });
    const view = render(<ThreadView {...props} />);
    expect(view.queryByTestId('thread-screen-work-dock')).toBeNull();
    view.rerender(<ThreadView {...props} isRunning={false} state={{ kind: 'offline' }} />);
    expect(within(view.getByTestId('thread-screen-work-dock')).getByText('Connection lost. Reconnecting…')).toBeTruthy();
  });
});

it('uses a human title for a new session whose backend title is only its internal key', () => {
  const key = 'agent:main:dashboard:new-session';
  const view = render(<ThreadView {...createProps({ sessionKey: key, sessionTitle: key, isMainSession: false })} />);
  expect(view.getByText('Atlas · New session')).toBeTruthy();
  expect(view.queryByText(key)).toBeNull();
});

it('names a scheduled run with the localized kind instead of the Gateway prefix', () => {
  const key = 'agent:atlas:cron:nightly';
  const view = render(<ThreadView {...createProps({ sessionKey: key, sessionTitle: 'Automation: Nightly digest', isMainSession: false })} />);
  expect(view.getByText('Atlas · Scheduled task: Nightly digest')).toBeTruthy();
  view.rerender(<ThreadView {...createProps({ sessionKey: key, sessionTitle: key, isMainSession: false })} />);
  expect(view.getByText('Atlas · Scheduled task')).toBeTruthy();
  expect(view.queryByText(/Automation|New session/)).toBeNull();
});

it('preserves the native draft and timeline while entering and leaving full-screen composition', () => {
  const view = render(<ThreadView {...createProps({ input: 'First\nSecond\nThird' })} />);
  const input = view.getByTestId('thread-screen-composer-input');
  const timeline = view.getByTestId('thread-screen-timeline');
  fireEvent(view.getByTestId('thread-screen-composer-region'), 'layout', { nativeEvent: { layout: { height: 172 } } });
  mockScrollToEnd.mockClear();
  fireEvent.press(view.getByTestId('thread-screen-composer-expand'));
  expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
  expect(view.getByTestId('thread-screen-timeline', { includeHiddenElements: true })).toBe(timeline);
  expect(view.getByTestId('thread-screen-composer-placeholder', { includeHiddenElements: true }).props.style.height).toBe(172);
  expect(view.queryByTestId('thread-screen-back')).toBeNull();
  expect(view.getByTestId('thread-screen-composer-recipient').props.accessibilityLabel).toBe('Atlas');
  fireEvent.press(view.getByTestId('thread-screen-composer-collapse'));
  expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
  expect(view.queryByTestId('thread-screen-composer-recipient')).toBeNull();
  expect(mockScrollToEnd).not.toHaveBeenCalled();
});

it('keeps both recipient numbers and full accessible names beside the editor controls', () => {
  const dimensions = jest.spyOn(require('react-native'), 'useWindowDimensions')
    .mockReturnValue({ width: 320, height: 568, scale: 2, fontScale: 2 });
  try {
    const agent = 'Artwork and illustration studio', title = 'Collect banners at the north entrance';
    const props = createProps({
      input: 'First\nSecond\nThird', agentPlatform: 'codex', agentName: 'Codex · ' + agent, agentNumber: 2,
      isMainSession: false, sessionTitle: title, sessionNumber: 12, projectName: '/private/work',
      connectionLabel: 'Private device', sessionKey: 'private-route',
    });
    const view = render(<ThreadView {...props} />);
    const input = view.getByTestId('thread-screen-composer-input');
    fireEvent.press(view.getByTestId('thread-screen-composer-expand'));
    const recipient = () => view.getByTestId('thread-screen-composer-recipient');
    expect(recipient().props.accessibilityLabel).toBe(title + ' #12, ' + agent + ' #2');
    for (const text of [title, agent]) {
      const name = within(recipient()).getByText(text);
      expect(name.props).toMatchObject({ numberOfLines: 1, ellipsizeMode: 'middle' });
      expect(flattenStyle(name.props.style).flexShrink).toBe(1);
      expect(Number(flattenStyle(name.props.style).lineHeight) * name.props.maxFontSizeMultiplier * 2)
        .toBeLessThanOrEqual(ControlSize.floatingButton);
    }
    for (const suffix of ['#12', '#2']) {
      expect(flattenStyle(within(recipient()).getByText(suffix).props.style).flexShrink).toBe(0);
    }
    for (const action of ['collapse', 'hide-keyboard']) {
      const control = view.getByTestId('thread-screen-composer-' + action);
      expect(flattenStyle(control.props.style)).toMatchObject({ width: ControlSize.floatingButton, height: ControlSize.floatingButton });
    }
    view.rerender(<ThreadView {...props} isRunning agentName="Kite" sessionTitle="Banners" sessionNumber={undefined} />);
    expect(recipient().props.accessibilityLabel).toBe('Banners, Kite #2');
    expect(view.getByTestId('thread-screen-composer-input')).toBe(input);
    expect(props.onSend).not.toHaveBeenCalled();
    expect(props.onChangeInput).not.toHaveBeenCalled();
  } finally {
    dimensions.mockRestore();
  }
});

it('omits paths and routing keys from the expanded draft heading', () => {
  const props = createProps({
    input: 'First\nSecond\nThird', agentPlatform: 'codex', agentName: 'Codex · /private/mount',
    isMainSession: false, sessionTitle: 'C:\\Users\\private', sessionKey: 'private-route',
  });
  const view = render(<ThreadView {...props} />);
  fireEvent.press(view.getByTestId('thread-screen-composer-expand'));
  const heading = () => view.getByTestId('thread-screen-composer-recipient').props.accessibilityLabel;
  expect(heading()).toBe('Session, Codex');
  view.rerender(<ThreadView {...props} sessionTitle={props.sessionKey} />);
  expect(heading()).toBe('New session, Codex');
  view.rerender(<ThreadView {...props} isMainSession agentName="Kite" agentNumber={1} sessionNumber={2} />);
  expect(heading()).toBe('Main session #2, Kite #1');
});

it('retires full-screen editing when the same session key opens on another connection', () => {
  const first = createProps({ historyScope: 'first', input: 'Atlas\nNorth\nGate' });
  const second = createProps({ historyScope: 'second', agentName: 'Kite', input: 'Kite\nSouth\nGate' });
  const view = render(<ThreadView {...first} />);
  const expand = () => fireEvent.press(view.getByTestId('thread-screen-composer-expand'));
  const heading = () => view.queryByTestId('thread-screen-composer-recipient');
  expand();
  expect(heading()?.props.accessibilityLabel).toBe('Atlas');
  view.rerender(<ThreadView {...second} />);
  expect(heading()).toBeNull();
  expect(view.getByTestId('thread-screen-composer-input').props.defaultValue).toBe(second.input);
  expand();
  expect(heading()?.props.accessibilityLabel).toBe('Kite');
  view.rerender(<ThreadView {...first} />);
  expect(heading()).toBeNull();
  expect(view.getByTestId('thread-screen-composer-input').props.defaultValue).toBe(first.input);
  for (const props of [first, second]) {
    expect(props.onChangeInput).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  }
});

it.each(['locked', 'read-only', 'preview'])('restores Back when an expanded chat becomes %s', mode => {
  const props = createProps({ input: 'First\nSecond\nThird', capabilities: { ...CAPABILITY_MATRIX.hermes } });
  const view = render(<ThreadView {...props} />);
  fireEvent.press(view.getByTestId('thread-screen-composer-expand'));
  view.rerender(<ThreadView {...props} state={{ kind: 'reconnecting' }} />);
  expect(view.getByTestId('thread-screen-composer-recipient')).toBeTruthy();
  expect(view.getByTestId('thread-screen-composer-primary').props.accessibilityState.disabled).toBe(true);
  const restricted: Partial<ThreadViewProps> = mode === 'locked' ? { state: { kind: 'locked' } }
    : mode === 'read-only' ? { capabilities: { ...props.capabilities, chat: false }, readOnlyFooter: <></> }
    : { sessionPreview: { hasHiddenHistory: true, onUpgrade: jest.fn(), onMain: jest.fn(), mainLabel: 'Main session' } };
  view.rerender(<ThreadView {...props} {...restricted} />);
  expect(view.queryByTestId('thread-screen-composer')).toBeNull();
  fireEvent.press(view.getByTestId('thread-screen-back'));
  expect(props.onBack).toHaveBeenCalledTimes(1);
  view.rerender(<ThreadView {...props} />);
  expect(view.queryByTestId('thread-screen-composer-recipient')).toBeNull();
  expect(view.getByTestId('thread-screen-composer-input').props.defaultValue).toBe(props.input);
  expect(props.onSend).not.toHaveBeenCalled();
  expect(props.onChangeInput).not.toHaveBeenCalled();
});

it('follows keyboard and composer size changes only when the reader was at the bottom', () => {
  jest.useFakeTimers();
  const view = render(<ThreadView {...createProps()} />);
  const list = view.getByTestId('thread-screen-timeline');
  fireEvent(list, 'load', { elapsedTimeInMs: 10 });
  mockScrollToEnd.mockClear();
  fireEvent(list, 'layout', { nativeEvent: { layout: { height: 360 } } });
  act(() => jest.advanceTimersByTime(20));
  expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: false });
  mockScrollToEnd.mockClear();
  fireEvent(list, 'scrollBeginDrag');
  fireEvent(list, 'layout', { nativeEvent: { layout: { height: 300 } } });
  act(() => jest.advanceTimersByTime(20));
  expect(mockScrollToEnd).not.toHaveBeenCalled();
  jest.useRealTimers();
});

const scrollEvent = (remaining: number) => ({ nativeEvent: {
  contentSize: { height: 2000, width: 393 },
  layoutMeasurement: { height: 600, width: 393 },
  contentOffset: { y: 1400 - remaining, x: 0 },
} });

it.each(['light', 'dark'] as const)('reveals the bottom action during scrolling without threshold flicker (%s)', (scheme) => {
  mockScheme = scheme;
  const view = render(<ThreadView {...createProps()} />);
  const list = view.getByTestId('thread-screen-timeline');
  const visible = () => view.getByTestId('thread-screen-scroll-to-bottom-container', { includeHiddenElements: true }).props.pointerEvents === 'auto';
  expect(visible()).toBe(false);
  fireEvent(list, 'scrollBeginDrag');
  fireEvent.scroll(list, scrollEvent(100));
  expect(visible()).toBe(true);
  fireEvent.scroll(list, scrollEvent(70));
  expect(visible()).toBe(true);
  fireEvent(list, 'momentumScrollEnd', scrollEvent(10));
  expect(visible()).toBe(false);
  fireEvent.scroll(list, scrollEvent(-30));
  expect(visible()).toBe(false);
  mockScheme = 'light';
    mockPacedText = undefined;
});

it.each([320, 375])('keeps return to latest out of the text, receipts and editor at %i points', width => {
  const props = createProps({
    input: 'West gate',
    messages: Array.from({ length: 10 }, (_, i) => ({
      id: 'row-' + i, text: 'A complete message ' + i, role: i % 2 ? 'assistant' as const : 'user' as const,
    })),
  });
  const view = render(<ThreadView {...props} />);
  fireEvent(view.getByTestId('thread-screen'), 'layout', { nativeEvent: { layout: { width, height: 568 } } });
  const header = within(view.getByTestId('thread-screen-header'));
  const controls = within(view.getByTestId('thread-screen-reading-controls'));
  const jump = 'thread-screen-scroll-to-bottom';
  const list = view.getByTestId('thread-screen-timeline');
  const editor = view.getByTestId('thread-screen-composer-input');
  expect(controls.queryByTestId(jump)).toBeNull();
  fireEvent(list, 'scrollBeginDrag');
  fireEvent.scroll(list, scrollEvent(600));
  expect(header.getByTestId('thread-screen-outline')).toBeTruthy();
  expect(header.getByTestId('thread-screen-sessions')).toBeTruthy();
  const bar = flattenStyle(view.getByTestId('thread-screen-reading-controls').props.style);
  expect(bar.position).not.toBe('absolute');
  expect(bar.justifyContent).toBe('flex-end');
  expect(controls.getByTestId(jump).props.accessibilityLabel).toBe('Scroll to bottom');
  expect(flattenStyle(controls.getByTestId(jump + '-container').props.style).position).not.toBe('absolute');
  expect(view.getByTestId('thread-screen-composer-input')).toBe(editor);
  fireEvent.press(controls.getByTestId(jump));
  expect(controls.queryByTestId(jump)).toBeNull();
  expect(view.getByTestId('thread-screen-composer-input')).toBe(editor);
  expect(props.onChangeInput).not.toHaveBeenCalled();
  expect(props.onSend).not.toHaveBeenCalled();
  expect(props.onOpenSessionPanel).not.toHaveBeenCalled();
});

it('performs one native animated return, defers streaming snaps, then resumes bottom following', () => {
  jest.useFakeTimers();
  const view = render(<ThreadView {...createProps()} />);
  const list = view.getByTestId('thread-screen-timeline');
  fireEvent(list, 'load', { elapsedTimeInMs: 10 });
  fireEvent(list, 'scrollBeginDrag');
  fireEvent.scroll(list, scrollEvent(800));
  mockScrollToEnd.mockClear();
  fireEvent.press(view.getByTestId('thread-screen-scroll-to-bottom'));
  expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
  expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: true });
  fireEvent.scroll(list, scrollEvent(300));
  fireEvent(list, 'contentSizeChange', 393, 2100);
  fireEvent(list, 'layout', { nativeEvent: { layout: { height: 600 } } });
  act(() => jest.advanceTimersByTime(20));
  expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
  fireEvent(list, 'momentumScrollEnd', scrollEvent(100));
  expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
  mockScrollToEnd.mockClear();
  fireEvent(list, 'contentSizeChange', 393, 2200);
  act(() => jest.advanceTimersByTime(20));
  expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: false });
  jest.useRealTimers();
});

it('lets a new drag interrupt the return and resets the action when switching sessions', () => {
  const props = createProps();
  const view = render(<ThreadView {...props} />);
  const list = view.getByTestId('thread-screen-timeline');
  fireEvent(list, 'scrollBeginDrag');
  fireEvent.scroll(list, scrollEvent(900));
  fireEvent.press(view.getByTestId('thread-screen-scroll-to-bottom'));
  fireEvent(list, 'scrollBeginDrag');
  fireEvent.scroll(list, scrollEvent(500));
  mockScrollToEnd.mockClear();
  fireEvent(list, 'momentumScrollEnd', scrollEvent(500));
  fireEvent(list, 'contentSizeChange', 393, 2100);
  expect(mockScrollToEnd).not.toHaveBeenCalled();
  expect(view.getByTestId('thread-screen-scroll-to-bottom')).toBeTruthy();
  view.rerender(<ThreadView {...props} sessionKey="another-session" />);
  expect(view.queryByTestId('thread-screen-scroll-to-bottom')).toBeNull();
});

it('returns immediately under reduced motion and keeps following subsequent content', () => {
  jest.useFakeTimers();
  mockReducedMotion = true;
  const view = render(<ThreadView {...createProps()} />);
  const list = view.getByTestId('thread-screen-timeline');
  fireEvent(list, 'load', { elapsedTimeInMs: 10 });
  fireEvent(list, 'scrollBeginDrag');
  fireEvent.scroll(list, scrollEvent(800));
  mockScrollToEnd.mockClear();
  fireEvent.press(view.getByTestId('thread-screen-scroll-to-bottom'));
  expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
  fireEvent(list, 'contentSizeChange', 393, 2100);
  act(() => jest.advanceTimersByTime(20));
  expect(mockScrollToEnd).toHaveBeenCalledTimes(2);
  mockReducedMotion = false;
  jest.useRealTimers();
});


describe('continuous message presentation', () => {
  afterEach(() => { mockPacedText = undefined; });
  it('keeps the known reply clock visible during streaming without a hidden footer', () => {
    const message: UiMessage = { id: 'streaming', role: 'assistant', text: 'Working on the provider.', timestampMs: 1000, streaming: true };
    const view = render(<ThreadView {...createProps({ messages: [message], isRunning: true })} />);
    expect(view.getByTestId('thread-meta-streaming')).toBeTruthy();
    view.rerender(<ThreadView {...createProps({ messages: [{ ...message, streaming: false }], isRunning: true })} />);
    expect(view.getByTestId('thread-meta-streaming')).toBeTruthy();
  });
  it('never adds a second reply row when the recovered live row has a history id', () => {
    const message: UiMessage = { id: 'history-live', renderKey: 'reply:run:0', role: 'assistant', text: 'Working on the provider.', timestampMs: 1000, streaming: true };
    const view = render(<ThreadView {...createProps({ messages: [message], isRunning: true })} />);
    expect(view.getByTestId('thread-screen-timeline').props.data.map((row: { key: string }) => row.key)
      .filter((key: string) => key.startsWith('message:'))).toEqual(['message:reply:run:0']);
    expect(view.getByTestId('thread-markdown-history-live')).toBeTruthy();
  });
  it('retains native rows, visible clocks and one tail across repeated recovery history projections', () => {
    const { buildLiveRunListData } = require('../../chat/liveRunThread');
    const user: UiMessage = { id: 'user', role: 'user', text: 'Inspect', timestampMs: 1000 };
    const tool: UiMessage = { id: 'toolcall_one', role: 'tool', text: '', toolName: 'exec', toolStatus: 'running' };
    const params = { historyMessages: [user],
      streamSegments: [{ id: 'segment', renderKey: 'reply:1000:0', text: 'Checking the provider.', timestampMs: 1000 }],
      toolMessages: [tool], liveStreamText: 'Now reading the output.', liveStreamStartedAt: 1000,
      activeRunId: 'run', includePlaceholder: true };
    const view = render(<ThreadView {...createProps({ messages: buildLiveRunListData(params), isRunning: true })} />);
    // Narration before the running step folds into the work dock (owner decision 2026-12-14).
    expect(view.queryByTestId('thread-markdown-segment')).toBeNull();
    const tail = view.getByTestId('thread-markdown-streaming');
    const keys = view.getByTestId('thread-screen-timeline').props.data.map((item: { key: string }) => item.key);
    for (let index = 0; index < 20; index++) {
      const historyMessages: UiMessage[] = [user,
        { id: `history-segment-${index}`, role: 'assistant', text: index % 2 ? 'Checking' : 'Checking the provider.' },
        tool, { id: `history-tail-${index}`, role: 'assistant', text: 'Now reading' },
      ];
      view.rerender(<ThreadView {...createProps({ messages: buildLiveRunListData({ ...params, historyMessages }), isRunning: true })} />);
      expect(view.queryByTestId('thread-markdown-segment')).toBeNull();
      expect(view.getByTestId('thread-markdown-streaming')).toBe(tail);
      expect(view.getByTestId('thread-screen-timeline').props.data.map((item: { key: string }) => item.key)).toEqual(keys);
    }
  });
  it('retains the same outgoing native subtree and text reservation from pending through server echo', () => {
    const pending: UiMessage = { id: 'usr_1', renderKey: 'usr_1', role: 'user', text: 'A message near the wrapping boundary', timestampMs: 1000, delivery: 'sending' };
    const view = render(<ThreadView {...createProps({ messages: [pending] })} />);
    const bubble = view.getByTestId('thread-bubble-usr_1');
    const meta = view.getByTestId('thread-meta-usr_1');
    const textBefore = bubble.findAllByType(require('react-native').Text).map((node) => typeof node.props.children === 'string' ? node.props.children : null);
    const { delivery: _delivery, ...submitted } = pending;
    view.rerender(<ThreadView {...createProps({ messages: [submitted] })} />);
    expect(view.getByTestId('thread-bubble-usr_1') === bubble).toBe(true);
    expect(bubble.findAllByType(require('react-native').Text).map((node) => typeof node.props.children === 'string' ? node.props.children : null)).toEqual(textBefore);
    view.rerender(<ThreadView {...createProps({ messages: [{ ...submitted, id: 'history-1' }] })} />);
    expect(view.getByTestId('thread-bubble-history-1') === bubble).toBe(true);
    expect(view.getByTestId('thread-meta-history-1') === meta).toBe(true);
  });
  it('draws nothing, never an empty bubble, when a reply that showed no words completes before the pacer publishes it', () => {
    const streaming: UiMessage = { id: 'streaming', renderKey: 'reply:1000:0', role: 'assistant', text: '', timestampMs: 1000, streaming: true };
    mockPacedText = '';
    const view = render(<ThreadView {...createProps({ messages: [streaming], isRunning: true })} />);
    expect(view.queryByTestId('thread-message-streaming')).toBeNull();
    // The whole reply arrives with the run's end and is published a commit later:
    // never an empty bubble with its clock and tail in between.
    const final: UiMessage = { ...streaming, id: 'final_run', text: 'Done', streaming: false };
    view.rerender(<ThreadView {...createProps({ messages: [final] })} />);
    expect(view.queryByTestId('thread-bubble-final_run')).toBeNull();
    expect(view.queryByTestId('thread-meta-final_run')).toBeNull();
    mockPacedText = undefined;
    view.rerender(<ThreadView {...createProps({ messages: [final] })} />);
    expect(view.getByTestId('thread-markdown-final_run').props.markdown).toBe('Done');
  });

  it('starts a queued prompt’s work clock at dispatch and keeps it through the server echo', () => {
    const { WorkDock } = require('../../components/chat/WorkDock') as typeof import('../../components/chat/WorkDock');
    const submitted = Date.now() - 2_000;
    const sent: UiMessage = {
      id: 'queued', renderKey: 'queued', role: 'user', text: 'Bring a map.',
      timestampMs: submitted - 25_000, localSubmittedAtMs: submitted,
    };
    const view = render(<ThreadView {...createProps({ messages: [sent], isRunning: true, input: '' })} />);
    expect(view.UNSAFE_getByType(WorkDock).props.startedAt).toBe(submitted);
    const echo: UiMessage = { ...sent, id: 'echo', timestampMs: submitted - 10_000, localSubmittedAtMs: undefined };
    view.rerender(<ThreadView {...createProps({ messages: [echo], isRunning: true, input: '' })} />);
    expect(view.UNSAFE_getByType(WorkDock).props.startedAt).toBe(submitted);
  });

  it('keeps the dock clock on the turn start it first saw when a history echo corrects the prompt time', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-01T08:00:12.000Z'));
    try {
      const { WorkDock } = require('../../components/chat/WorkDock') as typeof import('../../components/chat/WorkDock');
      const sent: UiMessage = { id: 'usr_1', renderKey: 'send:1', role: 'user', text: 'Hello', timestampMs: Date.parse('2026-10-01T08:00:00.000Z') };
      const view = render(<ThreadView {...createProps({ messages: [sent], isRunning: true, input: '' })} />);
      // Twelve seconds of thinking already: the dock is up and counts from the prompt.
      expect(view.UNSAFE_getByType(WorkDock).props.startedAt).toBe(sent.timestampMs);
      // The echo keeps the row identity but carries the computer's clock, 10 s behind the phone.
      const echoed: UiMessage = { ...sent, id: 'history-1', timestampMs: sent.timestampMs! - 10_000 };
      view.rerender(<ThreadView {...createProps({ messages: [echoed], isRunning: true, input: '' })} />);
      expect(view.UNSAFE_getByType(WorkDock).props.startedAt).toBe(sent.timestampMs);
    } finally {
      jest.useRealTimers();
    }
  });

  it('draws nothing until paced text is visible and preserves markdown through finalization', () => {
    const streaming: UiMessage = { id: 'streaming', renderKey: 'reply:1000:0', role: 'assistant', text: 'A complete reply', timestampMs: 1000, streaming: true };
    mockPacedText = '';
    const view = render(<ThreadView {...createProps({ messages: [streaming], isRunning: true })} />);
    expect(view.queryByTestId('thread-bubble-streaming')).toBeNull();
    expect(view.queryByTestId('thread-markdown-streaming')).toBeNull();
    mockPacedText = 'A complete';
    view.rerender(<ThreadView {...createProps({ messages: [streaming], isRunning: true })} />);
    const markdown = view.getByTestId('thread-markdown-streaming');
    const meta = view.getByTestId('thread-meta-streaming', { includeHiddenElements: true });
    expect(markdown.props.markdown).toBe('A complete');
    mockPacedText = undefined;
    view.rerender(<ThreadView {...createProps({ messages: [{ ...streaming, id: 'final_run', streaming: false }] })} />);
    expect(view.getByTestId('thread-markdown-final_run') === markdown).toBe(true);
    expect(view.getByTestId('thread-meta-final_run') === meta).toBe(true);
    expect(markdown.props.markdown).toBe('A complete reply');
  });
});

describe.each(['light', 'dark'] as const)('immersive wallpaper in %s', (scheme) => {
  beforeEach(() => { mockScheme = scheme; });
  const theme = () => buildTheme(scheme, scheme, builtInAccents.iceBlue);
  const wallpaper = (): ThreadViewProps['chatAppearance'] => ({
    ...DEFAULT_CHAT_APPEARANCE,
    background: { ...DEFAULT_CHAT_APPEARANCE.background, kind: 'photo', enabled: true, imagePath: 'file:///documents/chat-appearance/background.jpg', blur: 4, dim: 0.2 },
  });
  const plain = (): ThreadViewProps['chatAppearance'] => ({
    ...DEFAULT_CHAT_APPEARANCE,
    background: { ...DEFAULT_CHAT_APPEARANCE.background, kind: 'plain' },
  });

  it('retains a selected wallpaper and melts the scrims into its own colors', () => {
    jest.useFakeTimers();
    const view = render(<ThreadView {...createProps({ topInset: Space.xl, chatAppearance: {
      ...DEFAULT_CHAT_APPEARANCE, background: { ...DEFAULT_CHAT_APPEARANCE.background, kind: 'pattern' },
    } })} />);
    const palette = chatWallpaperPalettes.iceBlue[scheme];
    expect(view.getByTestId('chat-background-layer-pattern')).toBeTruthy();
    const stops = (testID: string) => view.getByTestId(testID).findAll((node) => (node.type as unknown) === 'Stop')
      .map((node) => node.props.stopColor);
    // At rest the scrims fade from the wallpaper's colors at the screen's top and bottom.
    const rest = chatWallpaperDriftScrims(palette, [0, 0], 852 / 393);
    expect(new Set(stops('thread-screen-header-scrim'))).toEqual(new Set([rest.top]));
    expect(new Set(stops('thread-screen-composer-scrim'))).toEqual(new Set([rest.bottom]));
    // A send drifts the wallpaper one step: the scrims head for the colors of the next window.
    fireEvent.press(view.getByTestId('thread-screen-composer-primary'));
    expect(view.getByTestId('chat-background-layer-pattern-gradient')).toBeTruthy();
    const next = chatWallpaperDriftScrims(palette, [0.45, 0.35], 852 / 393);
    expect(next.top).not.toBe(rest.top);
    act(() => jest.advanceTimersByTime(700));
    expect(new Set(stops('thread-screen-header-scrim'))).toEqual(new Set([next.top]));
    expect(new Set(stops('thread-screen-composer-scrim'))).toEqual(new Set([next.bottom]));
    const glass = resolveChatChromeAppearance(theme());
    expect(flattenStyle(view.getByTestId('thread-screen-header-pill').props.style).backgroundColor).toBe(glass.backgroundColor);
    // One row (A+): the capsule and both circles float on glass, the row itself stays clear.
    expect(flattenStyle(view.getByTestId('thread-screen-composer').props.style).backgroundColor).toBeUndefined();
    expect(flattenStyle(view.getByTestId('thread-screen-composer-capsule').props.style).backgroundColor).toBe(glass.backgroundColor);
    expect(flattenStyle(view.getByTestId('thread-screen-composer-add-surface').props.style).backgroundColor).toBe(glass.backgroundColor);
  });

  it('floats the header over the timeline and keeps the canvas chrome on the plain canvas', () => {
    const view = render(<ThreadView {...createProps({ topInset: Space.xl, chatAppearance: plain() })} />);
    const headerHeight = resolveThreadHeaderHeight(Space.xl);
    expect(headerHeight).toBe(Space.xl + Space.sm + ControlSize.floatingButton + Space.sm);
    expect(view.queryByTestId('chat-background-layer')).toBeNull();
    expect(flattenStyle(view.getByTestId('thread-screen-header').props.style)).toMatchObject({
      position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: theme().colors.canvas,
      paddingTop: Space.xl + Space.sm, paddingBottom: Space.sm, paddingHorizontal: Space.lg,
    });
    // Only the 24-point tail below the opaque header fades the timeline out.
    expect(flattenStyle(view.getByTestId('thread-screen-header-scrim').props.style)).toMatchObject({ top: '100%', bottom: -Space.xl });
    expect(flattenStyle(view.getByTestId('thread-screen-timeline').props.contentContainerStyle))
      .toMatchObject({ paddingTop: headerHeight + Space.lg });
    // Navigation controls are white floating circles, like every other page header.
    // Plain header icons like the roster's (owner decision 2026-09-27); glass stays for wallpapers.
    expect(flattenStyle(view.getByTestId('thread-screen-back').props.style).backgroundColor).toBe('transparent');
    expect(flattenStyle(view.getByTestId('thread-screen-sessions').props.style).backgroundColor).toBe('transparent');
    expect(flattenStyle(view.getByTestId('thread-screen-header-pill').props.style).backgroundColor).toBe(theme().colors.surface);
    expect(flattenStyle(view.getByTestId('thread-screen-composer-region').props.style).backgroundColor).toBe(theme().colors.canvas);
    expect(view.queryByTestId('thread-screen-composer-scrim')).toBeNull();
    expect(flattenStyle(view.getByTestId('thread-screen-composer-capsule').props.style).backgroundColor).toBe(theme().colors.surface);
    expect(flattenStyle(view.getByTestId('thread-screen-composer-add-surface').props.style).backgroundColor).toBe(theme().colors.surface);
  });

  it('fills the whole screen with the wallpaper and floats every control on glass', () => {
    const view = render(<ThreadView {...createProps({
      topInset: Space.xl,
      chatAppearance: wallpaper(),
      messages: [{ id: 'timed', role: 'user', text: 'Hello', timestampMs: Date.now() }],
    })} />);
    const glass = resolveChatChromeAppearance(theme());
    const layer = view.getByTestId('chat-background-layer');
    expect(flattenStyle(layer.props.style)).toMatchObject({ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 });
    expect(view.getByTestId('chat-background-layer-image').props.blurRadius).toBe(4);
    expect(view.getByTestId('chat-background-layer-dim')).toBeTruthy();
    // The wallpaper is a sibling of the keyboard-avoiding content, so it never moves with the keyboard.
    const screen = view.getByTestId('thread-screen');
    expect(screen.props.children[0].props.appearance).toEqual(wallpaper());

    const header = flattenStyle(view.getByTestId('thread-screen-header').props.style);
    expect(header.position).toBe('absolute');
    expect(header.backgroundColor).toBeUndefined();
    expect(flattenStyle(view.getByTestId('thread-screen-header-scrim').props.style)).toMatchObject({ top: 0, bottom: -Space.xl });
    expect(flattenStyle(view.getByTestId('thread-screen-back').props.style)).toMatchObject({
      backgroundColor: glass.backgroundColor, borderColor: glass.borderColor, borderWidth: glass.borderWidth,
    });
    expect(flattenStyle(view.getByTestId('thread-screen-sessions').props.style).backgroundColor).toBe(glass.backgroundColor);
    expect(flattenStyle(view.getByTestId('thread-screen-header-pill').props.style)).toMatchObject({
      backgroundColor: glass.backgroundColor, borderColor: glass.borderColor,
    });
    // Over a photo a pill carries its own dark backing.
    expect(flattenStyle(view.getByTestId('thread-date:message:timed').props.style).backgroundColor).toBe(CHAT_PHOTO_SERVICE.service);

    const region = flattenStyle(view.getByTestId('thread-screen-composer-region').props.style);
    expect(region.backgroundColor).toBeUndefined();
    expect(view.getByTestId('thread-screen-composer-scrim')).toBeTruthy();
    expect(flattenStyle(view.getByTestId('thread-screen-composer-capsule').props.style)).toMatchObject({
      borderRadius: Radius.xl, backgroundColor: glass.backgroundColor, borderColor: glass.borderColor,
    });
  });

  it('returns the composer dock to the canvas for full-screen composition', () => {
    const view = render(<ThreadView {...createProps({ chatAppearance: wallpaper(), input: 'First\nSecond\nThird' })} />);
    fireEvent.press(view.getByTestId('thread-screen-composer-expand'));
    expect(flattenStyle(view.getByTestId('thread-screen-composer-region').props.style).backgroundColor).toBe(theme().colors.canvas);
    expect(view.queryByTestId('thread-screen-composer-scrim')).toBeNull();
    expect(flattenStyle(view.getByTestId('thread-screen-composer').props.style).backgroundColor).toBe(theme().colors.canvas);
  });
});


it('renders channel participants on the incoming side without delivery ticks and groups only the same person', () => {
  const attribution = { channel: 'slack', accountId: 'workspace', sender: { id: 'alice', name: 'Alice' } };
  const view = render(<ThreadView {...createProps({ messages: [
    { id: 'own', role: 'user', text: 'Mine', sentLocally: true, timestampMs: 105000 },
    { id: 'reply', role: 'assistant', text: 'Reply', timestampMs: 104000 },
    { id: 'bob', role: 'user', text: 'Hello', timestampMs: 103000,
      attribution: { ...attribution, sender: { id: 'bob', name: 'Bob' } } },
    { id: 'alice-2', role: 'user', text: 'Again', timestampMs: 102000, attribution },
    { id: 'alice-1', role: 'user', text: 'Hello', timestampMs: 101000, attribution,
      imageUris: ['https://example.com/photo.png'] },
  ] })} />);
  expect(view.getByTestId('thread-sender-alice-1')).toBeTruthy();
  expect(view.queryByTestId('thread-sender-alice-2')).toBeNull();
  expect(view.getByTestId('thread-sender-bob')).toBeTruthy();
  expect(flattenStyle(view.getByTestId('thread-bubble-alice-1').props.style).alignSelf).toBe('flex-start');
  expect(flattenStyle(view.getByTestId('thread-bubble-own').props.style).alignSelf).toBe('flex-end');
  expect(view.queryByTestId('thread-meta-alice-1-status')).toBeNull();
  expect(view.queryByTestId('thread-meta-bob-status')).toBeNull();
  expect(view.getByTestId('thread-meta-own-status')).toBeTruthy();
});

it('keeps a legible sender when a remote avatar fails and uses a platform ID without a name', () => {
  const { ParticipantIdentity } = require('../../components/chat/ParticipantIdentity');
  const { Image } = require('react-native');
  const view = render(<ParticipantIdentity attribution={{ channel: 'slack', sender: {
    id: 'U123', avatarUrl: 'https://cdn.example.com/avatar.png',
  } }} />);
  expect(view.getByLabelText('U123 · Slack · U123')).toBeTruthy();
  expect(view.getByText('U')).toBeTruthy();
  fireEvent(view.UNSAFE_getByType(Image), 'error', { nativeEvent: { error: 'unavailable' } });
  expect(view.UNSAFE_queryByType(Image)).toBeNull();
  expect(view.getByLabelText('U123 · Slack · U123')).toBeTruthy();
  expect(view.getByText('U')).toBeTruthy();
});


it.each(['light', 'dark'] as const)('distinguishes participants from the Agent in %s without recoloring bubbles', scheme => {
  mockScheme = scheme;
  const { participantAvatarColors } = require('../../components/chat/ParticipantIdentity');
  const attribution = { channel: 'slack', accountId: 'workspace', sender: { id: 'alice', name: 'Alice' } };
  const palette = participantAvatarColors(attribution, scheme);
  expect(participantAvatarColors({ ...attribution, sender: { ...attribution.sender, name: 'Renamed' } }, scheme)).toEqual(palette);
  const view = render(<ThreadView {...createProps({ showAgentAvatar: false, messages: [
    { id: 'reply', role: 'assistant', text: 'Reply', timestampMs: 102000 },
    { id: 'alice', role: 'user', text: 'Hello', timestampMs: 101000, attribution },
  ] })} />);
  const colors = buildTheme(scheme, scheme, builtInAccents.iceBlue).colors;
  expect(view.getByTestId('chat-agent-role')).toBeTruthy();
  expect(flattenStyle(view.getByTestId('chat-agent-role').props.style).backgroundColor).toBe(colors.accentSoft);
  // A participant speaks on the same incoming bubble as the Agent.
  expect(flattenStyle(view.getByTestId('thread-bubble-alice').props.style).backgroundColor)
    .toBe(colors.surface);
  expect(flattenStyle(view.getByTestId('thread-bubble-reply').props.style).backgroundColor)
    .toBe(colors.surface);
  expect(flattenStyle(view.getByText('A').props.style).color).toBe(palette.color);
  view.rerender(<ThreadView {...createProps({ showAgentAvatar: true, messages: [
    { id: 'reply', role: 'assistant', text: 'Reply', timestampMs: 102000 },
  ] })} />);
  expect(view.queryByTestId('chat-agent-role')).toBeNull();
});

describe('messenger timeline layout', () => {
  const entranceCalls = () => {
    const { withTiming } = require('react-native-reanimated') as { withTiming: jest.Mock };
    return withTiming.mock.calls.filter(isEntranceTiming);
  };
  const frameOpacity = (view: ReturnType<typeof render>) => (
    flattenStyle(view.getByTestId('thread-screen-timeline-frame').props.style).opacity
  );

  beforeEach(() => {
    mockListLayout.content = 0;
    mockListLayout.viewport = 0;
    mockScheme = 'light';
    mockScrollToEnd.mockClear();
    mockReducedMotion = false;
    for (const method of Object.values(mockUiFollow)) method.mockClear();
    mockUiFollow.bind.mockImplementation(() => true);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([false, true])('elects an ordinary reader in the first gesture without paging, even if begin layout is unavailable: %s', missingBeginLayout => {
    jest.useFakeTimers();
    const stamp = new Date('2026-10-04T03:10:00Z').getTime();
    const messages: UiMessage[] = Array.from({ length: 20 }, (_, index) => ({
      id: `reading:${index}`, role: 'assistant', text: `Reader body ${index}`, timestampMs: stamp + (20 - index) * 1000,
    }));
    const props = createProps({ capabilities: CAPABILITY_MATRIX.codex, messages, onLoadMoreHistory: undefined });
    const view = render(<ThreadView {...props} />);
    try {
      const timeline = () => view.getByTestId('thread-screen-timeline');
      const count = timeline().props.data.length;
      mockHistoryGeometry = { first: 0, offset: 0, header: 0, positions: Array.from({ length: count }, (_, index) => index * 200) };
      mockListLayout.content = count * 200;
      mockListLayout.viewport = 600;
      act(() => timeline().props.onLoad({ elapsedTimeInMs: 1 }));
      const event = (offset: number) => ({ nativeEvent: { contentSize: { height: count * 200 },
        layoutMeasurement: { height: 600 }, contentOffset: { y: offset } } });
      // A bottom-origin first drag can precede usable JS layouts. The next
      // native event is still the same gesture, not a second beginDrag.
      if (missingBeginLayout) mockHistoryGeometry.positions = [];
      act(() => timeline().props.onScrollBeginDrag(event(count * 200 - 600)));
      mockHistoryGeometry.positions = Array.from({ length: count }, (_, index) => index * 200);
      mockHistoryGeometry.offset = 1800;
      act(() => timeline().props.onScroll(event(1800)));
      expect(timeline().props.maintainVisibleContentPosition).toEqual({ disabled: true });
      const surviving = timeline().props.data[9].key;
      const before = mockHistoryGeometry.positions[9]! - mockHistoryGeometry.offset;
      mockScrollToOffset.mockClear();
      // Canonical text layout above the reader converges without another page
      // or another gesture. SDK viewability remains stale at index zero.
      mockHistoryGeometry.positions = mockHistoryGeometry.positions.map((y, index) => y + (index >= 9 ? 400 : 0));
      mockListLayout.content += 400;
      act(() => timeline().props.onCommitLayoutEffect());
      const index = timeline().props.data.findIndex((row: { key: string }) => row.key === surviving);
      expect(mockHistoryGeometry.positions[index]! - mockHistoryGeometry.offset).toBe(before);
      expect(mockScrollToOffset).toHaveBeenLastCalledWith({ offset: 2200, animated: false });
      expect(props.onLoadMoreHistory).toBeUndefined();
    } finally { view.unmount(); mockHistoryGeometry = null; }
  });

  it.each([false, true])('returns a bottom-origin gesture to tail follow at its actual end, including growth during the gesture: %s', growsDuringGesture => {
    jest.useFakeTimers();
    const { Platform } = require('react-native');
    const previousPlatform = Platform.OS;
    Platform.OS = 'android';
    const stamp = new Date('2026-10-04T03:10:00Z').getTime();
    const messages: UiMessage[] = Array.from({ length: 8 }, (_, index) => ({
      id: `bottom:${index}`, role: 'assistant', text: `Body ${index}`, timestampMs: stamp + (8 - index) * 1000,
    }));
    const props = createProps({ messages, onLoadMoreHistory: undefined });
    const view = render(<ThreadView {...props} />);
    try {
      const timeline = () => view.getByTestId('thread-screen-timeline');
      const count = timeline().props.data.length;
      mockListLayout.content = count * 200;
      mockListLayout.viewport = 600;
      let bottom = mockListLayout.content - 600;
      mockHistoryGeometry = { first: 0, offset: bottom, header: 0, positions: Array.from({ length: count }, (_, index) => index * 200) };
      act(() => { timeline().props.onLoad({ elapsedTimeInMs: 1 }); timeline().props.onCommitLayoutEffect(); });
      const event = () => ({ nativeEvent: { contentSize: { height: mockListLayout.content },
        layoutMeasurement: { height: 600 }, contentOffset: { y: bottom } } });
      act(() => timeline().props.onScrollBeginDrag(event()));
      if (growsDuringGesture) {
        mockScrollToEnd.mockClear();
        for (const method of Object.values(mockUiFollow)) method.mockClear();
        mockListLayout.content += 200;
        act(() => { timeline().props.onContentSizeChange(393, mockListLayout.content); timeline().props.onCommitLayoutEffect(); });
        expect(mockUiFollow.glide).not.toHaveBeenCalled();
        expect(mockScrollToEnd).not.toHaveBeenCalled(); // A live finger still owns scrolling.
        bottom = mockListLayout.content - 600;
        mockHistoryGeometry.offset = bottom;
      }
      act(() => timeline().props.onScrollEndDrag(event()));
      act(() => jest.advanceTimersByTime(160));
      for (const method of Object.values(mockUiFollow)) method.mockClear();
      const next: UiMessage = { id: 'bottom:new', role: 'assistant', text: 'New tail', timestampMs: stamp + 9000 };
      mockHistoryGeometry.positions.push(count * 200);
      mockListLayout.content += 200;
      view.rerender(<ThreadView {...props} messages={[next, ...messages]} />);
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockUiFollow.glide.mock.calls.length + mockUiFollow.snap.mock.calls.length).toBeGreaterThan(0);
      mockScrollToOffset.mockClear();
      view.rerender(<ThreadView {...props} sessionKey="agent:atlas:other-reader" messages={messages} />);
      expect(timeline().props.maintainVisibleContentPosition).toBeUndefined();
      act(() => timeline().props.onCommitLayoutEffect());
      expect(mockScrollToOffset).not.toHaveBeenCalled();
    } finally { view.unmount(); mockHistoryGeometry = null; Platform.OS = previousPlatform; }
  });

  it.each(['light', 'dark'] as const)('replaces the empty %s hint with one readable send, keeping the same timeline', scheme => {
    mockScheme = scheme;
    const { withTiming } = require('react-native-reanimated') as { withTiming: jest.Mock };
    const props = createProps({ state: { kind: 'empty' }, messages: [], input: '' });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    expect(timeline.props.data).toEqual([]);
    expect(timeline.props.initialScrollIndex).toBeUndefined();
    expect(frameOpacity(view)).toBe(1);
    const hint = view.getByTestId('thread-screen-empty');
    expect(hint.props.pointerEvents).toBe('none');
    expect(hint.props.exiting).toBeUndefined();

    withTiming.mockClear();
    const sent: UiMessage = { id: 'usr_1', renderKey: 'usr_1', role: 'user', text: '滴', timestampMs: Date.now() };
    view.rerender(<ThreadView {...props} state={{ kind: 'ready' }} messages={[sent]} sendInFlight />);
    expect(view.getByTestId('thread-screen-timeline')).toBe(timeline);
    expect(view.queryByTestId('thread-screen-empty')).toBeNull();
    expect(timeline.props.data[0].key).toBe('message:usr_1');
    expect(view.getByTestId('thread-date:message:usr_1')).toBeTruthy();
    const bubble = view.getByTestId('thread-bubble-usr_1');
    expect(flattenStyle(view.getByTestId('thread-entrance-usr_1').props.style)).toMatchObject({
      opacity: 1, transform: [{ translateX: -Space.md }, { translateY: Space.lg }, { scale: Motion.send.startScale }],
    });
    expect(frameOpacity(view)).toBe(1);
    expect(entranceCalls()).toHaveLength(1);

    const echo = { ...sent, id: 'server-1' };
    view.rerender(<ThreadView {...props} state={{ kind: 'ready' }} messages={[echo]} input="Next draft" />);
    expect(view.queryByTestId('thread-bubble-usr_1')).toBeNull();
    expect(view.getByTestId('thread-bubble-server-1')).toBe(bubble);
    expect(timeline.props.data.filter((row: { type: string }) => row.type === 'message')).toHaveLength(1);
    expect(view.UNSAFE_getByType(require('../../components/ui/Composer').Composer).props.value).toBe('Next draft');
    expect(entranceCalls()).toHaveLength(1);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('keeps the opening date outside estimated rows across keyboard, midnight and receipt changes, then pages normally', () => {
    jest.useFakeTimers();
    const timestampMs = new Date(2026, 8, 7, 23, 59).getTime();
    jest.setSystemTime(timestampMs);
    const props = createProps({ locale: 'zh-Hans', messages: [], input: '', onLoadMoreHistory: undefined });
    const sent: UiMessage = { id: 'usr_1', renderKey: 'first', role: 'user', text: 'Hello', timestampMs };
    const view = render(<ThreadView {...props} state={{ kind: 'empty' }} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    const keys = () => timeline.props.data.map((row: { key: string }) => row.key);
    const date = () => view.getByTestId('thread-date:message:first');
    view.rerender(<ThreadView {...props} messages={[sent]} keyboardVisible />);
    const bubble = view.getByTestId('thread-bubble-usr_1');
    expect(keys()).toEqual(['message:first']);
    expect(within(date()).getByText('23:59')).toBeTruthy();
    act(() => jest.advanceTimersByTime(60_000));
    expect(within(date()).getByText('昨天 23:59')).toBeTruthy();

    const echo = { ...sent, id: 'confirmed' };
    const reply: UiMessage = { id: 'answer', role: 'assistant', text: 'Hello!', timestampMs: Date.now() };
    view.rerender(<ThreadView {...props} messages={[reply, echo]} onLoadMoreHistory={jest.fn()} />);
    expect(view.getByTestId('thread-screen-timeline')).toBe(timeline);
    expect(view.getByTestId('thread-screen-history-load')).toBeTruthy();
    expect(keys()).toEqual(['message:first', 'date:message:answer', 'message:answer']);
    expect(view.getAllByTestId(/^thread-date:/)).toHaveLength(2);
    const earlier: UiMessage = { id: 'old', role: 'assistant', text: 'Yesterday', timestampMs: timestampMs - 1_000 };
    view.rerender(<ThreadView {...props} messages={[reply, echo, earlier]} keyboardVisible />);
    expect(keys()).toEqual(['date:message:old', 'message:old', 'message:first', 'date:message:answer', 'message:answer']);
    expect(view.queryByTestId('thread-date:message:first')).toBeNull();
    expect(view.getAllByTestId(/^thread-date:/)).toHaveLength(2);
    expect(view.getByTestId('thread-bubble-confirmed')).toBe(bubble);
  });

  it('keeps the same date through a second send and the same reading position when history replaces it', async () => {
    jest.useFakeTimers();
    const stamp = new Date(2026, 8, 7, 10, 0).getTime();
    const sent: UiMessage = { id: 'first', role: 'user', text: 'Hello', timestampMs: stamp };
    const reply: UiMessage = { id: 'answer', role: 'assistant', text: 'Hi!', timestampMs: stamp + 1_000 };
    const next: UiMessage = { id: 'next', role: 'user', text: 'One more', timestampMs: stamp + 2_000 };
    let finish!: () => void;
    const page = new Promise<void>(resolve => { finish = resolve; });
    const props = createProps({ input: '', onLoadMoreHistory: jest.fn(() => page) });
    const view = render(<ThreadView {...props} state={{ kind: 'empty' }} messages={[]} />);
    const list = view.getByTestId('thread-screen-timeline');
    fireEvent(list, 'load', { elapsedTimeInMs: 5 });
    view.rerender(<ThreadView {...props} messages={[sent]} />);
    const firstDate = view.getByTestId('thread-date:message:first');
    view.rerender(<ThreadView {...props} messages={[reply, sent]} />);
    view.rerender(<ThreadView {...props} messages={[next, reply, sent]} keyboardVisible />);
    expect(view.getByTestId(/^thread-date:/)).toBe(firstDate);
    expect(list.props.data[0].key).toBe('message:first');

    // The first message sits 40 points below the viewport top. Paging moves
    // the 60-point date out of the header and above the earlier message.
    mockHistoryGeometry = { first: 0, offset: 100, header: 140, positions: [0, 160, 320] };
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    act(() => {
      list.props.onCommitLayoutEffect();
      list.props.onScrollBeginDrag();
      list.props.onScroll({ nativeEvent: { contentOffset: { y: 100 }, contentSize: { height: 900 }, layoutMeasurement: { height: 600 } } });
      list.props.onStartReached();
    });
    const old: UiMessage = { id: 'old', role: 'assistant', text: 'Earlier', timestampMs: stamp - 1_000 };
    view.rerender(<ThreadView {...props} messages={[next, reply, sent, old]} />);
    expect(view.getByTestId(/^thread-date:/)).toBe(view.getByTestId('thread-date:message:old'));
    expect(list.props.data[2].key).toBe('message:first');
    mockHistoryGeometry.header = 80;
    mockHistoryGeometry.positions = [0, 60, 2060, 2220, 2380];
    mockListLayout.content = 2900;
    act(() => { list.props.onContentSizeChange(393, 2900); list.props.onCommitLayoutEffect(); });
    act(() => list.props.onCommitLayoutEffect());
    await act(async () => { finish(); await page; });
    expect(mockHistoryGeometry.positions[2]! + mockHistoryGeometry.header - mockHistoryGeometry.offset).toBe(40);
    expect(props.onLoadMoreHistory).toHaveBeenCalledTimes(1);
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('never invites a second send while an empty conversation catches up with local acceptance', () => {
    const props = createProps({ state: { kind: 'empty' }, messages: [], input: '', onChooseStarter: jest.fn() });
    const view = render(<ThreadView {...props} sendInFlight />);
    expect(view.queryByTestId('thread-screen-empty')).toBeNull();
    view.rerender(<ThreadView {...props} isRunning />);
    expect(view.queryByTestId('thread-screen-empty')).toBeNull();
    view.rerender(<ThreadView {...props} />);
    expect(view.getByTestId('thread-starter-0')).toBeTruthy();
  });

  it('never slides in history that loads into a list that was still loading', () => {
    const { withTiming } = require('react-native-reanimated') as { withTiming: jest.Mock };
    const view = render(<ThreadView {...createProps({ state: { kind: 'ready' }, messages: [] })} />);
    withTiming.mockClear();
    view.rerender(<ThreadView {...createProps({ messages: [{ id: 'h1', role: 'assistant', text: 'Earlier' }] })} />);
    expect(entranceCalls()).toHaveLength(0);
  });

  it('drops the empty hint without a fade under reduced motion', () => {
    mockReducedMotion = true;
    const view = render(<ThreadView {...createProps({ state: { kind: 'empty' }, messages: [] })} />);
    expect(view.getByTestId('thread-screen-empty').props.exiting).toBeUndefined();
  });

  const revealFades = () => {
    const { withTiming } = require('react-native-reanimated') as { withTiming: jest.Mock };
    return withTiming.mock.calls.filter(([value, config]) => {
      const timing = config as { duration?: number; easing?: { value?: unknown } } | undefined;
      return value === 1 && timing?.duration === Motion.duration.normal && timing.easing?.value === 'quad';
    });
  };

  it('opens saved history hidden until its first load settles, then fades it in complete', () => {
    jest.useFakeTimers();
    const { withTiming } = require('react-native-reanimated') as { withTiming: jest.Mock };
    withTiming.mockClear();
    const view = render(<ThreadView {...createProps()} />);
    expect(frameOpacity(view)).toBe(0);
    fireEvent(view.getByTestId('thread-screen-timeline'), 'load', { elapsedTimeInMs: 5 });
    expect(frameOpacity(view)).toBe(0);
    expect(revealFades()).toHaveLength(0);
    act(() => jest.advanceTimersByTime(20));
    expect(frameOpacity(view)).toBe(1);
    expect(revealFades()).toEqual([[1, { duration: Motion.duration.normal, easing: { kind: 'out', value: 'quad' } }]]);
    // A later reply never hides the list again.
    view.rerender(<ThreadView {...createProps({ messages: [
      { id: 'message-2', role: 'assistant', text: 'More' },
      { id: 'message-1', role: 'assistant', text: 'Ready to help.' },
    ] })} />);
    expect(frameOpacity(view)).toBe(1);
    expect(revealFades()).toHaveLength(1);
  });

  it('reveals saved history even when the list never reports its load, at once under reduced motion', () => {
    jest.useFakeTimers();
    mockReducedMotion = true;
    const { withTiming } = require('react-native-reanimated') as { withTiming: jest.Mock };
    withTiming.mockClear();
    const view = render(<ThreadView {...createProps()} />);
    expect(frameOpacity(view)).toBe(0);
    act(() => jest.advanceTimersByTime(400));
    expect(frameOpacity(view)).toBe(1);
    expect(revealFades()).toHaveLength(0);
  });

  it('keeps the draft layout until a deferred send is accepted', () => {
    const { Composer } = require('../../components/ui/Composer');
    const send = jest.fn();
    const view = render(<ThreadView {...createProps({ input: 'Line one\nLine two', onSend: send })} />);
    fireEvent.press(view.getByTestId('thread-screen-composer-primary'));
    expect(send).toHaveBeenCalledTimes(1);
    expect(view.UNSAFE_getByType(Composer).props.holdHeight).toBe(false);
    act(() => send.mock.calls[0][0]());
    expect(view.UNSAFE_getByType(Composer).props.holdHeight).toBe(true);
  });

  it('holds the composer at the sent draft height until the list lays out the sent row', () => {
    jest.useFakeTimers();
    const { Composer } = require('../../components/ui/Composer');
    const props = createProps({ input: 'Line one\nLine two' });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    const held = () => view.UNSAFE_getByType(Composer).props.holdHeight;
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    fireEvent.press(view.getByTestId('thread-screen-composer-primary'));
    expect(props.onSend).toHaveBeenCalledTimes(1);
    const sent: UiMessage = { id: 'usr_sent', role: 'user', text: 'Line one\nLine two', timestampMs: Date.now() };
    view.rerender(<ThreadView {...props} input="" messages={[sent, ...props.messages]} />);
    expect(held()).toBe(true);
    // FlashList positions the new row in a later commit; the composer shrinks in that one.
    act(() => timeline.props.onCommitLayoutEffect());
    expect(held()).toBe(true);
    mockListLayout.content = 1010;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(held()).toBe(false);

    // A send whose row never lands in the measured list still lets the composer shrink.
    view.rerender(<ThreadView {...props} input="Again" messages={[sent, ...props.messages]} />);
    fireEvent.press(view.getByTestId('thread-screen-composer-primary'));
    expect(held()).toBe(true);
    act(() => jest.advanceTimersByTime(320));
    expect(held()).toBe(false);
  });

  it('pins the newest row in the same layout commit while the reader follows, never while reading history', () => {
    jest.useFakeTimers();
    const view = render(<ThreadView {...createProps()} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    // FlashList places the list itself until it has loaded.
    act(() => timeline.props.onCommitLayoutEffect());
    mockListLayout.content = 940;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    mockListLayout.content = 1010;
    act(() => timeline.props.onCommitLayoutEffect());
    // Synchronously, in the commit that grew the rows: no frame to wait for.
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    // A keyboard or composer that shrinks the viewport keeps the newest row in view.
    mockListLayout.viewport = 320;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(2);

    fireEvent(timeline, 'scrollBeginDrag');
    fireEvent.scroll(timeline, scrollEvent(800));
    mockListLayout.content = 1400;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(2);

    // Estimated row heights shrinking must not pull a reader back to the end.
    fireEvent.scroll(timeline, scrollEvent(40));
    mockListLayout.content = 1300;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(2);
    act(() => jest.advanceTimersByTime(20));
    expect(mockScrollToEnd).toHaveBeenCalledTimes(2);
  });

  it.each(['openclaw', 'hermes', 'claude-code'] as const)(
    'keeps a history drag and momentum authoritative as virtual row estimates change (%s)', (backend) => {
      jest.useFakeTimers();
      const view = render(<ThreadView {...createProps({ capabilities: CAPABILITY_MATRIX[backend] })} />);
      const timeline = view.getByTestId('thread-screen-timeline');
      mockListLayout.content = 20_000;
      mockListLayout.viewport = 600;
      act(() => timeline.props.onCommitLayoutEffect());
      fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
      const position = (height: number, remaining: number) => ({ nativeEvent: {
        contentSize: { height, width: 393 }, layoutMeasurement: { height: 600, width: 393 },
        contentOffset: { x: 0, y: height - 600 - remaining },
      } });
      // The first finger movement is still inside the old bottom-follow threshold.
      fireEvent(timeline, 'scrollBeginDrag');
      fireEvent.scroll(timeline, position(20_000, 15));
      mockListLayout.content = 20_600;
      act(() => timeline.props.onCommitLayoutEffect());
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      // The real device re-estimated thousands of points while only 1,166 away.
      fireEvent.scroll(timeline, position(20_600, 1_166));
      mockListLayout.content = 17_600;
      act(() => timeline.props.onCommitLayoutEffect());
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      fireEvent(timeline, 'scrollEndDrag', position(17_600, 900));
      fireEvent(timeline, 'momentumScrollBegin');
      act(() => jest.advanceTimersByTime(200));
      mockListLayout.content = 15_000;
      act(() => timeline.props.onCommitLayoutEffect());
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      fireEvent(timeline, 'momentumScrollEnd', position(15_000, 1_200));
      // A late measurement and earlier-history prepend preserve the resting reader too.
      mockListLayout.content = 12_000;
      act(() => timeline.props.onCommitLayoutEffect());
      mockListLayout.content = 24_000;
      act(() => timeline.props.onCommitLayoutEffect());
      fireEvent(timeline, 'contentSizeChange', 393, 24_000);
      act(() => jest.advanceTimersByTime(200));
      expect(mockScrollToEnd).not.toHaveBeenCalled();
      expect(view.getByTestId('thread-screen-scroll-to-bottom-container').props.pointerEvents).toBe('auto');
    },
  );

  it('resumes following only after a slow drag settles at the end, and cancels settling on another drag', () => {
    jest.useFakeTimers();
    const view = render(<ThreadView {...createProps()} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 2000;
    mockListLayout.viewport = 600;
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    fireEvent(timeline, 'scrollBeginDrag');
    fireEvent(timeline, 'scrollEndDrag', scrollEvent(0));
    act(() => jest.advanceTimersByTime(200));
    mockListLayout.content = 2050;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    mockScrollToEnd.mockClear();
    fireEvent(timeline, 'scrollBeginDrag');
    fireEvent(timeline, 'scrollEndDrag', scrollEvent(0));
    fireEvent(timeline, 'scrollBeginDrag');
    act(() => jest.advanceTimersByTime(200));
    mockListLayout.content = 2100;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    fireEvent(timeline, 'scrollEndDrag', scrollEvent(300));
    view.rerender(<ThreadView {...createProps({ sessionKey: 'another-session' })} />);
    act(() => jest.advanceTimersByTime(200));
    act(() => view.getByTestId('thread-screen-timeline').props.onCommitLayoutEffect());
    fireEvent(view.getByTestId('thread-screen-timeline'), 'load', { elapsedTimeInMs: 5 });
    mockListLayout.content = 2200;
    act(() => view.getByTestId('thread-screen-timeline').props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: false });
  });

  it('glides a new row into view while following, and keeps the exact end for growth, the keyboard and big bursts', () => {
    jest.useFakeTimers();
    const buttonVisible = (view: ReturnType<typeof render>) => view.getByTestId('thread-screen-scroll-to-bottom-container', { includeHiddenElements: true }).props.pointerEvents === 'auto';
    const first: UiMessage = { id: 'm1', role: 'assistant', text: 'One' };
    const props = createProps({ messages: [first] });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });

    // The send's own scroll request leaves the pinning to the commit that adds the row.
    const sent: UiMessage = { id: 'usr_2', renderKey: 'usr_2', role: 'user', text: 'Two' };
    view.rerender(<ThreadView {...props} messages={[sent, first]} scrollToBottomRequestAt={1} />);
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    mockListLayout.content = 980;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: true });
    // Growth during the glide re-targets it, and its scroll events never reveal the return action.
    mockListLayout.content = 1004;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: true });
    fireEvent.scroll(timeline, scrollEvent(300));
    expect(buttonVisible(view)).toBe(false);
    // So does a composer that shrinks right after the send.
    mockListLayout.viewport = 560;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: true });

    // Once settled, a growing reply keeps the exact end.
    act(() => jest.advanceTimersByTime(500));
    mockListLayout.content = 1030;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });

    // A new row that arrives with a keyboard change snaps with the viewport.
    const third: UiMessage = { id: 'm3', role: 'assistant', text: 'Three' };
    view.rerender(<ThreadView {...props} messages={[third, sent, first]} />);
    mockListLayout.content = 1090;
    mockListLayout.viewport = 320;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });

    // A burst taller than the glide budget snaps.
    const fourth: UiMessage = { id: 'm4', role: 'assistant', text: 'Four' };
    view.rerender(<ThreadView {...props} messages={[fourth, third, sent, first]} />);
    mockListLayout.content = 1500;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
  });

  it('never glides under reduced motion', () => {
    mockReducedMotion = true;
    const first: UiMessage = { id: 'm1', role: 'assistant', text: 'One' };
    const props = createProps({ messages: [first] });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    view.rerender(<ThreadView {...props} messages={[{ id: 'm2', role: 'assistant', text: 'Two' }, first]} />);
    mockListLayout.content = 960;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
  });

  const onPlatform = (platform: 'ios' | 'android', run: () => void) => {
    const { Platform } = require('react-native');
    const previous = Platform.OS;
    Platform.OS = platform;
    try { run(); } finally { Platform.OS = previous; }
  };
  const layoutEvent = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 393, height } } });

  it('keeps an iOS glide going when its row reports its size, and jumps for a moved viewport', () => {
    jest.useFakeTimers();
    const first: UiMessage = { id: 'm1', role: 'assistant', text: 'One' };
    const props = createProps({ messages: [first] });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    expect(mockUiFollow.bind).not.toHaveBeenCalled();
    fireEvent(timeline, 'layout', layoutEvent(600));
    fireEvent(timeline, 'contentSizeChange', 393, 900);
    act(() => jest.advanceTimersByTime(20));
    mockScrollToEnd.mockClear();

    const second: UiMessage = { id: 'm2', role: 'assistant', text: 'Two' };
    view.rerender(<ThreadView {...props} messages={[second, first]} />);
    mockListLayout.content = 980;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: true });
    // The native size report that follows the row re-targets the glide instead of cutting it short.
    fireEvent(timeline, 'contentSizeChange', 393, 980);
    act(() => jest.advanceTimersByTime(20));
    expect(mockScrollToEnd.mock.calls).toEqual([[{ animated: true }], [{ animated: true }]]);
    // A send while it glides leaves the pinning to the glide: no second, explicit return.
    fireEvent.scroll(timeline, scrollEvent(300));
    view.rerender(<ThreadView {...props} messages={[second, first]} scrollToBottomRequestAt={2} />);
    expect(mockScrollToEnd).toHaveBeenCalledTimes(2);
    // A keyboard that moves the viewport keeps the exact end.
    fireEvent(timeline, 'layout', layoutEvent(320));
    act(() => jest.advanceTimersByTime(20));
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    expect(mockUiFollow.glide).not.toHaveBeenCalled();
  });

  it('glides a growing reply and each new row on the UI thread on Android, and ends that glide there', () => onPlatform('android', () => {
    jest.useFakeTimers();
    const first: UiMessage = { id: 'm1', role: 'assistant', text: 'One' };
    const props = createProps({ messages: [first] });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    expect(mockUiFollow.bind).toHaveBeenCalledTimes(1);
    fireEvent(timeline, 'layout', layoutEvent(600));
    fireEvent.scroll(timeline, scrollEvent(0));

    // The reply's first words grow its row: a glide from where JS last saw the list.
    mockListLayout.content = 1004;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockUiFollow.glide).toHaveBeenLastCalledWith(1, 1400);
    // Its native size report re-targets the glide in flight.
    fireEvent(timeline, 'contentSizeChange', 393, 2104);
    act(() => jest.advanceTimersByTime(20));
    expect(mockUiFollow.glide).toHaveBeenLastCalledWith(2, 1400);
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    // The settled report clears the glide: the next growth starts a new one.
    act(() => mockUiFollowCallbacks?.onSettled(1));
    fireEvent.scroll(timeline, scrollEvent(300));
    expect(view.getByTestId('thread-screen-scroll-to-bottom-container', { includeHiddenElements: true }).props.pointerEvents).not.toBe('auto');
    act(() => mockUiFollowCallbacks?.onSettled(2));
    const second: UiMessage = { id: 'm2', role: 'assistant', text: 'Two' };
    view.rerender(<ThreadView {...props} messages={[second, first]} />);
    mockListLayout.content = 1080;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockUiFollow.glide).toHaveBeenLastCalledWith(3, 1100);

    // A moved viewport ends the glide on the UI thread, after its last step.
    fireEvent(timeline, 'layout', layoutEvent(320));
    act(() => jest.advanceTimersByTime(20));
    expect(mockUiFollow.snap).toHaveBeenCalledTimes(1);
    // With no glide in flight, jumps stay native.
    mockListLayout.content = 1800;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    expect(mockUiFollow.snap).toHaveBeenCalledTimes(1);

    // The reader's drag takes a glide in flight over.
    mockListLayout.content = 1840;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockUiFollow.glide).toHaveBeenCalledTimes(4);
    fireEvent(timeline, 'scrollBeginDrag');
    expect(mockUiFollow.stop).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(mockUiFollow.stop).toHaveBeenCalledTimes(1);
  }));

  it('follows natively on Android when the list cannot be followed on the UI thread', () => onPlatform('android', () => {
    jest.useFakeTimers();
    const first: UiMessage = { id: 'm1', role: 'assistant', text: 'One' };
    const props = createProps({ messages: [first] });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    mockListLayout.content = 1004;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockUiFollow.glide).toHaveBeenCalledTimes(1);
    // The UI thread could not measure the list: jump natively, and keep following natively.
    act(() => mockUiFollowCallbacks?.onUnavailable());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    mockListLayout.content = 1040;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenCalledTimes(2);
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    expect(mockUiFollow.glide).toHaveBeenCalledTimes(1);

    // A list that cannot be bound follows like iOS from the start.
    mockUiFollow.bind.mockImplementation(() => false);
    view.rerender(<ThreadView {...createProps({ sessionKey: 'another-session', messages: [first] })} />);
    const next = view.getByTestId('thread-screen-timeline');
    act(() => next.props.onCommitLayoutEffect());
    fireEvent(next, 'load', { elapsedTimeInMs: 5 });
    mockListLayout.content = 1100;
    act(() => next.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    expect(mockUiFollow.glide).toHaveBeenCalledTimes(1);
  }));

  it('pulls an offset pushed past the end of a short list back, but never fights the reader', () => {
    const view = render(<ThreadView {...createProps()} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    const scrolledTo = (offset: number, height = 900) => ({ nativeEvent: {
      contentSize: { height, width: 393 }, layoutMeasurement: { height: 600, width: 393 }, contentOffset: { y: offset, x: 0 },
    } });
    // Older rows inserted above keep the visible rows in place and leave the offset past the end.
    fireEvent.scroll(timeline, scrolledTo(520));
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    mockScrollToEnd.mockClear();
    fireEvent.scroll(timeline, scrolledTo(300));
    fireEvent.scroll(timeline, scrolledTo(40, 400));
    expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    // A reader's own bounce past the end belongs to the native view.
    mockScrollToEnd.mockClear();
    fireEvent(timeline, 'scrollBeginDrag');
    fireEvent.scroll(timeline, scrolledTo(360));
    expect(mockScrollToEnd).not.toHaveBeenCalled();
  });

  it('keeps read receipts paused until the animated return to the bottom finishes', () => {
    const onFollowingChange = jest.fn();
    const props = createProps({ sessionKey: 'first', onFollowingChange });
    const view = render(<ThreadView {...props} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    fireEvent(timeline, 'scrollBeginDrag');
    fireEvent.scroll(timeline, scrollEvent(900));
    fireEvent(timeline, 'momentumScrollEnd', scrollEvent(900));
    expect(onFollowingChange.mock.calls).toEqual([[false]]);
    fireEvent.press(view.getByTestId('thread-screen-scroll-to-bottom'));
    expect(onFollowingChange.mock.calls).toEqual([[false]]);
    fireEvent(timeline, 'momentumScrollEnd', scrollEvent(0));
    expect(onFollowingChange.mock.calls).toEqual([[false], [true]]);

    fireEvent(timeline, 'scrollBeginDrag');
    fireEvent(timeline, 'momentumScrollEnd', scrollEvent(300));
    view.rerender(<ThreadView {...props} sessionKey="next" />);
    expect(onFollowingChange.mock.calls).toEqual([[false], [true], [false], [true]]);
  });

  it('does not follow layout commits while composing full screen or returning to the bottom', () => {
    const view = render(<ThreadView {...createProps({ input: 'First\nSecond\nThird' })} />);
    const timeline = view.getByTestId('thread-screen-timeline');
    mockListLayout.content = 900;
    mockListLayout.viewport = 600;
    act(() => timeline.props.onCommitLayoutEffect());
    fireEvent(timeline, 'load', { elapsedTimeInMs: 5 });
    fireEvent.press(view.getByTestId('thread-screen-composer-expand'));
    mockListLayout.content = 1200;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('thread-screen-composer-collapse'));

    fireEvent(timeline, 'scrollBeginDrag');
    fireEvent.scroll(timeline, scrollEvent(900));
    fireEvent.press(view.getByTestId('thread-screen-scroll-to-bottom'));
    expect(mockScrollToEnd).toHaveBeenLastCalledWith({ animated: true });
    mockScrollToEnd.mockClear();
    mockListLayout.content = 1500;
    act(() => timeline.props.onCommitLayoutEffect());
    expect(mockScrollToEnd).not.toHaveBeenCalled();
  });

  it('hands the list the same row objects and renderer for rows a streamed chunk did not change', () => {
    const history: UiMessage[] = [
      { id: 'a1', role: 'assistant', text: 'Hello', timestampMs: 2_000 },
      { id: 'u1', role: 'user', text: 'Hi', timestampMs: 1_000 },
    ];
    const asked: UiMessage = { id: 'u2', role: 'user', text: 'More please', timestampMs: 2_500 };
    const live = (text: string): UiMessage => ({
      id: 'streaming', renderKey: 'reply:3000:0', role: 'assistant', text, streaming: true, timestampMs: 3_000,
    });
    const props = createProps({ isRunning: true, messages: [live('Wor'), asked, ...history] });
    const view = render(<ThreadView {...props} />);
    const timeline = () => view.getByTestId('thread-screen-timeline');
    const before = timeline().props.data as ReadonlyArray<{ key: string }>;
    const renderItem = timeline().props.renderItem;

    // The controller rebuilds every message object for each chunk.
    view.rerender(<ThreadView {...props} messages={[live('World'), { ...asked }, ...history.map((message) => ({ ...message }))]} />);
    const after = timeline().props.data as ReadonlyArray<{ key: string }>;
    expect(after.filter((row, index) => row !== before[index]).map((row) => row.key)).toEqual(['message:reply:3000:0']);
    expect(timeline().props.renderItem).toBe(renderItem);

    view.rerender(<ThreadView {...props} messages={[live('World'), { ...asked }, ...history]} />);
    expect(timeline().props.data).toBe(after);
  });

  it('lets the first streamed words of a run enter like a reply', () => {
    const { withTiming } = require('react-native-reanimated') as { withTiming: jest.Mock };
    const earlier: UiMessage = { id: 'h1', role: 'assistant', text: 'Earlier', timestampMs: 1_000 };
    const props = createProps({ messages: [earlier], isRunning: true });
    const view = render(<ThreadView {...props} />);
    const keys = () => (view.getByTestId('thread-screen-timeline').props.data as ReadonlyArray<{ key: string }>)
      .map((row) => row.key).filter((key) => key.startsWith('message:'));
    // Nothing stands for the reply before its words.
    expect(keys()).toEqual(['message:h1']);
    withTiming.mockClear();
    // A run the phone did not start: its first words arrive.
    const streamed: UiMessage = { id: 'streaming', renderKey: 'reply:5000:0', role: 'assistant', text: 'Checking the channel.', streaming: true, timestampMs: 5_000 };
    view.rerender(<ThreadView {...props} messages={[streamed, earlier]} />);
    expect(keys()).toEqual(['message:h1', 'message:reply:5000:0']);
    expect(entranceCalls()).toHaveLength(1);
  });

  it('shows the first Android text immediately and fades only an appended tail on the same reply', () => {
    const { Platform } = require('react-native');
    const previous = Platform.OS;
    Platform.OS = 'android';
    try {
      const first: UiMessage = {
        id: 'chunk', renderKey: 'reply:1', role: 'assistant', text: 'Meet me at the north gate.', streaming: true,
      };
      const props = createProps({ messages: [first], isRunning: true });
      mockPacedText = '';
      const view = render(<ThreadView {...props} />);
      expect(view.queryByTestId('thread-bubble-chunk')).toBeNull();
      mockPacedText = undefined;
      view.rerender(<ThreadView {...props} messages={[{ ...first, timestampMs: 3_000 }]} />);
      const markdown = view.getByTestId('thread-markdown-chunk');
      expect(markdown.props.markdown).toBe(first.text);
      expect(markdown.props.streamingAnimation).toBe(false);
      view.rerender(<ThreadView {...props} messages={[{ ...first, timestampMs: 4_000 }]} />);
      expect(markdown.props.streamingAnimation).toBe(false);
      const extended = { ...first, text: first.text + ' We can picnic by the river.' };
      view.rerender(<ThreadView {...props} messages={[extended]} />);
      expect(view.getByTestId('thread-markdown-chunk')).toBe(markdown);
      expect(markdown.props.streamingAnimation).toBe(true);
      view.rerender(<ThreadView {...props} messages={[{ ...extended, id: 'settled', streaming: false }]} />);
      expect(view.getByTestId('thread-markdown-settled')).toBe(markdown);
      expect(markdown.props.streamingAnimation).toBe(true);
      view.rerender(<ThreadView {...props} messages={[{ ...first, renderKey: 'reply:2', text: 'New answer' }]} />);
      expect(view.getByTestId('thread-markdown-chunk').props.streamingAnimation).toBe(false);
    } finally {
      mockPacedText = undefined;
      Platform.OS = previous;
    }
  });

  it('lets the last streamed words finish in streaming mode, then settles without changing the text', () => {
    jest.useFakeTimers();
    const { STREAM_SETTLE_HOLD_MS } = require('../../chat/useStreamingSettleHold') as { STREAM_SETTLE_HOLD_MS: number };
    const streaming: UiMessage = {
      id: 'streaming', renderKey: 'reply:1:0', role: 'assistant', text: 'Scores:\n- > 25 wins', streaming: true, timestampMs: 1_000,
    };
    const view = render(<ThreadView {...createProps({ isRunning: true, messages: [streaming] })} />);
    const markdown = view.getByTestId('thread-markdown-streaming');
    // Complete text is never rewritten while streaming, so it matches the settled reply.
    expect(markdown.props.markdown).toBe('Scores:\n- > 25 wins');
    expect(markdown.props.streamingAnimation).toBe(true);

    const settled: UiMessage = { ...streaming, id: 'final_run', text: 'Scores:\n- > 25 wins\n- 20~25 ties', streaming: false };
    view.rerender(<ThreadView {...createProps({ messages: [settled] })} />);
    expect(view.getByTestId('thread-markdown-final_run')).toBe(markdown);
    expect(markdown.props.markdown).toBe(settled.text);
    expect(markdown.props.streamingAnimation).toBe(true);
    act(() => jest.advanceTimersByTime(STREAM_SETTLE_HOLD_MS));
    expect(markdown.props.streamingAnimation).toBe(false);
    expect(markdown.props.markdown).toBe(settled.text);
  });

  it('never puts a settled history reply in streaming mode', () => {
    const view = render(<ThreadView {...createProps({ messages: [{ id: 'h1', role: 'assistant', text: 'Done - > 25' }] })} />);
    expect(view.getByTestId('thread-markdown-h1').props.streamingAnimation).toBe(false);
    expect(view.getByTestId('thread-markdown-h1').props.markdown).toBe('Done - > 25');
  });
});
