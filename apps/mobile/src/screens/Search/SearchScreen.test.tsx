import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { resolveCapabilities } from '@clawket/agent-protocol';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { composerDraftStorage } from '../../services/composer-drafts';
import type { ConnectionRuntimeSnapshot, RosterConnectionGroup } from '../../connection';
import { analyticsEvents } from '../../services/analytics/events';
import type { SearchViewProps } from './SearchView';
import {
  resolveSearchCapabilities,
  SearchScreen,
  type SearchScreenProps,
} from './SearchScreen';

let mockSearchViewProps: SearchViewProps | null = null;
let mockRuntime: ConnectionRuntimeSnapshot;
let mockRoster: ReadonlyArray<RosterConnectionGroup> = [];
let mockIsPro = false;
const mockedAnalyticsEvents = analyticsEvents as jest.Mocked<typeof analyticsEvents>;

const mockProbeActive = jest.fn(async () => true);
const mockListSessions = jest.fn(async () => [{
  storageKey: 'storage',
  gatewayConfigId: 'connection',
  agentId: 'agent',
  agentName: 'Launch Agent',
  sessionKey: 'session',
  sessionLabel: 'Launch room',
  messageCount: 1,
  updatedAt: 100,
}]);
const mockSearch = jest.fn(async (_query: string) => [{
  meta: (await mockListSessions())[0],
  matches: [{ id: 'message', role: 'assistant', text: 'Launch answer', timestampMs: 200 }],
}]);
const mockListFavorites = jest.fn(async () => []);
const mockLoadRecent = jest.fn(async () => ['Previous query']);
const mockRememberRecent = jest.fn(async (query: string) => [query, 'Previous query']);

jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  return {
    StyleSheet: {
      create: <T,>(styles: T) => styles,
      flatten: (style: unknown) => style,
      hairlineWidth: 1,
    },
    View: ({ children, ...props }: { children?: React.ReactNode }) => ReactRuntime.createElement(
      'View',
      props,
      children,
    ),
  };
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 16, left: 0 }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key === 'Draft' || key === 'Drafts' ? '草稿' : key }),
}));

jest.mock('../../connection', () => ({
  getConnectionRuntime: () => ({ probeActive: mockProbeActive }),
  useConnections: () => mockRuntime,
  useRoster: () => mockRoster,
}));

jest.mock('../../features/sharing/ConversationArchiveSheet', () => ({ ConversationArchiveSheet: () => null }));

jest.mock('../../services/manual-sessions', () => ({ useManualSessions: () => [] }));

jest.mock('../../contexts/ProPaywallContext', () => ({
  useProPaywall: () => ({ isPro: mockIsPro }),
}));

jest.mock('../../services/analytics/events', () => ({
  analyticsEvents: {
    searchMessageOpened: jest.fn(),
    searchPerformed: jest.fn(),
  },
}));

jest.mock('../../services/chat-cache', () => ({
  ChatCacheService: {
    listSessions: () => mockListSessions(),
    search: (query: string) => mockSearch(query),
  },
}));

jest.mock('../../services/message-favorites', () => ({
  MessageFavoritesService: {
    listFavorites: () => mockListFavorites(),
  },
}));

jest.mock('./recent-searches', () => ({
  loadRecentSearches: () => mockLoadRecent(),
  rememberRecentSearch: (query: string) => mockRememberRecent(query),
}));

jest.mock('./SearchView', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    SearchView: (props: SearchViewProps) => {
      mockSearchViewProps = props;
      return ReactRuntime.createElement(View, { testID: 'connected-search-view' });
    },
  };
});

const connection = {
  id: 'connection',
  backendKind: 'openclaw' as const,
  transportKind: 'relay' as const,
  label: 'Home server',
  createdAt: 1,
  isFreeSlot: true,
};

const capabilities = resolveCapabilities('openclaw');
const adapter = { capabilities } as ConnectionRuntimeSnapshot['activeAdapter'];
const rosterAgent = {
  connectionId: 'connection',
  agentId: 'agent',
  name: 'Launch Agent',
  isMain: true,
  mainSessionKey: 'session',
};
const rosterSession = {
  connectionId: 'connection',
  agentId: 'agent',
  key: 'session',
  kind: 'main' as const,
  title: 'Launch room',
  updatedAt: 100,
  hasActiveRun: false,
  attention: null,
  allowedActions: { rename: true, reset: true, delete: true, pin: true },
};
const rosterGroup: RosterConnectionGroup = {
  connection,
  source: 'live',
  syncedAt: 100,
  agents: [{
    agent: rosterAgent,
    sessions: [rosterSession],
    preview: 'Launch preview',
    lastActivityAt: 100,
    unreadCount: 0,
    hasUnread: false,
    attentionCount: 0,
    attention: null,
  }],
  unreadCount: 0,
  attentionCount: 0,
  lastActivityAt: 100,
};

function createProps(query = 'launch'): SearchScreenProps {
  return {
    navigation: {
      goBack: jest.fn(),
      navigate: jest.fn(),
    },
    route: {
      key: 'Search-key',
      name: 'Search',
      params: { query },
    },
  } as unknown as SearchScreenProps;
}

describe('SearchScreen connection container', () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSearchViewProps = null;
    mockIsPro = false;
    mockRoster = [rosterGroup];
    mockRuntime = {
      revision: 1,
      initialized: true,
      switching: false,
      launchPaywallShownThisProcess: false,
      connectionsRevision: 1,
      connections: [connection],
      activeConnectionId: 'connection',
      freeConnectionId: 'connection',
      activeAdapter: adapter,
      activeState: 'ready',
      connectionDetails: {},
      roster: mockRoster,
      error: null,
    };
    mockProbeActive.mockClear();
    mockListSessions.mockClear();
    mockSearch.mockClear();
    mockListFavorites.mockClear();
    mockLoadRecent.mockClear();
    mockRememberRecent.mockClear();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('finds the local draft by translated label, opens its scope and hides it on access loss or switch', async () => {
    const props = createProps('草稿');
    const activeAdapter = { connection, capabilities, state: 'ready' } as unknown as ConnectionRuntimeSnapshot['activeAdapter'];
    mockRuntime = { ...mockRuntime, activeAdapter };
    jest.mocked(AsyncStorage.getAllKeys).mockResolvedValueOnce([
      composerDraftStorage._draftKey('agent', 'session', 'connection'),
    ]);
    const view = render(<SearchScreen {...props} resolveThreadLockedReason={() => null} />);
    const sessions = () => mockSearchViewProps?.sections.find(section => section.kind === 'sessions')?.results ?? [];
    await waitFor(() => expect(sessions()).toMatchObject([{ draft: true, subtitle: '草稿 · Launch Agent · Home server' }]));
    expect(AsyncStorage.getItem).not.toHaveBeenCalled();
    expect(AsyncStorage.multiGet).not.toHaveBeenCalled();
    expect(mockProbeActive).not.toHaveBeenCalled();
    await act(async () => mockSearchViewProps?.onSelectResult(sessions()[0]!));
    expect(props.navigation.navigate).toHaveBeenCalledWith('Thread', {
      connectionId: 'connection', agentId: 'agent', sessionKey: 'session', from: 'search',
    });
    view.rerender(<SearchScreen {...props} resolveThreadLockedReason={() => 'gatewayConnections'} />);
    expect(sessions()).toHaveLength(0);
    mockRuntime = { ...mockRuntime, activeConnectionId: 'other' };
    view.rerender(<SearchScreen {...props} resolveThreadLockedReason={() => null} />);
    expect(sessions()).toHaveLength(0);
    expect(AsyncStorage.getAllKeys).toHaveBeenCalledTimes(1);
  });

  it('skips draft lookups without a query or a permitted destination', async () => {
    const props = createProps('');
    mockRuntime = { ...mockRuntime,
      activeAdapter: { connection, capabilities, state: 'ready' } as unknown as ConnectionRuntimeSnapshot['activeAdapter'] };
    const view = render(<SearchScreen {...props} canOpenThread={() => true} />);
    await waitFor(() => expect(mockSearchViewProps?.state).toBe('ready'));
    expect(AsyncStorage.getAllKeys).not.toHaveBeenCalled();
    view.rerender(<SearchScreen {...props} permissionGranted={false} canOpenThread={() => true} />);
    act(() => mockSearchViewProps?.onChangeQuery('草稿'));
    await waitFor(() => expect(mockSearchViewProps?.query).toBe('草稿'));
    expect(AsyncStorage.getAllKeys).not.toHaveBeenCalled();
  });

  it('connects roster, local cache, favorites, recent searches, and safe-area state', async () => {
    render(<SearchScreen {...createProps()} />);

    await waitFor(() => expect(mockSearchViewProps?.state).toBe('ready'));
    expect(mockSearchViewProps).toMatchObject({
      query: 'launch',
      topInset: 24,
      bottomInset: 16,
      recentSearches: ['Previous query'],
    });
    expect(mockSearchViewProps?.sections.map((section) => section.kind)).toEqual([
      'agents',
      'sessions',
      'messages',
    ]);
    await waitFor(() => expect(mockedAnalyticsEvents.searchPerformed).toHaveBeenCalledWith({
      scope: 'global',
      has_results: true,
      result_kinds: 'agents,sessions,messages',
    }));
  });

  it('lists stored favorites under an empty query and keeps the page ready without recent searches', async () => {
    mockLoadRecent.mockResolvedValueOnce([]);
    mockListFavorites.mockResolvedValueOnce([{
      favoriteKey: 'favorite-key',
      favoritedAt: 300,
      gatewayConfigId: 'connection',
      agentId: 'agent',
      agentName: 'Launch Agent',
      sessionKey: 'session',
      sessionLabel: 'Launch room',
      messageId: 'favorite-message',
      role: 'assistant',
      text: 'Saved answer',
      timestampMs: 300,
    }] as never);
    const props = createProps('');
    render(<SearchScreen {...props} isProOverride />);

    await waitFor(() => expect(mockSearchViewProps?.state).toBe('ready'));
    expect(mockSearchViewProps?.recentSearches).toEqual([]);
    expect(mockSearchViewProps?.sections).toEqual([]);
    expect(mockSearchViewProps?.favorites).toEqual([
      expect.objectContaining({ kind: 'favorite', favoriteKey: 'favorite-key', text: 'Saved answer' }),
    ]);

    act(() => mockSearchViewProps?.onSelectResult(mockSearchViewProps.favorites[0]!));
    expect(props.navigation.navigate).toHaveBeenCalledWith('MessageDetail', {
      connectionId: 'connection',
      sessionKey: 'session',
      messageId: 'favorite-message',
    });
    expect(mockRememberRecent).not.toHaveBeenCalled();
  });

  it('opens free main-session search results without a paywall', async () => {
    const props = createProps();
    render(<SearchScreen {...props} />);
    await waitFor(() => expect(mockSearchViewProps?.state).toBe('ready'));
    const results = mockSearchViewProps?.sections.flatMap((section) => section.results) ?? [];
    const agentResult = results.find((result) => result.kind === 'agent');
    const messageResult = results.find((result) => result.kind === 'message');

    act(() => mockSearchViewProps?.onSelectResult(agentResult!));
    expect(props.navigation.navigate).toHaveBeenCalledWith('Thread', {
      connectionId: 'connection',
      agentId: 'agent',
      sessionKey: 'session',
      from: 'search',
    });
    act(() => mockSearchViewProps?.onSelectResult(messageResult!));
    expect(props.navigation.navigate).toHaveBeenCalledWith('MessageDetail', {
      connectionId: messageResult!.connectionId, sessionKey: messageResult!.sessionKey, messageId: 'message',
    });
    expect(mockedAnalyticsEvents.searchMessageOpened).toHaveBeenCalledWith({ is_pro: false });
  });

  it('opens Pro message results in MessageDetail and restores recent queries', async () => {
    const props = createProps();
    render(<SearchScreen {...props} isProOverride />);
    await waitFor(() => expect(mockSearchViewProps?.state).toBe('ready'));
    const message = mockSearchViewProps?.sections
      .flatMap((section) => section.results)
      .find((result) => result.kind === 'message');

    act(() => mockSearchViewProps?.onSelectResult(message!));
    expect(props.navigation.navigate).toHaveBeenCalledWith('MessageDetail', {
      connectionId: 'connection',
      sessionKey: 'session',
      messageId: 'message',
    });
    expect(mockedAnalyticsEvents.searchMessageOpened).toHaveBeenCalledWith({ is_pro: true });

    act(() => mockSearchViewProps?.onSelectRecent('Previous query'));
    await waitFor(() => expect(mockSearchViewProps?.query).toBe('Previous query'));
    expect(mockSearchViewProps?.filter).toBe('all');
  });

  it('hands a locked message continuation to the host paywall coordinator', async () => {
    const props = createProps();
    const onOpenPaywall = jest.fn();
    render(
      <SearchScreen
        {...props}
        resolveThreadLockedReason={() => 'gatewayConnections'}
        onOpenPaywall={onOpenPaywall}
      />,
    );
    await waitFor(() => expect(mockSearchViewProps?.state).toBe('ready'));
    const message = mockSearchViewProps?.sections
      .flatMap((section) => section.results)
      .find((result) => result.kind === 'message');

    act(() => mockSearchViewProps?.onSelectResult(message!));
    expect(onOpenPaywall).toHaveBeenCalledWith('gatewayConnections', expect.any(Function));
    expect(props.navigation.navigate).not.toHaveBeenCalledWith('MessageDetail', expect.anything());

    const onContinue = onOpenPaywall.mock.calls[0]?.[1] as (() => void) | undefined;
    act(() => onContinue?.());
    expect(props.navigation.navigate).toHaveBeenCalledWith('MessageDetail', {
      connectionId: 'connection',
      sessionKey: 'session',
      messageId: 'message',
    });
  });

  it('uses the exact connection quota reason and preserves the original Thread continuation', async () => {
    const props = createProps();
    const onOpenPaywall = jest.fn();
    render(
      <SearchScreen
        {...props}
        resolveThreadLockedReason={() => 'gatewayConnections'}
        onOpenPaywall={onOpenPaywall}
      />,
    );
    await waitFor(() => expect(mockSearchViewProps?.state).toBe('ready'));
    const agentResult = mockSearchViewProps?.sections
      .flatMap((section) => section.results)
      .find((result) => result.kind === 'agent');

    act(() => mockSearchViewProps?.onSelectResult(agentResult!));
    expect(onOpenPaywall).toHaveBeenCalledWith('gatewayConnections', expect.any(Function));
    expect(props.navigation.navigate).not.toHaveBeenCalledWith('Thread', expect.anything());

    const onContinue = onOpenPaywall.mock.calls[0]?.[1] as (() => void) | undefined;
    act(() => onContinue?.());
    expect(props.navigation.navigate).toHaveBeenCalledWith('Thread', {
      connectionId: 'connection',
      agentId: 'agent',
      sessionKey: 'session',
      from: 'search',
    });
  });

  it('keeps the current results on screen while a refined query searches', async () => {
    render(<SearchScreen {...createProps()} />);
    await waitFor(() => expect(mockSearchViewProps?.state).toBe('ready'));
    let finish!: (value: Awaited<ReturnType<typeof mockSearch>>) => void;
    mockSearch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    act(() => mockSearchViewProps?.onChangeQuery('launc'));
    await waitFor(() => expect(mockSearch).toHaveBeenLastCalledWith('launc'));
    expect(mockSearchViewProps?.state).toBe('ready');
    expect(mockSearchViewProps?.sections.map((section) => section.kind)).toContain('messages');
    await act(async () => finish([]));
    expect(mockSearchViewProps?.state).toBe('ready');
    expect(mockSearchViewProps?.sections.map((section) => section.kind)).not.toContain('messages');
  });

  it('keeps an empty answer on screen while the next keystroke searches, and waits again after clearing', async () => {
    mockSearch.mockImplementationOnce(async () => []);
    render(<SearchScreen {...createProps('zzz')} />);
    await waitFor(() => expect(mockSearchViewProps?.state).toBe('empty'));
    mockSearch.mockImplementationOnce(() => new Promise(() => undefined));
    act(() => mockSearchViewProps?.onChangeQuery('zzzz'));
    await waitFor(() => expect(mockSearch).toHaveBeenLastCalledWith('zzzz'));
    expect(mockSearchViewProps?.state).toBe('empty');
    act(() => mockSearchViewProps?.onChangeQuery(''));
    mockSearch.mockImplementationOnce(() => new Promise(() => undefined));
    act(() => mockSearchViewProps?.onChangeQuery('zz'));
    await waitFor(() => expect(mockSearch).toHaveBeenLastCalledWith('zz'));
    expect(mockSearchViewProps?.state).toBe('loading');
  });

  it('exposes back, retry, and whole-page permission callbacks', async () => {
    const props = createProps('');
    render(<SearchScreen {...props} permissionGranted={false} />);
    await waitFor(() => expect(mockSearchViewProps?.state).toBe('permission'));

    act(() => mockSearchViewProps?.onBack());
    expect(props.navigation.goBack).toHaveBeenCalledTimes(1);
    act(() => mockSearchViewProps?.onOpenPermission?.());
    expect(props.navigation.navigate).toHaveBeenCalledWith('Paywall', {
      reason: 'messageHistory',
    });
  });

  it('avoids reading local excerpts before access and clears the previous results on access loss', async () => {
    const props = createProps('launch');
    const view = render(<SearchScreen {...props} permissionGranted={false} />);
    expect(mockSearchViewProps?.sections).toEqual([]);
    expect(mockListSessions).not.toHaveBeenCalled();
    expect(mockSearch).not.toHaveBeenCalled();
    expect(mockListFavorites).not.toHaveBeenCalled();
    expect(mockLoadRecent).not.toHaveBeenCalled();
    view.rerender(<SearchScreen {...props} permissionGranted />);
    await waitFor(() => expect(mockSearchViewProps?.sections.some(section => section.kind === 'messages')).toBe(true));
    const previous = mockSearchViewProps!.sections[0].results[0];
    view.rerender(<SearchScreen {...props} permissionGranted={false} />);
    expect(mockSearchViewProps).toMatchObject({ state: 'permission', sections: [], favorites: [], recentSearches: [] });
    act(() => mockSearchViewProps?.onSelectResult(previous));
    expect(props.navigation.navigate).not.toHaveBeenCalled();
    expect(mockRememberRecent).not.toHaveBeenCalled();
  });

  it('uses active runtime downgrades and baseline capability lookup without backend branches', () => {
    const downgraded = resolveCapabilities('openclaw', { history: false });
    const result = resolveSearchCapabilities([
      connection,
      { ...connection, id: 'hermes', backendKind: 'hermes' },
    ], 'connection', downgraded);

    expect(result.connection.history).toBe(false);
    expect(result.hermes.sessions).toBe(true);
    expect(result.hermes.configManage).toBe(false);
  });
});
