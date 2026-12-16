import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { WELCOME_AGENTS, WelcomeScreen } from './WelcomeScreen';

const mockOpenExternalUrl = jest.fn(async (_url: string, _onError: () => void) => undefined);
let mockSafeBottom = 16;
let mockFrame = { width: 390, height: 844 };
let consoleErrorSpy: jest.SpyInstance;

jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  const host = (name: string) => ({ children, ...props }: { children?: React.ReactNode }) => (
    ReactRuntime.createElement(name, props, children)
  );
  return {
    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default },
    ScrollView: host('ScrollView'),
    Image: host('Image'),
    Pressable: host('Pressable'),
    Text: host('Text'),
    View: host('View'),
    StyleSheet: {
      hairlineWidth: 0.5,
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) => Object.assign({}, ...(Array.isArray(style) ? style : [style])),
    },
  };
});

// The living painting has its own tests; here it only needs to follow the appearance.
jest.mock('./BreezeArtwork', () => {
  const ReactRuntime = require('react');
  return { BreezeArtwork: (props: { dusk: boolean }) => ReactRuntime.createElement('BreezeArtwork', { testID: 'welcome-breeze', ...props }) };
});

jest.mock('react-native-reanimated', () => {
  const ReactRuntime = require('react');
  const animation = { duration: () => animation };
  return {
    __esModule: true,
    default: { View: ({ children, ...props }: { children?: React.ReactNode }) => ReactRuntime.createElement('AnimatedView', props, children) },
    FadeIn: animation,
    useReducedMotion: () => false,
  };
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaFrame: () => mockFrame,
  useSafeAreaInsets: () => ({ top: 24, bottom: mockSafeBottom, left: 0, right: 0 }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('lucide-react-native', () => ({ ArrowUp: () => null, ArrowUpRight: () => null, Settings: () => null, X: () => null }));

jest.mock('../../services/analytics/events', () => ({ analyticsEvents: { onboardingDemo: jest.fn() } }));

let mockScheme = 'light';
jest.mock('../../theme', () => ({
  useAppTheme: () => ({
    resolvedScheme: mockScheme,
    theme: { colors: { canvas: '#ffffff', ink: '#111113', inkSecondary: '#6b6b72', line: '#e6e6ea' } },
  }),
}));

jest.mock('../../components/ui/Companion', () => ({ Companion: () => null }));
jest.mock('../../components/ui/Bubble', () => ({ Bubble: 'Text' }));
jest.mock('../../components/chat/MessageEntrance', () => ({ MessageEntrance: 'Entrance' }));

jest.mock('../../components/ui/PlatformMark', () => {
  const ReactRuntime = require('react');
  return {
    PlatformDisc: ({ platform, size }: { platform: string; size: number }) => (
      ReactRuntime.createElement('PlatformDisc', { platform, size })
    ),
  };
});

jest.mock('../../components/ui/Button', () => {
  const ReactRuntime = require('react');
  return {
    Button: ({ testID, label, onPress, accessibilityHint }: {
      testID?: string; label: string; onPress: () => void; accessibilityHint?: string;
    }) => (
      ReactRuntime.createElement('Pressable', { testID, onPress, accessibilityLabel: label, accessibilityHint })
    ),
  };
});

jest.mock('../../components/ui/FloatingButton', () => {
  const ReactRuntime = require('react');
  return {
    FloatingButton: ({ testID, accessibilityLabel, onPress }: { testID?: string; accessibilityLabel: string; onPress: () => void }) => (
      ReactRuntime.createElement('Pressable', { testID, accessibilityLabel, onPress })
    ),
  };
});

jest.mock('../../utils/openExternalUrl', () => ({
  openExternalUrl: (url: string, onError: () => void) => mockOpenExternalUrl(url, onError),
}));

describe('WelcomeScreen', () => {
  beforeAll(() => {
    const originalConsoleError = console.error;
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown, ...rest: unknown[]) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
      originalConsoleError(message, ...rest);
    });
  });

  afterAll(() => {
    consoleErrorSpy.mockRestore();
  });

  beforeEach(() => {
    mockOpenExternalUrl.mockClear();
  });

  it('leads with every pairable agent product as stacked marks and names', () => {
    const view = render(<WelcomeScreen onConnect={jest.fn()} />);

    expect(WELCOME_AGENTS.map((agent) => agent.platform)).toEqual(['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness']);
    const discs = view.UNSAFE_getAllByType('PlatformDisc' as unknown as React.ComponentType);
    expect(discs.map((disc) => disc.props.platform)).toEqual(['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness']);
    expect(view.getByTestId('welcome-breeze', { includeHiddenElements: true }).props.dusk).toBe(false);
    // The marks are a still row: no disclosure, names only for assistive technology.
    const agents = view.getByTestId('welcome-agents');
    expect(agents.props.accessibilityLabel).toBe('OpenClaw · Hermes · Codex · Claude Code · Pi · DeepSeek Harness');
    expect(agents.props.onPress).toBeUndefined();
    expect(agents.props.accessibilityRole).toBeUndefined();
    expect(view.getByText('Away from your computer?\nKeep chatting.')).toBeTruthy();
    // Marks overlap their left neighbour and keep the names' left-to-right order in every locale.
    const styleOf = (testID: string) => Object.assign({}, ...[view.getByTestId(testID, { includeHiddenElements: true }).props.style].flat().filter(Boolean));
    expect(styleOf('welcome-agent-marks')).toMatchObject({ flexDirection: 'row', direction: 'ltr' });
    expect(styleOf('welcome-agent-openclaw').marginLeft).toBeUndefined();
    expect(styleOf('welcome-agent-hermes').marginLeft).toBeLessThan(0);
    expect(styleOf('welcome-agent-pi').marginLeft).toBeLessThan(0);
    // The marks are decoration for the names line, not separate accessibility stops.
    expect(view.getByTestId('welcome-agent-marks', { includeHiddenElements: true }).props.importantForAccessibility).toBe('no-hide-descendants');
    expect(view.queryByTestId('welcome-agent-openclaw')).toBeNull();
  });

  it('gives both filled actions the same height with room between them', () => {
    const view = render(<WelcomeScreen onConnect={jest.fn()} />);
    const pair = view.getByTestId('welcome-primary-actions');
    const sizes = pair.props.children.map((button: React.ReactElement<{ size?: string }>) => button.props.size);
    expect(sizes).toEqual(['lg', 'lg']);
    expect(Object.assign({}, ...[pair.props.style].flat()).gap).toBeGreaterThanOrEqual(12);
  });

  it.each([
    [393, 807, 2.05], [320, 568, 2.32], [568, 320, 1.32], [360, 844, 1.36],
  ])('puts Connect in its final layout before the first Android tap at %d × %d', (width, height, ratio) => {
    const { Platform, StyleSheet } = require('react-native');
    const previous = { os: Platform.OS, frame: mockFrame, bottom: mockSafeBottom };
    Platform.OS = 'android';
    mockFrame = { width, height };
    mockSafeBottom = 48;
    try {
      const onConnect = jest.fn();
      const view = render(<WelcomeScreen onConnect={onConnect} />);
      const cover = () => StyleSheet.flatten(view.getByTestId('welcome-cover',
        { includeHiddenElements: true }).props.style).aspectRatio;
      const button = view.getByTestId('welcome-connect');
      expect(cover()).toBe(ratio);
      fireEvent(view.getByTestId('welcome-screen'), 'layout', { nativeEvent: { layout: mockFrame } });
      expect(cover()).toBe(ratio);
      expect(view.getByTestId('welcome-connect')).toBe(button);
      fireEvent.press(button);
      expect(onConnect).toHaveBeenCalledTimes(1);
    } finally {
      mockFrame = previous.frame;
      mockSafeBottom = previous.bottom;
      Platform.OS = previous.os;
    }
  });

  it('uses the current window when returning from the demo after resizing', () => {
    const before = mockFrame;
    const view = render(<WelcomeScreen onConnect={jest.fn()} />);
    fireEvent(view.getByTestId('welcome-screen'), 'layout', { nativeEvent: { layout: before } });
    fireEvent.press(view.getByTestId('welcome-demo'));
    try {
      mockFrame = { width: 844, height: 390 };
      fireEvent.press(view.getByLabelText('Close'));
      const intro = view.getByTestId('welcome-intro');
      expect(intro.props.style).toContainEqual(expect.objectContaining({ flexDirection: 'row' }));
    } finally {
      mockFrame = before;
    }
  });

  it('responds to the space available inside a tablet window', () => {
    const view = render(<WelcomeScreen onConnect={jest.fn()} />);
    const isWide = () => view.getByTestId('welcome-intro').props.style.some((v?: { flexDirection?: string }) => v?.flexDirection === 'row');
    const layout = (width: number) => fireEvent(view.getByTestId('welcome-screen'), 'layout', { nativeEvent: { layout: { width } } });
    layout(840);
    expect(isWide()).toBe(true);
    layout(340);
    expect(isWide()).toBe(false);
    fireEvent(view.getByTestId('welcome-screen'), 'layout', { nativeEvent: { layout: { width: 568, height: 320 } } });
    expect(isWide()).toBe(true);
  });

  it('keeps the welcome action in place as the artwork changes with the appearance', () => {
    const props = { onConnect: jest.fn() };
    const view = render(<WelcomeScreen {...props} />);
    const artwork = () => view.getByTestId('welcome-breeze', {includeHiddenElements: true}).props.dusk;
    const action = view.getByTestId('welcome-connect');
    expect(artwork()).toBe(false);
    try {
      mockScheme = 'dark';
      view.rerender(<WelcomeScreen {...props} />);
      expect(artwork()).toBe(true);
      expect(view.getByTestId('welcome-connect')).toBe(action);
    } finally {
      mockScheme = 'light';
    }
  });

  it('reserves Android system buttons outside the scroll area and adapts the cover when only insets change', () => {
    const { Platform, StyleSheet } = require('react-native');
    const previous = Platform.OS;
    Platform.OS = 'android';
    mockSafeBottom = 0;
    try {
      const props = { onConnect: jest.fn(), onGuides: jest.fn() };
      const view = render(<WelcomeScreen {...props} />);
      const root = () => view.getByTestId('welcome-screen');
      const ratio = () => StyleSheet.flatten(view.getByTestId('welcome-cover', { includeHiddenElements: true }).props.style).aspectRatio;
      fireEvent(root(), 'layout', { nativeEvent: { layout: { width: 390, height: 812 } } });
      const full = ratio();
      const action = view.getByTestId('welcome-connect');
      mockSafeBottom = 48;
      view.rerender(<WelcomeScreen {...props} />);
      expect(StyleSheet.flatten(root().props.style).paddingBottom).toBe(48);
      expect(ratio()).toBeGreaterThan(full);
      expect(view.getByTestId('welcome-connect')).toBe(action);
      expect(view.getByTestId('welcome-open-source')).toBeTruthy();
      mockSafeBottom = 0;
      view.rerender(<WelcomeScreen {...props} />);
      expect(ratio()).toBe(full);
    } finally {
      mockSafeBottom = 16;
      Platform.OS = previous;
    }
  });

  it('gives the connect button room on a short phone and restores the full cover on resize', () => {
    const view = render(<WelcomeScreen onConnect={jest.fn()} />);
    const resize = (height: number) => fireEvent(view.getByTestId('welcome-screen'), 'layout', {
      nativeEvent: { layout: { width: 320, height } },
    });
    const ratio = () => Object.assign({}, ...view.getByTestId('welcome-cover', { includeHiddenElements: true })
      .props.style.filter(Boolean)).aspectRatio;
    const regular = ratio();
    resize(568);
    const short = ratio();
    const description = 'Send tasks to the AI assistants on your computer.';
    expect(view.queryByText(description)).toBeNull();
    const action = view.getByTestId('welcome-connect');
    const demo = view.getByTestId('welcome-demo');
    resize(667);
    expect(ratio()).toBeGreaterThan(regular);
    expect(ratio()).toBeLessThan(short);
    expect(view.getByText(description)).toBeTruthy();
    expect(view.getByTestId('welcome-demo')).toBe(demo);
    resize(800);
    expect(ratio()).toBe(regular);
    expect(view.getByText(description)).toBeTruthy();
    expect(view.getByTestId('welcome-connect')).toBe(action);
  });

  it('keeps the demo local through send and approval, then offers real setup', () => {
    const onConnect = jest.fn();
    const onGuides = jest.fn();
    const view = render(<WelcomeScreen onConnect={onConnect} onGuides={onGuides} />);
    const press = (id: string) => fireEvent.press(view.getByTestId(id));
    expect(view.getByTestId('welcome-guides').props.accessibilityLabel).toBe('How do I install an AI assistant?');
    press('welcome-guides');
    expect(onGuides).toHaveBeenCalledTimes(1);
    press('welcome-demo');
    expect(view.getByRole('header', { name: /Codex.*Demo · No file access/ })).toBeTruthy();
    expect(view.getByText('Try sending this sample task. No agent will start.')).toBeTruthy();
    expect(view.getByTestId('demo-draft').props.children).toBe('Organize these sample screenshots.');
    expect(view.getByTestId('demo-send').props.accessibilityLabel).toBe('Send sample task');
    expect(view.queryByTestId('demo-sent')).toBeNull();
    press('demo-send');
    expect(view.queryByTestId('demo-draft')).toBeNull();
    expect(view.getByTestId('demo-sent').props.role).toBe('user');
    expect(view.getByTestId('demo-question').props.role).toBe('assistant');
    const question = 'Move the 12 sample screenshots into a new folder?';
    expect(view.getByTestId('demo-question').props.children).toBe(question);
    expect(view.getByTestId('demo-approve').props.accessibilityLabel).toBe('Allow');
    expect(view.getByTestId('demo-deny').props.accessibilityLabel).toBe('Reject');
    expect(view.getByTestId('demo-approve').props.accessibilityHint).toBe(question);
    expect(view.getByTestId('demo-deny').props.accessibilityHint).toBe(question);
    press('demo-deny');
    expect(view.queryByTestId('welcome-example')).toBeNull();
    expect(onConnect).not.toHaveBeenCalled();
    press('welcome-demo');
    expect(view.queryByTestId('demo-question')).toBeNull();
    press('demo-send');
    const task = view.getByTestId('demo-sent');
    press('demo-approve');
    expect(view.getByTestId('demo-sent')).toBe(task);
    expect(view.getByTestId('demo-question')).toBeTruthy();
    expect(view.UNSAFE_getAllByType('Entrance' as unknown as React.ComponentType).map(row => row.props.motion))
      .toEqual(['sent', 'reply', 'sent', 'reply']);
    expect(view.getByText('Done. All 12 sample screenshots are in one folder.')).toBeTruthy();
    expect(onConnect).not.toHaveBeenCalled();
    expect(mockOpenExternalUrl).not.toHaveBeenCalled();
    press('demo-connect');
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it('starts pairing from the single primary action', () => {
    const onConnect = jest.fn();
    const view = render(<WelcomeScreen onConnect={onConnect} />);

    expect(view.getByTestId('welcome-connect').props.accessibilityLabel).toBe('Connect a computer');
    fireEvent.press(view.getByTestId('welcome-connect'));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it('opens the open-source repository under the action', () => {
    const view = render(<WelcomeScreen onConnect={jest.fn()} />);

    expect(view.getByTestId('welcome-open-source').props.accessibilityLabel).toBe('Clawket is open source');
    fireEvent.press(view.getByTestId('welcome-open-source'));
    expect(mockOpenExternalUrl).toHaveBeenCalledWith('https://github.com/p697/clawket', expect.any(Function));
  });

  it('offers settings on the root welcome and close when presented over another route', () => {
    const onSettings = jest.fn();
    const onClose = jest.fn();
    const root = render(<WelcomeScreen onConnect={jest.fn()} onSettings={onSettings} />);
    fireEvent.press(root.getByTestId('welcome-settings'));
    expect(onSettings).toHaveBeenCalledTimes(1);
    root.unmount();

    const modal = render(<WelcomeScreen onConnect={jest.fn()} onSettings={onSettings} onClose={onClose} />);
    expect(modal.queryByTestId('welcome-settings')).toBeNull();
    fireEvent.press(modal.getByLabelText('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
