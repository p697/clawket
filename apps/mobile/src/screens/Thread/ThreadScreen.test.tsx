jest.mock('../../theme', () => ({ useAppTheme: () => ({ theme: { colors: { inkSecondary: '#666666' } } }) }));
jest.mock('./NativeQueue', () => ({ NativeQueue: () => null }));
jest.mock('lucide-react-native', () => ({ Reply: () => null, X: () => null }));
jest.mock('./components/ForwardSheet', () => ({ ForwardSheet: (props: Record<string, unknown>) => {
  mockForwardSheet = props;
  return null;
} }));
jest.mock('./ConversationEntry', () => ({ ConversationEntry: () => require('react').createElement('ConversationEntry') }));
jest.mock('../../components/ui/Button', () => ({ Button: () => null }));
jest.mock('../../components/ui/Banner', () => ({ Banner: () => null }));
jest.mock('../../components/ui/ConfirmationModal', () => ({ ConfirmationModal: (props: Record<string, any>) => { mockConfirmationProps = props; return null; } }));
jest.mock('./AgentQuestions', () => ({ AgentQuestions: () => null }));
jest.mock('./components/SessionFilesSheet', () => ({ SessionFilesSheet: () => null }));
import { createReplyConversation } from '../../services/reply-conversation';
jest.mock('../../services/reply-conversation', () => ({ createReplyConversation: jest.fn(), replyConversationDraft: (message: any) => message.role === 'assistant' && !message.streaming ? message.text : null }));
jest.mock('./components/DraftRecoverySheet', () => ({ DraftRecoverySheet: () => null }));
let mockRunInputSheetProps: Record<string, any> | null = null;
jest.mock('./components/RunInputSheet', () => ({ RunInputSheet: (props: any) => { mockRunInputSheetProps = props; return null; } }));
let mockSkillPickerProps: { sessionKey?: string; onSelect: (skill: any) => void } | null = null;
jest.mock('./components/SkillPickerSheet', () => ({ SkillPickerSheet: (props: any) => { mockSkillPickerProps = props; return null; } }));
jest.mock('./components/SelectedSkill', () => ({ SelectedSkill: () => null }));
jest.mock('../../services/incoming-share', () => ({ IncomingShareStore: { list: jest.fn(async () => []), remove: jest.fn(async () => undefined) } }));
import React from 'react';
import { AppState, Keyboard } from 'react-native';
import { act, render, waitFor } from '@testing-library/react-native';
import { CAPABILITY_MATRIX, type AgentAdapter } from '@clawket/agent-protocol';
import { queueEntry } from './native-queue';
import type { ComposerHandle } from '../../components/ui/Composer';
import { analyticsEvents } from '../../services/analytics/events';
import { ThreadScreen, type ThreadScreenProps } from './ThreadScreen';
import type { ThreadViewProps } from './ThreadView';
import type { ThreadOverlaysProps } from './components/ThreadOverlays';

let mockThreadViewProps: ThreadViewProps | null = null;
let mockThreadViewRenders: Array<{ kind: string; runCount: number }> = [];
const mockThreadActivityCache = {
  read: jest.fn(async (): Promise<unknown[] | null> => null),
  write: jest.fn(async () => undefined),
};
let mockCronRunSheetProps: Record<string, unknown> | null = null;
let mockConfirmationProps: Record<string, any> | null = null;
let mockThreadOverlayProps: ThreadOverlaysProps | null = null;
let mockForwardSheet: Record<string, unknown> | null = null;
let mockConnections: Record<string, unknown>;
let mockApp: Record<string, unknown>;
let mockController: Record<string, unknown>;
let mockReviewAccess: () => boolean;
let mockAttachmentDraftScope: string | undefined;
const mockShowPaywall = jest.fn(() => true);
let mockIsPro = true;
let mockSubscriptionLoading = false;
let mockFocused = true;
let mockScopedApp: Record<string, unknown> | null = null;
const mockToggleFavorite = jest.fn(async () => ({ favorited: true, favoriteKey: 'favorite-1' }));
const mockIsFavoritedMessage = jest.fn(() => false);
const mockedAnalyticsEvents = analyticsEvents as jest.Mocked<typeof analyticsEvents>;

const mockRuntime = {
  markSessionOpened: jest.fn(async () => ({})),
  refreshReadReply: jest.fn(async () => {}),
  activate: jest.fn(async () => undefined),
  probeActive: jest.fn(async () => true),
  reconnectConnection: jest.fn(async () => undefined),
  getSnapshot: jest.fn(() => ({ activeConnectionId: 'connection-1' })),
};

jest.mock('react-native', () => {
  const ReactRuntime = require('react');
  return {
    Text: ({ children, ...props }: { children?: React.ReactNode }) => ReactRuntime.createElement('Text', props, children),
    Alert: { alert: jest.fn() },
    Keyboard: { dismiss: jest.fn() },
    Platform: { OS: 'android', select: (options: Record<string, unknown>) => options.android ?? options.default },
    AppState: { currentState: 'active', addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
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

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => Object.entries(options ?? {}).reduce(
      (value, [name, replacement]) => value.split(`{{${name}}}`).join(String(replacement)),
      key,
    ),
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 16, left: 0 }),
}));

jest.mock('@react-navigation/native', () => ({ useIsFocused: () => mockFocused }));
jest.mock('../AgentSettings/CronRunSheet', () => ({
  CronRunSheet: (props: Record<string, unknown>) => { mockCronRunSheetProps = props; return null; },
}));
jest.mock('../../contexts/AppContext', () => {
  const ReactRuntime = require('react');
  const Context = ReactRuntime.createContext(null);
  return {
    AppContextProvider: ({ value, children }: any) => ReactRuntime.createElement(Context.Provider, { value }, children),
    useAppContext: () => ReactRuntime.useContext(Context) ?? mockApp,
  };
});

jest.mock('../../contexts/ProPaywallContext', () => ({
  useProPaywall: () => ({ isPro: mockIsPro, isLoading: mockSubscriptionLoading, showPaywall: mockShowPaywall }),
}));

jest.mock('../../connection', () => ({
  getConnectionRuntime: () => mockRuntime,
  useConnections: () => mockConnections,
  useConnectionOutage: () => mockOutage,
}));
let mockOutage: import('../../connection').ConnectionOutage | null = null;

jest.mock('../../chat/useChatController', () => ({
  useChatController: ({ queueReviewAccess, attachmentDraftScope }: { queueReviewAccess: () => boolean; attachmentDraftScope?: string }) => {
    mockReviewAccess = queueReviewAccess;
    mockAttachmentDraftScope = attachmentDraftScope;
    mockScopedApp = require('../../contexts/AppContext').useAppContext();
    return mockController;
  },
}));

jest.mock('../../chat/useMessageFavorites', () => ({
  useMessageFavorites: () => ({
    favoriteMessageIdSet: new Set<string>(),
    isFavoritedMessage: mockIsFavoritedMessage,
    toggleFavorite: mockToggleFavorite,
  }),
}));

jest.mock('../../services/analytics/events', () => ({
  analyticsEvents: {
    chatAbortTapped: jest.fn(),
    nativeHolderRelease: jest.fn(),
    chatAddMenuOpened: jest.fn(),
    chatAddMenuAction: jest.fn(),
    runCardOpened: jest.fn(),
    threadOpened: jest.fn(),
    threadLoadState: jest.fn(),
    sessionPreviewViewed: jest.fn(),
  },
}));

jest.mock('./ThreadView', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    ThreadView: (props: ThreadViewProps) => {
      mockThreadViewProps = props;
      mockThreadViewRenders.push({ kind: props.state.kind, runCount: props.runCards?.length ?? 0 });
      return ReactRuntime.createElement(View, { testID: 'connected-thread-view' });
    },
  };
});

jest.mock('../../services/thread-activity-cache', () => ({
  ThreadActivityCacheService: {
    read: (...args: unknown[]) => mockThreadActivityCache.read(...(args as [])),
    write: (...args: unknown[]) => mockThreadActivityCache.write(...(args as [])),
  },
}));

jest.mock('./components/ThreadOverlays', () => {
  const ReactRuntime = require('react');
  const { View } = require('react-native');
  return {
    ThreadOverlays: (props: ThreadOverlaysProps) => {
      mockThreadOverlayProps = props;
      return ReactRuntime.createElement(View, { testID: 'connected-thread-overlays' });
    },
  };
});

const adapter = {
  connection: { id: 'connection-1', backendKind: 'openclaw' },
  capabilities: { ...CAPABILITY_MATRIX.openclaw },
  cancel: jest.fn(async () => undefined),
  management: { cron: {} as Record<string, unknown> },
};

function createNavigationProps(): ThreadScreenProps {
  return {
    navigation: {
      goBack: jest.fn(),
      setParams: jest.fn(),
      navigate: jest.fn(),
      push: jest.fn(),
      replace: jest.fn(),
      pop: jest.fn(),
      getState: jest.fn(() => ({ index: 1, routes: [
        { name: 'Thread', params: { connectionId: 'connection-1', agentId: 'atlas', sessionKey: 'agent:atlas:main' } },
        { name: 'Thread' },
      ] })),
    },
    route: {
      key: 'Thread-key',
      name: 'Thread',
      params: {
        connectionId: 'connection-1',
        agentId: 'atlas',
        sessionKey: 'agent:atlas:main',
        from: 'roster',
      },
    },
  } as unknown as ThreadScreenProps;
}

function createController(): Record<string, unknown> {
  const composerRef = React.createRef<ComposerHandle>();
  return {
    activityLabel: null,
    agentDisplayName: 'Controller Atlas',
    agentAvatarUri: null,
    agentEmoji: null,
    availableModels: [],
    availableProviders: [],
    canAddMoreImages: true,
    canAbortCurrentRun: true,
    canSend: true,
    compactionNotice: 'Compacting context...',
    childSessionActivityRef: { current: new Map() },
    childSessionActivityVersion: 0,
    closeCommandPicker: jest.fn(),
    closeStaticThinkPicker: jest.fn(),
    commandPickerError: null,
    commandPickerLoading: false,
    commandPickerOptions: [],
    commandPickerTitle: 'Choose option',
    commandPickerVisible: false,
    composerRef,
    connectionState: 'ready',
    currentModel: 'anthropic/sonnet',
    currentModelHeaderLabel: 'Sonnet',
    currentModelProvider: 'anthropic',
    dismissSlashSuggestions: jest.fn(),
    hasMoreHistory: true,
    historyLoaded: true,
    input: 'Draft',
    isSending: false,
    listData: [{ id: 'message-1', role: 'assistant', text: 'Hello' }],
    loadingMoreHistory: false,
    openModelPicker: jest.fn(),
    modelPickerError: null,
    modelPickerLoading: false,
    modelPickerVisible: false,
    onLoadMoreHistory: jest.fn(),
    abortCurrentRun: jest.fn(),
    onSelectCommandOption: jest.fn(),
    onSelectModel: jest.fn(),
    onSelectSlashCommand: jest.fn(),
    onSelectStaticThinkLevel: jest.fn(),
    onSend: jest.fn(),
    onPasteFiles: jest.fn(),
    onPasteFailed: jest.fn(),
    pendingImages: [],
    pickFile: jest.fn(),
    pickImage: jest.fn(),
    attachLocalImages: jest.fn(),
    preview: {
      closePreview: jest.fn(),
      openPreview: jest.fn(),
      previewHeight: 844,
      previewIndex: 0,
      previewUris: [],
      previewVisible: false,
      previewWidth: 390,
      screenHeight: 844,
      screenWidth: 390,
      setPreviewIndex: jest.fn(),
    },
    removePendingImage: jest.fn(),
    resolveApproval: jest.fn(),
    retryCommandPickerLoad: jest.fn(),
    retryModelPickerLoad: jest.fn(),
    sessionKey: 'agent:atlas:main',
    sessions: [{
      key: 'agent:atlas:main',
      title: 'Main thread',
      totalTokens: 46,
      totalTokensFresh: true,
      contextTokens: 100,
    }],
    setModelPickerVisible: jest.fn(),
    setInput: jest.fn(),
    showSlashSuggestions: false,
    slashSuggestions: [],
    staticThinkPickerVisible: false,
    takePhoto: jest.fn(),
    thinkingLevel: 'off',
    thinkingLevelOptions: ['off', 'low', 'medium', 'high'],
    toggleVoiceInput: jest.fn(),
    voiceInputLevel: { value: 0 },
    voiceInputState: 'idle',
    voiceInputSupported: true,
  };
}

function createApp(): Record<string, unknown> {
  return {
    activeGatewayConfigId: 'connection-1',
    activeAdapter: adapter,
    agents: [{ id: 'atlas', name: 'Atlas', identity: { name: 'Atlas', emoji: null } }],
    chatSessionRequest: null,
    clearChatSessionRequest: jest.fn(),
    config: { id: 'connection-1' },
    currentAgentId: 'main',
    debugMode: false,
    gateway: {},
    mainSessionKey: 'agent:atlas:main',
    requestChatSession: jest.fn(),
    setCurrentAgentId: jest.fn(),
    showAgentAvatar: false,
  };
}

describe('ThreadScreen connection container', () => {
  it('keeps the Current/Next chooser while a Current acknowledgement is pending instead of silently queuing Next', () => {
    mockController.canChooseRunInput = true;
    mockController.canSteer = false;
    mockController.steeringPending = true;
    mockController.activeRunId = 'active';
    mockController.onSteer = jest.fn();
    render(<ThreadScreen {...createNavigationProps()} />);
    act(() => mockThreadViewProps?.onSend(jest.fn()));
    expect(mockRunInputSheetProps?.visible).toBe(true);
    expect(mockRunInputSheetProps?.canSteer).toBe(false);
    expect(mockRunInputSheetProps?.steeringPending).toBe(true);
    expect(mockController.onSend).not.toHaveBeenCalled();
    act(() => mockRunInputSheetProps?.onNext());
    expect(mockController.onSend).toHaveBeenCalledTimes(1);
    expect(mockController.onSteer).not.toHaveBeenCalled();
  });

  it('preserves the editor after choosing Next while another message still needs review', () => {
    mockController.canChooseRunInput = true;
    mockController.activeRunId = 'current-run';
    mockController.queueHeld = true;
    const accepted = jest.fn();
    render(<ThreadScreen {...createNavigationProps()} />);
    act(() => mockThreadViewProps?.onSend(accepted));
    act(() => mockRunInputSheetProps?.onNext());
    expect(mockController.onSend).toHaveBeenCalledWith(undefined, accepted);
    expect(accepted).not.toHaveBeenCalled();
  });

  it('dismisses the editing keyboard before presenting the current-or-next chooser without sending', () => {
    const props = createNavigationProps();
    const blur = jest.fn();
    mockController.composerRef = { current: { blur, focus: jest.fn(), clear: jest.fn() } };
    mockController.canChooseRunInput = true;
    mockController.canSteer = true;
    mockController.onSteer = jest.fn();
    mockController.activeRunId = 'current-run';
    (Keyboard.dismiss as jest.Mock).mockClear();
    render(<ThreadScreen {...props} />);
    const beforeAccept = jest.fn();
    act(() => mockThreadViewProps?.onSend(beforeAccept));
    expect(beforeAccept).toHaveBeenCalledTimes(1);
    expect(blur).toHaveBeenCalledTimes(1);
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
    expect(mockRunInputSheetProps?.visible).toBe(true);
    expect(mockController.onSend).not.toHaveBeenCalled();
    expect(mockController.onSteer).not.toHaveBeenCalled();
  });

  it('routes a required native permission confirmation directly to permission selection', () => {
    const props = createNavigationProps();
    mockController.runtimeSettingsUnconfirmed = true;
    mockController.runtimeSettingsBusy = false;
    mockController.permissions = { mode: 'workspace', available: true, scope: 'session', requiresConfirmation: true };
    const setPermissionPickerVisible = jest.fn();
    mockController.setPermissionPickerVisible = setPermissionPickerVisible;
    render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.permissionsNeedConfirmation).toBe(true);
    act(() => mockThreadViewProps?.onReviewRuntimeSettings?.());
    expect(setPermissionPickerVisible).toHaveBeenCalledWith(true);
    expect(mockController.setModelPickerVisible).toHaveBeenCalledWith(false);
    expect(mockController.retryModelPickerLoad).toHaveBeenCalledTimes(1);
    expect(mockController.onSend).not.toHaveBeenCalled();
  });

  it('keeps an explicit settings recovery action after the sheet closes, including while offline', () => {
    const props = createNavigationProps();
    const setPermissionPickerVisible = jest.fn();
    mockController.runtimeSettingsUnconfirmed = true;
    mockController.runtimeSettingsBusy = false;
    mockController.modelPickerVisible = false;
    mockController.connectionState = 'reconnecting';
    mockController.setPermissionPickerVisible = setPermissionPickerVisible;
    const view = render(<ThreadScreen {...props} />);
    act(() => mockThreadViewProps?.onReviewRuntimeSettings?.());
    expect(setPermissionPickerVisible).toHaveBeenCalledWith(false);
    expect(mockController.setModelPickerVisible).toHaveBeenCalledWith(true);
    expect(mockController.retryModelPickerLoad).toHaveBeenCalledTimes(1);
    expect(mockController.onSend).not.toHaveBeenCalled();
    mockController.runtimeSettingsBusy = true;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.onReviewRuntimeSettings).toBeUndefined();
    mockController.runtimeSettingsBusy = false;
    mockController.runtimeSettingsUnconfirmed = false;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.onReviewRuntimeSettings).toBeUndefined();
  });

  it('clears a selected skill with the composer instead of recreating a hidden draft', async () => {
    const props = createNavigationProps();
    const view = render(<ThreadScreen {...props} />);
    expect(mockSkillPickerProps?.sessionKey).toBe('agent:atlas:main');
    await act(async () => mockSkillPickerProps?.onSelect({ name: 'arxiv', invocation: '$arxiv' }));
    mockController.input = '$arxiv\n\nSummarize';
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.input).toBe('Summarize');
    await act(async () => mockThreadViewProps?.onChangeInput(''));
    expect(mockController.setInput).toHaveBeenLastCalledWith('');
  });

  const readOnlyFooterParts = () => React.Children.toArray((mockThreadViewProps?.readOnlyFooter as React.ReactElement<any>).props.children)
    .filter((child): child is React.ReactElement<any> => React.isValidElement(child));
  const readOnlyFooterPart = (testID: string) => readOnlyFooterParts().find(child => child.props.testID === testID);
  const blockedNativeRoster = (sessionKey: string, blocked: Record<string, unknown>) => [{ connection: { id: 'connection-1' }, agents: [{ agent: { agentId: 'atlas', connectionId: 'connection-1', name: 'Atlas' }, sessions: [{ key: sessionKey, source: 'native', ...blocked }] }] }];

  it('checks current access, connection, project and transcript again before a paused send', () => {
    const props = createNavigationProps();
    const key = props.route.params.sessionKey;
    const live = (options: Record<string, unknown> = {}) => blockedNativeRoster(key, {
      connectionId: 'connection-1', agentId: 'atlas', sessionId: 'event',
      canContinue: true, project: { id: 'shop', available: true }, ...options,
    }).map(group => ({ ...group, source: 'live' }));
    mockConnections = { ...mockConnections, activeConnectionId: 'connection-1', activeState: 'ready',
      activeAdapter: adapter, roster: live() };
    let allowed = true;
    const view = render(<ThreadScreen {...props} canAccessAgent={() => allowed} />);
    const check = mockReviewAccess;
    mockRuntime.getSnapshot.mockReturnValue(mockConnections as any);
    expect(check()).toBe(true);
    for (const changed of [
      { activeAdapter: { ...adapter } }, { activeState: 'idle' }, { activeConnectionId: 'other' },
      { switching: true }, { recovering: true }, { pausedConnectionIds: ['connection-1'] },
      { roster: [] }, { roster: [...live(), ...live()] }, { roster: live({ archived: true }) },
      { roster: live({ canContinue: false }) }, { roster: live({ sessionId: 'another' }) },
      { roster: live({ project: { id: 'other' } }) },
      { roster: live({ project: { id: 'shop', available: false } }) },
    ]) {
      mockRuntime.getSnapshot.mockReturnValue({ ...mockConnections, ...changed } as any);
      expect(check()).toBe(false);
    }
    mockRuntime.getSnapshot.mockReturnValue(mockConnections as any);
    allowed = false;
    expect(check()).toBe(false);
    mockSubscriptionLoading = true;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockReviewAccess()).toBe(false);
    expect(mockController.onSend).not.toHaveBeenCalled();
  });

  it('puts the negotiated desktop queue first while retaining the copy and holder actions', () => {
    const props = createNavigationProps();
    const key = props.route.params.sessionKey;
    const desktop = { ...adapter, connection: { ...adapter.connection, id: 'connection-1', backendKind: 'codex' },
      state: 'ready', capabilities: CAPABILITY_MATRIX.codex, queuePrompt: jest.fn(), releaseSessionHolder: jest.fn() };
    const roster = blockedNativeRoster(key, { connectionId: 'connection-1', agentId: 'atlas',
      canContinue: false, canQueue: true, continuationBlockedReason: 'in_use', continuationHolderApp: 'ChatGPT' });
    mockConnections = { ...mockConnections, activeConnectionId: 'connection-1', activeState: 'ready',
      activeAdapter: desktop, roster: roster.map(group => ({ ...group, source: 'live' })) };
    render(<ThreadScreen {...props} />);
    const footer = mockThreadViewProps?.readOnlyFooter as React.ReactElement<any>;
    expect(footer.props.adapter).toBe(desktop);
    expect(footer.props.target.sessionKey).toBe(key);
    const options = React.Children.toArray(footer.props.children.props.children).filter(React.isValidElement)
      .map(child => (child.props as { testID?: string }).testID);
    expect(options).toEqual(expect.arrayContaining(['native-session-copy', 'native-holder-quit']));
    expect(desktop.queuePrompt).not.toHaveBeenCalled();
  });

  it('offers a separate original-chat draft only for the same accessible project and transcript', () => {
    const props = createNavigationProps();
    const desktop = { ...adapter, connection: { ...adapter.connection, backendKind: 'codex' },
      state: 'ready', capabilities: CAPABILITY_MATRIX.codex, getQueueReceipt: jest.fn(), queuePrompt: jest.fn() };
    const address = { connectionId: 'connection-1', agentId: 'atlas', sessionKey: props.route.params.sessionKey };
    const { entry } = queueEntry(desktop as unknown as AgentAdapter, { ...address, projectId: 'shop', sessionId: 'thread' });
    entry.replace(entry.read(), { draft: 'Separate text' });
    const show = (projectId = 'shop', sessionId = 'thread') => {
      const roster = blockedNativeRoster(address.sessionKey, { ...address, sessionId, canContinue: true,
        project: { id: projectId, available: true, name: 'Shop' } });
      mockConnections = { ...mockConnections, activeState: 'ready', activeAdapter: desktop,
        roster: roster.map(group => ({ ...group, source: 'live' })) };
    };
    const offered = () => (mockThreadViewProps?.readOnlyFooter as React.ReactElement<any> | null)?.props.showDraft;
    mockController.input = 'Regular draft';
    const photo = { uri: 'file:///next.png', mimeType: 'image/png' };
    mockController.pendingImages = [photo];
    show();
    const view = render(<ThreadScreen {...props} />);
    expect(offered()).toBe(true);
    for (const [project, session] of [['elsewhere', 'thread'], ['shop', 'replaced']]) {
      show(project, session);
      view.rerender(<ThreadScreen {...props} />);
      expect(offered()).toBeFalsy();
    }
    show();
    view.rerender(<ThreadScreen {...props} canAccessAgent={() => false} />);
    expect(offered()).toBeFalsy();
    view.rerender(<ThreadScreen {...props} locked />);
    expect(offered()).toBeFalsy();
    mockSubscriptionLoading = true;
    view.rerender(<ThreadScreen {...props} />);
    expect(offered()).toBeFalsy();
    mockSubscriptionLoading = false;
    view.rerender(<ThreadScreen {...props} />);
    expect(offered()).toBe(true);
    expect(mockThreadViewProps?.input).toBe('Regular draft');
    expect(mockController.pendingImages).toEqual([photo]);
    expect(mockController.setInput).not.toHaveBeenCalled();
    expect(desktop.queuePrompt).not.toHaveBeenCalled();
    expect(desktop.getQueueReceipt).not.toHaveBeenCalled();
  });

  it.each(['pi', 'claude-code'] as const)('explains native %s read-only history and continues it in a titled copy', async (backend) => {
    const props = createNavigationProps();
    const pi = { ...adapter, connection: { ...adapter.connection, backendKind: backend }, capabilities: CAPABILITY_MATRIX[backend], state: 'ready', createSession: jest.fn() };
    mockConnections = { ...mockConnections, activeAdapter: pi, roster: blockedNativeRoster(props.route.params.sessionKey, { kind: 'direct' }) };
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: pi } as any);
    const { ManualSessions } = require('../../services/manual-sessions');
    const create = jest.spyOn(ManualSessions, 'create').mockResolvedValue({ key: 'private-branch' });
    try {
      render(<ThreadScreen {...props} />);
      expect(mockThreadViewProps?.capabilities.chat).toBe(false);
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children).toBe('This conversation came from your computer and is view-only here. Continue in a copy: it keeps the full history and context, and the original stays unchanged.');
      expect(readOnlyFooterPart('native-session-recheck')).toBeUndefined();
      const copy = readOnlyFooterPart('native-session-copy');
      expect(copy?.props).toMatchObject({ label: 'Continue in a copy', variant: 'primary' });
      await act(async () => copy?.props.onPress());
      expect(create).toHaveBeenCalledWith(pi, 'atlas', `native-branch:${props.route.params.sessionKey}`, { fromSession: props.route.params.sessionKey, title: 'Main thread (copy)' });
      expect(props.navigation.replace).toHaveBeenCalledWith('Thread', expect.objectContaining({ sessionKey: 'private-branch' }));
    } finally {
      create.mockRestore();
      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' } as any);
    }
  });

  it.each([
    ['in_use', 'This conversation is open on your computer, so you can’t send here yet. Continue in a copy: it keeps the full history and context, and the original stays unchanged.', 'I’ve closed it on my computer'],
    ['ownership_unknown', 'Could not confirm whether this conversation is still open on your computer.', 'Retry'],
    ['project_unavailable', 'This conversation’s project folder is unavailable on your computer.', 'Retry'],
  ])('explains native continuation blocked by %s, leads with the copy and rechecks without sending', async (reason, hint, recheckLabel) => {
    const props = createNavigationProps();
    const native = { ...adapter, capabilities: CAPABILITY_MATRIX['claude-code'], state: 'ready', loadSession: jest.fn().mockResolvedValue({ messages: [] }) };
    const roster = blockedNativeRoster(props.route.params.sessionKey, { canContinue: false, continuationBlockedReason: reason });
    mockConnections = { ...mockConnections, activeAdapter: native, roster };
    // The Bridge publishes the same blocked state before answering the recheck.
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: native, roster } as any);
    try {
      render(<ThreadScreen {...props} />);
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children).toBe(hint);
      const recheck = readOnlyFooterPart('native-session-recheck');
      if (reason === 'project_unavailable') {
        expect(readOnlyFooterPart('native-session-copy')).toBeUndefined();
        expect(recheck?.props).toMatchObject({ label: recheckLabel, variant: 'primary' });
      } else {
        expect(readOnlyFooterPart('native-session-copy')?.props).toMatchObject({ label: 'Continue in a copy', variant: 'primary' });
        expect(recheck?.props).toMatchObject({ label: recheckLabel, variant: 'secondary' });
      }
      await act(async () => recheck?.props.onPress());
      expect(native.loadSession).toHaveBeenCalledWith(props.route.params.sessionKey);
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children).toBe(reason === 'in_use'
        ? 'It’s still in use on your computer. Quit the app there and try again, or continue in a copy.'
        : hint);
      expect(readOnlyFooterParts().some(child => child.props.tone === 'bad')).toBe(false);
    } finally {
      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' } as any);
    }
  });

  it('names the product holding a conversation when no native copy exists, and keeps the recheck primary', async () => {
    const props = createNavigationProps();
    const native = { ...adapter, connection: { ...adapter.connection, backendKind: 'deepseek-harness' }, capabilities: CAPABILITY_MATRIX['deepseek-harness'],
      state: 'ready', createSession: jest.fn(), loadSession: jest.fn().mockResolvedValue({ messages: [] }) };
    // A phone-created conversation the desktop then opened is blocked too: source does not matter without a branch.
    const inUse = [{ connection: { id: 'connection-1' }, agents: [{ agent: { agentId: 'atlas' }, sessions: [{ key: props.route.params.sessionKey, source: 'bridge', canContinue: false, continuationBlockedReason: 'in_use' }] }] }];
    mockConnections = { ...mockConnections, activeAdapter: native, roster: inUse,
      connections: [{ id: 'connection-1', backendKind: 'deepseek-harness', label: 'DeepSeek Harness · Mac' }] };
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: native, roster: inUse } as any);
    try {
      const view = render(<ThreadScreen {...props} />);
      expect(mockThreadViewProps?.capabilities.chat).toBe(false);
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children)
        .toBe('This conversation is open in DeepSeek Harness on your computer. Continue there, or quit DeepSeek Harness on your computer and check again.');
      expect(readOnlyFooterPart('native-session-copy')).toBeUndefined();
      const recheck = readOnlyFooterPart('native-session-recheck');
      expect(recheck?.props).toMatchObject({ label: 'I’ve closed it on my computer', variant: 'primary' });
      await act(async () => recheck?.props.onPress());
      expect(native.loadSession).toHaveBeenCalledWith(props.route.params.sessionKey);
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children)
        .toBe('It’s still open in DeepSeek Harness on your computer. Quit DeepSeek Harness there, then try again.');
      expect(native.createSession).not.toHaveBeenCalled();

      // A conversation the Bridge may continue, or one without continuation metadata, keeps the composer.
      for (const session of [{ source: 'native', canContinue: true }, { source: 'native' }]) {
        mockConnections = { ...mockConnections, roster: [{ connection: { id: 'connection-1' }, agents: [{ agent: { agentId: 'atlas' }, sessions: [{ key: props.route.params.sessionKey, ...session }] }] }] };
        view.rerender(<ThreadScreen {...props} />);
        expect(mockThreadViewProps?.readOnlyFooter).toBeUndefined();
        expect(mockThreadViewProps?.capabilities.chat).toBe(true);
      }
    } finally {
      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' } as any);
    }
  });

  it('offers to quit the desktop app holding a Codex conversation, and quits it only after the confirmation names it', async () => {
    const props = createNavigationProps();
    const key = props.route.params.sessionKey;
    const releaseSessionHolder = jest.fn()
      .mockResolvedValueOnce({ released: false, reason: 'busy' })
      .mockResolvedValueOnce({ released: false, reason: 'did_not_quit' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ released: true });
    const codex = { ...adapter, connection: { ...adapter.connection, backendKind: 'codex' }, capabilities: CAPABILITY_MATRIX.codex, state: 'ready',
      releaseSessionHolder, createSession: jest.fn(), loadSession: jest.fn().mockResolvedValue({ messages: [] }) };
    const held = blockedNativeRoster(key, { canContinue: false, continuationBlockedReason: 'in_use', continuationHolderApp: 'ChatGPT' });
    mockConnections = { ...mockConnections, activeAdapter: codex, roster: held };
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: codex, roster: held } as any);
    const failure = () => readOnlyFooterParts().find(child => child.props.tone === 'bad')?.props.message;
    const confirmQuit = async () => {
      await act(async () => readOnlyFooterPart('native-holder-quit')?.props.onPress());
      await act(async () => mockConfirmationProps?.onConfirm());
    };
    try {
      const view = render(<ThreadScreen {...props} />);
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children)
        .toBe('This conversation is open in ChatGPT on your computer. Continue in a copy, or quit ChatGPT on your computer to continue it here.');
      // Quitting from here replaces the recheck; the copy stays the primary action.
      expect(readOnlyFooterPart('native-session-recheck')).toBeUndefined();
      expect(readOnlyFooterPart('native-session-copy')?.props).toMatchObject({ label: 'Continue in a copy', variant: 'primary' });
      expect(readOnlyFooterPart('native-holder-quit')?.props).toMatchObject({ label: 'Quit ChatGPT on your computer', variant: 'secondary' });
      expect(mockConfirmationProps?.visible).toBe(false);

      await act(async () => readOnlyFooterPart('native-holder-quit')?.props.onPress());
      expect(mockConfirmationProps).toMatchObject({ visible: true, destructive: true, title: 'Quit ChatGPT on your computer?', confirmLabel: 'Quit ChatGPT',
        message: 'ChatGPT will quit on your computer so this conversation can continue here. Anything else open in ChatGPT closes too, including chats and voice conversations in progress. Open ChatGPT again when you’re back to see what you said here.' });
      await act(async () => mockConfirmationProps?.onClose());
      expect(mockConfirmationProps?.visible).toBe(false);
      expect(releaseSessionHolder).not.toHaveBeenCalled();

      await confirmQuit();
      expect(releaseSessionHolder).toHaveBeenLastCalledWith(key);
      expect(mockedAnalyticsEvents.nativeHolderRelease).toHaveBeenLastCalledWith({ backend: 'codex', result: 'busy' });
      expect(failure()).toBe('ChatGPT on your computer is running a task. Try again when it finishes, or continue in a copy.');
      await confirmQuit();
      expect(failure()).toBe('ChatGPT on your computer didn’t quit. Try again, or continue in a copy.');
      await confirmQuit();
      expect(mockedAnalyticsEvents.nativeHolderRelease).toHaveBeenLastCalledWith({ backend: 'codex', result: 'failed' });
      expect(failure()).toBe('Could not update this request. Try again.');
      await confirmQuit();
      expect(mockedAnalyticsEvents.nativeHolderRelease).toHaveBeenLastCalledWith({ backend: 'codex', result: 'released' });
      expect(failure()).toBeUndefined();
      expect(codex.createSession).not.toHaveBeenCalled();

      // Without a named app, or a Bridge that negotiated quitting it, the footer keeps the recheck.
      for (const [roster, capabilities] of [
        [blockedNativeRoster(key, { canContinue: false, continuationBlockedReason: 'in_use' }), CAPABILITY_MATRIX.codex],
        [held, { ...CAPABILITY_MATRIX.codex, sessionHolderRelease: false }],
      ] as const) {
        const variant = { ...codex, capabilities };
        mockConnections = { ...mockConnections, activeAdapter: variant, roster };
        view.rerender(<ThreadScreen {...props} />);
        expect(readOnlyFooterPart('native-holder-quit')).toBeUndefined();
        expect(readOnlyFooterPart('native-session-recheck')?.props.label).toBe('I’ve closed it on my computer');
      }
    } finally {
      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' } as any);
    }
  });

  it('reports a native conversation as still open only while the check that found it still applies', async () => {
    const props = createNavigationProps();
    const native = { ...adapter, capabilities: CAPABILITY_MATRIX['claude-code'], state: 'ready', loadSession: jest.fn().mockResolvedValue({ messages: [] }) };
    const inUse = blockedNativeRoster(props.route.params.sessionKey, { canContinue: false, continuationBlockedReason: 'in_use' });
    const regularHint = 'This conversation is open on your computer, so you can’t send here yet. Continue in a copy: it keeps the full history and context, and the original stays unchanged.';
    const stillOpenHint = 'It’s still in use on your computer. Quit the app there and try again, or continue in a copy.';
    mockConnections = { ...mockConnections, activeAdapter: native, roster: inUse };
    // The computer released it: the screen may still show the old roster for a moment, but must not claim it is open.
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: native, roster: blockedNativeRoster(props.route.params.sessionKey, { canContinue: true }) } as any);
    try {
      const view = render(<ThreadScreen {...props} />);
      await act(async () => readOnlyFooterPart('native-session-recheck')?.props.onPress());
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children).toBe(regularHint);

      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: native, roster: inUse } as any);
      await act(async () => readOnlyFooterPart('native-session-recheck')?.props.onPress());
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children).toBe(stillOpenHint);

      // A later change of state retires the result of the earlier check.
      mockConnections = { ...mockConnections, roster: blockedNativeRoster(props.route.params.sessionKey, { canContinue: false, continuationBlockedReason: 'ownership_unknown' }) };
      view.rerender(<ThreadScreen {...props} />);
      mockConnections = { ...mockConnections, roster: inUse };
      view.rerender(<ThreadScreen {...props} />);
      expect(readOnlyFooterPart('native-session-read-only-hint')?.props.children).toBe(regularHint);
    } finally {
      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' } as any);
    }
  });

  it.each(['first', 'last', 'together'])('keeps the departing project’s draft with the new route rendered %s', async order => {
    const { FreshSessions } = require('../../services/fresh-sessions');
    const props = createNavigationProps();
    const west = props.route.params.sessionKey;
    const east = 'agent:atlas:east';
    const other = { ...props, route: { ...props.route, params: { ...props.route.params, sessionKey: east } } } as ThreadScreenProps;
    const deleteSession = jest.fn(async () => undefined);
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: { ...adapter, deleteSession } } as any);
    try {
      Object.assign(mockController, { sessionKey: west, listData: [], input: '', draftReady: true });
      FreshSessions.mark('connection-1', 'atlas', west);
      const view = render(<ThreadScreen {...props} />);
      mockController.input = 'Vases';
      view.rerender(<ThreadScreen {...props} />);

      // West has a draft. Neither the pending change nor the next empty field owns it.
      FreshSessions.mark('connection-1', 'atlas', east);
      if (order === 'first') view.rerender(<ThreadScreen {...other} />);
      Object.assign(mockController, { sessionKey: east, input: '' });
      if (order === 'last') view.rerender(<ThreadScreen {...props} />);
      view.rerender(<ThreadScreen {...other} />);
      expect(deleteSession).not.toHaveBeenCalled();

      // The empty chat at East must still be discarded when returning to West.
      if (order === 'first') view.rerender(<ThreadScreen {...props} />);
      Object.assign(mockController, { sessionKey: west, input: 'Vases' });
      if (order === 'last') view.rerender(<ThreadScreen {...other} />);
      view.rerender(<ThreadScreen {...props} />);
      view.unmount();
      await act(async () => { await Promise.resolve(); });
      expect(deleteSession.mock.calls).toEqual([[east]]);
    } finally {
      FreshSessions.settle('connection-1', 'atlas', west);
      FreshSessions.settle('connection-1', 'atlas', east);
      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' } as any);
    }
  });

  it('only reopens attachments in the original writable live conversation', () => {
    const props = createNavigationProps();
    const key = props.route.params.sessionKey;
    const roster = blockedNativeRoster(key, {
      connectionId: 'connection-1', agentId: 'atlas', sessionId: 'event',
      canContinue: true, project: { id: 'shop', available: true },
    }).map(group => ({ ...group, source: 'live' }));
    const connected = { ...mockConnections, activeState: 'ready', roster };
    mockConnections = connected;
    const screen = render(<ThreadScreen {...props} />);
    const expected = JSON.stringify(['connection-1', 'atlas', key, 'event', 'shop']);
    expect(mockAttachmentDraftScope).toBe(expected);
    for (const change of [
      { activeAdapter: null }, { activeConnectionId: 'elsewhere' }, { activeState: 'idle' },
      { activePairingRequired: true }, { pausedConnectionIds: ['connection-1'] },
      { roster: [{ ...roster[0], source: 'cache' }] }, { roster: [...roster, ...roster] },
      { roster: blockedNativeRoster(key, { canContinue: false }).map(group => ({ ...group, source: 'live' })) },
    ]) {
      mockConnections = { ...connected, ...change };
      screen.rerender(<ThreadScreen {...props} />);
      expect(mockAttachmentDraftScope).toBeUndefined();
    }
    mockConnections = connected;
    screen.rerender(<ThreadScreen {...props} canAccessAgent={() => false} />);
    expect(mockAttachmentDraftScope).toBeUndefined();
    screen.rerender(<ThreadScreen {...props} />);
    expect(mockAttachmentDraftScope).toBe(expected);
    expect(mockController.onSend).not.toHaveBeenCalled();
    screen.unmount();
  });

  it('opens the selected attachment with its own tray even when two picker results share a file URI', () => {
    const sameFile = { uri: 'file:///photo.png', mimeType: 'image/png', restored: true };
    const tray = [
      { ...sameFile, base64: 'AAAA' },
      { uri: 'file:///guide.pdf', mimeType: 'application/pdf', base64: 'BBBB' },
      { ...sameFile, base64: 'CCCC' },
    ];
    mockController.pendingImages = tray;
    render(<ThreadScreen {...createNavigationProps()} />);
    const openPreview = (mockController.preview as { openPreview: jest.Mock }).openPreview;
    act(() => mockThreadViewProps?.onOpenPendingAttachment?.(2));
    expect(openPreview).toHaveBeenCalledWith(
      ['data:image/png;base64,AAAA', 'data:image/png;base64,CCCC'], 1, tray,
    );
    act(() => mockThreadViewProps?.onOpenPendingAttachment?.(1));
    expect(openPreview).toHaveBeenCalledTimes(1);
  });

  it.each(['kept', 'blurred', 'disconnected', 'removed'])('protects a new conversation with only a photo (%s)', async state => {
    const { FreshSessions } = require('../../services/fresh-sessions');
    const props = createNavigationProps();
    const key = props.route.params.sessionKey;
    const deleteSession = jest.fn(async () => undefined);
    mockConnections = { ...mockConnections, activeState: 'ready', roster: blockedNativeRoster(key, {
      connectionId: 'connection-1', agentId: 'atlas', sessionId: 'event', canContinue: true,
    }).map(group => ({ ...group, source: 'live' })) };
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: { ...adapter, deleteSession } } as any);
    try {
      FreshSessions.mark('connection-1', 'atlas', key);
      Object.assign(mockController, { sessionKey: key, listData: [], input: '', draftReady: true });
      const screen = render(<ThreadScreen {...props} />);
      mockController.pendingImages = [{ uri: 'file:///local.png', mimeType: 'image/png', base64: 'AAAA' }];
      screen.rerender(<ThreadScreen {...props} />);
      if (state !== 'kept') {
        mockFocused = state !== 'blurred';
        if (state === 'disconnected') mockConnections.activeState = 'idle';
        mockController.pendingImages = [];
        screen.rerender(<ThreadScreen {...props} />);
      }
      screen.unmount();
      await act(async () => { await Promise.resolve(); });
      expect(deleteSession.mock.calls).toEqual(state === 'removed' ? [[key]] : []);
    } finally {
      FreshSessions.settle('connection-1', 'atlas', key);
      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' } as any);
    }
  });

  it('discards a session this app just created when the reader leaves it without writing anything', async () => {
    const { FreshSessions } = require('../../services/fresh-sessions');
    const props = createNavigationProps();
    const deleteSession = jest.fn(async () => undefined);
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: { ...adapter, deleteSession } } as any);
    try {
      mockController.listData = [];
      mockController.input = '';
      mockController.draftReady = true;
      FreshSessions.mark('connection-1', 'atlas', 'agent:atlas:main');
      render(<ThreadScreen {...props} />).unmount();
      await waitFor(() => expect(deleteSession).toHaveBeenCalledWith('agent:atlas:main'));

      // Switching into the new session from one with history: the controller still shows the old
      // session's rows for a moment, which must not count as writing to the new one.
      deleteSession.mockClear();
      const fresh = { ...props, route: { ...props.route, params: { ...props.route.params, sessionKey: 'agent:atlas:new' } } } as ThreadScreenProps;
      mockController.listData = [{ id: 'old-1', role: 'assistant', text: 'Earlier reply' }];
      mockController.sessionKey = 'agent:atlas:main';
      const switching = render(<ThreadScreen {...props} />);
      FreshSessions.mark('connection-1', 'atlas', 'agent:atlas:new');
      switching.rerender(<ThreadScreen {...fresh} />);
      mockController.listData = [];
      mockController.sessionKey = 'agent:atlas:new';
      switching.rerender(<ThreadScreen {...fresh} />);
      switching.unmount();
      await waitFor(() => expect(deleteSession).toHaveBeenCalledWith('agent:atlas:new'));
      mockController.sessionKey = 'agent:atlas:main';

      // A message on screen or the reader's own unsent draft keeps the session.
      deleteSession.mockClear();
      FreshSessions.mark('connection-1', 'atlas', 'agent:atlas:main');
      mockController.listData = [{ id: 'user-1', role: 'user', text: 'Hi' }];
      render(<ThreadScreen {...props} />).unmount();
      mockController.listData = [];
      FreshSessions.mark('connection-1', 'atlas', 'agent:atlas:main');
      mockController.input = 'Unsent thought';
      render(<ThreadScreen {...props} />).unmount();
      // An empty field during restoration does not prove the session is untouched.
      FreshSessions.mark('connection-1', 'atlas', 'agent:atlas:main');
      mockController.draftReady = false;
      mockController.input = '';
      render(<ThreadScreen {...props} />).unmount();
      await act(async () => { await Promise.resolve(); });
      expect(deleteSession).not.toHaveBeenCalled();
    } finally {
      mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' } as any);
    }
  });

  it.each(['claude-code', 'codex'] as const)('shows the regular composer for a resumable native %s conversation', backend => {
    const props = createNavigationProps();
    const native = { ...adapter, capabilities: CAPABILITY_MATRIX[backend] };
    mockConnections = { ...mockConnections, activeAdapter: native, roster: [{ connection: { id: 'connection-1' }, agents: [{ agent: { agentId: 'atlas' }, sessions: [{ key: props.route.params.sessionKey, source: 'native', canContinue: true }] }] }] };
    render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.capabilities.chat).toBe(true);
    expect(mockThreadViewProps?.readOnlyFooter).toBeUndefined();
  });

  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockOutage = null;
    mockFocused = true;
    mockScopedApp = null;
    mockThreadViewProps = null;
    mockThreadViewRenders = [];
    mockThreadOverlayProps = null;
    mockForwardSheet = null;
    mockThreadActivityCache.read.mockReset();
    mockThreadActivityCache.read.mockResolvedValue(null);
    mockThreadActivityCache.write.mockReset();
    mockThreadActivityCache.write.mockResolvedValue(undefined);
    mockConnections = {
      connectionDetails: {},
      initialized: true,
      switching: false,
      activeConnectionId: 'connection-1',
      activeAdapter: adapter,
      connections: [{ id: 'connection-1', backendKind: 'openclaw', label: 'OpenClaw Preview' }],
      roster: [],
      error: null,
    };
    mockApp = createApp();
    mockController = createController();
    mockIsPro = true;
    mockSubscriptionLoading = false;
    adapter.capabilities = { ...CAPABILITY_MATRIX.openclaw };
    adapter.management.cron = {};
    adapter.cancel.mockClear();
    mockRuntime.markSessionOpened.mockClear();
    mockRuntime.refreshReadReply.mockClear();
    mockRuntime.activate.mockClear();
    mockRuntime.probeActive.mockClear();
    mockRuntime.reconnectConnection.mockClear();
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1' });
    mockToggleFavorite.mockClear();
    mockIsFavoritedMessage.mockClear();
    mockedAnalyticsEvents.chatAbortTapped.mockClear();
    mockedAnalyticsEvents.runCardOpened.mockClear();
    mockedAnalyticsEvents.threadOpened.mockClear();
    mockedAnalyticsEvents.threadLoadState.mockClear();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    consoleErrorSpy.mockRestore();
  });

  function prepareForward() {
    const props = { ...createNavigationProps(), manualSessions: [], canAccessAgent: () => true };
    const connection = { ...adapter.connection, createdAt: 1, label: 'Desk', transportKind: 'relay' };
    const agents = ['atlas', 'kite'].map(agentId => {
      const key = `agent:${agentId}:main`;
      const route = { agentId, connectionId: connection.id };
      return { agent: { ...route, name: agentId, mainSessionKey: key }, sessions: [
        { ...route, key, sessionId: 'bound', kind: 'main', title: agentId, updatedAt: 1, allowedActions: {} },
      ] };
    });
    mockController.draftReady = true;
    mockConnections = { ...mockConnections, activeState: 'ready', activeAdapter: { ...adapter, state: 'ready', connection },
      roster: [{ connection, agents, source: 'live' }] };
    mockRuntime.getSnapshot.mockReturnValue(mockConnections as any);
    const view = render(<ThreadScreen {...props} />);
    act(() => mockThreadViewProps?.messageActions?.onForward?.({ id: 'quoted', role: 'assistant', text: 'Travel dates' }));
    const sheet = mockForwardSheet as unknown as React.ComponentProps<typeof import('./components/ForwardSheet').ForwardSheet>;
    expect(sheet.initialText).toBe('Travel dates');
    expect(sheet.targets.map(target => target.agentId)).toEqual(['kite']);
    const choose = () => act(() => sheet.onDone({ target: sheet.targets[0]!, text: 'July only' }));
    return { props, view, choose, sheet, agents };
  }

  it('offers forwarding only while another chat can accept the draft', () => {
    const { view, agents, props } = prepareForward();
    const canForward = mockThreadViewProps?.messageActions?.canForward;
    expect(canForward?.()).toBe(true);
    const group = (mockConnections.roster as { connection: unknown }[])[0]!;
    mockRuntime.getSnapshot.mockReturnValue({ ...mockConnections, roster: [{ ...group, agents: [agents[0]] }] } as any);
    expect(canForward?.()).toBe(false);
    expect(props.navigation.push).not.toHaveBeenCalled();
    view.unmount();
    expect(canForward?.()).toBe(false);
  });

  it('keeps the inbox chat number in the header after forwarding and when chat activity reorders the list', () => {
    const { props, view, agents } = prepareForward();
    const { sessions, ...owner } = agents[0]!;
    const main = sessions[0]!;
    const other = { ...main, key: 'agent:atlas:direct:plan', sessionId: 'secondary', kind: 'direct', title: 'Atlas' };
    const group = (mockConnections.roster as { connection: unknown }[])[0]!;
    const update = (chats: typeof sessions) => {
      mockConnections = { ...mockConnections, roster: [{ ...group, agents: [{ ...owner, sessions: chats }, agents[1]] }] };
      view.rerender(<ThreadScreen {...props} />);
    };
    update([main, other, other, { ...other, key: 'stale', connectionId: 'old' }]);
    expect(mockThreadViewProps?.sessionNumber).toBe(2);
    update([other, { ...main, updatedAt: 20 }]);
    expect(mockThreadViewProps?.sessionNumber).toBe(2);
    update([main]);
    expect(mockThreadViewProps?.sessionNumber).toBeUndefined();
    expect(mockController.onSend).not.toHaveBeenCalled();
    view.unmount();
  });

  it('forwards only edited text after the intended chat has restored its own draft', () => {
    const { props, view, choose, sheet } = prepareForward();
    choose();
    expect(mockController.setInput).not.toHaveBeenCalled();
    expect(mockController.onSend).not.toHaveBeenCalled();
    const [, params] = (props.navigation.push as jest.Mock).mock.calls[0]!;
    expect(params).toEqual({ agentId: 'kite', connectionId: 'connection-1', sessionKey: 'agent:kite:main',
      from: 'panel', forwardDraft: { identity: sheet.targets[0]!.identity, text: 'July only', attribution: sheet.attribution } });
    view.unmount();
    mockController = { ...createController(), input: 'My draft', sessionKey: params.sessionKey, draftReady: false };
    const target = { ...props, route: { ...props.route, params } };
    const next = render(<ThreadScreen {...target} />);
    expect(mockController.setInput).not.toHaveBeenCalled();
    mockController.draftReady = true;
    next.rerender(<ThreadScreen {...target} />);
    next.rerender(<ThreadScreen {...target} />);
    expect(mockController.setInput).toHaveBeenCalledTimes(1);
    expect(mockController.setInput).toHaveBeenCalledWith(sheet.attribution + '\n> July only\n\nMy draft');
    expect(props.navigation.setParams).toHaveBeenCalledWith({ forwardDraft: undefined });
    expect(mockController.onSend).not.toHaveBeenCalled();
    next.unmount();
  });

  it('does not forward when the source closes or access changes before the recipient picker closes', () => {
    const first = prepareForward();
    first.view.unmount();
    first.choose();
    expect(first.props.navigation.push).not.toHaveBeenCalled();
    const second = prepareForward();
    second.view.rerender(<ThreadScreen {...second.props} canAccessAgent={(_, id) => id !== 'kite'} />);
    second.choose();
    expect(second.props.navigation.push).not.toHaveBeenCalled();
    expect(mockController.setInput).not.toHaveBeenCalled();
    second.view.unmount();
  });

  it('does not carry text from an old session across a same-key replacement in the picker', () => {
    const { props, view, choose, agents } = prepareForward();
    agents[0]!.sessions[0]!.sessionId = 'replacement';
    choose();
    expect(props.navigation.push).not.toHaveBeenCalled();
    expect(mockController.setInput).not.toHaveBeenCalled();
    view.unmount();
  });

  it('rejects a replacement session reusing the same key during forward activation', () => {
    const { props, view, choose, agents } = prepareForward();
    choose();
    const [, params] = (props.navigation.push as jest.Mock).mock.calls[0]!;
    view.unmount();
    agents[1]!.sessions[0]!.sessionId = 'different';
    mockController = { ...createController(), sessionKey: params.sessionKey, draftReady: true };
    const next = render(<ThreadScreen {...props} route={{ ...props.route, params }} />);
    expect(props.navigation.setParams).toHaveBeenCalledWith({ forwardDraft: undefined });
    expect(mockController.setInput).not.toHaveBeenCalled();
    expect(mockController.onSend).not.toHaveBeenCalled();
    next.unmount();
  });

  it.each(['openclaw', 'hermes'] as const)('retries %s with a fresh connection and exposes scoped settings', async (backend) => {
    mockConnections.connections = [{ id: 'connection-1', backendKind: backend, label: 'My computer' }];
    mockConnections.connectionDetails = { 'connection-1': { lastReadyAt: 1234 } };
    const props = createNavigationProps();
    render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.connectionFailure).toMatchObject({ name: 'My computer', lastReadyAt: 1234 });
    mockThreadViewProps?.connectionFailure?.onManage?.();
    expect(props.navigation.navigate).toHaveBeenCalledWith('Connection', { connectionId: 'connection-1' });
    await act(async () => { mockThreadViewProps?.onRetry?.(); mockThreadViewProps?.onRetry?.(); });
    expect(mockRuntime.reconnectConnection).toHaveBeenCalledTimes(1);
    expect(mockRuntime.reconnectConnection).toHaveBeenCalledWith('connection-1');
    expect(mockRuntime.probeActive).not.toHaveBeenCalled();
  });

  it('guides only this device through approval and retries the saved account without pairing again', async () => {
    const props = createNavigationProps();
    const direct = { id: 'connection-1', backendKind: 'openclaw', transportKind: 'local', label: 'Computer' };
    mockConnections = { ...mockConnections, activeConnectionId: direct.id, connections: [direct], activePairingRequired: true,
      error: { operation: 'connect', connectionId: direct.id, message: 'socket closed' } };
    const view = render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.state).toEqual({ kind: 'offline' });
    expect(mockThreadViewProps?.connectionFailure?.message)
      .toBe('Approve this device in OpenClaw on your computer, then connect again.');
    await act(async () => { mockThreadViewProps?.onRetry?.(); });
    expect(mockRuntime.reconnectConnection).toHaveBeenCalledWith(direct.id);
    expect(props.navigation.navigate).not.toHaveBeenCalledWith('Onboarding', expect.anything());
    mockConnections = { ...mockConnections, connections: [{ ...direct, backendKind: 'hermes' }] };
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.connectionFailure?.message).toBe('Pairing required');
    mockConnections = { ...mockConnections, activePairingRequired: false, error: null };
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.connectionFailure?.message).toBeUndefined();
    mockConnections = { ...mockConnections, activePairingRequired: true, activeConnectionId: 'connection-2' };
    view.rerender(<ThreadScreen {...props} locked />);
    expect(mockThreadViewProps?.state).toEqual({ kind: 'locked' });
    expect(mockThreadViewProps?.connectionFailure?.message).toBeUndefined();
  });

  it.each(['openclaw', 'hermes'] as const)('opens %s pairing instead of retrying expired credentials', (backend) => {
    mockConnections.connections = [{ id: 'connection-1', backendKind: backend, label: 'Computer' }];
    const props = createNavigationProps();
    render(<ThreadScreen {...props} />);
    mockThreadViewProps?.onErrorAction?.({ kind: 'error', code: 'pairing_expired', message: 'Expired' });
    expect(props.navigation.navigate).toHaveBeenCalledWith('Onboarding', { presentation: 'modal', initialBackend: backend });
    expect(mockRuntime.reconnectConnection).not.toHaveBeenCalled();
  });

  it.each(['openclaw', 'hermes'] as const)('shows scoped cached %s preview while network history is pending', (backend) => {
    mockIsPro = false;
    mockConnections.activeAdapter = { ...adapter, connection: { ...adapter.connection, backendKind: backend } };
    const props = createNavigationProps();
    props.route = { ...props.route, params: { ...props.route.params, sessionKey: 'channel-one' } };
    mockController.sessionKey = 'channel-one';
    mockController.historyLoaded = false;
    mockController.listData = [{ id: 'cached', role: 'assistant', text: 'Cached reply' }];
    render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.messages).toEqual(mockController.listData);
    expect(mockThreadViewProps?.state.kind).toBe('ready');
    expect(mockThreadViewProps?.sessionPreview?.loading).toBe(false);
  });

  it.each(['empty', 'tools', 'different-session'] as const)('shows loading when %s data cannot produce a preview yet', (scenario) => {
    mockIsPro = false;
    const props = createNavigationProps();
    props.route = { ...props.route, params: { ...props.route.params, sessionKey: 'channel-one' } };
    mockController.sessionKey = scenario === 'different-session' ? 'other' : 'channel-one';
    mockController.historyLoaded = false;
    mockController.listData = scenario === 'empty' ? [] : [{
      id: 'not-visible', role: scenario === 'tools' ? 'tool' : 'assistant', text: 'Not ready',
    }];
    render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.messages).toEqual([]);
    expect(mockThreadViewProps?.state.kind).toBe('loading');
    expect(mockThreadViewProps?.sessionPreview?.loading).toBe(true);
  });

  it.each(['openclaw', 'hermes'] as const)('shows the safe %s preview while subscription lookup is pending', (backend) => {
    mockIsPro = false;
    mockSubscriptionLoading = true;
    mockConnections.activeAdapter = { ...adapter, connection: { ...adapter.connection, backendKind: backend } };
    const props = createNavigationProps();
    props.route = { ...props.route, params: { ...props.route.params, sessionKey: 'channel-one' } };
    mockController.sessionKey = 'channel-one';
    mockController.listData = [
      { id: 'latest', role: 'assistant', text: 'Latest reply' },
      { id: 'question', role: 'user', text: 'Latest question' },
      { id: 'older', role: 'assistant', text: 'Must remain hidden' },
    ];
    const view = render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.messages.map((m) => m.id)).toEqual(['latest', 'question']);
    expect(mockThreadViewProps?.state.kind).toBe('ready');
    expect(mockThreadViewProps?.sessionPreview?.loading).toBe(false);
    expect(mockThreadViewProps?.canSend).toBe(false);
    expect(mockThreadViewProps?.onLoadMoreHistory).toBeUndefined();
    expect(mockedAnalyticsEvents.threadLoadState).toHaveBeenLastCalledWith({
      backend, phase: 'ready', history_loaded: true, subscription_loading: true,
      target_session_ready: true, preview_only: true, elapsed_ms: expect.any(Number),
    });
    const diagnosticCalls = mockedAnalyticsEvents.threadLoadState.mock.calls.length;
    mockController.listData = [...(mockController.listData as object[])];
    view.rerender(<ThreadScreen {...props} />);
    expect(mockedAnalyticsEvents.threadLoadState).toHaveBeenCalledTimes(diagnosticCalls);
    mockSubscriptionLoading = false;
    mockIsPro = true;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.messages).toHaveLength(3);
    expect(mockThreadViewProps?.sessionPreview).toBeUndefined();
    expect(mockRuntime.activate).not.toHaveBeenCalled();
  });

  it.each(['openclaw', 'hermes'] as const)('previews non-main %s sessions and unlocks in place', (backend) => {
    mockIsPro = false;
    mockConnections.activeAdapter = { ...adapter, connection: { ...adapter.connection, backendKind: backend } };
    const props = createNavigationProps();
    props.route = { ...props.route, params: { ...props.route.params, sessionKey: 'agent:atlas:slack:channel:one', from: 'panel' } };
    mockController.sessionKey = props.route.params.sessionKey;
    mockController.listData = [
      { id: 'new', role: 'assistant', text: 'Latest reply' },
      { id: 'question', role: 'user', text: 'Latest question' },
      { id: 'old', role: 'assistant', text: 'Hidden history' },
    ];
    const view = render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.messages.map((m) => m.id)).toEqual(['new', 'question']);
    expect(mockThreadViewProps?.sessionPreview?.hasHiddenHistory).toBe(true);
    expect(mockThreadViewProps?.onLoadMoreHistory).toBeUndefined();
    expect(mockThreadViewProps?.canSend).toBe(false);
    act(() => mockThreadViewProps?.sessionPreview?.onMain());
    expect(props.navigation.pop).toHaveBeenCalledWith(1);
    act(() => mockThreadViewProps?.sessionPreview?.onUpgrade());
    expect(mockShowPaywall).toHaveBeenCalledWith('sessionHistory');
    expect(props.navigation.navigate).not.toHaveBeenCalled();
    // Offerings/context updates must keep the current session mounted.
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.sessionPreview).toBeDefined();
    mockIsPro = true;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.messages).toHaveLength(3);
    expect(mockThreadViewProps?.sessionPreview).toBeUndefined();
    expect(mockThreadViewProps?.onLoadMoreHistory).toBe(mockController.onLoadMoreHistory);
    expect(mockRuntime.activate).not.toHaveBeenCalled();
  });

  it.each(['codex', 'claude-code', 'pi'] as const)('lets a free account continue a %s conversation from the computer in full', (backend) => {
    // Owner decision 2026-11-30: six of seven new Codex users could only preview theirs.
    mockIsPro = false;
    mockShowPaywall.mockClear();
    const props = createNavigationProps();
    props.route = { ...props.route, params: { ...props.route.params, sessionKey: 'native:thread-1', from: 'panel' } };
    mockController.sessionKey = props.route.params.sessionKey;
    mockController.listData = [
      { id: 'new', role: 'assistant', text: 'Latest reply' },
      { id: 'question', role: 'user', text: 'Latest question' },
      { id: 'old', role: 'assistant', text: 'Earlier history' },
    ];
    const native = { ...adapter, capabilities: CAPABILITY_MATRIX[backend], connection: { ...adapter.connection, backendKind: backend } };
    mockConnections = { ...mockConnections, activeAdapter: native, roster: [{ connection: { id: 'connection-1' }, agents: [{
      agent: { agentId: 'atlas', entryMode: 'sessions', mainSessionKey: '' },
      sessions: [{ key: props.route.params.sessionKey, kind: 'direct', source: 'native', canContinue: true }],
    }] }] };
    render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.sessionPreview).toBeUndefined();
    expect(mockThreadViewProps?.messages).toHaveLength(3);
    expect(mockThreadViewProps?.capabilities.chat).toBe(true);
    expect(mockThreadViewProps?.onLoadMoreHistory).toBe(mockController.onLoadMoreHistory);
    expect(mockShowPaywall).not.toHaveBeenCalled();
  });

  it('replaces a directly opened preview with main chat when no main route exists', () => {
    mockIsPro = false;
    const props = createNavigationProps();
    props.route = { ...props.route, params: { ...props.route.params, sessionKey: 'agent:atlas:cron:one' } };
    mockController.sessionKey = props.route.params.sessionKey;
    jest.mocked(props.navigation.getState).mockReturnValue({ index: 0, routes: [{ name: 'Thread' }] } as any);
    render(<ThreadScreen {...props} />);
    act(() => mockThreadViewProps?.sessionPreview?.onMain());
    expect(props.navigation.replace).toHaveBeenCalledWith('Thread', {
      connectionId: 'connection-1', agentId: 'atlas', sessionKey: 'agent:atlas:main', from: 'panel',
    });
  });

  it('gives history paging the active conversation scope and head-refresh state', () => {
    const props = createNavigationProps();
    mockController.refreshing = true;
    render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.historyPagingBlocked).toBe(true);
    expect(mockThreadViewProps?.historyScope).toBe('connection-1:atlas:agent:atlas:main');
    expect(mockThreadViewProps?.onLoadMoreHistory).toBe(mockController.onLoadMoreHistory);
  });

  it('keeps main conversations and the existing grace period complete', () => {
    mockIsPro = false;
    const props = createNavigationProps();
    const view = render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.sessionPreview).toBeUndefined();
    props.route = { ...props.route, params: { ...props.route.params, sessionKey: 'agent:atlas:cron:one' } };
    mockController.sessionKey = props.route.params.sessionKey;
    view.rerender(<ThreadScreen {...props} sessionHistoryGraceActive />);
    expect(mockThreadViewProps?.sessionPreview).toBeUndefined();
  });

  it('marks only the visible route as read and advances when its history updates', async () => {
    mockController.historyLoaded = false;
    const props = createNavigationProps();
    const view = render(<ThreadScreen {...props} />);
    expect(mockRuntime.markSessionOpened).not.toHaveBeenCalled();
    mockController.historyLoaded = true;
    mockController.sessions = [{ key: 'agent:atlas:main', updatedAt: 120 }];
    view.rerender(<ThreadScreen {...props} />);
    await act(async () => Promise.resolve());
    expect(mockRuntime.markSessionOpened).toHaveBeenLastCalledWith({
      connectionId: 'connection-1', key: 'agent:atlas:main', updatedAt: 120, lastActivityAt: 120,
    });
    const calls = mockRuntime.markSessionOpened.mock.calls.length;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(calls);
    // Housekeeping moved updatedAt without new human activity: nothing to re-mark.
    mockController.sessions = [{ key: 'agent:atlas:main', updatedAt: 900, lastActivityAt: 120 }];
    view.rerender(<ThreadScreen {...props} />);
    await act(async () => Promise.resolve());
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(calls);
    mockFocused = false;
    mockController.sessions = [{ key: 'agent:atlas:main', updatedAt: 950, lastActivityAt: 150 }];
    view.rerender(<ThreadScreen {...props} />);
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(calls);
    mockFocused = true;
    view.rerender(<ThreadScreen {...props} />);
    await act(async () => Promise.resolve());
    expect(mockRuntime.markSessionOpened).toHaveBeenLastCalledWith({
      connectionId: 'connection-1', key: 'agent:atlas:main', updatedAt: 150, lastActivityAt: 150,
    });
  });

  it('reads the completed reply before a slow roster catches up, including below a held bubble', () => {
    const props = createNavigationProps();
    mockController.sessions = [{ key: 'agent:atlas:main', updatedAt: 120 }];
    const view = render(<ThreadScreen {...props} />);
    const partial = { id: 'reply', role: 'assistant', text: 'Two entrances', streaming: true, timestampMs: 190 };
    const queued = { id: 'later', role: 'user', text: 'Later', delivery: 'held', timestampMs: 250 };
    const done = { ...partial, streaming: false, timestampMs: 200 };
    const renderRows = (...rows: unknown[]) => {
      mockController.listData = rows;
      view.rerender(<ThreadScreen {...props} />);
    };
    const opened = mockRuntime.markSessionOpened.mock.calls.length;
    expect(opened).toBe(1);
    renderRows(queued, partial);
    renderRows({ ...done, timestampMs: Number.MAX_SAFE_INTEGER });
    renderRows({ ...done, text: ' ' });
    mockController.isSending = true;
    renderRows(done);
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(opened);
    expect(mockRuntime.refreshReadReply).not.toHaveBeenCalled();
    mockController.isSending = false;
    renderRows(queued, done);
    expect(mockRuntime.markSessionOpened).toHaveBeenLastCalledWith({
      connectionId: 'connection-1', key: 'agent:atlas:main', updatedAt: 200, lastActivityAt: 200,
    });
    expect(mockRuntime.refreshReadReply).toHaveBeenCalledWith(adapter, 'atlas', 'agent:atlas:main', 200);
    renderRows({ ...queued, delivery: undefined }, done);
    mockController.sessions = [{ key: 'agent:atlas:main', updatedAt: 600, lastActivityAt: 200 }];
    renderRows(done);
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(opened + 1);
    expect(mockRuntime.refreshReadReply).toHaveBeenCalledTimes(1);
  });

  it('refreshes an unread reply while reading history and marks it only on returning to the end', () => {
    const props = createNavigationProps();
    const session = { key: 'agent:atlas:main', updatedAt: 120 };
    mockController.sessions = [session];
    const view = render(<ThreadScreen {...props} />);
    const opened = mockRuntime.markSessionOpened.mock.calls.length;
    expect(opened).toBe(1);
    act(() => mockThreadViewProps?.onFollowingChange?.(false));
    mockController.listData = [{ id: 'reply', role: 'assistant', text: 'Side door', timestampMs: 200 }];
    view.rerender(<ThreadScreen {...props} />);
    expect(mockRuntime.refreshReadReply).toHaveBeenCalledWith(adapter, 'atlas', session.key, 200);
    mockController.sessions = [{ ...session, lastActivityAt: 200 }];
    view.rerender(<ThreadScreen {...props} />);
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(opened);
    act(() => mockThreadViewProps?.onFollowingChange?.(true));
    expect(mockRuntime.markSessionOpened).toHaveBeenLastCalledWith({
      connectionId: 'connection-1', key: session.key, updatedAt: 200, lastActivityAt: 200,
    });
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(opened + 1);
    expect(mockRuntime.refreshReadReply).toHaveBeenCalledTimes(1);
  });

  it('does not carry a pending read receipt to a different session', () => {
    const props = createNavigationProps();
    const view = render(<ThreadScreen {...props} />);
    act(() => mockThreadViewProps?.onFollowingChange?.(false));
    mockController.sessions = [{ key: props.route.params.sessionKey, updatedAt: 120 }];
    view.rerender(<ThreadScreen {...props} />);
    mockRuntime.markSessionOpened.mockClear();
    const next = 'agent:atlas:next';
    props.route = { ...props.route, params: { ...props.route.params, sessionKey: next } };
    mockController.sessionKey = next;
    mockController.sessions = [{ key: next, updatedAt: 160 }];
    view.rerender(<ThreadScreen {...props} />);
    act(() => mockThreadViewProps?.onFollowingChange?.(true));
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(1);
    expect(mockRuntime.markSessionOpened).toHaveBeenCalledWith(expect.objectContaining({ key: next, lastActivityAt: 160 }));
  });

  it('keeps a reply unread when backgrounded or on another route until the matching chat is visible', () => {
    const props = createNavigationProps();
    const view = render(<ThreadScreen {...props} />);
    const opened = mockRuntime.markSessionOpened.mock.calls.length;
    const state = AppState.currentState;
    try {
      AppState.currentState = 'background';
      mockController.listData = [{ id: 'reply', role: 'assistant', text: 'Two entrances', timestampMs: 200 }];
      view.rerender(<ThreadScreen {...props} />);
      expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(opened);
      AppState.currentState = 'active';
      mockApp.foregroundEpoch = 2;
      mockFocused = false;
      view.rerender(<ThreadScreen {...props} />);
      mockFocused = true;
      mockController.sessionKey = 'agent:atlas:other';
      view.rerender(<ThreadScreen {...props} />);
      expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(opened);
      expect(mockRuntime.refreshReadReply).not.toHaveBeenCalled();
      mockController.sessionKey = 'agent:atlas:main';
      view.rerender(<ThreadScreen {...props} />);
      expect(mockRuntime.markSessionOpened).toHaveBeenCalledTimes(opened + 1);
    } finally {
      AppState.currentState = state;
    }
  });

  it('scopes the first controller render to its route and discards an unrelated preview', () => {
    mockApp.currentAgentId = 'lucy';
    mockApp.mainSessionKey = 'agent:lucy:main';
    mockApp.initialChatPreview = { sessionKey: 'agent:lucy:main', messages: [{ text: 'private history' }] };
    mockApp.chatSessionRequest = { sessionKey: 'agent:lucy:main', requestedAt: 1 };
    render(<ThreadScreen {...createNavigationProps()} />);
    expect(mockScopedApp).toMatchObject({
      currentAgentId: 'atlas', mainSessionKey: 'agent:atlas:main',
      initialChatPreview: null, chatSessionRequest: null, pendingAgentSwitch: null,
    });
  });

  it('does not let a retained background thread consume global navigation or input', () => {
    mockFocused = false;
    mockApp.pendingChatInput = 'draft for the foreground agent';
    mockApp.pendingMainSessionSwitch = true;
    render(<ThreadScreen {...createNavigationProps()} />);
    expect(mockScopedApp).toMatchObject({
      pendingChatInput: null, pendingMainSessionSwitch: false,
    });
    expect(mockApp.setCurrentAgentId).not.toHaveBeenCalled();
    expect(mockApp.requestChatSession).not.toHaveBeenCalled();
    expect(mockRuntime.activate).not.toHaveBeenCalled();
  });

  it('retains the adapter and visible timeline across a secondary route and back', () => {
    const props = createNavigationProps();
    const view = render(<ThreadScreen {...props} />);
    const visibleMessages = mockThreadViewProps?.messages;
    mockFocused = false;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.messages).toBe(visibleMessages);
    expect(mockThreadViewProps?.capabilities).toBe(adapter.capabilities);
    mockFocused = true;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.messages).toBe(visibleMessages);
    expect(mockApp.requestChatSession).not.toHaveBeenCalled();
  });

  it('does not present a roster refresh timeout as a failed chat connection', async () => {
    mockConnections.error = { operation: 'roster', connectionId: 'connection-1', message: '[request_timeout] sessions.list request timed out' };
    render(<ThreadScreen {...createNavigationProps()} />);
    await waitFor(() => expect(mockThreadViewProps?.state).toMatchObject({ kind: 'ready' }));
  });

  it('binds the target route, active adapter capabilities, controller, and navigation actions', async () => {
    const props = createNavigationProps();
    const onThreadOpened = jest.fn();
    const onOpenAttachments = jest.fn();
    render(
      <ThreadScreen
        {...props}
        onThreadOpened={onThreadOpened}
        onOpenAttachments={onOpenAttachments}
      />,
    );

    expect(mockApp.setCurrentAgentId).toHaveBeenCalledWith('atlas');
    expect(mockApp.requestChatSession).not.toHaveBeenCalled();
    expect(onThreadOpened).toHaveBeenCalledWith({
      connectionId: 'connection-1',
      agentId: 'atlas',
      sessionKey: 'agent:atlas:main',
      from: 'roster',
    });
    expect(mockedAnalyticsEvents.threadOpened).toHaveBeenCalledWith({
      backend: 'openclaw',
      kind: 'main',
      from: 'roster',
    });
    await waitFor(() => expect(mockThreadViewProps?.state.kind).toBe('ready'));
    expect(mockThreadViewProps).toMatchObject({
      agentId: 'atlas',
      agentName: 'Controller Atlas',
      sessionKey: 'agent:atlas:main',
      model: 'Sonnet',
      state: { kind: 'ready' },
      capabilities: adapter.capabilities,
      topInset: 24,
      bottomInset: 16,
      compactionNotice: 'Compacting context...',
    });
    // Context left moved from the header into the model sheet (A+ composer).
    expect(mockThreadViewProps).not.toHaveProperty('contextUsed');
    expect(mockThreadOverlayProps?.modelSheet.contextRemainingPercent).toBe(54);
    expect(mockThreadViewProps?.composerRef).toBe(mockController.composerRef);
    expect(mockThreadViewProps?.onPasteFiles).toBe(mockController.onPasteFiles);
    expect(mockThreadViewProps?.onPasteFailed).toBe(mockController.onPasteFailed);

    const message = mockThreadViewProps?.messages[0];
    expect(message).toBeDefined();
    act(() => {
      if (message) mockThreadViewProps?.onOpenAttachments?.(message, 2);
    });
    expect(onOpenAttachments).toHaveBeenCalledWith(message, 2);

    act(() => mockThreadViewProps?.onBack());
    expect(props.navigation.goBack).toHaveBeenCalledTimes(1);
    act(() => mockThreadViewProps?.onOpenSettings());
    expect(props.navigation.navigate).toHaveBeenCalledWith('AgentSettings', {
      connectionId: 'connection-1',
      agentId: 'atlas',
    });
    act(() => mockThreadViewProps?.onOpenPaywall?.());
    expect(mockShowPaywall).toHaveBeenCalledWith('agents');
    expect(props.navigation.navigate).not.toHaveBeenCalledWith('Paywall', expect.anything());
    act(() => mockThreadViewProps?.onCancel?.());
    expect(adapter.cancel).not.toHaveBeenCalled();
    expect(mockController.abortCurrentRun).toHaveBeenCalledTimes(1);
    expect(mockedAnalyticsEvents.chatAbortTapped).toHaveBeenCalledWith({ backend: 'openclaw' });
  });

  it('prefers route-scoped roster identity over same-id agents from another connection', () => {
    mockApp.agents = [{
      connectionId: 'connection-2',
      id: 'atlas',
      name: 'Legacy Atlas',
      identity: {
        name: 'Legacy Atlas',
        emoji: 'L',
        avatarUrl: 'https://example.com/legacy.png',
      },
    }];
    mockController.agentDisplayName = 'Controller Atlas';
    mockController.agentEmoji = 'C';
    mockController.agentAvatarUri = 'https://example.com/controller.png';
    mockConnections.roster = [
      {
        connection: { id: 'connection-2' },
        agents: [{
          agent: {
            connectionId: 'connection-2',
            agentId: 'atlas',
            name: 'Wrong Atlas',
            emoji: 'W',
            avatarUrl: 'https://example.com/wrong.png',
          },
        }],
      },
      {
        connection: { id: 'connection-1' },
        agents: [{
          agent: {
            connectionId: 'connection-1',
            agentId: 'atlas',
            name: 'Scoped Atlas',
            emoji: 'S',
            avatarUrl: 'https://example.com/scoped.png',
          },
        }],
      },
    ];

    render(<ThreadScreen {...createNavigationProps()} />);

    expect(mockThreadViewProps).toMatchObject({
      agentName: 'Scoped Atlas',
      agentEmoji: 'S',
      agentAvatarUrl: 'https://example.com/scoped.png',
    });
  });

  it('uses the connection quota reason supplied by the host and keeps agents as the default', () => {
    const defaultProps = createNavigationProps();
    const defaultView = render(<ThreadScreen {...defaultProps} locked />);
    act(() => mockThreadViewProps?.onOpenPaywall?.());
    expect(mockShowPaywall).toHaveBeenCalledWith('agents');
    expect(defaultProps.navigation.navigate).not.toHaveBeenCalled();

    defaultView.unmount();
    const connectionProps = createNavigationProps();
    render(
      <ThreadScreen
        {...connectionProps}
        locked
        lockedReason="gatewayConnections"
      />,
    );
    act(() => mockThreadViewProps?.onOpenPaywall?.());
    expect(mockShowPaywall).toHaveBeenCalledWith('gatewayConnections');
    expect(connectionProps.navigation.navigate).not.toHaveBeenCalled();
  });

  it('normalizes global and unknown session kinds to other for analytics', () => {
    mockController.sessions = [{
      key: 'agent:atlas:main',
      kind: 'global',
      title: 'Global thread',
    }];

    render(<ThreadScreen {...createNavigationProps()} />);

    expect(mockedAnalyticsEvents.threadOpened).toHaveBeenCalledWith({
      backend: 'openclaw',
      kind: 'other',
      from: 'roster',
    });
  });

  it('retains completed child cards beyond the old timeout and activity cleanup', async () => {
    const childKey = 'agent:atlas:subagent:probe';
    mockController.childSessionActivityRef = { current: new Map([[childKey, {
      sessionKey: childKey, agentId: 'atlas', status: 'completed', previewText: 'Done',
      resultText: 'ASTRA_PROBE_OK GPT-6', toolName: null, updatedAt: Date.now() - 60_000,
    }]]) };
    const view = render(<ThreadScreen {...createNavigationProps()} />);
    await waitFor(() => expect(mockThreadViewProps?.runCards).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'subagent', status: 'completed', summary: 'ASTRA_PROBE_OK GPT-6', sessionAvailable: false }),
    ])));
    mockController.childSessionActivityRef = { current: new Map() };
    mockController.childSessionActivityVersion = 1;
    view.rerender(<ThreadScreen {...createNavigationProps()} />);
    expect(mockThreadViewProps?.runCards).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: childKey, summary: 'ASTRA_PROBE_OK GPT-6' }),
    ]));
  });

  it('projects owned child activity and real Cron results into capability- and Pro-gated run cards', async () => {
    const now = Date.now();
    const childSessionKey = 'agent:atlas:subagent:release-worker';
    const cronSessionKey = 'agent:atlas:cron:nightly';
    mockController.sessions = [
      {
        key: 'agent:atlas:main',
        kind: 'main',
        agentId: 'atlas',
        title: 'Main thread',
      },
      {
        key: childSessionKey,
        kind: 'subagent',
        agentId: 'atlas',
        title: 'Release worker',
        parentSessionKey: 'agent:atlas:main',
      },
      {
        key: cronSessionKey,
        kind: 'cron',
        agentId: 'atlas',
        title: '[Cron] Nightly report',
        parentSessionKey: 'agent:atlas:main',
        attention: 'cron_failed',
        hasActiveRun: false,
        updatedAt: now - 1_000,
      },
      {
        key: 'agent:other:cron:hidden',
        kind: 'cron',
        agentId: 'other',
        title: 'Hidden job',
        attention: 'cron_failed',
        updatedAt: now,
      },
    ];
    mockController.childSessionActivityRef = {
      current: new Map([
        [childSessionKey, {
          sessionKey: childSessionKey,
          agentId: 'atlas',
          status: 'streaming',
          previewText: 'Private streaming preview',
          toolName: null,
          updatedAt: now,
        }],
        ['agent:other:subagent:hidden', {
          sessionKey: 'agent:other:subagent:hidden',
          agentId: 'other',
          status: 'streaming',
          previewText: null,
          toolName: null,
          updatedAt: now,
        }],
      ]),
    };
    mockController.childSessionActivityVersion = 1;
    adapter.capabilities = { ...CAPABILITY_MATRIX.openclaw, logs: true };
    adapter.management.cron = {
      list: jest.fn(async () => ({
        jobs: [{
          id: 'nightly',
          agentId: 'atlas',
          sessionKey: cronSessionKey,
          name: 'Nightly report',
        }],
        total: 1,
        offset: 0,
        limit: 100,
        hasMore: false,
        nextOffset: null,
      })),
      runs: jest.fn(async () => ({
        entries: [{
          ts: now - 1_000,
          jobId: 'nightly',
          action: 'finished',
          status: 'error',
          jobName: '[Cron] Nightly report',
          sessionKey: cronSessionKey,
        }],
        total: 1,
        offset: 0,
        limit: 100,
        hasMore: false,
        nextOffset: null,
      })),
    };
    const onOpenRunSession = jest.fn();
    const onOpenRunLogs = jest.fn();
    const view = render(<ThreadScreen
      {...createNavigationProps()}
      onOpenRunSession={onOpenRunSession}
      onOpenRunLogs={onOpenRunLogs}
    />);

    await waitFor(() => expect(mockThreadViewProps?.runCards).toEqual([
        expect.objectContaining({
          id: childSessionKey,
          kind: 'subagent',
          sessionKey: childSessionKey,
          agentId: 'atlas',
          title: 'Release worker',
          status: 'streaming',
          statusLabel: 'Running',
          timeLabel: expect.any(String),
        }),
        expect.objectContaining({
          id: `nightly:${now - 1_000}`,
          kind: 'cron',
          sessionKey: cronSessionKey,
          jobId: 'nightly',
          agentId: 'atlas',
          title: 'Nightly report',
          status: 'failed',
          statusLabel: 'Failed',
          timeLabel: expect.any(String),
          canOpenLogs: true,
        }),
      ]));
    const callsBeforeChatUpdate = (adapter.management.cron.list as jest.Mock).mock.calls.length;
    mockController.sessions = (mockController.sessions as Array<Record<string, unknown>>).map((session) => (
      session.key === 'agent:atlas:main' ? { ...session, updatedAt: now + 1, totalTokens: 99 } : session
    ));
    view.rerender(<ThreadScreen {...createNavigationProps()} onOpenRunSession={onOpenRunSession} onOpenRunLogs={onOpenRunLogs} />);
    expect((adapter.management.cron.list as jest.Mock).mock.calls).toHaveLength(callsBeforeChatUpdate);
    expect(mockThreadViewProps?.runCards?.some((run) => run.jobId === 'nightly')).toBe(true);
    (adapter.management.cron.list as jest.Mock).mockRejectedValueOnce(new Error('temporary offline'));
    mockApp = { ...mockApp, foregroundEpoch: 2 };
    await act(async () => { view.rerender(<ThreadScreen {...createNavigationProps()} onOpenRunSession={onOpenRunSession} onOpenRunLogs={onOpenRunLogs} />); });
    expect(mockThreadViewProps?.runCards?.some((run) => run.jobId === 'nightly')).toBe(true);

    expect(mockThreadViewProps?.locale).toBe('en');
    expect(mockThreadViewProps?.onOpenRunSession).toBeDefined();
    expect(mockThreadViewProps?.onOpenRunLogs).toBe(onOpenRunLogs);
    act(() => mockThreadViewProps?.onOpenRunSession?.(
      childSessionKey,
      'atlas',
      'subagent',
    ));
    expect(onOpenRunSession).toHaveBeenCalledWith(childSessionKey, 'atlas', 'subagent');
    expect(mockedAnalyticsEvents.runCardOpened).toHaveBeenCalledWith({ kind: 'subagent' });

    // The Cron card carries its run record and opens the execution record sheet on this
    // screen; the sheet, not the card, decides whether the stable cron session opens.
    const cronCard = mockThreadViewProps?.runCards?.find((run) => run.kind === 'cron');
    expect(cronCard?.cronRun).toEqual(expect.objectContaining({ jobId: 'nightly', sessionKey: cronSessionKey }));
    act(() => mockThreadViewProps?.onOpenCronRun?.(cronCard!));
    expect(mockedAnalyticsEvents.runCardOpened).toHaveBeenCalledWith({ kind: 'cron' });
    expect(mockCronRunSheetProps?.run).toEqual(expect.objectContaining({ jobId: 'nightly' }));
    expect(onOpenRunSession).toHaveBeenCalledTimes(1);
    (mockCronRunSheetProps?.onOpenSession as (key: string) => void)(cronSessionKey);
    expect(onOpenRunSession).toHaveBeenLastCalledWith(cronSessionKey, 'atlas', 'cron');
    act(() => (mockCronRunSheetProps?.onClose as () => void)());
    expect(mockCronRunSheetProps?.run).toBeNull();

    view.unmount();
    mockIsPro = false;
    render(<ThreadScreen
      {...createNavigationProps()}
      onOpenRunSession={onOpenRunSession}
      onOpenRunLogs={onOpenRunLogs}
    />);
    await waitFor(() => expect(
      mockThreadViewProps?.runCards?.find((run) => run.kind === 'cron')?.canOpenLogs,
    ).toBe(false));
  });

  it.each(['openclaw', 'hermes'] as const)('paints cached %s scheduled cards with the first ready frame and refreshes without a rebuild', async (backend) => {
    const now = Date.now();
    const cronSessionKey = 'agent:atlas:cron:nightly';
    const cachedRun = {
      id: `nightly:${now - 60_000}`,
      kind: 'cron' as const,
      sessionKey: cronSessionKey,
      jobId: 'nightly',
      agentId: 'atlas',
      title: 'Nightly report',
      status: 'succeeded' as const,
      updatedAt: now - 60_000,
      cronRun: { ts: now - 60_000, jobId: 'nightly', action: 'finished' as const, status: 'ok' as const, sessionKey: cronSessionKey },
      runnable: true,
    };
    const job = { id: 'nightly', agentId: 'atlas', sessionKey: cronSessionKey, name: 'Nightly report' };
    const page = { total: 1, offset: 0, limit: 100, hasMore: false, nextOffset: null };
    let latestEntry: Record<string, unknown> = { ...cachedRun.cronRun, runAtMs: now - 60_000 };
    mockConnections.activeAdapter = { ...adapter, connection: { ...adapter.connection, backendKind: backend } };
    mockThreadActivityCache.read.mockResolvedValue([cachedRun]);
    adapter.management.cron = {
      list: jest.fn(async () => ({ jobs: [job], ...page })),
      runs: jest.fn(async () => ({ entries: [latestEntry], ...page })),
    };
    // An empty main thread whose history is already known: the first frame must
    // still wait for the local snapshot rather than flash `empty` and then insert.
    mockController.listData = [];
    const view = render(<ThreadScreen {...createNavigationProps()} />);

    await waitFor(() => expect(mockThreadViewProps?.runCards?.map((run) => run.id)).toEqual([cachedRun.id]));
    expect(mockThreadActivityCache.read).toHaveBeenCalledWith({
      connectionId: 'connection-1', agentId: 'atlas', sessionKey: 'agent:atlas:main',
    });
    const firstReady = mockThreadViewRenders.findIndex((entry) => entry.kind === 'ready');
    expect(firstReady).toBeGreaterThanOrEqual(0);
    expect(mockThreadViewRenders.slice(0, firstReady).every((entry) => entry.kind === 'loading')).toBe(true);
    expect(mockThreadViewRenders.slice(firstReady).every((entry) => entry.runCount === 1)).toBe(true);
    const hydratedCards = mockThreadViewProps?.runCards;

    // The network refresh matches the snapshot: same cards, nothing persisted again.
    await waitFor(() => expect(adapter.management.cron.runs as jest.Mock).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    mockController.listData = [{ id: 'message-1', role: 'assistant', text: 'Hello' }];
    view.rerender(<ThreadScreen {...createNavigationProps()} />);
    expect(mockThreadViewProps?.runCards).toBe(hydratedCards);
    expect(mockThreadActivityCache.write).not.toHaveBeenCalled();

    // A changed result replaces the cards and refreshes the snapshot.
    latestEntry = { ...latestEntry, status: 'error', error: 'Model unavailable' };
    mockApp = { ...mockApp, foregroundEpoch: 2 };
    await act(async () => { view.rerender(<ThreadScreen {...createNavigationProps()} />); });
    await waitFor(() => expect(mockThreadViewProps?.runCards?.[0]?.status).toBe('failed'));
    expect(mockThreadActivityCache.write).toHaveBeenCalledTimes(1);
    expect(mockThreadActivityCache.write).toHaveBeenCalledWith(
      { connectionId: 'connection-1', agentId: 'atlas', sessionKey: 'agent:atlas:main' },
      [expect.objectContaining({ id: cachedRun.id, status: 'failed', summary: 'Model unavailable' })],
    );
  });

  it.each(['openclaw', 'hermes'])('paints %s cached messages and both activity snapshots in the same first frame', async backend => {
    let resolveCron!: (runs: unknown[]) => void;
    let resolveChildren!: (runs: unknown[]) => void;
    const cronRead = new Promise<unknown[]>(resolve => { resolveCron = resolve; });
    const childRead = new Promise<unknown[]>(resolve => { resolveChildren = resolve; });
    mockThreadActivityCache.read.mockImplementation((...args: unknown[]) => args[1] === 'subagent' ? childRead : cronRead);
    mockConnections.activeAdapter = { ...adapter, connection: { ...adapter.connection, backendKind: backend } };
    adapter.management.cron = { list: jest.fn(() => new Promise(() => {})), runs: jest.fn(() => new Promise(() => {})) };
    mockController.listData = [{ id: 'table', role: 'assistant', text: '| A | B |\n|---|---|\n| 1 | 2 |' }];
    const view = render(<ThreadScreen {...createNavigationProps()} />);
    expect(mockThreadViewProps?.state.kind).toBe('loading');
    const base = { title: 'Result', updatedAt: Date.now(), status: 'completed' };
    await act(async () => { resolveCron([{ ...base, id: 'cron', kind: 'cron' }]); });
    expect(mockThreadViewProps?.state.kind).toBe('loading');
    await act(async () => { resolveChildren([{ ...base, id: 'child', kind: 'subagent', sessionKey: 'agent:atlas:subagent:child' }]); });
    expect(mockThreadViewProps?.state.kind).toBe('ready');
    expect(mockThreadViewRenders.filter(entry => entry.kind === 'ready').every(entry => entry.runCount === 2)).toBe(true);
    // Once revealed, ordinary background refreshes must never hide this list.
    mockController.historyLoaded = false;
    view.rerender(<ThreadScreen {...createNavigationProps()} />);
    expect(mockThreadViewProps?.state.kind).toBe('ready');
  });

  it('bounds slow local activity hydration on every entry without hiding an already revealed timeline', async () => {
    jest.useFakeTimers();
    mockThreadActivityCache.read.mockImplementation(() => new Promise(() => {}));
    const props = createNavigationProps();
    const view = render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.state.kind).toBe('loading');
    act(() => jest.advanceTimersByTime(300));
    expect(mockThreadViewProps?.state.kind).toBe('ready');
    for (const sessionKey of ['agent:atlas:other', 'agent:atlas:main']) {
      mockController.sessionKey = sessionKey;
      view.rerender(<ThreadScreen {...props} route={{ ...props.route, params: { ...props.route.params, sessionKey } }} />);
      expect(mockThreadViewProps?.state.kind).toBe('loading');
      act(() => jest.advanceTimersByTime(300));
      expect(mockThreadViewProps?.state.kind).toBe('ready');
    }
    mockController.historyLoaded = false;
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.state.kind).toBe('ready');
  });

  it('keeps cached cards from painting ahead of messages and settles a fresh result with the history refresh', async () => {
    const now = Date.now();
    const cronSessionKey = 'agent:atlas:cron:nightly';
    const job = { id: 'nightly', agentId: 'atlas', sessionKey: cronSessionKey, name: 'Nightly report' };
    const page = { total: 1, offset: 0, limit: 100, hasMore: false, nextOffset: null };
    adapter.management.cron = {
      list: jest.fn(async () => ({ jobs: [job], ...page })),
      runs: jest.fn(async () => ({
        entries: [{ ts: now - 1_000, jobId: 'nightly', action: 'finished', status: 'ok', sessionKey: cronSessionKey }],
        ...page,
      })),
    };
    mockController.historyLoaded = false;
    mockController.listData = [];
    const view = render(<ThreadScreen {...createNavigationProps()} />);

    await waitFor(() => expect(adapter.management.cron.runs as jest.Mock).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    // Without history the result waits: no cards-only frame while messages are still loading.
    expect(mockThreadViewProps?.runCards).toEqual([]);
    expect(mockThreadViewProps?.state.kind).toBe('loading');

    mockController.historyLoaded = true;
    mockController.listData = [{ id: 'message-1', role: 'assistant', text: 'Hello' }];
    view.rerender(<ThreadScreen {...createNavigationProps()} />);
    await waitFor(() => expect(mockThreadViewProps?.runCards?.map((run) => run.jobId)).toEqual(['nightly']));
    expect(mockThreadViewProps?.state.kind).toBe('ready');
    expect(mockThreadActivityCache.write).toHaveBeenCalledTimes(1);
  });

  it('opens only image URIs when a message also carries file attachments', () => {
    render(<ThreadScreen {...createNavigationProps()} />);
    const openPreview = (mockController.preview as { openPreview: jest.Mock }).openPreview;

    act(() => mockThreadViewProps?.onOpenAttachments?.({
      id: 'file-only',
      role: 'user',
      text: 'Review this file',
      fileAttachments: [{
        mimeType: 'application/pdf',
        fileName: 'spec.pdf',
        uri: 'file:///spec.pdf',
      }],
    }));
    expect(openPreview).not.toHaveBeenCalled();

    act(() => mockThreadViewProps?.onOpenAttachments?.({
      id: 'mixed',
      role: 'user',
      text: 'Review these attachments',
      imageUris: ['file:///photo.png'],
      fileAttachments: [{
        mimeType: 'text/plain',
        fileName: 'notes.txt',
        uri: 'file:///notes.txt',
      }],
    }));
    expect(openPreview).toHaveBeenCalledWith(['file:///photo.png'], 0);

    // The tapped photo's position opens the viewer there; out-of-range indexes clamp.
    act(() => mockThreadViewProps?.onOpenAttachments?.({
      id: 'album',
      role: 'user',
      text: '',
      imageUris: ['file:///one.png', 'file:///two.png', 'file:///three.png'],
    }, 2));
    expect(openPreview).toHaveBeenLastCalledWith(['file:///one.png', 'file:///two.png', 'file:///three.png'], 2);
    act(() => mockThreadViewProps?.onOpenAttachments?.({
      id: 'album',
      role: 'user',
      text: '',
      imageUris: ['file:///one.png', 'file:///two.png'],
    }, 9));
    expect(openPreview).toHaveBeenLastCalledWith(['file:///one.png', 'file:///two.png'], 1);
  });

  it('keeps image actions when Hermes has not negotiated documents', () => {
    adapter.capabilities = { ...CAPABILITY_MATRIX.hermes, documentAttachments: false };
    render(<ThreadScreen {...createNavigationProps()} />);

    expect(mockThreadViewProps?.onPickImage).toBe(mockController.pickImage);
    expect(mockThreadViewProps?.onTakePhoto).toBe(mockController.takePhoto);
    expect(mockThreadViewProps?.onPasteFiles).toBe(mockController.onPasteFiles);
    expect(mockThreadViewProps?.onChooseFile).toBeUndefined();
    expect(mockThreadOverlayProps?.attachmentsEnabled).toBe(true);
    expect(mockThreadOverlayProps?.onPickImage).toBe(mockController.pickImage);
    expect(mockThreadOverlayProps?.onTakePhoto).toBe(mockController.takePhoto);
    expect(mockThreadOverlayProps?.onChooseFile).toBeUndefined();
  });

  it.each(['openclaw', 'hermes', 'pi', 'codex', 'claude-code'] as const)('dismisses the composer before opening sessions, settings or models on %s', backend => {
    adapter.capabilities = { ...CAPABILITY_MATRIX[backend] };
    const props = createNavigationProps();
    const calls: string[] = [];
    const onOpenSessionPanel = jest.fn(() => calls.push('sessions'));
    const blur = jest.fn(() => calls.push('blur'));
    (mockController.composerRef as React.MutableRefObject<ComposerHandle | null>).current = { focus: jest.fn(), blur, clear: jest.fn() };
    render(<ThreadScreen {...props} onOpenSessionPanel={onOpenSessionPanel} />);
    act(() => mockThreadViewProps?.onOpenSessionPanel?.());
    expect(calls).toEqual(['blur', 'sessions']);
    act(() => mockThreadViewProps?.onOpenSettings?.());
    expect(blur).toHaveBeenCalledTimes(2);
    act(() => mockThreadViewProps?.onOpenModelPicker?.());
    expect(blur).toHaveBeenCalledTimes(3);
    expect(mockController.openModelPicker).toHaveBeenCalledTimes(1);
    expect(props.navigation.navigate).toHaveBeenCalledWith('AgentSettings', { connectionId: 'connection-1', agentId: 'atlas' });
  });

  it('gates every Add sheet entry by backend capability, down to a chat-only backend', () => {
    const props = createNavigationProps();
    adapter.capabilities = { ...CAPABILITY_MATRIX.openclaw };
    const view = render(<ThreadScreen {...props} />);

    expect(mockThreadViewProps?.onOpenAddMenu).toBeDefined();
    const blur = jest.fn();
    (mockController.composerRef as React.MutableRefObject<ComposerHandle | null>).current = { focus: jest.fn(), blur, clear: jest.fn() };
    act(() => mockThreadViewProps?.onOpenAddMenu?.());
    expect(blur).toHaveBeenCalledTimes(1);
    expect(mockThreadOverlayProps?.addVisible).toBe(true);
    expect(mockThreadOverlayProps?.onAttachRecentPhotos).toBe(mockController.attachLocalImages);
    expect(mockThreadOverlayProps?.remainingAttachmentSlots).toBe(6);
    expect(mockThreadOverlayProps?.onOpenCommands).toBeDefined();
    expect(mockThreadOverlayProps?.onOpenSkills).toBeDefined();
    expect(mockThreadOverlayProps?.commandsSheet.visible).toBe(false);
    act(() => mockThreadOverlayProps?.onOpenCommands?.());
    expect(mockThreadOverlayProps?.commandsSheet.visible).toBe(true);
    const command = { key: 'status', command: '/status', description: 'Show session status', action: 'send' as const };
    act(() => mockThreadOverlayProps?.commandsSheet.onSelect(command));
    expect(mockController.onSelectSlashCommand).toHaveBeenCalledWith(command, 'commands_sheet');
    act(() => mockThreadOverlayProps?.commandsSheet.onClose());
    expect(mockThreadOverlayProps?.commandsSheet.visible).toBe(false);
    expect(mockThreadOverlayProps?.onCreateScheduledTask).toBeDefined();
    expect(mockThreadOverlayProps?.onOpenTools).toBeDefined();

    act(() => mockThreadOverlayProps?.onCreateScheduledTask?.());
    expect(props.navigation.navigate).toHaveBeenCalledWith('AgentSettingsSection', {
      connectionId: 'connection-1',
      agentId: 'atlas',
      section: 'cron',
      action: 'create-cron',
      cronPrompt: 'Draft',
    });
    act(() => mockThreadOverlayProps?.onOpenTools?.());
    expect(props.navigation.navigate).toHaveBeenLastCalledWith('AgentSettingsSection', expect.objectContaining({ section: 'tools' }));
    act(() => mockThreadOverlayProps?.onAddPresented?.({ photoAccess: 'granted' }));
    expect(mockedAnalyticsEvents.chatAddMenuOpened).toHaveBeenCalledWith({ backend: 'openclaw', photo_access: 'granted' });
    act(() => mockThreadOverlayProps?.onAddAction?.('recent-photos', 2));
    expect(mockedAnalyticsEvents.chatAddMenuAction).toHaveBeenCalledWith({ backend: 'openclaw', action: 'recent-photos', count: 2 });

    adapter.capabilities = { ...CAPABILITY_MATRIX.hermes };
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.onOpenAddMenu).toBeDefined();
    expect(mockThreadOverlayProps?.onAttachRecentPhotos).toBe(mockController.attachLocalImages);
    // Hermes only interprets its inline directives; the OpenClaw catalog must not be offered.
    expect(mockThreadOverlayProps?.onOpenCommands).toBeUndefined();
    expect(mockThreadOverlayProps?.onOpenSkills).toBeDefined();
    expect(mockThreadOverlayProps?.onCreateScheduledTask).toBeDefined();
    expect(mockThreadOverlayProps?.onOpenTools).toBeUndefined();

    adapter.capabilities = { ...CAPABILITY_MATRIX['local-model'], attachments: false, models: false };
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.onOpenAddMenu).toBeUndefined();
    expect(mockThreadOverlayProps?.onAttachRecentPhotos).toBeUndefined();
    expect(mockThreadOverlayProps?.onOpenCommands).toBeUndefined();
    expect(mockThreadOverlayProps?.onOpenSkills).toBeUndefined();
    expect(mockThreadOverlayProps?.onCreateScheduledTask).toBeUndefined();
    expect(mockThreadOverlayProps?.onOpenTools).toBeUndefined();
  });

  it('reads an inactive paused conversation without resuming the connection or crossing scopes', async () => {
    const props = createNavigationProps();
    const { connectionId, agentId, sessionKey } = props.route.params;
    const session = { key: sessionKey, connectionId, agentId };
    mockConnections = {
      ...mockConnections, pausedConnectionIds: [connectionId], activeConnectionId: 'connection-2',
      roster: [{ connection: { id: connectionId }, agents: [{ agent: { agentId }, sessions: [session] }] }],
    };
    mockRuntime.getSnapshot.mockReturnValue(mockConnections as any);
    const view = render(<ThreadScreen {...props} />);
    await act(async () => Promise.resolve());
    expect(mockRuntime.activate).not.toHaveBeenCalled();
    expect(mockRuntime.reconnectConnection).not.toHaveBeenCalled();
    expect(mockThreadViewProps?.savedConversation).toEqual({ connectionId, agentId, sessionKey });
    expect(mockThreadViewProps?.state).toEqual({ kind: 'offline' });
    expect(mockThreadViewProps?.canSend).toBe(false);
    view.rerender(<ThreadScreen {...props} canAccessAgent={() => false} />);
    expect(mockThreadViewProps?.savedConversation).toBeUndefined();
    expect(mockThreadViewProps?.messages).toEqual([]);
    view.rerender(<ThreadScreen {...props} locked />);
    expect(mockThreadViewProps?.savedConversation).toBeUndefined();
    expect(mockRuntime.activate).not.toHaveBeenCalled();
  });

  it('activates an inactive route and keeps the view in loading with no optimistic capabilities', async () => {
    mockController.listData = [];
    mockConnections = {
      ...mockConnections,
      switching: true,
      activeConnectionId: 'connection-2',
      activeAdapter: null,
    };
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-2' });
    render(<ThreadScreen {...createNavigationProps()} />);

    await waitFor(() => expect(mockRuntime.activate).toHaveBeenCalledWith('connection-1'));
    expect(mockThreadViewProps?.state).toEqual({ kind: 'loading' });
    expect(mockThreadViewProps?.capabilities.chat).toBe(false);
    expect(mockThreadViewProps?.capabilities.sessions).toBe(false);
  });

  it('keeps the saved messages and original source while switching, still with no optimistic capabilities', async () => {
    mockConnections = {
      ...mockConnections,
      switching: true,
      connections: [
        { id: 'connection-2', backendKind: 'codex', label: 'Other computer' },
        { id: 'connection-1', backendKind: 'openclaw', label: 'Studio' },
      ],
      activeConnectionId: 'connection-2',
      activeAdapter: null,
    };
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-2' });
    render(<ThreadScreen {...createNavigationProps()} />);

    await waitFor(() => expect(mockRuntime.activate).toHaveBeenCalledWith('connection-1'));
    expect(mockThreadViewProps?.state).toEqual({ kind: 'reconnecting', connecting: true });
    expect(mockThreadViewProps?.connectionLabel).toBe('Studio');
    expect(mockThreadViewProps?.agentPlatform).toBe('openclaw');
    expect(mockThreadViewProps?.capabilities.chat).toBe(false);
    expect(mockThreadViewProps?.capabilities.sessions).toBe(false);
  });

  it.each([
    ['gone from the live list', { source: 'live', sessions: [] }, true],
    ['archived on the computer', { source: 'live', sessions: [{ key: 'agent:atlas:main', archived: true }] }, true],
    ['still listed', { source: 'live', sessions: [{ key: 'agent:atlas:main' }] }, false],
    ['only known from the saved list so far', { source: 'cache', sessions: [] }, false],
  ] as const)('returns a conversation opened from the saved list to the picker only when it is %s', async (_name, group, bounced) => {
    const props = createNavigationProps();
    (props.route.params as any).cachedEntry = true;
    mockConnections = { ...mockConnections, activeConnectionId: 'connection-1', activeState: 'ready',
      roster: [{ connection: { id: 'connection-1', backendKind: 'codex' }, source: group.source,
        agents: [{ agent: { agentId: 'atlas', name: 'Atlas', entryMode: 'sessions' }, sessions: group.sessions }] }] };
    render(<ThreadScreen {...props} />);
    await act(async () => {});
    if (bounced) expect(props.navigation.replace).toHaveBeenCalledWith('Thread', { connectionId: 'connection-1', agentId: 'atlas', sessionKey: '', from: 'roster' });
    else expect(props.navigation.replace).not.toHaveBeenCalled();
  });

  it('never sends an ordinarily opened conversation back to the picker', async () => {
    const props = createNavigationProps();
    mockConnections = { ...mockConnections, activeConnectionId: 'connection-1', activeState: 'ready',
      roster: [{ connection: { id: 'connection-1', backendKind: 'codex' }, source: 'live', agents: [{ agent: { agentId: 'atlas', name: 'Atlas' }, sessions: [] }] }] };
    render(<ThreadScreen {...props} />);
    await act(async () => {});
    expect(props.navigation.replace).not.toHaveBeenCalled();
  });

  it('maps a structured adapter failure through its product error descriptor', async () => {
    mockConnections = {
      ...mockConnections,
      activeConnectionId: 'connection-2',
      activeAdapter: null,
    };
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-2' });
    mockRuntime.activate.mockRejectedValueOnce({
      code: 'bridge_offline',
      message: 'low-level socket detail',
    });
    render(<ThreadScreen {...createNavigationProps()} />);

    await waitFor(() => expect(mockThreadViewProps?.state).toEqual({
      kind: 'error',
      code: 'bridge_offline',
      message: 'Bridge is not running on your computer',
      actionLabel: 'Help',
    }));
  });

  it('maps coordinator failures and quota locks to explicit view states', () => {
    mockConnections = {
      ...mockConnections,
      error: {
        operation: 'probe',
        connectionId: 'connection-1',
        message: 'Bridge unavailable',
      },
    };
    const failure = render(<ThreadScreen {...createNavigationProps()} />);
    expect(mockThreadViewProps?.state).toEqual({
      kind: 'error',
      code: 'network',
      message: 'Bridge unavailable',
      actionLabel: 'Retry',
    });
    failure.unmount();

    render(<ThreadScreen {...createNavigationProps()} locked />);
    expect(mockThreadViewProps?.state).toEqual({ kind: 'locked' });
  });

  it('does not activate or expose an adapter for a locked inactive connection', async () => {
    mockConnections = {
      ...mockConnections,
      switching: true,
      activeConnectionId: 'connection-2',
      activeAdapter: adapter,
    };
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-2' });

    render(<ThreadScreen {...createNavigationProps()} locked />);

    await act(async () => Promise.resolve());
    expect(mockRuntime.activate).not.toHaveBeenCalled();
    expect(mockThreadViewProps?.state).toEqual({ kind: 'locked' });
    expect(mockThreadViewProps?.capabilities.chat).toBe(false);
  });

test('reserves the first draft for incoming shares, shortcuts, and the focused destination', async () => {
  const base = createNavigationProps();
  const choose = jest.fn();
  Object.assign(mockController, { chooseStarter: choose, input: '', draftReady: true, listData: [] });
  const view = render(<ThreadScreen {...base} />);
  await waitFor(() => expect(mockThreadViewProps?.onChooseStarter).toBe(choose));
  for (const next of [{ shareId: 'shared' }, { shortcut: 'chat' as const }, { composerDraft: { id: 'draft', text: 'Keep me' } }]) {
    view.rerender(<ThreadScreen {...base} route={{ ...base.route, params: { ...base.route.params, ...next } }} />);
    expect(mockThreadViewProps?.onChooseStarter).toBeUndefined();
  }
  mockFocused = false;
  view.rerender(<ThreadScreen {...base} />);
  expect(mockThreadViewProps?.onChooseStarter).toBeUndefined();
  expect(choose).not.toHaveBeenCalled();
  expect(mockController.onSend).not.toHaveBeenCalled();
});

test.each(['openclaw', 'hermes'] as const)('%s install draft waits for hydration, preserves text and never sends', async (backend) => {
  const base = createNavigationProps();
  adapter.capabilities = { ...CAPABILITY_MATRIX[backend] };
  mockConnections.connections = [{ id: 'connection-1', backendKind: backend }];
  const props = { ...base, route: { ...base.route, params: { ...base.route.params, composerDraft: { id: 'install-1', text: 'Install this skill' } } } };
  mockController.draftReady = false;
  mockController.input = 'Existing draft';
  const view = render(<ThreadScreen {...props} />);
  expect(mockController.setInput).not.toHaveBeenCalled();
  mockController.draftReady = true;
  view.rerender(<ThreadScreen {...props} />);
  await waitFor(() => expect(mockController.setInput).toHaveBeenCalledWith('Existing draft\n\nInstall this skill'));
  expect(props.navigation.setParams).toHaveBeenCalledWith({ composerDraft: undefined });
  mockController.input = 'Edited draft';
  view.rerender(<ThreadScreen {...props} />);
  expect(mockController.setInput).toHaveBeenCalledTimes(1);
  expect(mockController.onSend).not.toHaveBeenCalled();
});

test('a draft that already holds the incoming text is left as it is', async () => {
  const base = createNavigationProps();
  const props = { ...base, route: { ...base.route, params: { ...base.route.params, composerDraft: { id: 'deeplink:1', text: 'Review this' } } } };
  mockController.draftReady = true;
  mockController.input = 'Review this today';
  render(<ThreadScreen {...props} />);
  await waitFor(() => expect(props.navigation.setParams).toHaveBeenCalledWith({ composerDraft: undefined }));
  expect(mockController.setInput).toHaveBeenCalledWith('Review this today');
  expect(mockController.onSend).not.toHaveBeenCalled();
});

test('installation input stays pending until the destination session is active and focused', () => {
  const base = createNavigationProps();
  const props = { ...base, route: { ...base.route, params: { ...base.route.params, composerDraft: { id: 'install-2', text: 'Install skill' } } } };
  mockController.draftReady = true;
  mockController.input = '';
  mockController.sessionKey = 'agent:other:main';
  const view = render(<ThreadScreen {...props} />);
  expect(mockController.setInput).not.toHaveBeenCalled();
  mockController.sessionKey = base.route.params.sessionKey;
  mockFocused = false;
  view.rerender(<ThreadScreen {...props} />);
  expect(mockController.setInput).not.toHaveBeenCalled();
  mockFocused = true;
  view.rerender(<ThreadScreen {...props} />);
  expect(mockController.setInput).toHaveBeenCalledWith('Install skill');
  expect(mockController.onSend).not.toHaveBeenCalled();
});

test.each(['openclaw', 'hermes'])('voice widget starts recording directly for %s without replacing a draft', async (backend) => {
  const base = createNavigationProps();
  const props = { ...base, route: { ...base.route, params: { ...base.route.params, shortcut: 'voice' as const } } };
  mockController.draftReady = true;
  mockConnections.connections = [{ id: 'connection-1', backendKind: backend }];
  mockController.input = 'Keep my draft';
  mockController.startVoiceInput = jest.fn();
  render(<ThreadScreen {...props} />);
  await waitFor(() => expect(mockController.startVoiceInput).toHaveBeenCalledTimes(1));
  expect(mockController.setInput).not.toHaveBeenCalled();
  expect(props.navigation.setParams).toHaveBeenCalledWith({ shortcut: undefined });
});

test('voice widget waits for focus, capability, restored draft and the matching active session', async () => {
  const base = createNavigationProps();
  const props = { ...base, route: { ...base.route, params: { ...base.route.params, shortcut: 'voice' as const } } };
  mockController.startVoiceInput = jest.fn();
  mockController.draftReady = false;
  const view = render(<ThreadScreen {...props} />);
  expect(props.navigation.setParams).not.toHaveBeenCalledWith({ shortcut: undefined });
  mockController.draftReady = true;
  mockFocused = false;
  view.rerender(<ThreadScreen {...props} />);
  expect(props.navigation.setParams).not.toHaveBeenCalledWith({ shortcut: undefined });
  mockFocused = true;
  mockController.voiceInputSupported = false;
  view.rerender(<ThreadScreen {...props} />);
  expect(props.navigation.setParams).not.toHaveBeenCalledWith({ shortcut: undefined });
  mockController.voiceInputSupported = true;
  mockController.sessionKey = 'another-session';
  view.rerender(<ThreadScreen {...props} />);
  expect(props.navigation.setParams).not.toHaveBeenCalledWith({ shortcut: undefined });
  expect(mockController.startVoiceInput).not.toHaveBeenCalled();
  mockController.sessionKey = base.route.params.sessionKey;
  view.rerender(<ThreadScreen {...props} />);
  await waitFor(() => expect(mockController.startVoiceInput).toHaveBeenCalledTimes(1));
  expect(mockController.onSend).not.toHaveBeenCalled();
});

  test('quotes one selected passage in the active draft without sending or opening a new chat', () => {
    const props = createNavigationProps();
    mockController.draftReady = true;
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: adapter } as any);
    const view = render(<ThreadScreen {...props} />);
    act(() => mockThreadViewProps?.messageActions?.onQuote?.(
      { id: 'reply', role: 'assistant', text: 'First. Selected. Last.' }, 'Selected.'));
    expect(mockController.setInput).toHaveBeenCalledWith('> Selected.\n\nDraft');
    expect(mockController.onSend).not.toHaveBeenCalled();
    expect(props.navigation.push).not.toHaveBeenCalled();
    view.unmount();
  });

  test('opens a prepared reply continuation and ignores a late result after leaving the source', async () => {
    const props = createNavigationProps();
    const reply = { id: 'reply', role: 'assistant' as const, text: 'Selected answer' };
    jest.mocked(createReplyConversation).mockResolvedValueOnce({ key: 'new-chat' } as any);
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: adapter } as any);
    const view = render(<ThreadScreen {...props} />);
    await act(async () => mockThreadViewProps?.messageActions?.onBranch?.(reply));
    expect(createReplyConversation).toHaveBeenCalledWith(adapter, 'atlas', 'agent:atlas:main', reply, undefined);
    expect(props.navigation.push).toHaveBeenCalledWith('Thread', expect.objectContaining({ sessionKey: 'new-chat' }));
    jest.mocked(props.navigation.push).mockClear();
    let finish!: (value: any) => void;
    jest.mocked(createReplyConversation).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    act(() => mockThreadViewProps?.messageActions?.onBranch?.(reply));
    view.unmount();
    await act(async () => finish({ key: 'late-chat' }));
    expect(props.navigation.push).not.toHaveBeenCalled();
  });

  it('names only the selected connection’s project in the idle heading without renumbering on a reply', () => {
    const props = createNavigationProps();
    const owner = { connectionId: 'connection-1', agentId: 'atlas', name: 'Atlas', entryMode: 'sessions' };
    const sessions = ['west', 'east'].map((id, i) => ({ ...owner, kind: 'direct', title: 'Checklist',
      key: i ? 'other-session' : props.route.params.sessionKey, project: { id, name: 'Opening', path: '/private/' + id },
    }));
    const group = { connection: { id: owner.connectionId, backendKind: 'codex' }, agents: [{ agent: owner, sessions }] };
    mockConnections.roster = [group];
    const view = render(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.projectName).toBe('Opening #2');
    mockConnections.roster = [{ ...group, agents: [{ agent: owner, sessions: [...sessions].reverse() }] }];
    view.rerender(<ThreadScreen {...props} />);
    expect(mockThreadViewProps?.projectName).toBe('Opening #2');
  });

  test.each(['codex', 'pi', 'claude-code'] as const)('quotes a reply using only the current scoped %s project', async backend => {
    const props = createNavigationProps();
    const reply = { id: 'project-reply', role: 'assistant' as const, text: 'Selected project answer' };
    const currentAdapter = { ...adapter, connection: { ...adapter.connection, backendKind: backend }, capabilities: { ...CAPABILITY_MATRIX[backend] } };
    mockConnections.activeAdapter = currentAdapter;
    mockConnections.roster = [
      { connection: { id: 'other-connection' }, agents: [{ agent: { agentId: 'atlas' }, sessions: [{ key: props.route.params.sessionKey, project: { id: 'foreign-project' } }] }] },
      { connection: currentAdapter.connection, agents: [
        { agent: { agentId: 'other-agent' }, sessions: [{ key: props.route.params.sessionKey, project: { id: 'other-agent-project' } }] },
        { agent: { agentId: 'atlas' }, sessions: [
          { key: 'other-session', project: { id: 'other-session-project' } },
          { key: props.route.params.sessionKey, project: { id: 'opaque-selected-project', name: 'QA', path: '/qa/selected' } },
        ] },
      ] },
    ];
    jest.mocked(createReplyConversation).mockResolvedValueOnce({ key: 'project-quote-chat' } as any);
    mockRuntime.getSnapshot.mockReturnValue({ activeConnectionId: 'connection-1', activeAdapter: currentAdapter } as any);
    const view = render(<ThreadScreen {...props} />);
    await act(async () => mockThreadViewProps?.messageActions?.onBranch?.(reply));
    expect(createReplyConversation).toHaveBeenLastCalledWith(currentAdapter, 'atlas', props.route.params.sessionKey, reply, 'opaque-selected-project');
    expect(props.navigation.push).toHaveBeenCalledWith('Thread', expect.objectContaining({ sessionKey: 'project-quote-chat' }));
    expect(mockController.onSend).not.toHaveBeenCalled();
    view.unmount();
  });

  test.each(['camera', 'photos'] as const)('%s widget waits for a restored draft and opens its native picker once', async (shortcut) => {
    const base = createNavigationProps();
    const props = { ...base, route: { ...base.route, params: { ...base.route.params, shortcut } } };
    mockController.draftReady = false;
    mockController.takePhoto = jest.fn().mockResolvedValue(undefined);
    mockController.pickImage = jest.fn().mockResolvedValue(undefined);
    mockController.input = 'Keep my draft';
    const view = render(<ThreadScreen {...props} />);
    expect(mockController.takePhoto).not.toHaveBeenCalled();
    expect(mockController.pickImage).not.toHaveBeenCalled();
    mockController.draftReady = true;
    view.rerender(<ThreadScreen {...props} />);
    await waitFor(() => expect(shortcut === 'camera' ? mockController.takePhoto : mockController.pickImage).toHaveBeenCalledTimes(1));
    expect(mockController.setInput).not.toHaveBeenCalled();
    expect(props.navigation.setParams).toHaveBeenCalledWith({ shortcut: undefined });
  });

  test('a widget picker is cancelled when its thread leaves before navigation settles', async () => {
    const base = createNavigationProps();
    mockController.draftReady = true;
    mockController.pickImage = jest.fn().mockResolvedValue(undefined);
    const view = render(<ThreadScreen {...base} route={{ ...base.route, params: { ...base.route.params, shortcut: 'photos' } }} />);
    view.unmount();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
    expect(mockController.pickImage).not.toHaveBeenCalled();
  });

});

it.each(['bridge', 'native'] as const)('opens sessions-first %s chats in full for a free account', (source) => {
  mockIsPro = false;
  const props = createNavigationProps();
  props.route = { ...props.route, params: { ...props.route.params, sessionKey: 'owned-chat' } };
  mockController.sessionKey = 'owned-chat';
  mockConnections.roster = [{ connection: adapter.connection, agents: [{
    agent: { connectionId: 'connection-1', agentId: 'atlas', name: 'Codex', isMain: true, mainSessionKey: '', entryMode: 'sessions' },
    sessions: [{ key: 'owned-chat', kind: 'direct', source }],
  }] }];
  render(<ThreadScreen {...props} />);
  // Owner decision 2026-11-30: conversations started on the computer are free as well.
  expect(mockThreadViewProps?.sessionPreview).toBeUndefined();
});
