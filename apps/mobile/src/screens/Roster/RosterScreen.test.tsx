import React from 'react';
import { View } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { composerDraftStorage } from '../../services/composer-drafts';
import type {
  AgentDescriptor,
  ConnectionDescriptor,
  SessionDescriptor,
} from '@clawket/agent-protocol';

import type {
  ConnectionRuntimeSnapshot,
  RosterConnectionGroup,
} from '../../connection';
import {
  ControlSize,
  FontSize,
  Radius,
  Space,
} from '../../theme/tokens';
import { PRO_ENTRY_HEIGHT } from '../../components/ui/ProEntryButton';
import { WorkspaceContext } from '../../navigation/workspace-context';
import {
  RosterScreen,
  RosterController,
  RosterView,
  type RosterScreenProps,
} from './RosterScreen';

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

let mockDeferSheetClose = false;
const mockPendingSheetCloses: Array<() => void> = [];

let mockTheme = { scheme: 'light' as 'light' | 'dark', colors: lightColors };
let mockConnections: ConnectionRuntimeSnapshot;
let mockRoster: ReadonlyArray<RosterConnectionGroup> = [];
let mockCommonTranslations: Readonly<Record<string, string>> = {};
const mockCreateSession = jest.fn();
jest.mock('../../services/manual-sessions', () => ({
  ManualSessions: { create: (...args: unknown[]) => mockCreateSession(...args) },
}));
jest.mock('@gorhom/bottom-sheet', () => ({ BottomSheetScrollView: require('react-native').View }));
jest.mock('../../components/ui/SearchInput', () => ({ SearchInput: () => null }));
const mockRefreshRoster = jest.fn(async () => mockRoster);
const mockProbeActive = jest.fn(async () => true);
const mockReconnectConnection = jest.fn(async (_id: string): Promise<void> => undefined);

// The Companion scenes have their own suite; this screen only has to host the loading state.
jest.mock('../../components/ui/Companion', () => ({ Companion: () => null }));
jest.mock('../../components/ui/companion/CompanionScene', () => ({ CompanionScene: () => null }));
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
  const View = host('View');
  const FlatList = ({
    data = [],
    renderItem,
    keyExtractor,
    ListHeaderComponent,
    ListFooterComponent,
    ListEmptyComponent,
    refreshControl,
    ...props
  }: Record<string, unknown>) => {
    const items = data as ReadonlyArray<unknown>;
    const render = renderItem as (input: { item: unknown; index: number }) => React.ReactNode;
    const extract = keyExtractor as ((item: unknown, index: number) => string) | undefined;
    const header = typeof ListHeaderComponent === 'function'
      ? ReactRuntime.createElement(ListHeaderComponent as React.ComponentType)
      : ListHeaderComponent;
    const footer = typeof ListFooterComponent === 'function'
      ? ReactRuntime.createElement(ListFooterComponent as React.ComponentType)
      : ListFooterComponent;
    const empty = items.length === 0
      ? typeof ListEmptyComponent === 'function'
        ? ReactRuntime.createElement(ListEmptyComponent as React.ComponentType)
        : ListEmptyComponent
      : null;
    return ReactRuntime.createElement(
      'FlatList',
      props,
      header,
      ...items.map((item, index) => ReactRuntime.createElement(
        ReactRuntime.Fragment,
        { key: extract?.(item, index) ?? String(index) },
        render({ item, index }),
      )),
      empty,
      footer,
      refreshControl,
    );
  };
  return {
    ActivityIndicator: host('ActivityIndicator'),
    FlatList,
    ScrollView: host('ScrollView'),
    Image: host('Image'),
    Platform: {
      OS: 'ios',
      select: (options: Record<string, unknown>) => options.ios ?? options.default,
    },
    Pressable: host('Pressable'),
    RefreshControl: host('RefreshControl'),
    StyleSheet: {
      absoluteFill: {},
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) => flattenStyle(style),
      hairlineWidth: 1,
    },
    Text: host('Text'),
    View,
  };
});

jest.mock('react-native-reanimated', () => {
  const ReactRuntime = require('react');
  const animatedHost = (name: string) => ReactRuntime.forwardRef(
    ({ children, ...props }: { children?: React.ReactNode }, ref: React.Ref<unknown>) => (
      ReactRuntime.createElement(name, { ...props, ref }, children)
    ),
  );
  // Entering/exiting presets are chainable builders; the status capsule only needs them to exist.
  const layoutAnimation = (name: string) => {
    const animation: Record<string, unknown> = { name };
    for (const method of ['duration', 'delay', 'easing', 'reduceMotion']) animation[method] = () => animation;
    return animation;
  };
  return {
    __esModule: true,
    default: {
      View: animatedHost('AnimatedView'),
      Text: animatedHost('AnimatedText'),
      createAnimatedComponent: (Component: React.ComponentType<unknown>) => Component,
    },
    cancelAnimation: jest.fn(),
    Easing: {
      ease: 'ease',
      linear: 'linear',
      cubic: 'cubic',
      inOut: (value: unknown) => value,
      out: (value: unknown) => value,
    },
    FadeIn: layoutAnimation('FadeIn'),
    FadeOut: layoutAnimation('FadeOut'),
    ReduceMotion: { Always: 'always', Never: 'never', System: 'system' },
    interpolateColor: jest.fn((_value: number, _input: number[], output: string[]) => output[0]),
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useReducedMotion: () => false,
    useSharedValue: (value: unknown) => ({ value }),
    withDelay: jest.fn((_delay: number, value: unknown) => value),
    withSequence: jest.fn((...values: unknown[]) => values[values.length - 1]),
    withRepeat: jest.fn((value: unknown) => value),
    withTiming: jest.fn((value: unknown) => value),
  };
});

jest.mock('lucide-react-native', () => {
  const ReactRuntime = require('react');
  const icon = (props: Record<string, unknown>) => ReactRuntime.createElement('Icon', props);
  return new Proxy({}, { get: () => icon });
});

let mockRightInset = 0;
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: mockRightInset }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Readonly<Record<string, unknown>>) => (
      mockCommonTranslations[key] ?? key
    ).replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? '')),
  }),
}));

jest.mock('../../theme', () => ({
  useAppTheme: () => ({ theme: mockTheme }),
}));

jest.mock('../../connection', () => ({
  compareAgentSummaries: jest.requireActual('../../connection/registry/roster-cache').compareAgentSummaries,
  getConnectionRuntime: () => ({
    getSnapshot: () => mockConnections,
    refreshRoster: mockRefreshRoster,
    probeActive: mockProbeActive,
    reconnectConnection: mockReconnectConnection,
  }),
  useConnections: () => mockConnections,
  useRoster: () => mockRoster,
}));

jest.mock('../../components/ui/Sheet', () => {
  const ReactRuntime = require('react');
  return {
    Sheet: ({ visible, children, testID, onAfterClose }: Record<string, unknown>) => {
      const wasVisible = ReactRuntime.useRef(false);
      ReactRuntime.useEffect(() => {
        if (!visible && wasVisible.current && onAfterClose) {
          if (mockDeferSheetClose) mockPendingSheetCloses.push(onAfterClose as () => void);
          else (onAfterClose as () => void)();
        }
        wasVisible.current = visible;
      }, [visible, onAfterClose]);
      return visible ? ReactRuntime.createElement('View', { testID }, children) : null;
    },
  };
});

jest.mock('../../components/ui/ConfirmationModal', () => {
  const ReactRuntime = require('react');
  return {
    ConfirmationModal: ({
      visible,
      testID,
      onClose,
      onConfirm,
    }: Record<string, unknown>) => visible ? ReactRuntime.createElement(
      'View',
      { testID },
      ReactRuntime.createElement('Pressable', { testID: `${testID}-cancel`, onPress: onClose }),
      ReactRuntime.createElement('Pressable', { testID: `${testID}-confirm`, onPress: onConfirm }),
    ) : null,
  };
});

jest.mock('../../components/ui/CompositionSafeBottomSheetTextInput', () => {
  const ReactRuntime = require('react');
  return {
    CompositionSafeBottomSheetTextInput: (props: Record<string, unknown>) => (
      ReactRuntime.createElement('TextInput', props)
    ),
  };
});

function flattenStyle(style: unknown): Record<string, unknown> {
  if (!style) return {};
  if (!Array.isArray(style)) return style as Record<string, unknown>;
  return Object.assign({}, ...style.map(flattenStyle));
}

function connection(id: string, isFreeSlot = true): ConnectionDescriptor {
  return {
    id,
    backendKind: 'openclaw',
    transportKind: 'relay',
    label: id,
    createdAt: 1,
    isFreeSlot,
  };
}

function agent(connectionId: string, agentId: string): AgentDescriptor {
  return {
    connectionId,
    agentId,
    name: agentId === 'main' ? 'Main' : 'Builder',
    emoji: agentId === 'main' ? 'C' : undefined,
    isMain: agentId === 'main',
    mainSessionKey: `agent:${agentId}:main`,
  };
}

function session(
  connectionId: string,
  agentId: string,
  key: string,
  patch: Partial<SessionDescriptor> = {},
): SessionDescriptor {
  return {
    connectionId,
    agentId,
    key,
    kind: 'main',
    title: 'Main',
    updatedAt: Date.now() - 3_600_000,
    preview: 'Latest work',
    hasActiveRun: false,
    attention: null,
    allowedActions: { rename: true, reset: true, delete: true, pin: true },
    ...patch,
  };
}

function group(
  id: string,
  source: 'live' | 'cache' = 'live',
  agents: ReadonlyArray<AgentDescriptor> = [agent(id, 'main')],
): RosterConnectionGroup {
  return {
    connection: connection(id),
    source,
    syncedAt: Date.now(),
    agents: agents.map((item, index) => {
      const main = session(id, item.agentId, item.mainSessionKey, {
        preview: index === 0 ? 'Needs approval' : 'Unread update',
        attention: index === 0 ? 'approval' : null,
      });
      const pinned = session(id, item.agentId, `${item.mainSessionKey}:channel:ops`, {
        kind: 'channel',
        channel: 'ops',
        title: 'Operations',
      });
      return {
        agent: item,
        sessions: [main, pinned],
        preview: main.preview,
        updatedAt: main.updatedAt,
        lastActivityAt: main.updatedAt,
        unreadCount: index === 0 ? 0 : 4,
        hasUnread: index !== 0,
        attentionCount: index === 0 ? 1 : 0,
        attention: main.attention ?? null,
      };
    }),
    unreadCount: agents.length > 1 ? 4 : 0,
    attentionCount: agents.length > 0 ? 1 : 0,
    lastActivityAt: Date.now() - 3_600_000,
  };
}

function snapshot(
  patch: Partial<ConnectionRuntimeSnapshot> = {},
): ConnectionRuntimeSnapshot {
  const connections = [connection('live')];
  return {
    revision: 1,
    initialized: true,
    switching: false,
    launchPaywallShownThisProcess: false,
    connectionsRevision: 1,
    connections,
    activeConnectionId: 'live',
    freeConnectionId: 'live',
    activeAdapter: null,
    activeState: 'ready',
    connectionDetails: {},
    roster: mockRoster,
    error: null,
    ...patch,
  };
}

function props(patch: Partial<RosterScreenProps> = {}): RosterScreenProps {
  return {
    onOpenAccount: jest.fn(),
    onSearch: jest.fn(),
    onAdd: jest.fn(),
    onOpenRow: jest.fn(),
    onOpenLockedRow: jest.fn(),
    ...patch,
  };
}

type RenderNode = Readonly<{
  props: Readonly<Record<string, unknown>>;
  parent: RenderNode | null;
}>;

function renderedFontSizes(view: ReturnType<typeof render>): ReadonlyArray<number> {
  const sizes = new Set<number>();
  view.UNSAFE_root
    .findAll((node: RenderNode) => Boolean(node.props.style))
    .forEach((node: RenderNode) => {
      let parent = node.parent;
      while (parent) {
        if (parent.props.accessibilityRole === 'image') return;
        parent = parent.parent;
      }
      const value = flattenStyle(node.props.style).fontSize;
      if (typeof value === 'number') sizes.add(value);
    });
  return [...sizes].sort((a, b) => a - b);
}

let consoleErrorSpy: jest.SpyInstance;

describe('RosterScreen', () => {
  beforeAll(() => {
    const original = console.error;
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown, ...rest: unknown[]) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
      original(message, ...rest);
    });
  });

  afterAll(() => {
    consoleErrorSpy.mockRestore();
  });

  beforeEach(() => {
    mockRightInset = 0;
    mockDeferSheetClose = false;
    mockPendingSheetCloses.length = 0;
    mockTheme = { scheme: 'light', colors: lightColors };
    mockCommonTranslations = {};
    mockRoster = [group('live', 'live', [agent('live', 'main'), agent('live', 'builder')])];
    mockConnections = snapshot();
    mockCreateSession.mockReset().mockResolvedValue({ key: 'created' });
    mockRefreshRoster.mockClear();
    mockProbeActive.mockClear();
    mockReconnectConnection.mockReset().mockResolvedValue(undefined);
  });

  it.each(['light', 'dark'] as const)('marks only local drafts and removes the scoped filter after the last clear (%s)', async scheme => {
    mockTheme = { scheme, colors: scheme === 'light' ? lightColors : darkColors };
    mockCommonTranslations = { Draft: '草稿', Drafts: '草稿', 'Continue writing': '继续编辑' };
    const base = group('live');
    const sessions = [
      session('live', 'main', 'untouched', { kind: 'direct', title: 'Unchanged', updatedAt: 3000 }),
      session('live', 'main', 'approval', { kind: 'direct', title: 'Approval', updatedAt: 2000, attention: 'input' }),
      session('live', 'main', 'mine', { kind: 'direct', title: 'Draft here', updatedAt: 1000, preview: undefined }),
    ];
    mockRoster = [{ ...base, agents: [{ ...base.agents[0]!, sessions, unreadSessionKeys: ['approval'] }] }, group('cached', 'cache')];
    const activeAdapter = { connection: connection('live'), state: 'ready',
      capabilities: { chat: true, agentQuestions: true } } as unknown as ConnectionRuntimeSnapshot['activeAdapter'];
    mockConnections = snapshot({ activeAdapter });
    const screen = props({ isPro: true, canAccessAgent: () => true });
    jest.mocked(AsyncStorage.getAllKeys).mockResolvedValueOnce([
      composerDraftStorage._draftKey('main', 'mine', 'live'),
      composerDraftStorage._draftKey('other', 'untouched', 'live'),
      composerDraftStorage._draftKey('main', 'agent:main:main', 'cached'),
    ]);
    const view = render(<RosterScreen {...screen} />);
    const mine = 'roster-row-chat:["live","main","mine"]';
    const approval = 'roster-row-chat:["live","main","approval"]';
    await waitFor(() => expect(view.getByText('草稿 1')).toBeTruthy());
    expect(flattenStyle(view.getByTestId('inbox-tabs').props.style)).toMatchObject({ flex: 1, flexWrap: 'wrap' });
    expect(view.getByTestId('inbox-sources').props.accessibilityState.checked).toBe(false);
    expect(view.getByTestId(mine + '-draft')).toBeTruthy();
    expect(view.getByText('继续编辑')).toBeTruthy();
    expect(view.getByTestId(mine).props.accessibilityLabel).toContain('草稿');
    expect(view.getAllByTestId(/-draft$/)).toHaveLength(1);
    expect(view.queryByTestId('inbox-draft-scope')).toBeNull();
    await act(async () => { await composerDraftStorage.setComposerDraft('main', 'approval', 'private note', 'live'); });
    expect(view.getByText('草稿 2')).toBeTruthy();
    expect(view.queryByText('private note')).toBeNull();
    expect(view.getByTestId(approval).props.accessibilityLabel).toContain('Unread messages');
    expect(view.getByTestId(approval).props.accessibilityLabel).toContain('Agent needs your input');
    expect(view.getByTestId(approval + '-avatar-attention')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-drafts'));
    expect(view.getByTestId('inbox-sources').props.accessibilityState.checked).toBe(false);
    expect(view.getByTestId('inbox-drafts').props.accessibilityState.selected).toBe(true);
    expect(view.queryByText('Unchanged')).toBeNull();
    expect(view.getByText('Approval')).toBeTruthy();
    expect(view.getByText('Draft here')).toBeTruthy();
    expect(view.getByTestId('inbox-draft-scope')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-drafts'));
    expect(view.queryByTestId('inbox-draft-scope')).toBeNull();
    expect(view.getByText('Unchanged')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-drafts'));
    await act(async () => {
      await composerDraftStorage.setComposerDraft('main', 'approval', '', 'live');
      await composerDraftStorage.setComposerDraft('main', 'mine', '', 'live');
    });
    expect(view.queryByTestId('inbox-drafts')).toBeNull();
    expect(view.getByTestId('inbox-chats').props.accessibilityState.selected).toBe(true);
    expect(view.getByText('Unchanged')).toBeTruthy();
    expect(screen.onOpenRow).not.toHaveBeenCalled();
    expect(mockProbeActive).not.toHaveBeenCalled();
  });

  it('keeps identical faces, unread chats and the open action tied to their original Agent', () => {
    const people = ['west', 'east'].map(id => ({ ...agent('live', id), name: 'Aoi', emoji: '☕' }));
    const base = group('live', 'live', people);
    const peopleWithChats = base.agents.map(row => ({
      ...row, unreadSessionKeys: [row.agent.mainSessionKey],
      sessions: [row.sessions[0]!, session('live', row.agent.agentId, 'weekend', { title: 'Market', kind: 'direct' })],
    }));
    mockRoster = [{ ...base, agents: peopleWithChats }];
    mockConnections = snapshot({ roster: mockRoster });
    const screen = props({ isPro: true, onOpenRow: jest.fn() });
    const view = render(<RosterScreen {...screen} />);
    const market = (id: string) => `roster-row-chat:["live","${id}","weekend"]`;
    expect(view.getByTestId('inbox-agent-0').props.accessibilityLabel).toContain('Aoi #1');
    expect(view.getByTestId('inbox-agent-1').props.accessibilityLabel).toContain('Aoi #2');
    expect(view.getByTestId(market('west') + '-recipient').props.children).toBe('Aoi #2');
    expect(view.getByTestId(market('east') + '-recipient').props.children).toBe('Aoi #1');
    fireEvent.press(view.getByTestId('inbox-agent-1'));
    expect(view.queryByTestId('roster-title')).toBeNull();
    expect(view.getByTestId('inbox-clear-agent').props.accessibilityLabel).toContain('Aoi #2');
    expect(view.queryByTestId(market('east'))).toBeNull();
    mockRoster = [{ ...base, agents: [...peopleWithChats].reverse() }];
    mockConnections = snapshot({ roster: mockRoster });
    view.rerender(<RosterScreen {...screen} />);
    expect(view.getByTestId('inbox-agent-1').props.accessibilityState.selected).toBe(true);
    expect(screen.onOpenRow).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId(market('west')));
    expect(screen.onOpenRow).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'west', sessionKey: 'weekend' }));
    fireEvent.press(view.getByTestId('inbox-updates'));
    fireEvent.press(view.getByTestId('inbox-clear-agent'));
    expect(view.getByTestId('inbox-updates').props.accessibilityState.selected).toBe(true);
    expect(view.queryByTestId('inbox-clear-agent')).toBeNull();
    expect(screen.onOpenRow).toHaveBeenCalledTimes(1);
  });

  it('explains a visible cached connection without inferring or reading a draft there', async () => {
    mockRoster = [group('live'), group('cached', 'cache')];
    mockConnections = snapshot({ activeAdapter: { connection: connection('live'), state: 'ready',
      capabilities: { chat: true, agentQuestions: true } } as unknown as ConnectionRuntimeSnapshot['activeAdapter'] });
    jest.mocked(AsyncStorage.getAllKeys).mockResolvedValueOnce([
      composerDraftStorage._draftKey('main', 'agent:main:main', 'live'),
    ]);
    const screen = props({ isPro: true, canAccessAgent: () => true });
    const view = render(<RosterScreen {...screen} />);
    await waitFor(() => expect(view.getByTestId('inbox-drafts')).toBeTruthy());
    fireEvent.press(view.getByTestId('inbox-drafts'));
    expect(view.getByTestId('inbox-draft-scope').props.children).toContain('“All”');
    expect(view.getAllByTestId(/-draft$/)).toHaveLength(1);
    view.rerender(<RosterScreen {...screen} canAccessAgent={id => id === 'live'} />);
    expect(view.getByTestId('inbox-drafts').props.accessibilityState.selected).toBe(true);
    expect(view.queryByTestId('inbox-draft-scope')).toBeNull();
    expect(screen.onOpenRow).not.toHaveBeenCalled();
    expect(mockProbeActive).not.toHaveBeenCalled();
  });

  it('hides drafts immediately when access, the connection, or the selected Agent changes', async () => {
    const activeAdapter = { connection: connection('live'), state: 'ready',
      capabilities: { chat: true } } as unknown as ConnectionRuntimeSnapshot['activeAdapter'];
    mockConnections = snapshot({ activeAdapter });
    const screen = props({ isPro: true, canAccessAgent: () => true });
    jest.mocked(AsyncStorage.getAllKeys).mockResolvedValueOnce([
      composerDraftStorage._draftKey('main', 'agent:main:main', 'live'),
    ]);
    const view = render(<RosterScreen {...screen} />);
    await waitFor(() => expect(view.getByTestId('inbox-drafts')).toBeTruthy());
    fireEvent.press(view.getByTestId('inbox-drafts'));
    expect(view.queryByTestId('inbox-draft-scope')).toBeNull();
    fireEvent.press(view.getByTestId('inbox-agent-0')); // Builder, alphabetically before Main.
    expect(view.queryByTestId('inbox-drafts')).toBeNull();
    expect(view.getByTestId('inbox-chats').props.accessibilityState.selected).toBe(true);
    fireEvent.press(view.getByTestId('inbox-clear-agent'));
    expect(view.getByTestId('inbox-drafts')).toBeTruthy();
    view.rerender(<RosterScreen {...screen} canAccessAgent={(_, agentId) => agentId === 'builder'} />);
    expect(view.queryByTestId('inbox-drafts')).toBeNull();
    for (const patch of [
      { switching: true }, { activeState: 'offline' as const }, { pausedConnectionIds: ['live'] },
      { recovering: true }, { recoveryFailed: true }, { activePairingRequired: true },
    ]) {
      mockConnections = snapshot({ activeAdapter, ...patch });
      view.rerender(<RosterScreen {...screen} />);
      expect(view.queryByTestId('inbox-drafts')).toBeNull();
    }
  });

  function compose(projects = false) {
    const list = jest.fn(async () => [
      { id: 'project', name: 'Travel', path: '/travel', available: true },
      { id: 'gone', name: 'Old', path: '/old', available: false },
    ]);
    const adapter = { connection: connection('live'), state: 'ready', capabilities: { sessionCreate: true, projects },
      createSession: jest.fn(), projects: { list } };
    mockConnections = snapshot({ activeAdapter: adapter as unknown as ConnectionRuntimeSnapshot['activeAdapter'] });
    const onChatCreated = jest.fn();
    const screen = props({ onChatCreated, canAccessAgent: (_, id) => id === 'main' });
    const view = render(<RosterScreen {...screen} />);
    return { adapter, list, onChatCreated, screen, view };
  }

  it('offers new chat only for the ready live adapter, without disturbing Search or Add', () => {
    const { view, screen } = compose();
    expect(view.getByText('Clawket')).toBeTruthy();
    expect(view.getAllByRole('tab')).toHaveLength(3);
    expect(view.getByTestId('roster-header').findAllByProps({ testID: 'roster-compose' }).length).toBeGreaterThan(0);
    expect(view.getByTestId('roster-search')).toBeTruthy();
    expect(view.queryByTestId('roster-add')).toBeNull();
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(view.getByTestId('roster-add')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-agents'));
    view.rerender(<RosterScreen {...screen} canAccessAgent={() => false} />);
    expect(view.queryByTestId('roster-compose')).toBeNull();
    mockConnections = { ...mockConnections, roster: [group('live', 'cache')] };
    view.rerender(<RosterScreen {...screen} />);
    expect(view.queryByTestId('roster-compose')).toBeNull();
    mockConnections = { ...mockConnections, roster: mockRoster, recovering: true };
    view.rerender(<RosterScreen {...screen} />);
    expect(view.queryByTestId('roster-title')).toBeNull();
    expect(view.queryByTestId('roster-compose')).toBeNull();
  });

  it('creates only for an explicitly selected unlocked Agent and consumes repeated taps once', async () => {
    const { adapter, onChatCreated, view } = compose();
    fireEvent.press(view.getByTestId('roster-compose'));
    expect(mockCreateSession).not.toHaveBeenCalled();
    expect(view.queryByTestId('roster-create-builder')).toBeNull();
    expect(view.getByTestId('roster-create-face-main')).toBeTruthy();
    const target = view.getByTestId('roster-create-main');
    await act(async () => { fireEvent.press(target); fireEvent.press(target); });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(mockCreateSession).toHaveBeenCalledWith(adapter, 'main', 'manual', undefined);
    expect(onChatCreated).toHaveBeenCalledWith({ connectionId: 'live', agentId: 'main', sessionKey: 'created' });
    expect(view.queryByTestId('roster-new-chat-agents')).toBeNull();
  });

  it('reads projects only on demand and selects an available folder before creating', async () => {
    const { adapter, list, onChatCreated, view } = compose(true);
    expect(list).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('roster-compose')); });
    expect(list).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('codex-project-gone')).toBeNull();
    expect(mockCreateSession).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('codex-project-project')); });
    expect(mockCreateSession).toHaveBeenCalledWith(adapter, 'main', 'manual', { projectId: 'project' });
    expect(onChatCreated).toHaveBeenCalledTimes(1);
  });

  it('keeps duplicate project numbers from the inbox when the create menu also offers an empty folder', async () => {
    const base = group('live');
    const folders = ['west', 'east', 'another'].map(id => ({ id, name: 'Opening', path: '/' + id, available: true }));
    const sessions = folders.slice(0, 2).map(project => session('live', 'main', project.id, {
      project, title: 'Checklist', kind: 'direct',
    }));
    mockRoster = [{ ...base, agents: [{ ...base.agents[0], sessions }] }];
    const { view, list, adapter } = compose(true);
    list.mockResolvedValue(folders);
    const row = view.getByTestId('roster-row-chat:["live","main","west"]');
    expect(row.props.accessibilityLabel.match(/Opening #2/g)).toHaveLength(1);
    const east = view.getByTestId('roster-row-chat:["live","main","east"]');
    expect(east.props.accessibilityLabel.match(/Opening #1/g)).toHaveLength(1);
    expect(east.props.accessibilityLabel).not.toContain('Opening #2');
    expect(row.props.accessibilityLabel).not.toContain('/west');
    expect(list).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('roster-compose')); });
    expect(view.getByTestId('codex-project-another').props.accessibilityLabel).toBe('Opening #3, /another');
    expect(view.getByTestId('codex-project-west').props.accessibilityLabel).toBe('Opening #2, /west');
    expect(mockCreateSession).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(view.getByTestId('codex-project-west')); });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(mockCreateSession).toHaveBeenCalledWith(adapter, 'main', 'manual', { projectId: 'west' });
  });

  it('recovers from project discovery failure with a read-only retry', async () => {
    const { list, view } = compose(true);
    list.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { fireEvent.press(view.getByTestId('roster-compose')); });
    await act(async () => { fireEvent.press(view.getByText('Retry')); });
    expect(list).toHaveBeenCalledTimes(2);
    expect(view.getByTestId('codex-project-project')).toBeTruthy();
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('ignores a stale destination and does not navigate on a late result after switching', async () => {
    const { view, screen, onChatCreated } = compose();
    fireEvent.press(view.getByTestId('roster-compose'));
    mockConnections = { ...mockConnections, switching: true };
    fireEvent.press(view.getByTestId('roster-create-main'));
    expect(mockCreateSession).not.toHaveBeenCalled();
    mockConnections = { ...mockConnections, switching: false };
    view.rerender(<RosterScreen {...screen} />);
    let finish!: (value: { key: string }) => void;
    mockCreateSession.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.press(view.getByTestId('roster-compose'));
    fireEvent.press(view.getByTestId('roster-create-main'));
    mockConnections = { ...mockConnections, switching: true };
    view.rerender(<RosterScreen {...screen} />);
    await act(async () => { finish({ key: 'late' }); });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    expect(onChatCreated).not.toHaveBeenCalled();
  });

  it('lets the Companion report a computer kept live beside the active one', () => {
    const quiet = (id: string, sessions: SessionDescriptor[], source: RosterConnectionGroup['source']): RosterConnectionGroup => {
      const base = group(id);
      return { ...base, source, attentionCount: 0, agents: [{ ...base.agents[0]!, attention: null, attentionCount: 0, sessions }] };
    };
    const live = quiet('live', [session('live', 'main', 'notes', { kind: 'direct', title: 'Notes' })], 'live');
    const studio = (source: RosterConnectionGroup['source']) => quiet('studio', [
      session('studio', 'main', 'build', { kind: 'direct', title: 'Build app', hasActiveRun: true }),
    ], source);
    const connections = [connection('live'), connection('studio', false)];
    const watchedConnections = [{ connectionId: 'studio', questions: true, approvals: true, nativeBranch: false }];
    mockRoster = [live, studio('watch')];
    mockConnections = snapshot({ roster: mockRoster, connections, watchedConnections });
    const onOpenRow = jest.fn();
    const screenProps = props({ isPro: true, onOpenRow });
    const view = render(<RosterScreen {...screenProps} />);

    expect(view.queryByTestId('inbox-needs')).toBeNull();
    expect(view.getByText('Main #2 is working')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-butler'));
    expect(onOpenRow).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'studio', sessionKey: 'build' }));

    // The active connection dropping does not silence a computer that is still connected.
    mockConnections = snapshot({ roster: mockRoster, connections, watchedConnections, activeState: 'reconnecting', recovering: true });
    view.rerender(<RosterScreen {...screenProps} />);
    expect(view.getByText('Main #2 is working')).toBeTruthy();

    // A saved copy of the same computer is not news.
    mockRoster = [live, studio('cache')];
    mockConnections = snapshot({ roster: mockRoster, connections });
    view.rerender(<RosterScreen {...screenProps} />);
    expect(view.queryByTestId('inbox-butler')).toBeNull();
  });

  it('reads each recipient and source once while keeping numbers, project names and badges visible', () => {
    const computer = (id: string, product: 'codex' | 'claude-code', label: string): RosterConnectionGroup => {
      const base = group(id, 'live', [{ ...agent(id, 'main'), name: label }]);
      const plan = (key: string) => session(id, 'main', key, {
        kind: 'direct', title: 'Market notes',
        project: { name: 'Market · West', id: 'west', available: true, path: '/private' },
      });
      return {
        ...base, connection: { ...base.connection, backendKind: product, label },
        agents: [{ ...base.agents[0]!, sessions: product === 'codex' ? [plan('one'), plan('two')] : [plan('one')] }],
      };
    };
    const base = group('kite', 'live', [{ ...agent('kite', 'main'), name: 'Kite' }]);
    mockRoster = [
      computer('live', 'codex', 'Codex'), computer('second', 'claude-code', 'Claude Code'),
      { ...base, connection: { ...base.connection, label: 'OpenClaw' } },
    ];
    mockConnections = snapshot({ roster: mockRoster });
    const view = render(<RosterScreen {...props({ isPro: true })} />);
    const text = (host: string, key: string) =>
      view.getByTestId('roster-row-chat:' + JSON.stringify([host, 'main', key])).props.accessibilityLabel as string;
    expect(text('live', 'one')).toContain('Market notes, #1 · Codex, Market · West,');
    expect(text('live', 'two')).toContain('Market notes, #2 · Codex, Market · West,');
    expect(text('live', 'one').match(/Codex/g)).toHaveLength(1);
    expect(text('second', 'one').match(/Claude Code/g)).toHaveLength(1);
    expect(text('kite', 'agent:main:main').match(/OpenClaw/g)).toHaveLength(1);
    expect(text('live', 'one')).not.toContain('/private');
    fireEvent.press(view.getByTestId('inbox-sources'));
    expect(view.getAllByText('Market · West · Codex')).toHaveLength(2);
    expect(text('live', 'two').match(/Codex/g)).toHaveLength(1);
  });

  it.each(['light', 'dark'] as const)('opens the exact recent chat, filters without reading and keeps the Agents route (%s)', scheme => {
    mockTheme = { scheme, colors: scheme === 'light' ? lightColors : darkColors };
    const base = group('live');
    const live = { ...base, agents: [{ ...base.agents[0], unreadSessionKeys: ['ops'],
      sessions: [
        session('live', 'main', 'ops', { kind: 'direct', title: 'Repair export',
          project: { id: 'p', name: 'Fieldnotes', available: true, path: '/private' }, attention: 'input' }),
        session('live', 'main', 'tests', { kind: 'direct', title: 'Run tests', hasActiveRun: true }),
      ],
    }] };
    mockRoster = [live, group('cached', 'cache')];
    mockConnections = snapshot({ roster: mockRoster,
      activeAdapter: { capabilities: { agentQuestions: true } } as ConnectionRuntimeSnapshot['activeAdapter'],
    });
    const onOpenRow = jest.fn();
    const onOpenLockedRow = jest.fn();
    const screenProps = props({ isPro: true, onOpenRow, onOpenLockedRow, canAccessAgent: id => id !== 'cached' });
    const view = render(<RosterScreen {...screenProps} />);
    expect(view.queryByText('Fieldnotes · live')).toBeNull();
    expect(view.getAllByTestId(/-snapshot$/)).toHaveLength(2);
    expect(view.getByTestId('roster-row-chat:["live","main","ops"]').props.accessibilityLabel).toContain('Fieldnotes · live');
    fireEvent.press(view.getByTestId('inbox-sources'));
    expect(view.getByText('Fieldnotes · live')).toBeTruthy();
    expect(view.getAllByTestId(/-snapshot$/)).toHaveLength(2);
    expect(view.queryByTestId('roster-row-chat:["live","main","ops"]-attention')).toBeNull();
    expect(view.getByTestId('roster-row-chat:["live","main","ops"]-avatar-attention')).toBeTruthy();
    expect(view.getByText('Repair export')).toBeTruthy();
    expect(view.getByText('Run tests')).toBeTruthy();
    expect(renderedFontSizes(view)).toEqual([FontSize.caption, FontSize.secondary, FontSize.body, FontSize.title]);
    expect(view.queryByTestId('roster-row-agent:live:main')).toBeNull();
    fireEvent.press(view.getByTestId('inbox-updates'));
    expect(view.queryByText('Run tests')).toBeNull();
    expect(view.getByText('Repair export')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-working'));
    expect(view.getByText('Run tests')).toBeTruthy();
    expect(view.queryByText('Repair export')).toBeNull();
    expect(onOpenRow).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('inbox-needs'));
    expect(onOpenRow).toHaveBeenCalledTimes(1);
    expect(onOpenRow).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'live', sessionKey: 'ops', agentId: 'main' }));
    mockConnections = snapshot({ activeState: 'reconnecting', recovering: true });
    view.rerender(<RosterScreen {...screenProps} />);
    expect(view.queryByTestId('inbox-needs')).toBeNull();
    fireEvent.press(view.getByTestId('inbox-updates'));
    expect(view.getByText('No unread chats')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-chats'));
    expect(view.getByTestId('inbox-updates')).toBeTruthy();
    fireEvent.press(view.getByText('Operations'));
    expect(onOpenLockedRow).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'cached', locked: true }));
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(view.getByTestId('roster-row-agent:live:main')).toBeTruthy();
  });

  it('separates pinned chats once and gives today the same clock as the thread', () => {
    const base = group('live');
    const now = Date.now();
    mockRoster = [{ ...base, agents: [{ ...base.agents[0], sessions: [
      session('live', 'main', 'project', { kind: 'direct', updatedAt: now, title: 'Pinned project' }),
      session('live', 'main', 'unread', { kind: 'direct', updatedAt: now, title: 'Next task' }),
    ] }] }];
    mockConnections = snapshot({ roster: mockRoster });
    const view = render(<RosterScreen {...props({ isPro: true, pinnedSessionKeys: { 'live:main': ['project'] } })} />);
    const row = 'roster-row-chat:["live","main","project"]';
    expect(view.getByTestId(row).props.accessibilityLabel).toContain(', Pinned,');
    expect(view.getByTestId(row).props.accessibilityLabel).toContain('Latest work');
    expect(view.getByTestId(row + '-pin-icon')).toBeTruthy();
    expect(view.getByTestId(row + '-time').props.children).toMatch(/^\d{2}:\d{2}$/);
    expect(view.getAllByTestId('inbox-pin-divider')).toHaveLength(1);
    fireEvent.press(view.getByTestId('inbox-working'));
    expect(view.queryByTestId('inbox-pin-divider')).toBeNull();
  });

  it('filters two identically named Agents by connection and keeps live approvals independent', () => {
    const live = group('live');
    const cached = group('cached', 'cache');
    mockRoster = [live, cached].map((item, index) => ({
      ...item,
      agents: [{
        ...item.agents[0],
        unreadSessionKeys: ['a'],
        sessions: ['a', 'b'].map(key => session(item.connection.id, 'main', key, {
          kind: 'direct', title: (index === 0 ? 'Live ' : 'Cached ') + key, attention: 'approval',
        })),
      }],
    }));
    mockConnections = snapshot({ roster: mockRoster,
      activeAdapter: { capabilities: { execApproval: true } } as ConnectionRuntimeSnapshot['activeAdapter'],
    });
    const onOpenRow = jest.fn();
    const view = render(<RosterScreen {...props({ isPro: true, onOpenRow })} />);
    const cachedFilter = view.getByTestId('inbox-agent-0');
    expect(cachedFilter.props.accessibilityLabel).toBe('Main #1 · cached');
    expect(view.getByTestId('inbox-agent-1').props.accessibilityLabel).toContain('Unread messages');
    fireEvent.press(cachedFilter);
    expect(view.queryByText('Live a')).toBeNull();
    expect(view.getByText('Cached a')).toBeTruthy();
    expect(view.getByText('2 waiting for you')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-updates'));
    expect(view.getByText('No unread chats')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-needs'));
    expect(view.queryByText('Cached a')).toBeNull();
    expect(view.getByText('Live b')).toBeTruthy();
    expect(onOpenRow).not.toHaveBeenCalled();
    fireEvent.press(view.getByText('Live a'));
    expect(onOpenRow).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'live', agentId: 'main', sessionKey: 'a' }));
  });

  it.each(['light', 'dark'] as const)('keeps page rows unselected after opening a thread; scopes sidebar selection (%s)', (scheme) => {
    mockTheme = { scheme, colors: scheme === 'light' ? lightColors : darkColors };
    mockRoster = [...mockRoster, group('cached')];
    mockConnections = snapshot({ roster: mockRoster });
    const selectedThread = { connectionId: 'live', agentId: 'main', sessionKey: 'agent:main:main' };
    const view = render(<RosterScreen {...props()} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    const main = () => view.getByTestId('roster-row-agent:live:main');
    const expectSelection = (selected: boolean) => {
      expect(main().props.accessibilityState.selected).toBe(selected);
      expect(flattenStyle(main().props.style).backgroundColor).toBe(
        selected ? mockTheme.colors.surface : mockTheme.colors.canvas,
      );
      expect(view.getByTestId('roster-row-agent:live:builder').props.accessibilityState.selected).toBe(false);
      expect(view.getByTestId('roster-row-agent:cached:main').props.accessibilityState.selected).toBe(false);
    };
    fireEvent.press(main());
    // App retains thread context for the session panel after returning to the page.
    view.rerender(<RosterScreen {...props({ selectedThread })} />);
    expectSelection(false);
    view.rerender(<RosterScreen {...props({ selectedThread, presentation: 'sidebar' })} />);
    expectSelection(true);
    // Returning to a single-column page must clear the fill without remounting.
    view.rerender(<RosterScreen {...props({ selectedThread, presentation: 'page' })} />);
    expectSelection(false);
    view.rerender(<RosterScreen {...props({
      selectedThread: { ...selectedThread, sessionKey: 'another-session' }, presentation: 'sidebar',
    })} />);
    expectSelection(false);
  });

  it('renders account actions and ordered Agent, pinned, unread, attention, cached, and locked rows', () => {
    const onOpenAccount = jest.fn();
    const onSearch = jest.fn();
    const onAdd = jest.fn();
    const onOpenRow = jest.fn();
    const onOpenLockedRow = jest.fn();
    const onLongPressRow = jest.fn();
    mockRoster = [
      ...mockRoster,
      group('cached', 'cache', [agent('cached', 'main'), agent('cached', 'builder')]),
    ];
    mockConnections = snapshot({
      connections: [connection('live'), connection('cached', false)],
      roster: mockRoster,
    });

    const view = render(
      <RosterScreen
        {...props({
          accountAttentionCount: 3,
          pinnedSessionKeys: {
            'live:main': ['agent:main:main:channel:ops'],
          },
          canAccessAgent: (connectionId, agentId) => !(
            connectionId === 'cached' && agentId === 'builder'
          ),
          onOpenAccount,
          onSearch,
          onAdd,
          onOpenRow,
          onOpenLockedRow,
          onLongPressRow,
        })}
      />,
    );
    fireEvent.press(view.getByTestId('inbox-agents'));

    expect(view.getByTestId('roster-account-badge')).toBeTruthy();
    expect(view.getByTestId('roster-row-agent:live:main-attention')).toBeTruthy();
    expect(view.getByTestId('roster-row-agent:live:builder-unread')).toBeTruthy();
    expect(view.getByTestId('roster-row-session:live:agent:main:main:channel:ops')).toBeTruthy();
    // A conversation shown on home carries its badge but no pin: pinning is only for Agents.
    expect(view.queryByTestId('roster-row-session:live:agent:main:main:channel:ops-pin-icon')).toBeNull();
    expect(view.getByTestId(
      'roster-row-session:live:agent:main:main:channel:ops-avatar-overlay',
    )).toBeTruthy();
    expect(view.getByTestId('roster-row-agent:cached:builder-lock-icon')).toBeTruthy();
    expect(view.getByTestId('roster-row-agent:live:main-time').props.children).toBe('1h ago');
    expect(view.getByTestId('roster-row-agent:live:builder-time').props.children).toBe('1h ago');
    expect(view.queryByTestId('roster-row-agent:cached:main-attention')).toBeNull();
    expect(view.queryByTestId('roster-row-agent:cached:builder-unread')).toBeNull();
    expect(view.getByTestId('roster-row-agent:cached:main').props.accessibilityLabel).toBe(
      'Main, #1, 1h ago, Last synced just now',
    );
    expect(view.queryByTestId('roster-row-agent:cached:main-avatar-working-ring')).toBeNull();

    fireEvent.press(view.getByTestId('roster-account'));
    fireEvent.press(view.getByTestId('roster-search'));
    fireEvent.press(view.getByTestId('roster-add'));
    expect(view.queryByTestId('roster-add-sheet')).toBeNull();
    fireEvent.press(view.getByTestId('roster-row-agent:live:main'));
    fireEvent.press(view.getByTestId('roster-row-agent:cached:builder'));
    fireEvent(view.getByTestId('roster-row-agent:live:main'), 'longPress');

    expect(onOpenAccount).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onOpenRow).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'main', locked: false }));
    expect(onOpenLockedRow).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: 'cached',
      agentId: 'builder',
      locked: true,
    }));
    expect(onLongPressRow).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'main' }));
  });

  it('shows a pending question as input needed instead of active work', () => {
    mockRoster = [group('live', 'live', [agent('live', 'main')])];
    mockRoster = mockRoster.map(group => ({ ...group, agents: group.agents.map(agent => ({ ...agent, attention: 'input' as const, sessions: agent.sessions.map(session => ({ ...session, attention: 'input' as const, hasActiveRun: true })) })) }));
    mockConnections = snapshot({ connections: [connection('live')], roster: mockRoster });
    const view = render(<RosterScreen {...props()} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(view.getByText('Agent needs your input')).toBeTruthy();
    expect(view.queryByTestId('roster-row-agent:live:main-avatar-working-ring')).toBeNull();
    expect(view.getByTestId('roster-row-agent:live:main').props.accessibilityLabel).toContain('Agent needs your input');
  });

  it('marks the live connection\'s rows only while the roster mixes connections', () => {
    const mixed = () => [
      group('live', 'live', [agent('live', 'main'), agent('live', 'builder')]),
      group('other', 'cache', [agent('other', 'main')]),
    ];
    mockRoster = mixed();
    mockConnections = snapshot({
      connections: [connection('live'), connection('other', false)],
      roster: mockRoster,
    });
    const view = render(<RosterScreen {...props()} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    const liveDot = (key: string) => view.queryByTestId(`roster-row-agent:${key}-avatar-live`);

    expect(liveDot('live:builder')).toBeTruthy();
    // Two OpenClaw connections share one backend: no backend badge competes with the dot.
    expect(view.queryByTestId('roster-row-agent:live:builder-avatar-platform')).toBeNull();
    // A pending approval keeps its red dot on the same corner.
    expect(view.getByTestId('roster-row-agent:live:main-avatar-attention')).toBeTruthy();
    expect(liveDot('live:main')).toBeNull();
    expect(liveDot('other:main')).toBeNull();
    expect(view.getByTestId('roster-row-agent:live:builder').props.accessibilityLabel)
      .toBe('Builder, Connected, 1h ago, Unread messages');
    expect(view.getByTestId('roster-row-agent:other:main').props.accessibilityLabel)
      .toBe('Main, #2, 1h ago, Last synced just now');

    // The recovery window serves live rows from cache and keeps the dot steady.
    mockRoster = [group('live', 'cache', [agent('live', 'main'), agent('live', 'builder')]), mixed()[1]];
    mockConnections = snapshot({
      connections: [connection('live'), connection('other', false)],
      activeState: 'reconnecting',
      recovering: true,
      roster: mockRoster,
    });
    view.rerender(<RosterScreen {...props()} />);
    expect(liveDot('live:main')).toBeTruthy();
    expect(liveDot('live:builder')).toBeTruthy();
    expect(liveDot('other:main')).toBeNull();

    for (const activeState of ['reconnecting', 'offline', 'connecting', 'idle'] as const) {
      mockConnections = snapshot({
        connections: [connection('live'), connection('other', false)],
        activeState,
        roster: mockRoster,
      });
      view.rerender(<RosterScreen {...props()} />);
      expect(liveDot('live:main')).toBeNull();
      expect(liveDot('live:builder')).toBeNull();
    }

    // One connection has nothing to tell apart.
    mockRoster = [group('live', 'live', [agent('live', 'main'), agent('live', 'builder')])];
    mockConnections = snapshot({ roster: mockRoster });
    view.rerender(<RosterScreen {...props()} />);
    expect(liveDot('live:builder')).toBeNull();
    expect(view.getByTestId('roster-row-agent:live:builder').props.accessibilityLabel)
      .toBe('Builder, 1h ago, Unread messages');
  });

  it('wears official faces for product Agents and marks own avatars only when backends mix', () => {
    const product = (id: string, backendKind: ConnectionDescriptor['backendKind']): RosterConnectionGroup => {
      const source = group(id, 'cache', [{ ...agent(id, 'main'), name: 'Claude Code', emoji: undefined }]);
      return { ...source, connection: { ...source.connection, backendKind } };
    };
    mockRoster = [group('live', 'live', [agent('live', 'main'), agent('live', 'builder')]), product('cc', 'claude-code')];
    mockConnections = snapshot({
      connections: [connection('live'), mockRoster[1].connection],
      roster: mockRoster,
    });
    const view = render(<RosterScreen {...props({ pinnedSessionKeys: { 'live:builder': ['agent:builder:main:channel:ops'] } })} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    const node = (key: string, part: string) => view.queryByTestId(`roster-row-agent:${key}-avatar-${part}`);

    // The product Agent's face is its official mark; it needs no badge.
    expect(node('cc:main', 'face')).toBeTruthy();
    expect(node('cc:main', 'platform')).toBeNull();
    // OpenClaw Agents keep their own avatars and carry the OpenClaw mark; the live connection's rings green.
    expect(view.getByText('C')).toBeTruthy();
    expect(node('live:builder', 'platform')).toBeTruthy();
    expect(node('live:builder', 'platform-live')).toBeTruthy();
    expect(node('live:builder', 'live')).toBeNull();
    // A pending approval still takes the corner.
    expect(node('live:main', 'platform')).toBeNull();
    expect(node('live:main', 'attention')).toBeTruthy();
    expect(view.getByTestId('roster-row-agent:live:builder').props.accessibilityLabel)
      .toBe('Builder, OpenClaw, Connected, 1h ago, Unread messages');
    // A conversation shown on home follows its Agent row without a badge of its own.
    expect(view.getByTestId('roster-row-session:live:agent:builder:main:channel:ops-avatar-overlay')).toBeTruthy();
    expect(view.queryByTestId('roster-row-session:live:agent:builder:main:channel:ops-avatar-platform')).toBeNull();

    // One backend: every mark would be the same, so none appears; the product face stays.
    mockRoster = [product('cc', 'claude-code')];
    mockConnections = snapshot({ connections: [mockRoster[0].connection], activeConnectionId: 'cc', roster: mockRoster });
    view.rerender(<RosterScreen {...props()} />);
    expect(node('cc:main', 'face')).toBeTruthy();
    expect(view.getByTestId('roster-row-agent:cc:main').props.accessibilityLabel).not.toContain('Claude Code, Claude Code');
  });

  it('keeps cached activity time visible and localizes sync metadata for accessibility', () => {
    const now = Date.now();
    mockCommonTranslations = {
      '{{count}}h ago': '{{count}}時間前',
      'Last synced': '最終同期',
    };
    mockRoster = [{
      ...group('cached-ja', 'cache'),
      syncedAt: now - 2 * 3_600_000,
    }];
    mockConnections = snapshot({
      connections: [connection('cached-ja')],
      activeConnectionId: 'live',
      roster: mockRoster,
    });

    const view = render(<RosterScreen {...props()} />);
    fireEvent.press(view.getByTestId('inbox-agents'));

    expect(view.getByTestId('roster-row-agent:cached-ja:main-time').props.children).toBe(
      '1時間前',
    );
    expect(view.getByTestId('roster-row-agent:cached-ja:main').props.accessibilityLabel).toBe(
      'Main, 1時間前, 最終同期 2時間前',
    );
  });

  it('places the free Pro entry beside the account control in the header row while preserving attention priority', () => {
    const onOpenAccount = jest.fn();
    const onOpenPro = jest.fn();
    const screenProps = props({
      accountAttentionCount: 2,
      onOpenAccount,
      onOpenPro,
    });
    const view = render(<RosterScreen {...screenProps} />);

    expect(view.getByText('Pro')).toBeTruthy();
    expect(view.getByTestId('roster-account-badge')).toBeTruthy();
    const pro = view.getByTestId('roster-pro');
    expect(pro.props.accessibilityLabel).toBe('View Pro');
    const proStyle = flattenStyle(pro.props.style);
    expect(proStyle).toMatchObject({
      height: PRO_ENTRY_HEIGHT,
      borderRadius: Radius.full,
      flexDirection: 'row',
    });
    expect(proStyle.position).toBeUndefined();
    expect(pro.parent?.parent?.props.testID ?? pro.parent?.props.testID).not.toBe('roster-account');
    const header = view.getByTestId('roster-header');
    const accountActions = header.props.children[0].props.children.filter(Boolean);
    expect(accountActions[0].props.testID).toBe('roster-account');
    expect(accountActions[1].props.testID).toBe('roster-pro');
    fireEvent.press(view.getByTestId('roster-account'));
    fireEvent.press(view.getByTestId('roster-pro'));
    expect(onOpenAccount).toHaveBeenCalledTimes(1);
    expect(onOpenPro).toHaveBeenCalledTimes(1);

    view.rerender(
      <RosterScreen
        {...screenProps}
        accountAttentionCount={0}
        isPro
      />,
    );
    expect(view.queryByTestId('roster-pro')).toBeNull();
    expect(view.queryByTestId('roster-account-badge')).toBeNull();
  });

  it('assembles production add and sole-Agent actions with Pro gating and confirmation', () => {
    mockRoster = [group('live', 'live', [agent('live', 'main')])];
    mockConnections = snapshot({ roster: mockRoster });
    const onCreateAgent = jest.fn();
    const onCreateAgentLocked = jest.fn();
    const onOpenPro = jest.fn();
    const onToggleAgentPinned = jest.fn();
    const onManageConnection = jest.fn();
    const onRemoveConnection = jest.fn();
    const screenProps = props({
      canCreateAgent: true,
      onCreateAgent,
      onCreateAgentLocked,
      onOpenPro,
      onToggleAgentPinned,
      onManageConnection,
      onRemoveConnection,
    });
    const view = render(<RosterScreen {...screenProps} />);
    fireEvent.press(view.getByTestId('inbox-agents'));

    fireEvent.press(view.getByTestId('roster-add'));
    expect(view.getByTestId('roster-action-add_connection')).toBeTruthy();
    expect(view.getByText('OpenClaw, Hermes, Codex and more')).toBeTruthy();
    expect(view.getByText('Create another agent on live')).toBeTruthy();
    expect(view.queryByTestId('roster-action-add_connection-lock-icon')).toBeNull();
    expect(view.getByTestId('roster-action-create_agent-lock-icon')).toBeTruthy();
    fireEvent.press(view.getByTestId('roster-action-create_agent'));
    expect(onCreateAgentLocked).toHaveBeenCalledTimes(1);
    expect(onOpenPro).not.toHaveBeenCalled();
    expect(onCreateAgent).not.toHaveBeenCalled();

    view.rerender(<RosterScreen {...screenProps} isPro />);
    fireEvent.press(view.getByTestId('roster-add'));
    expect(view.queryByTestId('roster-action-create_agent-lock-icon')).toBeNull();
    fireEvent.press(view.getByTestId('roster-action-create_agent'));
    expect(onCreateAgent).toHaveBeenCalledTimes(1);

    fireEvent(view.getByTestId('roster-row-agent:live:main'), 'longPress');
    fireEvent.press(view.getByTestId('roster-action-pin_agent'));
    expect(onToggleAgentPinned).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'main' }));

    fireEvent(view.getByTestId('roster-row-agent:live:main'), 'longPress');
    expect(view.queryByTestId('roster-action-mute_agent')).toBeNull();
    fireEvent.press(view.getByTestId('roster-action-manage_connection'));
    expect(onManageConnection).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'live', agentId: 'main' }));

    fireEvent(view.getByTestId('roster-row-agent:live:main'), 'longPress');
    fireEvent.press(view.getByTestId('roster-action-remove_connection'));
    expect(onRemoveConnection).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('roster-remove-connection-confirm'));
    expect(onRemoveConnection).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'live' }));
  });

  it('reveals pin and manage on a trailing swipe and never removal', () => {
    mockRoster = [group('live', 'live', [agent('live', 'main')])];
    mockConnections = snapshot({ roster: mockRoster });
    const onToggleAgentPinned = jest.fn();
    const onManageConnection = jest.fn();
    const onRemoveConnection = jest.fn();
    const view = render(<RosterScreen {...props({
      agentPreferences: { 'live:main': { agentPinned: true } },
      onToggleAgentPinned,
      onManageConnection,
      onRemoveConnection,
    })} />);
    fireEvent.press(view.getByTestId('inbox-agents'));

    const tray = view.getByTestId('roster-swipe-agent:live:main-actions');
    expect(tray).toBeTruthy();
    expect(view.queryByTestId('roster-swipe-agent:live:main-action-remove_connection')).toBeNull();
    expect(view.getByText('Unpin')).toBeTruthy();
    expect(view.getByText('Manage')).toBeTruthy();
    const unpin = view.getByTestId('roster-swipe-agent:live:main-action-unpin_agent');
    expect(unpin.props.accessibilityLabel).toBe('Unpin Agent');
    fireEvent.press(unpin);
    expect(onToggleAgentPinned).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'main', agentPinned: true }));
    fireEvent.press(view.getByTestId('roster-swipe-agent:live:main-action-manage_connection'));
    expect(onManageConnection).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'live' }));
    expect(onRemoveConnection).not.toHaveBeenCalled();
    expect(view.queryByTestId('roster-row-actions')).toBeNull();
  });

  it('marks a locked add-connection choice and still routes it through onAdd', () => {
    mockRoster = [group('live', 'live', [agent('live', 'main')])];
    mockConnections = snapshot({ roster: mockRoster });
    const onAdd = jest.fn();
    const view = render(<RosterScreen {...props({
      canCreateAgent: true,
      addConnectionLocked: true,
      onAdd,
      onCreateAgent: jest.fn(),
    })} />);

    fireEvent.press(view.getByTestId('inbox-agents'));
    fireEvent.press(view.getByTestId('roster-add'));
    expect(view.getByTestId('roster-action-add_connection-lock-icon')).toBeTruthy();
    expect(view.getByTestId('roster-action-add_connection').props.accessibilityLabel).toBe(
      'Add Connection, OpenClaw, Hermes, Codex and more',
    );
    fireEvent.press(view.getByTestId('roster-action-add_connection'));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('roster-add-sheet')).toBeNull();
  });

  it('describes agent creation generically when the active connection has no label', () => {
    mockRoster = [{ ...group('live', 'live', [agent('live', 'main')]), connection: { ...connection('live'), label: '  ' } }];
    mockConnections = snapshot({ roster: mockRoster });
    const view = render(<RosterScreen {...props({ canCreateAgent: true, onCreateAgent: jest.fn() })} />);

    fireEvent.press(view.getByTestId('inbox-agents'));
    fireEvent.press(view.getByTestId('roster-add'));
    expect(view.getByText('Create another agent on this connection')).toBeTruthy();
  });

  it('unpins and capability-gates a real pinned-session rename action', async () => {
    const onUnpinSession = jest.fn();
    const onRenameSession = jest.fn(async () => undefined);
    const screenProps = props({
      pinnedSessionKeys: { 'live:main': ['agent:main:main:channel:ops'] },
      canRenamePinnedSession: true,
      onUnpinSession,
      onRenameSession,
    });
    const view = render(<RosterScreen {...screenProps} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    const pinned = view.getByTestId('roster-row-session:live:agent:main:main:channel:ops');
    expect(view.getByTestId('roster-row-session:live:agent:main:main:channel:ops-avatar-overlay')).toBeTruthy();
    // The swipe tray hides the conversation from home; it never says unpin.
    expect(view.getByTestId('roster-swipe-session:live:agent:main:main:channel:ops-action-unpin_session')
      .props.accessibilityLabel).toBe('Hide from home');
    expect(view.getByText('Hide')).toBeTruthy();

    fireEvent(pinned, 'longPress');
    expect(view.getByText('Hide from home')).toBeTruthy();
    fireEvent.press(view.getByTestId('roster-action-unpin_session'));
    expect(onUnpinSession).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pinned_session' }));

    view.rerender(<RosterScreen {...screenProps} pinnedSessionKeys={{}} />);
    expect(view.queryByTestId('roster-row-session:live:agent:main:main:channel:ops')).toBeNull();
    expect(view.queryByTestId('roster-row-session:live:agent:main:main:channel:ops-avatar-overlay')).toBeNull();

    view.rerender(<RosterScreen {...screenProps} />);

    fireEvent(view.getByTestId('roster-row-session:live:agent:main:main:channel:ops'), 'longPress');
    fireEvent.press(view.getByTestId('roster-action-rename_session'));
    fireEvent.changeText(view.getByTestId('roster-rename-input'), 'Renamed channel');
    await act(async () => {
      fireEvent.press(view.getByTestId('roster-rename-save'));
    });
    expect(onRenameSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionKey: 'agent:main:main:channel:ops' }),
      'Renamed channel',
    );
  });

  it('preserves the rename editor and pending save while roster view hosts change', async () => {
    const onReviewInteraction = jest.fn();
    const onReviewBusyChange = jest.fn();
    let rejectSave!: (reason: Error) => void;
    const onRenameSession = jest.fn(() => new Promise<void>((_resolve, reject) => { rejectSave = reject; }));
    const screenProps = props({
      pinnedSessionKeys: { 'live:main': ['agent:main:main:channel:ops'] },
      canRenamePinnedSession: true,
      onRenameSession,
      onReviewInteraction,
      onReviewBusyChange,
    });
    const tree = (host: 'page' | 'sidebar' | 'drawer' | 'hidden') => (
      <RosterController {...screenProps} presentation="sidebar">
        {(viewProps) => host === 'hidden' ? null : (
          <View key={host}><RosterView {...viewProps} /></View>
        )}
      </RosterController>
    );
    const view = render(tree('page'));
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(onReviewBusyChange).toHaveBeenLastCalledWith(false);
    fireEvent(view.getByTestId('roster-screen'), 'touchStart');
    expect(onReviewInteraction).toHaveBeenCalledTimes(1);
    fireEvent(view.getByTestId('roster-row-session:live:agent:main:main:channel:ops'), 'longPress');
    view.rerender(tree('sidebar'));
    fireEvent.press(view.getByTestId('roster-action-rename_session'));
    const input = view.getByTestId('roster-rename-input');
    fireEvent.changeText(input, '折叠前的草稿');
    for (const host of ['drawer', 'hidden', 'page'] as const) {
      view.rerender(tree(host));
      expect(view.getByTestId('roster-rename-input')).toBe(input);
      expect(input.props.value).toBe('折叠前的草稿');
      expect(onRenameSession).not.toHaveBeenCalled();
      expect(onReviewBusyChange).toHaveBeenLastCalledWith(true);
      if (host !== 'hidden') {
        onReviewInteraction.mockClear();
        fireEvent(view.getByTestId('roster-screen'), 'touchStart');
        expect(onReviewInteraction).toHaveBeenCalledTimes(1);
      }
    }
    fireEvent.press(view.getByTestId('roster-rename-save'));
    for (const host of ['sidebar', 'drawer', 'hidden', 'page'] as const) {
      view.rerender(tree(host));
      expect(input.props.editable).toBe(false);
      fireEvent.press(view.getByTestId('roster-rename-save'));
    }
    expect(onRenameSession).toHaveBeenCalledTimes(1);
    expect(onRenameSession).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'live', sessionKey: 'agent:main:main:channel:ops' }),
      '折叠前的草稿',
    );
    await act(async () => { rejectSave(new Error('temporary failure')); });
    expect(view.getByTestId('roster-rename-input')).toBe(input);
    expect(input.props.value).toBe('折叠前的草稿');
    expect(input.props.editable).toBe(true);
    onRenameSession.mockResolvedValueOnce(undefined);
    await act(async () => { fireEvent.press(view.getByTestId('roster-rename-save')); });
    expect(onRenameSession).toHaveBeenCalledTimes(2);
    expect(view.queryByTestId('roster-rename-input')).toBeNull();
    expect(onReviewBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('runs the chosen Add action once after close despite changing view hosts', () => {
    mockDeferSheetClose = true;
    const onAdd = jest.fn();
    const screenProps = props({ canCreateAgent: true, onCreateAgent: jest.fn(), onAdd });
    const tree = (host: string) => (
      <RosterController {...screenProps}>
        {(viewProps) => <View key={host}><RosterView {...viewProps} /></View>}
      </RosterController>
    );
    const view = render(tree('page'));
    fireEvent.press(view.getByTestId('inbox-agents'));
    fireEvent.press(view.getByTestId('roster-add'));
    fireEvent.press(view.getByTestId('roster-action-add_connection'));
    view.rerender(tree('sidebar'));
    view.rerender(tree('drawer'));
    expect(onAdd).not.toHaveBeenCalled();
    expect(mockPendingSheetCloses).toHaveLength(1);
    act(() => { mockPendingSheetCloses[0](); });
    expect(onAdd).toHaveBeenCalledTimes(1);
    view.rerender(tree('page'));
    act(() => { mockPendingSheetCloses[0](); });
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('keeps a removal confirmation bound to its original connection across hosts', () => {
    mockRoster = [group('live', 'live', [agent('live', 'main')])];
    mockConnections = snapshot({ roster: mockRoster });
    const onRemoveConnection = jest.fn();
    const screenProps = props({ onRemoveConnection });
    const tree = (host: string) => (
      <RosterController {...screenProps}>
        {(viewProps) => <View key={host}><RosterView {...viewProps} /></View>}
      </RosterController>
    );
    const view = render(tree('page'));
    fireEvent.press(view.getByTestId('inbox-agents'));
    fireEvent(view.getByTestId('roster-row-agent:live:main'), 'longPress');
    view.rerender(tree('sidebar'));
    fireEvent.press(view.getByTestId('roster-action-remove_connection'));
    view.rerender(tree('drawer'));
    expect(onRemoveConnection).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('roster-remove-connection-confirm'));
    expect(onRemoveConnection).toHaveBeenCalledTimes(1);
    expect(onRemoveConnection).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'live' }));
  });

  it.each([
    { operation: 'remove', connectionId: 'live' },
    { operation: 'roster', connectionId: 'live' },
    { operation: 'connect', connectionId: 'other' },
  ] as const)('does not replace a healthy connection for $operation errors scoped to $connectionId', (error) => {
    mockConnections = snapshot({ error: { ...error, message: 'Failed' } });
    const view = render(<RosterScreen {...props()} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(view.queryByTestId('roster-connection-unavailable')).toBeNull();
    expect(view.getByTestId('roster-row-agent:live:main')).toBeTruthy();
  });

  it('explains an empty offline roster instead of claiming there are no agents', async () => {
    mockRoster = [];
    mockConnections = snapshot({ activeState: 'offline', roster: [] });
    const onManageActiveConnection = jest.fn();
    const view = render(<RosterScreen {...props({ onManageActiveConnection })} />);
    expect(view.queryByText('No agents on this connection')).toBeNull();
    expect(view.getByTestId('roster-connection-unavailable')).toBeTruthy();
    fireEvent.press(view.getByTestId('roster-connection-unavailable-manage'));
    expect(onManageActiveConnection).toHaveBeenCalledWith('live');
    await act(async () => { fireEvent.press(view.getByTestId('roster-connection-unavailable-retry')); });
    expect(mockReconnectConnection).toHaveBeenCalledWith('live');
    mockConnections = snapshot({ recovering: true, activeState: 'reconnecting', roster: [] });
    view.rerender(<RosterScreen {...props()} />);
    expect(view.queryByTestId('roster-connection-unavailable')).toBeNull();
  });

  it('keeps the unavailable card and the rows under it in place while a pressed retry runs', async () => {
    mockConnections = snapshot({ activeState: 'offline' });
    let finish!: () => void;
    mockReconnectConnection.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const view = render(<RosterScreen {...props()} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(view.getByTestId('roster-connection-unavailable')).toBeTruthy();
    await act(async () => { fireEvent.press(view.getByTestId('roster-connection-unavailable-retry')); });
    expect(mockReconnectConnection).toHaveBeenCalledWith('live');
    // The runtime reports the fresh attempt; nothing reads as unavailable, yet the card holds its place.
    mockConnections = snapshot({ activeState: 'connecting', switching: true });
    view.rerender(<RosterScreen {...props()} />);
    expect(view.getByTestId('roster-connection-unavailable')).toBeTruthy();
    expect(view.getByTestId('roster-connection-unavailable-retry').props.accessibilityState).toMatchObject({ busy: true });
    expect(view.getByTestId('roster-row-agent:live:main')).toBeTruthy();
    mockConnections = snapshot({ activeState: 'ready' });
    view.rerender(<RosterScreen {...props()} />);
    await act(async () => { finish(); });
    expect(view.queryByTestId('roster-connection-unavailable')).toBeNull();
    expect(view.getByTestId('roster-row-agent:live:main')).toBeTruthy();
  });

  it('covers accessible companion loading and empty states', () => {
    mockConnections = snapshot({ initialized: false });
    const loading = render(<RosterScreen {...props()} />);
    expect(loading.getByTestId('roster-loading')).toBeTruthy();
    expect(loading.getByLabelText('Loading agents').props.accessibilityState).toEqual({ busy: true });
    loading.unmount();

    mockRoster = [{ ...group('live'), agents: [] }];
    mockConnections = snapshot({ roster: mockRoster });
    const empty = render(<RosterScreen {...props()} />);
    expect(empty.getByText('No agents on this connection')).toBeTruthy();
    expect(flattenStyle(empty.getByTestId('roster-empty').props.style).fontSize).toBe(FontSize.secondary);
  });

  it('shows the connecting companion instead of an empty roster before the first live roster arrives', () => {
    mockRoster = [];
    mockConnections = snapshot({ activeState: 'handshaking', roster: [] });
    const connecting = render(<RosterScreen {...props()} />);
    expect(connecting.getByTestId('roster-loading')).toBeTruthy();
    expect(connecting.getByLabelText('Connecting')).toBeTruthy();
    expect(connecting.queryByText('No agents on this connection')).toBeNull();
    connecting.unmount();

    // Ready but the roster refresh has not landed: still loading, now for the agent list.
    mockConnections = snapshot({ activeState: 'ready', roster: [] });
    const loadingAgents = render(<RosterScreen {...props()} />);
    expect(loadingAgents.getByLabelText('Loading agents')).toBeTruthy();
    loadingAgents.unmount();

    // A stale cached group is not proof of a live roster either.
    mockRoster = [{ ...group('live', 'cache'), agents: [] }];
    mockConnections = snapshot({ activeState: 'connecting', roster: mockRoster });
    const cached = render(<RosterScreen {...props()} />);
    expect(cached.getByTestId('roster-loading')).toBeTruthy();
  });

  it('keeps cached content visible across error, offline, and permission states', () => {
    mockConnections = snapshot({
      error: { operation: 'roster', connectionId: 'live', message: 'request failed' },
    });
    const error = render(<RosterScreen {...props()} />);
    fireEvent.press(error.getByTestId('inbox-agents'));
    expect(error.getByTestId('roster-error-banner')).toBeTruthy();
    expect(error.getByTestId('roster-row-agent:live:main')).toBeTruthy();
    error.unmount();

    mockRoster = [group('live', 'cache')];
    mockConnections = snapshot({ activeState: 'reconnecting', roster: mockRoster });
    const offline = render(<RosterScreen {...props()} />);
    fireEvent.press(offline.getByTestId('inbox-agents'));
    // Connection state lives in the header centre, never in the list.
    expect(offline.getByTestId('roster-header-status')).toBeTruthy();
    expect(offline.getByTestId('roster-offline-banner-action').props.accessibilityLabel)
      .toBe('Offline · reconnecting, Reconnect');
    expect(offline.queryByTestId('roster-banners')).toBeNull();
    expect(offline.getByTestId('roster-row-agent:live:main')).toBeTruthy();
    expect(offline.getByTestId('roster-row-agent:live:main').props.style).not.toBeNull();
    offline.unmount();

    mockRoster = [group('live')];
    mockConnections = snapshot({ roster: mockRoster });
    const onOpenPro = jest.fn();
    const permission = render(
      <RosterScreen
        {...props({
          canAccessAgent: () => false,
          onOpenPro,
        })}
      />,
    );
    fireEvent.press(permission.getByTestId('inbox-agents'));
    expect(permission.getByTestId('roster-permission-banner')).toBeTruthy();
    expect(permission.getByTestId('roster-row-agent:live:main-lock-icon')).toBeTruthy();
    fireEvent.press(permission.getByTestId('roster-permission-banner-action'));
    expect(onOpenPro).toHaveBeenCalledTimes(1);
  });

  it('keeps the retry action usable on narrow free headers without moving list controls', () => {
    mockRoster = [group('live', 'cache')];
    mockConnections = snapshot({ activeState: 'offline', roster: mockRoster });
    const view = render(<RosterScreen {...props({ onOpenPro: jest.fn() })} />);
    const resize = (width: number) => fireEvent(view.getByTestId('roster-header'), 'layout', {
      nativeEvent: { layout: { width, height: 44 } },
    });
    resize(288);
    expect(view.getByTestId('roster-offline-banner-action')).toBeTruthy();
    expect(view.queryByTestId('roster-pro')).toBeNull();
    // Reserve enough room for longer translations such as “Erneut verbinden”.
    resize(343);
    expect(view.queryByTestId('roster-pro')).toBeNull();
    expect(view.getByTestId('roster-search')).toBeTruthy();
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(view.queryByTestId('roster-pro')).toBeNull();
    resize(520);
    expect(view.getByTestId('roster-pro')).toBeTruthy();
    expect(view.getByTestId('roster-offline-banner-action')).toBeTruthy();
  });

  it('shows the recovery window as a quiet header capsule that keeps the list and grace banner in place', () => {
    mockRoster = [group('live', 'cache')];
    mockConnections = snapshot({ activeState: 'reconnecting', recovering: true, roster: mockRoster });
    const view = render(<RosterScreen {...props({
      isPro: true,
      graceBanner: { message: '12 days left', actionLabel: 'View Pro' },
    })} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    const status = view.getByTestId('roster-header-status');
    expect(status.props.pointerEvents).toBe('box-none');
    // The capsule trails against Search instead of floating in the centre.
    expect(flattenStyle(status.props.style)).toMatchObject({ alignItems: 'flex-end' });
    expect(view.getByTestId('roster-reconnecting')).toBeTruthy();
    expect(view.getByText('Reconnecting…')).toBeTruthy();
    expect(view.queryByTestId('roster-reconnecting-action')).toBeNull();
    expect(view.queryByTestId('roster-offline-banner')).toBeNull();
    // Product banners stay in the list; connection state never joins them.
    expect(view.getByTestId('roster-grace-banner')).toBeTruthy();
    expect(view.getByTestId('roster-row-agent:live:main')).toBeTruthy();
  });

  it('refreshes roster data and probes the active adapter from pull-to-refresh and reconnect', async () => {
    const view = render(<RosterScreen {...props()} />);

    await act(async () => {
      fireEvent(view.getByTestId('roster-refresh-control'), 'refresh');
    });
    expect(mockRefreshRoster).toHaveBeenCalledTimes(1);
    expect(mockProbeActive).toHaveBeenCalledTimes(1);

    mockConnections = snapshot({ activeState: 'offline', roster: mockRoster });
    view.rerender(<RosterScreen {...props()} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('roster-offline-banner-action'));
    });
    expect(mockRefreshRoster).toHaveBeenCalledTimes(1);
    expect(mockProbeActive).toHaveBeenCalledTimes(1);
    expect(mockReconnectConnection).toHaveBeenCalledWith(mockConnections.activeConnectionId);
  });

  it('retries a failed roster without replacing the ready connection or opening pull refresh', async () => {
    mockConnections = snapshot({
      activeState: 'ready', error: { operation: 'roster', connectionId: 'live', message: 'catalog failed' },
    });
    const view = render(<RosterScreen {...props()} />);
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(view.getByTestId('roster-error-banner-label').props.children).toBe('Retry list');
    expect(view.getByTestId('roster-error-banner-action').props.accessibilityLabel).toBe('Retry list');
    await act(async () => { fireEvent.press(view.getByTestId('roster-error-banner-action')); });
    expect(mockRefreshRoster).toHaveBeenCalledTimes(1);
    expect(mockReconnectConnection).not.toHaveBeenCalled();
    expect(mockProbeActive).not.toHaveBeenCalled();
    expect(view.getByTestId('roster-refresh-control').props.refreshing).toBe(false);
    expect(view.getByTestId('roster-row-agent:live:main')).toBeTruthy();
  });

  it('keeps manual reconnect out of native pull refresh and coalesces repeated presses', async () => {
    let finish!: () => void;
    mockReconnectConnection.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    mockConnections = snapshot({ activeState: 'offline', roster: mockRoster });
    const view = render(<RosterScreen {...props()} />);
    await act(async () => {
      fireEvent.press(view.getByTestId('roster-offline-banner-action'));
      fireEvent.press(view.getByTestId('roster-offline-banner-action'));
    });
    expect(mockReconnectConnection).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('roster-refresh-control').props.refreshing).toBe(false);
    expect(view.getByTestId('roster-list').props.contentInsetAdjustmentBehavior).toBe('never');
    expect(mockProbeActive).not.toHaveBeenCalled();
    expect(mockRefreshRoster).not.toHaveBeenCalled();
    await act(async () => { finish(); });
    await act(async () => { fireEvent.press(view.getByTestId('roster-offline-banner-action')); });
    expect(mockReconnectConnection).toHaveBeenCalledTimes(2);
  });

  it('keeps Android system buttons outside Chats and Agents without double spacing the last row', () => {
    const { Platform } = require('react-native');
    const previous = Platform.OS;
    Platform.OS = 'android';
    try {
      const view = render(<RosterScreen {...props()} />);
      const list = () => view.getByTestId('roster-list').props;
      expect(flattenStyle(list().style).marginBottom).toBe(16);
      expect(flattenStyle(list().contentContainerStyle).paddingBottom).toBe(Space.xl);
      fireEvent.press(view.getByTestId('inbox-agents'));
      const add = flattenStyle(view.getByTestId('roster-add').props.style);
      expect(add.bottom).toBe(16 + Space.xl);
      expect(flattenStyle(list().style).marginBottom).toBe(16);
      expect(flattenStyle(list().contentContainerStyle).paddingBottom).toBe(Space.xl + Number(add.height) + Space.lg);
    } finally {
      Platform.OS = previous;
    }
  });

  it('does not apply the workspace horizontal inset twice to Add while preserving bottom and standalone spacing', () => {
    mockRightInset = 64;
    const screenProps = props();
    const view = render(<WorkspaceContext.Provider value={{ paneWidth: 656, constrainContent: true }}><RosterScreen {...screenProps} /></WorkspaceContext.Provider>);
    fireEvent.press(view.getByTestId('inbox-agents'));
    expect(flattenStyle(view.getByTestId('roster-add').props.style)).toMatchObject({ end: Space.xl, right: undefined, bottom: 16 + Space.xl });
    view.rerender(<WorkspaceContext.Provider value={{ constrainContent: false }}><RosterScreen {...screenProps} /></WorkspaceContext.Provider>);
    expect(flattenStyle(view.getByTestId('roster-add').props.style)).toMatchObject({ end: undefined, right: 64 + Space.xl, bottom: 16 + Space.xl });
  });

  it('renders grace actions and preserves the canonical visual budget in light and dark themes', () => {
    const onGraceAction = jest.fn();
    const screenProps = props({
      isPro: true,
      graceBanner: { message: '12 days left', actionLabel: 'View Pro' },
      onGraceAction,
    });
    const light = render(<RosterScreen {...screenProps} />);
    fireEvent.press(light.getByTestId('inbox-agents'));
    expect(flattenStyle(light.getByTestId('roster-screen').props.style).backgroundColor).toBe(lightColors.canvas);
    expect(flattenStyle(light.getByTestId('roster-add').props.style)).toMatchObject({
      position: 'absolute',
      width: 64,
      height: 64,
      borderRadius: 32,
      backgroundColor: lightColors.ink,
    });
    expect(light.getByTestId('roster-header').findAllByProps({ testID: 'roster-add' })).toHaveLength(0);
    const addBottom = flattenStyle(light.getByTestId('roster-add').props.style).bottom as number;
    expect(flattenStyle(light.getByTestId('roster-list').props.contentContainerStyle).paddingBottom)
      .toBe(addBottom + 64 + Space.lg);
    expect(flattenStyle(light.getByTestId('roster-account').props.style)).toMatchObject({
      width: ControlSize.floatingButton,
      height: ControlSize.floatingButton,
      borderRadius: ControlSize.floatingButton / 2,
    });
    expect(renderedFontSizes(light)).toEqual([
      FontSize.caption,
      FontSize.secondary,
      FontSize.body,
    ]);
    light.getAllByTestId(/^roster-row-/).forEach((node) => {
      if (!String(node.props.testID).match(/^roster-row-(agent|session):[^-]+$/)) return;
      expect(flattenStyle(node.props.style).borderWidth).toBeUndefined();
    });
    fireEvent.press(light.getByTestId('roster-grace-banner-action'));
    expect(onGraceAction).toHaveBeenCalledTimes(1);
    light.unmount();

    mockTheme = { scheme: 'dark', colors: darkColors };
    const dark = render(<RosterScreen {...screenProps} />);
    fireEvent.press(dark.getByTestId('inbox-agents'));
    expect(flattenStyle(dark.getByTestId('roster-screen').props.style).backgroundColor).toBe(darkColors.canvas);
    expect(flattenStyle(dark.getByTestId('roster-add').props.style)).toMatchObject({
      width: 64,
      height: 64,
      backgroundColor: darkColors.ink,
    });
    expect(flattenStyle(dark.getByTestId('roster-account').props.style)).toMatchObject({
      backgroundColor: 'transparent',
    });
    expect(renderedFontSizes(dark)).toEqual([
      FontSize.caption,
      FontSize.secondary,
      FontSize.body,
    ]);
  });
});
