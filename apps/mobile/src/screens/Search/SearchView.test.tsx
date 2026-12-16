import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { FontSize, Space } from '../../theme/tokens';
import { CONNECTION_STATUS_FLOATING_CLEARANCE } from '../../components/ui/ConnectionStatusPill';
import type { SearchResult, SearchSection } from './model';
import { SearchView, type SearchViewProps } from './SearchView';

let mockWindow = { width: 390, fontScale: 1 };

const lightColors = {
  canvas: '#FFFFFF',
  canvasGrouped: '#F5F5F7',
  surface: '#F2F2F4',
  surfaceFloating: '#FFFFFF',
  ink: '#111113',
  inkSecondary: '#6B6B72',
  inkTertiary: '#A3A3AB',
  line: '#E6E6EA',
  accent: '#1F5EFF',
  accentSoft: '#E8EEFF',
  good: '#178A6A',
  goodSoft: '#E4F3EE',
  warn: '#D9791C',
  warnSoft: '#FAEDE1',
  bad: '#D64545',
  badSoft: '#F9E7E7',
};

const darkColors = {
  ...lightColors,
  canvas: '#0C0C0D',
  canvasGrouped: '#0C0C0D',
  surface: '#1A1A1D',
  surfaceFloating: '#222225',
  ink: '#F3F3F5',
  inkSecondary: '#9A9AA3',
  inkTertiary: '#6A6A73',
  line: '#2A2A2F',
  accent: '#6B95FF',
  accentSoft: '#1B2947',
  good: '#2FA07C',
  goodSoft: '#17352C',
  warn: '#D07F30',
  warnSoft: '#3A2B1E',
  bad: '#E06060',
  badSoft: '#3B2224',
};

let mockTheme = { scheme: 'light' as 'light' | 'dark', colors: lightColors };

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
    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default },
    useWindowDimensions: () => mockWindow,
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    StyleSheet: {
      absoluteFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) => flattenStyle(style),
      hairlineWidth: 1,
    },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

jest.mock('react-native-keyboard-controller', () => ({
  KeyboardStickyView: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) => (
    require('react').createElement('KeyboardStickyView', props, children)
  ),
}));

jest.mock('lucide-react-native', () => {
  const ReactRuntime = require('react');
  const icon = (props: Record<string, unknown>) => ReactRuntime.createElement('Icon', props);
  return new Proxy({}, { get: () => icon });
});

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => key.replace(
      /\{\{(\w+)\}\}/g,
      (_match, name: string) => String(options?.[name] ?? ''),
    ),
  }),
}));

jest.mock('../../theme', () => ({
  useAppTheme: () => ({ theme: mockTheme }),
}));

jest.mock('../../components/ui/AgentAvatar', () => ({
  AgentAvatar: (props: Record<string, unknown>) => React.createElement('AgentAvatar', props),
}));

jest.mock('../../components/ui/Banner', () => ({
  Banner: ({ actionLabel, onAction, ...props }: Record<string, unknown>) => React.createElement(
    'Banner',
    props,
    actionLabel ? React.createElement('Pressable', { testID: `${String(props.testID)}-action`, onPress: onAction }, String(actionLabel)) : null,
  ),
}));

jest.mock('../../components/ui/FloatingButton', () => ({
  FloatingButton: ({ onPress, ...props }: Record<string, unknown>) => React.createElement(
    'Pressable',
    { ...props, onPress },
  ),
  createFloatingSurfaceStyle: () => ({ backgroundColor: 'floating' }),
  FLOATING_BUTTON_STROKE_WIDTH: 1.75,
}));

jest.mock('../../components/ui/SearchInput', () => ({
  SearchInput: ({ onChangeText, ...props }: Record<string, unknown>) => React.createElement(
    'TextInput',
    { ...props, onChangeText },
  ),
}));

jest.mock('../../components/ui/SegmentedTabs', () => ({
  SegmentedTabs: ({ tabs, onSwitch, testID }: {
    tabs: ReadonlyArray<{ key: string; label: string }>;
    onSwitch: (key: string) => void;
    testID: string;
  }) => React.createElement(
    'View',
    { testID },
    tabs.map((tab) => React.createElement(
      'Pressable',
      { key: tab.key, testID: `${testID}-${tab.key}`, onPress: () => onSwitch(tab.key) },
      tab.label,
    )),
  ),
}));

jest.mock('../../components/ui/Skeleton', () => ({
  Skeleton: (props: Record<string, unknown>) => React.createElement('Skeleton', props),
}));

function flattenStyle(style: unknown): Record<string, unknown> {
  if (!style) return {};
  if (!Array.isArray(style)) return style as Record<string, unknown>;
  return Object.assign({}, ...style.map(flattenStyle));
}

type RenderNode = Readonly<{ props: Readonly<Record<string, unknown>> }>;

function renderedFontSizes(view: ReturnType<typeof render>): ReadonlyArray<number> {
  const sizes = new Set<number>();
  view.UNSAFE_root
    .findAll((node: RenderNode) => Boolean(node.props.style))
    .forEach((node: RenderNode) => {
      const fontSize = flattenStyle(node.props.style).fontSize;
      if (typeof fontSize === 'number') sizes.add(fontSize);
    });
  return [...sizes].sort((left, right) => left - right);
}

function result(kind: SearchResult['kind'], patch: Partial<SearchResult> = {}): SearchResult {
  const base = {
    id: `${kind}-id`,
    connectionId: 'connection',
    agentId: 'agent',
    sessionKey: 'session',
    title: `${kind} launch`,
    subtitle: 'Home server',
    updatedAt: 100,
    source: 'cache' as const,
  };
  if (kind === 'agent') return { ...base, kind, ...patch } as SearchResult;
  if (kind === 'session') return { ...base, kind, ...patch } as SearchResult;
  if (kind === 'favorite') {
    return {
      ...base,
      kind,
      favoriteKey: 'favorite-key',
      messageId: 'favorite-message',
      text: 'Favorite launch copy',
      ...patch,
    } as SearchResult;
  }
  return {
    ...base,
    kind,
    messageId: 'message-id',
    text: 'Local launch copy',
    ...patch,
  } as SearchResult;
}

const sections: SearchSection[] = [
  { kind: 'agents', results: [result('agent')] },
  { kind: 'sessions', results: [result('session')] },
  { kind: 'messages', results: [result('message', { lockedReason: 'messageHistory' })] },
  { kind: 'favorites', results: [result('favorite')] },
];

function props(patch: Partial<SearchViewProps> = {}): SearchViewProps {
  return {
    state: 'ready',
    query: 'launch',
    filter: 'all',
    sections,
    favorites: [],
    recentSearches: [],
    availableResultCount: 4,
    topInset: 24,
    bottomInset: 16,
    onBack: jest.fn(),
    onChangeQuery: jest.fn(),
    onChangeFilter: jest.fn(),
    onSelectResult: jest.fn(),
    onSelectRecent: jest.fn(),
    onRetry: jest.fn(),
    onOpenPermission: jest.fn(),
    ...patch,
  };
}

describe('SearchView', () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockWindow = { width: 390, fontScale: 1 };
    mockTheme = { scheme: 'light', colors: lightColors };
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
    });
  });

  afterEach(() => consoleErrorSpy.mockRestore());

  it('renders all four result sections and routes row presses through one callback', () => {
    const onSelectResult = jest.fn();
    const view = render(<SearchView {...props({ onSelectResult })} />);

    expect(view.getByTestId('search-section-agents')).toBeTruthy();
    expect(view.getByTestId('search-section-sessions')).toBeTruthy();
    expect(view.getByTestId('search-section-messages')).toBeTruthy();
    expect(view.getByTestId('search-section-favorites')).toBeTruthy();
    expect(view.getByTestId('search-result-lock-message-id')).toBeTruthy();

    fireEvent.press(view.getByTestId('search-result-agent-agent-id'));
    expect(onSelectResult).toHaveBeenCalledWith(expect.objectContaining({ kind: 'agent' }));
  });

  it('identifies the main session when one shortcut represents both matches', () => {
    const view = render(<SearchView {...props({
      query: 'Kite',
      sections: [{ kind: 'agents', results: [
        result('agent', { id: 'a', title: 'Kite', mainSession: true, subtitle: 'Studio', agentNumber: 2 }),
      ] }],
    })} />);
    expect(view.getByTestId('search-result-agent-a').props.accessibilityLabel).toBe('Kite #2, Main session · Studio');
    expect(view.getByText('Main session · Studio')).toBeTruthy();
  });

  it('names the visible owner for ordinary and locked conversations with the same title', () => {
    const view = render(<SearchView {...props({
      query: 'Kite',
      sections: [{ kind: 'agents', results: [
        result('agent', { id: 'kite', title: 'Kite', subtitle: 'OpenClaw' }),
      ] }, { kind: 'sessions', results: [
        result('session', { id: 'a', title: '海边散步', subtitle: 'Kite' }),
        result('session', { id: 'b', title: '海边散步', subtitle: 'Kite Store · Pi', lockedReason: 'gatewayConnections',
          match: { before: '', hit: 'private', after: '' } }),
        result('session', { id: 'c', title: 'Kite', subtitle: 'Kite' }),
      ] }],
    })} />);
    expect(view.getByLabelText('Kite, OpenClaw')).toBeTruthy();
    expect(view.getByTestId('search-result-session-a').props.accessibilityLabel).toBe('海边散步, Kite');
    expect(view.getByTestId('search-result-session-b').props).toMatchObject({
      accessibilityLabel: '海边散步, Kite Store · Pi', accessibilityHint: 'View Pro',
    });
    expect(view.getByTestId('search-result-session-c').props.accessibilityLabel).toBe('Kite');
    expect(view.queryByText('private')).toBeNull();
  });

  it.each(['light', 'dark'] as const)('keeps the %s keyword ahead of shrinking context and names the selected market once', scheme => {
    mockTheme = { scheme, colors: scheme === 'dark' ? darkColors : lightColors };
    const onSelectResult = jest.fn();
    const market = result('session', {
      id: 'market', sessionKey: 'sunday', title: '周末市集', subtitle: '草稿 · 店铺', draft: true,
      agentName: 'Aoi', agentNumber: 2, match: { before: '周日有 8 个', hit: '摊位', after: '确认。' },
    });
    const view = render(<SearchView {...props({
      query: '摊位', onSelectResult, sections: [{ kind: 'sessions', results: [market] }],
    })} />);
    const row = view.getByTestId('search-result-session-market');
    expect(row.props.accessibilityLabel).toBe('周末市集, Aoi #2, 草稿 · 店铺, 周日有 8 个摊位确认。');
    expect(view.getByText('周日有 8 个').props.ellipsizeMode).toBe('head');
    expect(flattenStyle(view.getByText('周日有 8 个').props.style).flexShrink).toBe(1);
    expect(flattenStyle(view.getByText('摊位').props.style)).toMatchObject({
      color: mockTheme.colors.accent, maxWidth: '100%',
    });
    expect(view.getByText('#2')).toBeTruthy();
    fireEvent.press(row);
    expect(onSelectResult).toHaveBeenCalledTimes(1);
    expect(onSelectResult).toHaveBeenCalledWith(market);
  });

  it('removes a saved match from the screen and its spoken label when access ends', () => {
    const detail = { title: 'Market', text: 'Buy apples', match: { before: 'Buy ', hit: 'apples', after: '' } };
    const tree = (locked: boolean) => <SearchView {...props({
      query: 'apples', sections: [{ kind: 'favorites', results: [
        result('favorite', { ...detail, lockedReason: locked ? 'agents' : undefined }),
      ] }],
    })} />;
    const view = render(tree(false));
    expect(view.getByLabelText('Market, Buy apples')).toBeTruthy();
    expect(view.getAllByText('apples')).toHaveLength(1);
    view.rerender(tree(true));
    expect(view.queryByText(/apples/)).toBeNull();
    expect(view.getByTestId('search-result-favorite-favorite-id').props.accessibilityLabel).toBe('Market');
    expect(view.getByTestId('search-result-lock-favorite-id')).toBeTruthy();
  });

  it('keeps a namesake number with the Agent across conversations, internal keys and saved messages', () => {
    const agent = { agentName: 'Aoi', agentNumber: 2 };
    const view = render(<SearchView {...props({
      query: 'guide',
      sections: [{ kind: 'sessions', results: [
        result('session', { id: 'a', title: 'agent:a:secret', sessionKey: 'agent:a:secret', ...agent }),
        result('session', { id: 'b', title: 'Weekend market', subtitle: 'Draft · Studio', draft: true, ...agent }),
        result('session', { id: 'c', title: 'Aoi', subtitle: 'Studio', ...agent }),
        result('session', { id: 'same', title: 'Weekend market', subtitle: 'Aoi', ...agent }),
      ] }, { kind: 'favorites', results: [result('favorite', { id: 'd', title: 'Trip', ...agent })] }],
    })} />);
    expect(view.getByTestId('search-result-session-a').props.accessibilityLabel).toBe('New session, Aoi #2, Home server');
    expect(view.getByTestId('search-result-session-b').props.accessibilityLabel).toBe('Weekend market, Aoi #2, Draft · Studio');
    expect(view.getByTestId('search-result-session-c').props.accessibilityLabel).toBe('Aoi #2, Studio');
    expect(view.getByTestId('search-result-session-same').props.accessibilityLabel).toBe('Weekend market, Aoi #2');
    expect(view.getByTestId('search-result-favorite-d').props.accessibilityLabel).toBe('Trip, Aoi #2');
    expect(view.getAllByText('#2')).toHaveLength(5);
    expect(view.queryByText('agent:a:secret')).toBeNull();
  });

  it('reads the draft and Agent once and retires the marker if that row becomes locked', () => {
    const tree = (locked: boolean) => <SearchView {...props({
      query: 'draft',
      sections: [{ kind: 'sessions', results: [
        result('session', { id: 'note', title: 'Kyoto', draft: true, subtitle: 'Draft · Guide',
          lockedReason: locked ? 'agents' : undefined }),
      ] }],
    })} />;
    const view = render(tree(false));
    expect(view.getByTestId('search-result-session-note').props.accessibilityLabel).toBe('Kyoto, Draft · Guide');
    view.rerender(tree(true));
    expect(view.getByTestId('search-result-session-note').props.accessibilityLabel).toBe('Kyoto');
    expect(view.queryByText('Draft · Guide')).toBeNull();
  });

  it('gives namesakes their full row when the font is large for the window', () => {
    const data = props({
      query: 'Weekend',
      sections: [{ kind: 'sessions', results: [
        result('session', { id: 'market', title: 'Weekend market', subtitle: 'OpenClaw',
          agentName: 'Aoi', agentNumber: 2, updatedAt: Date.now() }),
      ] }],
    });
    mockWindow = { width: 320, fontScale: 1.35 };
    const view = render(<SearchView {...data} />);
    const row = () => view.getByTestId('search-result-session-market');
    const timeContainer = () => {
      let parent = view.getByText('just now').parent;
      while (parent && typeof parent.type !== 'string') parent = parent.parent;
      return flattenStyle(parent?.props.style);
    };
    expect(row().props.accessibilityLabel).toBe('Weekend market, Aoi #2, OpenClaw');
    expect(row().props.accessibilityValue).toEqual({ text: 'just now' });
    expect(timeContainer().flexDirection).toBe('row');
    expect(timeContainer().maxWidth).toBeUndefined();
    mockWindow = { width: 568, fontScale: 1.35 };
    view.rerender(<SearchView {...data} />);
    expect(timeContainer().maxWidth).toBe('32%');
    expect(view.getByText('#2').props.numberOfLines).toBe(1);
  });

  it('titles scheduled and untitled sessions like the Session Panel and localizes result times', () => {
    const now = Date.now();
    const view = render(<SearchView {...props({
      query: 'qa',
      sections: [{ kind: 'sessions', results: [
        result('session', { id: 'recent', title: 'Latest QA', updatedAt: now }),
        result('session', { id: 'cron', sessionKey: 'agent:main:cron:job-1', title: 'Automation: Clawket QA 5min', updatedAt: now - 10 * 60_000 }),
        result('session', { id: 'untitled', sessionKey: 'agent:main:dm:abc', title: 'agent:main:dm:abc', updatedAt: now - 3 * 86_400_000 }),
      ] }],
    })} />);

    expect(view.getByTestId('search-result-session-cron').props.accessibilityLabel).toBe('Scheduled task: Clawket QA 5min, Home server');
    expect(view.getByTestId('search-result-session-untitled').props.accessibilityLabel).toBe('New session, Home server');
    // The shared translator, not the English compact fallback (`10m`, `3d`).
    expect(view.getByText('just now').props.numberOfLines).toBe(1);
    expect(view.getByTestId('search-result-session-recent').props.accessibilityValue).toEqual({ text: 'just now' });
    expect(view.getByText('10m ago').props.numberOfLines).toBe(1);
    expect(view.getByText('3d ago')).toBeTruthy();
  });

  it('auto-focuses the quiet input and adapts the canvas to light and dark themes', () => {
    const first = render(<SearchView {...props()} />);
    expect(first.getByTestId('search-input').props.autoFocus).toBe(true);
    expect(first.getByTestId('search-input').props.appearance).toBe('quiet');
    expect(first.getByTestId('search-input').props.placeholder).toBe('Agents, sessions, and messages');
    expect(flattenStyle(first.getByTestId('search-view').props.style).backgroundColor).toBe('#FFFFFF');

    mockTheme = { scheme: 'dark', colors: darkColors };
    first.rerender(<SearchView {...props()} />);
    expect(flattenStyle(first.getByTestId('search-view').props.style).backgroundColor).toBe('#0C0C0D');
  });

  it('keeps the visible copy within the search typography budget and result rows borderless', () => {
    const view = render(<SearchView {...props()} />);

    expect(renderedFontSizes(view)).toEqual([
      FontSize.caption,
      FontSize.secondary,
      FontSize.body,
    ].sort((left, right) => left - right));
    sections.flatMap((section) => section.results).forEach((entry) => {
      const style = flattenStyle(
        view.getByTestId(`search-result-${entry.kind}-${entry.id}`).props.style,
      );
      expect(style.borderWidth).toBeUndefined();
    });
  });

  it('renders recent searches for an empty query and restores one on press', () => {
    const onSelectRecent = jest.fn();
    const view = render(<SearchView {...props({
      query: '',
      sections: [],
      recentSearches: ['Hermes sessions'],
      onSelectRecent,
    })} />);

    fireEvent.press(view.getByTestId('search-recent-Hermes sessions'));
    expect(onSelectRecent).toHaveBeenCalledWith('Hermes sessions');
  });

  it('lists favorites under an empty query, five first, and expands the rest on one tap', () => {
    const onSelectResult = jest.fn();
    const favorites = Array.from({ length: 7 }, (_, index) => result('favorite', {
      id: `favorite-${index}`,
      favoriteKey: `favorite-key-${index}`,
      messageId: `favorite-message-${index}`,
    }) as Extract<SearchResult, { kind: 'favorite' }>);
    const view = render(<SearchView {...props({
      query: '',
      sections: [],
      recentSearches: ['Hermes sessions'],
      favorites,
      onSelectResult,
    })} />);

    expect(view.getByTestId('search-recent')).toBeTruthy();
    expect(view.getByTestId('search-favorites')).toBeTruthy();
    expect(view.queryByTestId('search-empty')).toBeNull();
    expect(view.getAllByTestId(/^search-result-favorite-/)).toHaveLength(5);
    expect(view.getByTestId('search-favorites-expand').props.accessibilityLabel).toBe('All 7 favorites');

    fireEvent.press(view.getByTestId('search-favorites-expand'));
    expect(view.getAllByTestId(/^search-result-favorite-/)).toHaveLength(7);
    expect(view.queryByTestId('search-favorites-expand')).toBeNull();

    fireEvent.press(view.getByTestId('search-result-favorite-favorite-6'));
    expect(onSelectResult).toHaveBeenCalledWith(expect.objectContaining({ kind: 'favorite', id: 'favorite-6' }));
  });

  it('explains the search scope when there is nothing recent or saved to show', () => {
    const view = render(<SearchView {...props({
      state: 'empty',
      query: '',
      sections: [],
      recentSearches: [],
      favorites: [],
    })} />);

    expect(view.queryByTestId('search-recent')).toBeNull();
    expect(view.queryByTestId('search-favorites')).toBeNull();
    expect(view.getByTestId('search-empty').props.children).toBe(
      'Search agents, sessions, and messages from chats opened on this device',
    );
  });

  it('shows no more than three filters for long result lists', () => {
    const onChangeFilter = jest.fn();
    const view = render(<SearchView {...props({
      availableResultCount: 7,
      onChangeFilter,
    })} />);

    expect(view.getByTestId('search-filters').children).toHaveLength(3);
    fireEvent.press(view.getByTestId('search-filters-favorites'));
    expect(onChangeFilter).toHaveBeenCalledWith('favorites');
  });

  it.each([
    ['loading', 'search-loading'],
    ['empty', 'search-empty'],
    ['error', 'search-error'],
    ['offline', 'search-offline'],
    ['permission', 'search-permission'],
  ] as const)('renders the %s state', (state, testID) => {
    const view = render(<SearchView {...props({
      state,
      query: state === 'empty' ? 'missing' : 'launch',
      sections: state === 'offline' || state === 'error' ? sections : [],
      errorCode: state === 'error' ? 'network' : null,
    })} />);
    expect(view.getByTestId(testID)).toBeTruthy();
  });

  it('clips Android results above system buttons and keeps the offline action above the keyboard', () => {
    const { Platform } = require('react-native');
    const previous = Platform.OS;
    Platform.OS = 'android';
    try {
      const view = render(<SearchView {...props({ state: 'offline', reconnecting: true, sections })} />);
      const scroll = () => view.getByTestId('search-scroll').props;
      expect(flattenStyle(scroll().style).marginBottom).toBe(16);
      expect(flattenStyle(scroll().contentContainerStyle).paddingBottom).toBe(Space.xl + CONNECTION_STATUS_FLOATING_CLEARANCE);
      expect(flattenStyle(view.getByTestId('search-reconnecting').props.style).bottom).toBe(16 + Space.sm);
      expect(view.UNSAFE_getByType('KeyboardStickyView' as never).props.offset.opened).toBe(16);
      view.rerender(<SearchView {...props({ state: 'ready', bottomInset: 0, sections })} />);
      expect(flattenStyle(scroll().style).marginBottom).toBe(0);
      expect(flattenStyle(scroll().contentContainerStyle).paddingBottom).toBe(Space.xl);
    } finally {
      Platform.OS = previous;
    }
  });

  it('floats connection state over the bottom of the results and above the keyboard, never moving them', () => {
    const view = render(<SearchView {...props({ state: 'offline', reconnecting: true, sections })} />);
    const scroll = view.getByTestId('search-scroll');
    expect(scroll.findAll((node) => node.props.testID === 'search-reconnecting')).toHaveLength(0);
    expect(flattenStyle(view.getByTestId('search-reconnecting').props.style)).toMatchObject({ position: 'absolute', bottom: 16 + Space.sm });
    expect(view.UNSAFE_getByType('KeyboardStickyView' as never).props).toMatchObject({ pointerEvents: 'box-none', offset: { closed: 0, opened: 16 } });
    // The last row can still scroll above the capsule; online the list keeps its usual end.
    expect(flattenStyle(scroll.props.contentContainerStyle).paddingBottom).toBe(16 + Space.xl + CONNECTION_STATUS_FLOATING_CLEARANCE);
    view.rerender(<SearchView {...props({ state: 'ready', sections })} />);
    expect(flattenStyle(view.getByTestId('search-scroll').props.contentContainerStyle).paddingBottom).toBe(16 + Space.xl);
    expect(view.queryByTestId('search-reconnecting')).toBeNull();
  });

  it('shows the recovery window as a quiet capsule over cached results', () => {
    const view = render(<SearchView {...props({
      state: 'offline',
      reconnecting: true,
      query: 'launch',
      sections,
    })} />);
    expect(view.getByTestId('search-reconnecting')).toBeTruthy();
    expect(view.queryByTestId('search-offline')).toBeNull();
    expect(view.queryByTestId('search-reconnecting-action')).toBeNull();
    expect(view.getByTestId('search-sections')).toBeTruthy();
  });

  it('routes header and permission actions without native navigation chrome', () => {
    const onBack = jest.fn();
    const onOpenPermission = jest.fn();
    const view = render(<SearchView {...props({
      state: 'permission',
      sections: [],
      onBack,
      onOpenPermission,
    })} />);

    fireEvent.press(view.getByTestId('search-back'));
    fireEvent.press(view.getByTestId('search-permission-action'));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onOpenPermission).toHaveBeenCalledTimes(1);
  });
});
