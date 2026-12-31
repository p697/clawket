import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import * as Network from 'expo-network';
import { AdapterError, LocalSendRejectedError, resolveCapabilities, type BackendKind } from '@clawket/agent-protocol';
import { CodexAdapter } from '../connection/adapters/codex';
import type { WebSocketLike } from '../connection/transports/types';
import { analyticsEvents } from '../services/analytics/events';
import { StorageService } from '../services/storage';
import { getMessageQueueStore, messageQueueScopeKey, MESSAGE_QUEUE_LIMIT, resetMessageQueueStore } from './messageQueue';
import { MAX_IMAGES } from './constants';
import { MemorySendDisk, startOn } from './__fixtures__/memory-send-disk';
import { claimConversation } from './conversation-owner';
import { getSendFiles, SendFiles } from './send-files';
import { clearUncertainSends } from './sendRecovery';
import { notifyAdapterPathRecovered } from '../connection/adapter-recovery';
import * as imagePreparation from './preparePendingImagesForSend';
import { mapAdapterSessionUpdate, useAdapterChatEvents } from './useAdapterChatEvents';
import { useChatController } from './useChatController';
import { useChatHistoryState } from './useChatHistoryState';
import { useChatModelPicker } from './useChatModelPicker';

const SESSION_KEY = 'agent:main:main';

const historyMock = {
  sessionKey: SESSION_KEY as string | null,
  sessions: [{ key: SESSION_KEY, kind: 'direct' as const }],
  refreshing: false,
  refreshingSessions: false,
  hasMoreHistory: false,
  loadingMoreHistory: false,
  historyLoaded: true,
  activitySnapshot: null as (import('@clawket/agent-protocol').SessionHistory & { requestedAtMs: number }) | null,
  messages: [] as any[],
  thinkingLevel: null as string | null,
  historyLimitRef: { current: 50 },
  historyRawCountRef: { current: 0 },
  loadMoreLockRef: { current: false },
  setMessages: jest.fn((next: any[] | ((previous: any[]) => any[])) => {
    historyMock.messages = typeof next === 'function' ? next(historyMock.messages) : next;
  }),
  setSessions: jest.fn((next: any[] | ((previous: any[]) => any[])) => {
    historyMock.sessions = typeof next === 'function' ? next(historyMock.sessions) : next;
  }),
  setSessionKey: jest.fn((key: string | null) => {
    historyMock.sessionKey = key;
  }),
  setHistoryLoaded: jest.fn(),
  setHasMoreHistory: jest.fn(),
  setThinkingLevel: jest.fn(),
  refreshSessions: jest.fn(),
  onLoadMoreHistory: jest.fn(),
  onRefresh: jest.fn().mockResolvedValue(undefined),
  loadHistory: jest.fn().mockResolvedValue(0),
  restoreCachedMessages: jest.fn().mockResolvedValue(undefined),
  loadSessionsAndHistory: jest.fn().mockResolvedValue(undefined),
  reconcileLatestAssistantFromHistory: jest.fn().mockResolvedValue(undefined),
  captureSessionScope: jest.fn(() => () => true),
  refreshCurrentSessionHistory: jest.fn().mockResolvedValue(undefined),
};

const imagePickerMock = {
  isCurrentAttachmentScope: () => true,
  pendingImages: [] as any[],
  prependIfFits: (images: any[]): boolean => {
    if (imagePickerMock.pendingImages.length + images.length > MAX_IMAGES) return false;
    imagePickerMock.pendingImages = [...images, ...imagePickerMock.pendingImages];
    return true;
  },
  setPendingImages: jest.fn((next: any[] | ((previous: any[]) => any[])) => {
    imagePickerMock.pendingImages = typeof next === 'function' ? next(imagePickerMock.pendingImages) : next;
  }),
  pickImage: jest.fn(),
  clearPendingImages: jest.fn(() => {
    imagePickerMock.pendingImages = [];
  }),
  removePendingImage: jest.fn(),
  canAddMoreImages: true,
};

const mockAppContext: any = {
  activeGatewayConfigId: null,
  mainSessionKey: SESSION_KEY,
  currentAgentId: 'main',
  agents: [],
  setAgents: jest.fn(),
  setCurrentAgentId: jest.fn(),
  pendingAgentSwitch: null,
  clearPendingAgentSwitch: jest.fn(),
  execApprovalEnabled: true,
  pendingChatInput: null,
  clearPendingChatInput: jest.fn(),
  pendingMainSessionSwitch: false,
  clearPendingMainSessionSwitch: jest.fn(),
  initialChatPreview: null,
};

jest.mock('@react-navigation/native', () => ({
  useIsFocused: jest.fn(() => true),
}));

jest.mock('react-i18next', () => {
  // Match the real hook's stable translation function so memo invalidation
  // depends on product state, not an incidental function created by the mock.
  const t = (key: string, options?: Record<string, unknown>) => key.replace(
    /\{\{\s*(\w+)\s*\}\}/g,
    (_match, token: string) => String(options?.[token] ?? ''),
  );
  return { useTranslation: jest.fn(() => ({ t, i18n: { language: 'en-US' } })) };
});

jest.mock('../i18n', () => ({
  __esModule: true,
  default: { t: (key: string) => key },
}));

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn().mockResolvedValue({ canceled: true, assets: [] }),
}));



jest.mock('../services/auto-app-review', () => ({
  recordCompletedTurnForAutomaticReview: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../services/image-cache', () => ({
  cacheMessageImages: jest.fn().mockResolvedValue([]),
}));

jest.mock('../services/storage', () => ({
  StorageService: {
    getComposerDraft: jest.fn().mockResolvedValue(''),
    setComposerDraft: jest.fn().mockResolvedValue(undefined),
    getLastSessionKey: jest.fn().mockResolvedValue(null),
    getLastOpenedSessionSnapshot: jest.fn().mockResolvedValue(null),
    getCachedAgentIdentity: jest.fn().mockResolvedValue(null),
    setLastSessionKey: jest.fn().mockResolvedValue(undefined),
    setLastOpenedSessionSnapshot: jest.fn().mockResolvedValue(undefined),
    setCachedAgentIdentity: jest.fn().mockResolvedValue(undefined),
    getToolDurations: jest.fn().mockResolvedValue({}),
  },
}));

jest.mock('../hooks/useChatImagePicker', () => ({
  useChatImagePicker: jest.fn(() => imagePickerMock),
}));

jest.mock('../hooks/useChatImagePreview', () => ({
  useChatImagePreview: jest.fn(() => ({
    closePreview: jest.fn(),
    previewIndex: 0,
    previewUris: [],
    previewVisible: false,
    screenHeight: 800,
    screenWidth: 390,
    setPreviewIndex: jest.fn(),
  })),
}));

jest.mock('../hooks/useChatAutoCache', () => ({
  useChatAutoCache: jest.fn(),
}));

jest.mock('../contexts/AppContext', () => ({
  useAppContext: jest.fn(() => mockAppContext),
}));

jest.mock('./useChatHistoryState', () => ({
  useChatHistoryState: jest.fn(() => historyMock),
}));

jest.mock('../chat/useAdapterChatEvents', () => ({
  ...jest.requireActual('../chat/useAdapterChatEvents'),
  useAdapterChatEvents: jest.fn(),
}));

jest.mock('./useChatVoiceInput', () => ({
  useChatVoiceInput: jest.fn(() => ({
    toggleVoiceInput: jest.fn(),
    voiceInputActive: false,
    voiceInputDisabled: false,
    voiceInputLevel: { value: 0 },
    voiceInputState: 'idle',
    voiceInputSupported: true,
  })),
}));

jest.mock('./useChatModelPicker', () => ({
  useChatModelPicker: jest.fn(() => ({
    runtimeSettingsBusy: false,
    runtimeSettingsPendingRef: { current: false },
    runtimeSettingsUnconfirmedRef: { current: false },
    availableModels: [],
    modelPickerError: null,
    modelPickerLoading: false,
    modelPickerVisible: false,
    onSelectModel: jest.fn(),
    openModelPicker: jest.fn(() => true),
    retryModelPickerLoad: jest.fn(),
    setModelPickerVisible: jest.fn(),
  })),
}));

jest.mock('./useChatCommandPicker', () => ({
  useChatCommandPicker: jest.fn(() => ({
    closeCommandPicker: jest.fn(),
    commandPickerError: null,
    commandPickerLoading: false,
    commandPickerOptions: [],
    commandPickerTitle: 'Thinking',
    commandPickerVisible: false,
    onSelectCommandOption: jest.fn(),
    openCommandPicker: jest.fn(() => true),
    retryCommandPickerLoad: jest.fn(),
  })),
}));

jest.mock('../services/analytics/events', () => ({
  analyticsEvents: {
    chatSendTapped: jest.fn(),
    chatSlashCommandTriggered: jest.fn(),
    chatMessageQueued: jest.fn(),
    chatQueuedMessageDelivered: jest.fn(),
    chatQueuedMessageEdited: jest.fn(),
    chatQueuedMessageRemoved: jest.fn(),
    chatQueueHeld: jest.fn(),
    approvalResolved: jest.fn(),
  },
}));

function createAdapter(backendKind: BackendKind = 'openclaw', transportKind?: string) {
  const transportKinds = { openclaw: 'relay', hermes: 'relay', 'local-model': 'relay', pi: 'relay', codex: 'relay', 'claude-code': 'relay', 'deepseek-harness': 'relay' } as const;
  let promptSeq = 0;
  return {
    state: 'ready',
    capabilities: resolveCapabilities(backendKind),
    connection: {
      id: `${backendKind}-connection`,
      backendKind,
      transportKind: transportKind ?? transportKinds[backendKind],
      label: backendKind,
      createdAt: 1,
      isFreeSlot: true,
    },
    connect: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn(),
    probe: jest.fn().mockResolvedValue(true),
    listAgents: jest.fn().mockResolvedValue([]),
    listSessions: jest.fn().mockResolvedValue([]),
    loadSession: jest.fn().mockResolvedValue({ key: SESSION_KEY, messages: [], hasActiveRun: false }),
    prompt: jest.fn(async () => ({ runId: `run-${++promptSeq}` })),
    cancel: jest.fn().mockResolvedValue(undefined),
    management: {
      models: { listThinkingLevels: () => [] },
      approvals: { resolveExec: jest.fn().mockResolvedValue(undefined) },
    },
    on: jest.fn(() => jest.fn()),
  };
}

function latestAdapterHandlers() {
  const handlers = jest.mocked(useAdapterChatEvents).mock.calls.at(-1)?.[0];
  if (!handlers) throw new Error('Adapter event handlers were not registered');
  return handlers;
}

function renderController(backendKind: BackendKind = 'openclaw', adapterOverride?: ReturnType<typeof createAdapter>) {
  const adapter = adapterOverride ?? createAdapter(backendKind);
  const rendered = renderHook(() => useChatController({
    adapter: adapter as any,
    debugMode: false,
    showAgentAvatar: true,
  }));
  act(() => {
    latestAdapterHandlers().onState?.('ready');
  });
  return { ...rendered, adapter, handlers: latestAdapterHandlers };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function typeAndSend(result: { current: any }, text: string) {
  await act(async () => {
    result.current.setInput(text);
  });
  await act(async () => {
    result.current.onSend();
  });
  await flush();
}

function finishRun(handlers: () => any, runId: string, stopReason: 'end_turn' | 'cancelled' | 'error' = 'end_turn') {
  act(() => {
    handlers().onUpdate?.(mapAdapterSessionUpdate({
      type: 'run_finished',
      sessionKey: SESSION_KEY,
      runId,
      stopReason,
      ...(stopReason === 'end_turn' ? { message: { role: 'assistant', content: `Reply ${runId}` } } : {}),
    }, { now: () => 1_000 }));
  });
}

function queuedRows(result: { current: any }) {
  return result.current.listData.filter((message: any) => message.delivery);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('useChatController message queue', () => {
  let consoleErrorSpy: jest.SpyInstance;
  const mockedAnalytics = analyticsEvents as jest.Mocked<typeof analyticsEvents>;

  beforeEach(() => {
    jest.useFakeTimers();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((message?: unknown) => {
      if (typeof message === 'string' && message.includes('react-test-renderer is deprecated')) return;
    });
    jest.clearAllMocks();
    jest.mocked(useIsFocused).mockReturnValue(true);
    resetMessageQueueStore();
    for (const backend of ['openclaw', 'hermes', 'codex']) clearUncertainSends(`${backend}-connection`);
    historyMock.sessionKey = SESSION_KEY;
    historyMock.sessions = [{ key: SESSION_KEY, kind: 'direct' as const }];
    historyMock.messages = [];
    historyMock.historyLoaded = true;
    historyMock.activitySnapshot = null;
    historyMock.refreshing = false;
    historyMock.refreshingSessions = false;
    imagePickerMock.pendingImages = [];
    mockAppContext.currentAgentId = 'main';
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      type: 'WIFI' as any,
      isConnected: true,
      isInternetReachable: true,
    });
  });

  afterEach(async () => {
    await act(async () => {
      jest.runOnlyPendingTimers();
      await Promise.resolve();
    });
    jest.useRealTimers();
    consoleErrorSpy.mockRestore();
    jest.restoreAllMocks();
  });

  it.each(['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness', 'local-model'] as const)(
    'offers an editable %s starter only after restoring the empty session and never sends it',
    async backend => {
      const { result, adapter } = renderController(backend);
      expect(result.current.chooseStarter).toBeUndefined();
      await flush();
      const choose = result.current.chooseStarter;
      expect(choose).toBeDefined();
      act(() => { choose!('First draft'); choose!('Late tap'); });
      expect(result.current.input).toBe('First draft');
      expect(result.current.chooseStarter).toBeUndefined();
      act(() => result.current.setInput('Edited draft'));
      act(() => choose!('Stale tap'));
      expect(result.current.input).toBe('Edited draft');
      act(() => result.current.setInput(''));
      expect(result.current.chooseStarter).toBeDefined();
      expect(result.current.queuedMessages).toHaveLength(0);
      expect(adapter.prompt).not.toHaveBeenCalled();
    },
  );

  it('leaves a stored draft and a pending legacy recovery alone', async () => {
    jest.mocked(StorageService.getComposerDraft).mockResolvedValueOnce('Already written').mockResolvedValueOnce('Older draft');
    const { result, adapter } = renderController();
    await flush();
    expect(result.current.input).toBe('Already written');
    expect(result.current.chooseStarter).toBeUndefined();
    act(() => result.current.setInput(''));
    expect(result.current.recoverableDraft).toBe('Older draft');
    expect(result.current.chooseStarter).toBeUndefined();
    expect(adapter.prompt).not.toHaveBeenCalled();
  });

  it('protects a new attachment, a concurrent keystroke, an older page and a held outbox from starters', async () => {
    const { result, adapter, rerender } = renderController();
    await flush();
    const choose = result.current.chooseStarter!;
    imagePickerMock.pendingImages = [{ uri: 'file:///qa.png', mimeType: 'image/png', base64: 'AAAA' }];
    rerender(undefined);
    expect(result.current.chooseStarter).toBeUndefined();
    act(() => choose('Too late'));
    expect(result.current.input).toBe('');
    imagePickerMock.pendingImages = [];
    historyMock.hasMoreHistory = true;
    rerender(undefined);
    expect(result.current.chooseStarter).toBeUndefined();
    historyMock.hasMoreHistory = false;
    rerender(undefined);
    const available = result.current.chooseStarter!;
    act(() => { result.current.setInput(' '); available('Do not overwrite'); });
    expect(result.current.input).toBe(' ');
    act(() => result.current.setInput(''));
    const beforeQueue = result.current.chooseStarter!;
    const key = messageQueueScopeKey(adapter.connection.id, SESSION_KEY);
    act(() => {
      getMessageQueueStore().update(key, () => ({
        held: true, sendingId: null, items: [{ id: 'held', text: 'Mine', createdAt: 1, images: [] }],
      }));
      beforeQueue('Ignore this');
    });
    expect(result.current.input).toBe('');
    expect(result.current.chooseStarter).toBeUndefined();
    expect(result.current.queuedMessages[0]?.text).toBe('Mine');
    expect(adapter.prompt).not.toHaveBeenCalled();
  });

  it('retires the first-chat action across a session round trip', async () => {
    const { result, adapter, rerender } = renderController();
    await flush();
    const stale = result.current.chooseStarter!;
    historyMock.sessionKey = 'agent:main:other';
    rerender(undefined);
    await flush();
    historyMock.sessionKey = SESSION_KEY;
    rerender(undefined);
    await flush();
    act(() => stale('First session'));
    expect(result.current.input).toBe('');
    expect(adapter.prompt).not.toHaveBeenCalled();
  });

  it.each(['openclaw', 'hermes'] as const)('clears only the confirmed %s send failure after history recovery', async backend => {
    const { result, adapter, rerender } = renderController(backend);
    adapter.prompt.mockRejectedValueOnce(new Error('request timeout'));
    await typeAndSend(result, 'Network test');
    const local = historyMock.messages.find(m => m.role === 'user')!;
    expect(result.current.sendFailure).toBeTruthy();
    historyMock.messages = [{ ...local, id: 'unrelated-echo', idempotencyKey: 'another-key' }];
    rerender(undefined);
    expect(result.current.sendFailure).toBeTruthy();
    historyMock.messages = [{ ...local, id: 'native-echo' }];
    rerender(undefined);
    await flush();
    expect(result.current.sendFailure).toBeNull();
    expect(result.current.sendFailureDetails).toBeNull();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.listData.filter(m => m.text === 'Network test')).toHaveLength(1);
  });

  it('keeps an oversized GIF batch editable in the held outbox through the real Codex frame guard', async () => {
    const socket: Omit<WebSocketLike, 'readyState'> & { readyState: number; sent: string[] } = {
      readyState: 0, onopen: null, onmessage: null, onerror: null, onclose: null, sent: [],
      send(data) { this.sent.push(String(data)); }, close() { this.readyState = 3; },
    };
    const native = new CodexAdapter({ id: 'capacity-qa', backendKind: 'codex', transportKind: 'local', label: 'QA', createdAt: 1,
      url: 'ws://127.0.0.1:17880/v1/codex/ws', auth: { token: 'fixture-token' } }, { webSocketFactory: () => socket });
    const connected = native.connect(); socket.readyState = 1; socket.onopen?.();
    const connect = JSON.parse(socket.sent.at(-1)!);
    socket.onmessage?.({ data: JSON.stringify({ type: 'res', id: connect.id, ok: true, payload: { backend: 'codex', models: [] } }) });
    await connected;
    const proxy = createAdapter('codex');
    proxy.prompt.mockImplementation(native.prompt.bind(native) as typeof proxy.prompt);
    Object.assign(proxy, { validatePrompt: (native as any).validatePrompt?.bind(native) });
    const images = [1, 2].map(index => ({ uri: `file:///qa-${index}.gif`, mimeType: 'image/gif', base64: 'A'.repeat(4 * 1024 * 1024) }));
    imagePickerMock.pendingImages = images;
    const before = socket.sent.length;
    const { result, rerender } = renderController('codex', proxy);
    try {
      await typeAndSend(result, 'QA oversized batch');
      expect(socket.sent).toHaveLength(before);
      expect(result.current.sendFailure).toBe('Message too large to send');
      expect(result.current.listData.filter(row => row.text === 'QA oversized batch')).toHaveLength(1);
      expect(result.current.listData.find(row => row.text === 'QA oversized batch')).toMatchObject({ delivery: 'held' });
      expect(result.current.listData.some(row => row.sendUncertain)).toBe(false);
      expect(result.current.queuedMessages).toHaveLength(1);
      expect(result.current.queuedMessages[0].images).toEqual(images);
      rerender(undefined); await flush();
      expect(socket.sent).toHaveLength(before);
      act(() => { result.current.editQueuedMessage(result.current.queuedMessages[0].id); });
      expect(result.current.input).toBe('QA oversized batch');
      expect(imagePickerMock.pendingImages).toEqual(images);
    } finally { native.disconnect(); }
  });

  it.each([false, true])('holds a local rejection in its original scope without replay (switch scope: %s)', async switchScope => {
    const proxy = createAdapter('codex');
    const rejection = deferred<{ runId: string }>();
    proxy.prompt.mockReturnValueOnce(rejection.promise);
    imagePickerMock.pendingImages = [{ uri: 'file:///qa.gif', mimeType: 'image/gif', base64: 'AAAA' }];
    const { result, rerender } = renderController('codex', proxy);
    await typeAndSend(result, 'QA local rejection');
    if (switchScope) { historyMock.sessionKey = 'different-qa'; historyMock.messages = []; rerender(undefined); await flush(); }
    act(() => { result.current.setInput('new draft'); });
    await act(async () => { rejection.reject(new LocalSendRejectedError()); });
    await flush();
    expect(result.current.input).toBe('new draft');
    if (switchScope) {
      expect(result.current.listData.some(row => row.text === 'QA local rejection')).toBe(false);
      expect(result.current.sendFailure).toBeNull();
      historyMock.sessionKey = SESSION_KEY; historyMock.messages = []; rerender(undefined); await flush();
    }
    const held = result.current.listData.find(row => row.text === 'QA local rejection');
    expect(held).toMatchObject({ delivery: 'held' });
    expect(held?.sendUncertain).toBeFalsy();
    expect(result.current.queuedMessages[0].images).toEqual([{ uri: 'file:///qa.gif', mimeType: 'image/gif', base64: 'AAAA' }]);
    rerender(undefined); await flush();
    expect(proxy.prompt).toHaveBeenCalledTimes(1);
  });

  it.each(['openclaw', 'hermes', 'codex'] as const)('keeps uncertain %s socket/remote failures despite frame-like metadata', async backend => {
    const { result, adapter } = renderController(backend);
    adapter.prompt.mockRejectedValueOnce(Object.assign(new AdapterError('frame_too_large', 'remote frame refused'), { dispatchOutcome: 'not_sent' }));
    await typeAndSend(result, 'QA ambiguous remote result');
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.listData.find(row => row.text === 'QA ambiguous remote result')?.sendUncertain).toBe(true);
    expect(result.current.queuedMessages).toHaveLength(0);
    expect(result.current.sendFailure).toBe('This message may have arrived. Check the chat before sending it again.');
    expect(result.current.sendReceiptMessageId).toBe(result.current.listData.find(row => row.text === 'QA ambiguous remote result')?.id);
  });

  it('keeps a photo and its draft before sending to an explicitly text-only model', async () => {
    const base = jest.mocked(useChatModelPicker).getMockImplementation()!;
    const spy = jest.mocked(useChatModelPicker);
    spy.mockImplementation((props) => ({ ...base(props), currentModelSupportsImages: false }));
    try {
      imagePickerMock.pendingImages = [{ uri: 'file:///qa.png', mimeType: 'image/png', base64: 'AAAA' }];
      const { result, adapter } = renderController('pi');
      act(() => { result.current.setInput('Look at this photo'); });
      await act(async () => { result.current.onSend(); });
      await flush();
      expect(adapter.prompt).not.toHaveBeenCalled();
      expect(result.current.input).toBe('Look at this photo');
      expect(imagePickerMock.clearPendingImages).not.toHaveBeenCalled();
      expect(result.current.sendFailure).toBe('This model does not accept images. Choose another model or remove the photo.');
      expect(queuedRows(result)).toHaveLength(0);
    } finally { spy.mockImplementation(base); }
  });

  it.each(['openclaw', 'hermes'] as const)('%s submits the completed voice text without waiting for a draft render', async (backend) => {
    const { result, adapter } = renderController(backend);
    act(() => { result.current.setInput('stale draft'); });
    await act(async () => { result.current.setInput('complete voice text'); result.current.onSend('complete voice text'); });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.listData.some((message) => message.text === 'complete voice text')).toBe(true);
    expect(result.current.listData.some((message) => message.text === 'stale draft')).toBe(false);
  });

  it('does not clear a new live turn when a foreground history refresh finishes late', async () => {
    const refresh = deferred<void>();
    historyMock.onRefresh.mockReturnValueOnce(refresh.promise);
    jest.mocked(useIsFocused).mockReturnValue(false);
    const { result, handlers, rerender } = renderController();
    jest.mocked(useIsFocused).mockReturnValue(true);
    rerender(undefined);
    expect(historyMock.onRefresh).toHaveBeenCalled();
    await typeAndSend(result, 'Inspect');
    act(() => {
      handlers().onUpdate?.(mapAdapterSessionUpdate({ type: 'agent_message_chunk', sessionKey: SESSION_KEY, runId: 'run-1', text: 'Reading now.' }));
      handlers().onUpdate?.(mapAdapterSessionUpdate({ type: 'tool_call', sessionKey: SESSION_KEY, runId: 'run-1', toolCallId: 'read', title: 'read', kind: 'read' }));
    });
    const before = result.current.listData;
    await act(async () => { refresh.resolve(); });
    expect(result.current.listData).toEqual(before);
  });

  it.each(['openclaw', 'hermes', 'pi', 'codex', 'claude-code'] as const)(
    '%s reconciles same-socket network recovery once without changing drafts or resending', async backend => {
      const previousState = AppState.currentState; AppState.currentState = 'active';
      const pending = deferred<void>();
      historyMock.refreshCurrentSessionHistory.mockReturnValueOnce(pending.promise);
      const h = renderController(backend);
      try {
        await flush();
        act(() => { h.result.current.setInput('Unsent draft'); });
        const scrollRequest = h.result.current.scrollToBottomRequestAt;
        const before = h.result.current.listData;
        act(() => { notifyAdapterPathRecovered(h.adapter as any, 1); notifyAdapterPathRecovered(h.adapter as any, 1); });
        h.rerender(undefined);
        expect(historyMock.refreshCurrentSessionHistory).toHaveBeenCalledTimes(1);
        expect(historyMock.refreshCurrentSessionHistory).toHaveBeenCalledWith({
          afterInFlight: true, isCurrent: expect.any(Function),
        });
        await act(async () => { pending.resolve(); });
        expect(h.result.current.input).toBe('Unsent draft');
        expect(h.result.current.listData).toEqual(before);
        expect(h.result.current.scrollToBottomRequestAt).toBe(scrollRequest);
        expect(h.adapter.prompt).not.toHaveBeenCalled();
        expect(h.adapter.disconnect).not.toHaveBeenCalled();
      } finally { h.unmount(); AppState.currentState = previousState; }
    },
  );

  it('retains one newer path recovery during a slow history read, without parallel reads or duplicate-generation retries', async () => {
    const previousState = AppState.currentState; AppState.currentState = 'active';
    const first = deferred<void>(); const trailing = deferred<void>();
    historyMock.refreshCurrentSessionHistory.mockReturnValueOnce(first.promise).mockReturnValueOnce(trailing.promise);
    const h = renderController('hermes');
    try {
      act(() => { notifyAdapterPathRecovered(h.adapter as any, 1); });
      act(() => {
        notifyAdapterPathRecovered(h.adapter as any, 2);
        notifyAdapterPathRecovered(h.adapter as any, 2);
        notifyAdapterPathRecovered(h.adapter as any, 3);
      });
      expect(historyMock.refreshCurrentSessionHistory).toHaveBeenCalledTimes(1);
      await act(async () => { first.resolve(); });
      expect(historyMock.refreshCurrentSessionHistory).toHaveBeenCalledTimes(2);
      act(() => { notifyAdapterPathRecovered(h.adapter as any, 3); });
      await act(async () => { trailing.resolve(); });
      expect(historyMock.refreshCurrentSessionHistory).toHaveBeenCalledTimes(2);
      expect(h.adapter.prompt).not.toHaveBeenCalled();
    } finally { h.unmount(); AppState.currentState = previousState; }
  });

  it.each(['session', 'adapter', 'unfocused', 'unmount'] as const)(
    'cancels a delayed same-socket history read when %s changes', async change => {
      const previousState = AppState.currentState; AppState.currentState = 'active';
      const pending = deferred<void>();
      historyMock.refreshCurrentSessionHistory.mockReturnValueOnce(pending.promise);
      const adapter = createAdapter('codex');
      const h = renderHook<ReturnType<typeof useChatController>, { activeAdapter: ReturnType<typeof createAdapter> }>(({ activeAdapter }) => useChatController({
        adapter: activeAdapter as any, debugMode: false, showAgentAvatar: false,
      }), { initialProps: { activeAdapter: adapter } });
      try {
        act(() => { notifyAdapterPathRecovered(adapter as any, 1); });
        const options = historyMock.refreshCurrentSessionHistory.mock.calls.at(-1)?.[0] as unknown as { isCurrent: () => boolean };
        expect(options.isCurrent()).toBe(true);
        if (change === 'session') { historyMock.sessionKey = 'agent:main:other'; h.rerender({ activeAdapter: adapter }); }
        if (change === 'adapter') h.rerender({ activeAdapter: createAdapter('codex') });
        if (change === 'unfocused') { jest.mocked(useIsFocused).mockReturnValue(false); h.rerender({ activeAdapter: adapter }); }
        if (change === 'unmount') h.unmount();
        expect(options.isCurrent()).toBe(false);
        await act(async () => { pending.resolve(); });
        expect(adapter.prompt).not.toHaveBeenCalled();
      } finally { h.unmount(); AppState.currentState = previousState; }
    },
  );

  it.each(['openclaw', 'hermes', 'pi', 'codex', 'claude-code'] as const)(
    '%s refreshes foreground history through renders before and during its health probe', async backend => {
      const subscribers = new Set<(state: AppStateStatus) => void>();
      const previousState = AppState.currentState;
      AppState.currentState = 'active';
      jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
        subscribers.add(listener);
        return { remove: () => { subscribers.delete(listener); } };
      });
      const emit = (state: AppStateStatus) => act(() => {
        AppState.currentState = state;
        for (const listener of [...subscribers]) listener(state);
      });
      const historyHook = jest.mocked(useChatHistoryState);
      const original = historyHook.getMockImplementation()!;
      const firstRefresh = jest.fn().mockResolvedValue(undefined);
      const latestRefresh = jest.fn().mockResolvedValue(undefined);
      let refresh = firstRefresh;
      // Real history hooks return a fresh object, and callbacks can change as
      // cache/session state updates. A stable singleton mock hid this defect.
      historyHook.mockImplementation(() => ({ ...historyMock, onRefresh: refresh }) as any);
      let unmount: (() => void) | undefined;
      try {
        const health = deferred<boolean>();
        const adapter = createAdapter(backend);
        adapter.probe.mockReturnValue(health.promise);
        const rendered = renderController(backend, adapter);
        unmount = rendered.unmount;
        await flush();
        emit('background');
        act(() => { jest.advanceTimersByTime(5_000); });
        emit('active');
        act(() => { rendered.result.current.setInput('Keep this draft'); });
        rendered.rerender(undefined);
        await act(async () => { jest.advanceTimersByTime(800); await Promise.resolve(); });
        expect(adapter.probe).toHaveBeenCalledTimes(1);
        expect(firstRefresh).not.toHaveBeenCalled();
        refresh = latestRefresh;
        rendered.rerender(undefined);
        await act(async () => { health.resolve(true); await Promise.resolve(); });
        await flush();
        expect(latestRefresh).toHaveBeenCalledTimes(1);
        expect(firstRefresh).not.toHaveBeenCalled();
        expect(rendered.result.current.input).toBe('Keep this draft');
        expect(adapter.prompt).not.toHaveBeenCalled();
      } finally {
        unmount?.();
        historyHook.mockImplementation(original);
        AppState.currentState = previousState;
      }
    },
  );

  it.each(['session', 'adapter', 'background', 'unmount', 'failed-health'] as const)(
    'does not commit a pending foreground refresh after %s changes', async change => {
      const subscribers = new Set<(state: AppStateStatus) => void>();
      const previousState = AppState.currentState;
      AppState.currentState = 'active';
      jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
        subscribers.add(listener);
        return { remove: () => { subscribers.delete(listener); } };
      });
      const emit = (state: AppStateStatus) => act(() => {
        AppState.currentState = state;
        for (const listener of [...subscribers]) listener(state);
      });
      const health = deferred<boolean>();
      const adapter = createAdapter('codex');
      adapter.probe.mockReturnValue(health.promise);
      const { rerender, unmount } = renderHook<ReturnType<typeof useChatController>, { activeAdapter: ReturnType<typeof createAdapter> }>(({ activeAdapter }) => useChatController({
        adapter: activeAdapter as any, debugMode: false, showAgentAvatar: false,
      }), { initialProps: { activeAdapter: adapter } });
      try {
        act(() => { latestAdapterHandlers().onState?.('ready'); });
        await flush();
        emit('background');
        act(() => { jest.advanceTimersByTime(5_000); });
        emit('active');
        await act(async () => { jest.advanceTimersByTime(800); await Promise.resolve(); });
        expect(adapter.probe).toHaveBeenCalledTimes(1);
        historyMock.onRefresh.mockClear();
        if (change === 'session') {
          historyMock.sessionKey = 'agent:main:other';
          rerender({ activeAdapter: adapter });
        } else if (change === 'adapter') rerender({ activeAdapter: createAdapter('codex') });
        else if (change === 'background') emit('background');
        else if (change === 'unmount') unmount();
        else rerender({ activeAdapter: adapter });
        await act(async () => { health.resolve(change !== 'failed-health'); await Promise.resolve(); });
        await flush();
        expect(historyMock.onRefresh).not.toHaveBeenCalled();
        expect(adapter.prompt).not.toHaveBeenCalled();
      } finally {
        unmount();
        AppState.currentState = previousState;
      }
    },
  );

  it.each(['openclaw', 'hermes'] as const)('keeps the current %s turn after a user echo followed by stale history', async (backend) => {
    const { result, handlers, rerender } = renderController(backend);
    const older = [
      { id: 'old-user', role: 'user', text: 'Previous question', timestampMs: Date.now() - 2000 },
      { id: 'old-answer', role: 'assistant', text: 'Previous answer', timestampMs: Date.now() - 1000 },
    ];
    historyMock.messages = older;
    rerender(undefined);
    await typeAndSend(result, 'Current question');
    const sent = historyMock.messages.at(-1)!;
    const reconcile = (messages: any[]) => act(() => {
      handlers().onUpdate?.({ type: 'history_reconciled', sessionKey: SESSION_KEY,
        history: { key: SESSION_KEY, messages: [], hasActiveRun: true }, hasActiveRun: true, messages });
    });
    reconcile([...older, { ...sent, id: 'server-user', renderKey: undefined }]);
    rerender(undefined);
    const thinkingKey = result.current.listData.find(message => message.streaming)?.renderKey;
    reconcile(older);
    rerender(undefined);
    expect(result.current.listData.slice().reverse().map(message => message.text))
      .toEqual(['Previous question', 'Previous answer', 'Current question', '']);
    expect(result.current.listData.find(message => message.streaming)?.renderKey).toBe(thinkingKey);
    act(() => handlers().onUpdate?.(mapAdapterSessionUpdate({ type: 'agent_message_chunk',
      sessionKey: SESSION_KEY, runId: 'run-1', text: 'Current answer streaming',
      textMode: backend === 'openclaw' ? 'snapshot' : 'delta' })));
    expect(result.current.listData.slice().reverse().map(message => message.text))
      .toEqual(['Previous question', 'Previous answer', 'Current question', 'Current answer streaming']);
    expect(result.current.listData.find(message => message.text === 'Current question')?.renderKey).toBe(sent.renderKey);
    expect(result.current.listData.find(message => message.id === 'old-answer')?.streaming).not.toBe(true);
  });

  it.each(['openclaw', 'hermes', 'pi', 'codex', 'claude-code'] as const)('removes the %s waiting row when recovery finds a completed reply without a live final event', async (backend) => {
    const { result, rerender } = renderController(backend);
    await typeAndSend(result, 'Remember amber harbor');
    expect(result.current.listData.some(message => message.streaming && !message.text)).toBe(true);
    const completed = [...historyMock.messages, { id: 'native-answer', role: 'assistant', text: 'READY', timestampMs: Date.now() }];
    // A history render still sees the remembered run. Its activity effect then
    // clears the run ref without changing the history array or stream text.
    historyMock.messages = completed;
    historyMock.activitySnapshot = { key: SESSION_KEY, messages: [], hasActiveRun: true,
      activeRun: { runId: 'run-1', text: '', startedAtMs: Date.now() }, requestedAtMs: Date.now() + 1 };
    rerender(undefined);
    await flush();
    historyMock.activitySnapshot = { key: SESSION_KEY, messages: [], hasActiveRun: false, requestedAtMs: Date.now() + 1 };
    rerender(undefined);
    expect(result.current.isSending).toBe(false);
    expect(result.current.activeRunId).toBeNull();
    expect(result.current.listData.some(message => message.streaming)).toBe(false);
    expect(result.current.listData.filter(message => message.role === 'assistant').map(message => message.text)).toEqual(['READY']);
  });

  it.each(['openclaw', 'hermes'] as const)('keeps a recovered %s tool run stable through a minute without text events', async (backend) => {
    const { result, adapter, rerender } = renderController(backend);
    const text = 'Checking the configured provider.';
    historyMock.messages = [
      { id: 'u', role: 'user', text: 'Inspect', timestampMs: Date.now() - 2000 },
      { id: 'a', role: 'assistant', text, timestampMs: Date.now() - 1000 },
      { id: 'toolcall_a', role: 'tool', text: '', toolName: 'exec', toolStatus: 'running' },
    ];
    const snapshot = { key: SESSION_KEY, messages: [], hasActiveRun: true,
      activeRun: { runId: 'recovered', text, startedAtMs: Date.now() - 2000 }, requestedAtMs: Date.now() };
    adapter.loadSession.mockResolvedValue(snapshot);
    historyMock.activitySnapshot = snapshot;
    rerender(undefined);
    const rows = result.current.listData.map(row => [row.renderKey ?? row.id, row.text, row.streaming]);
    for (let tick = 0; tick < 15; tick++) {
      await act(async () => { jest.advanceTimersByTime(4000); await Promise.resolve(); });
      expect(result.current.isSending).toBe(true);
      expect(result.current.listData.map(row => [row.renderKey ?? row.id, row.text, row.streaming])).toEqual(rows);
    }
    expect(adapter.disconnect).not.toHaveBeenCalled();
    adapter.loadSession.mockResolvedValue({ key: SESSION_KEY, hasActiveRun: false,
      messages: [{ id: 'done', role: 'assistant', text: 'Done.', timestampMs: Date.now() }] } as any);
    for (let tick = 0; tick < 5; tick++) {
      await act(async () => { jest.advanceTimersByTime(4000); await Promise.resolve(); });
    }
    expect(result.current.isSending).toBe(false);
    expect(historyMock.reconcileLatestAssistantFromHistory).toHaveBeenCalledTimes(1);
  });

  it.each(['openclaw', 'hermes'] as const)('keeps a sent %s run and its rows through a quiet tool while the backend reports it active', async (backend) => {
    const { result, adapter, handlers } = renderController(backend);
    adapter.loadSession.mockResolvedValue({ key: SESSION_KEY, messages: [], hasActiveRun: true });
    await typeAndSend(result, 'Build it');
    act(() => {
      handlers().onUpdate?.(mapAdapterSessionUpdate({ type: 'agent_message_chunk', sessionKey: SESSION_KEY, runId: 'run-1',
        text: 'Running the build.', textMode: backend === 'openclaw' ? 'snapshot' : 'delta' } as any));
      handlers().onUpdate?.(mapAdapterSessionUpdate({ type: 'tool_call', sessionKey: SESSION_KEY, runId: 'run-1',
        toolCallId: 'build', title: 'bash', kind: 'bash' }));
    });
    const rows = result.current.listData.map(row => [row.renderKey ?? row.id, row.text, row.streaming, row.toolStatus]);
    expect(rows.some(([, , , status]) => status === 'running')).toBe(true);
    // Two quiet minutes: the watchdog confirms the run instead of a silence timer ending it.
    for (let tick = 0; tick < 30; tick++) {
      await act(async () => { jest.advanceTimersByTime(4000); await Promise.resolve(); });
      expect(result.current.isSending).toBe(true);
      expect(result.current.listData.map(row => [row.renderKey ?? row.id, row.text, row.streaming, row.toolStatus])).toEqual(rows);
    }
    expect(adapter.loadSession).toHaveBeenCalled();
    expect(adapter.disconnect).not.toHaveBeenCalled();
  });

  it.each((['openclaw', 'hermes', 'pi', 'codex', 'claude-code'] as const).flatMap(backend =>
    (['pending', 'failed', 'unknown'] as const).map(outcome => [backend, outcome] as const),
  ))('preserves %s live text and tools when quiet-run verification is %s', async (backend, outcome) => {
    const { result, adapter, handlers } = renderController(backend);
    if (outcome === 'pending') adapter.loadSession.mockImplementation(() => new Promise(() => {}));
    else if (outcome === 'failed') adapter.loadSession.mockRejectedValue(new Error('Connection unavailable'));
    else adapter.loadSession.mockResolvedValue({ key: SESSION_KEY, messages: [] } as any);
    await typeAndSend(result, 'Run the long task once');
    act(() => {
      handlers().onUpdate?.(mapAdapterSessionUpdate({ type: 'agent_message_chunk', sessionKey: SESSION_KEY, runId: 'run-1',
        text: 'The task is running.', textMode: backend === 'openclaw' ? 'snapshot' : 'delta' } as any));
      handlers().onUpdate?.(mapAdapterSessionUpdate({ type: 'tool_call', sessionKey: SESSION_KEY, runId: 'run-1',
        toolCallId: 'long-task', title: 'bash', kind: 'bash' }));
    });
    const rows = result.current.listData.map(row => [row.renderKey ?? row.id, row.text, row.streaming, row.toolStatus]);
    for (let tick = 0; tick < 30; tick++) {
      await act(async () => { jest.advanceTimersByTime(4000); await Promise.resolve(); });
      expect(result.current.isSending).toBe(true);
      expect(result.current.activeRunId).toBe('run-1');
      expect(result.current.listData.map(row => [row.renderKey ?? row.id, row.text, row.streaming, row.toolStatus])).toEqual(rows);
    }
    expect(adapter.loadSession).toHaveBeenCalled();
    // Recovery must never re-execute a task whose dispatch already succeeded.
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    finishRun(handlers, 'run-1');
    expect(result.current.isSending).toBe(false);
    await act(async () => { jest.advanceTimersByTime(24_000); await Promise.resolve(); });
    expect(result.current.isSending).toBe(false);
  });

  it('still ends a silent sent run that the backend no longer reports', async () => {
    const { result, adapter } = renderController('hermes');
    adapter.loadSession.mockResolvedValue({ key: SESSION_KEY, messages: [], hasActiveRun: false });
    await typeAndSend(result, 'Hello');
    expect(result.current.isSending).toBe(true);
    for (let tick = 0; tick < 8; tick++) {
      await act(async () => { jest.advanceTimersByTime(4000); await Promise.resolve(); });
    }
    expect(result.current.isSending).toBe(false);
  });

  it('does not restart quiet-run verification when a pending read resolves after unmount', async () => {
    const { result, adapter, unmount } = renderController('codex');
    const read = deferred<any>();
    adapter.loadSession.mockReturnValue(read.promise);
    await typeAndSend(result, 'Run once');
    await act(async () => { jest.advanceTimersByTime(20_000); await Promise.resolve(); });
    expect(adapter.loadSession).toHaveBeenCalled();
    unmount();
    const timers = jest.spyOn(global, 'setTimeout');
    const calls = adapter.loadSession.mock.calls.length;
    await act(async () => { read.resolve({ key: SESSION_KEY, messages: [], hasActiveRun: true }); await Promise.resolve(); });
    expect(timers.mock.calls.some(([, delay]) => delay === 22_000)).toBe(false);
    await act(async () => { jest.advanceTimersByTime(60_000); await Promise.resolve(); });
    expect(adapter.loadSession).toHaveBeenCalledTimes(calls);
  });

  it.each([false, true])('commits an attachment-only final without retaining its streamed delivery path (tools=%s)', async withTool => {
    const { result, handlers } = renderController('openclaw');
    await typeAndSend(result, 'Attach image');
    const emit = (event: any) => handlers().onUpdate?.(mapAdapterSessionUpdate({ sessionKey: SESSION_KEY, runId: 'run-1', ...event }));
    act(() => {
      if (withTool) { emit({ type: 'tool_call', toolCallId: 'a', title: 'image', kind: 'image' }); emit({ type: 'tool_call_update', toolCallId: 'a', status: 'success' }); }
      emit({ type: 'agent_message_chunk', text: 'MEDIA: /tmp/private.png' });
      emit({ type: 'run_finished', stopReason: 'end_turn', message: { role: 'assistant', content: '', attachments: [{ type: 'image', mimeType: 'image/png', artifactId: 'managed-image' }] } });
    });
    expect(result.current.listData.filter(message => message.artifactAttachments?.length)).toHaveLength(1);
    expect(result.current.listData.some(message => message.text.includes('MEDIA:'))).toBe(false);
  });

  it.each(['openclaw', 'hermes'] as const)('keeps %s text/tool boundaries through a batched final event and history refresh', async (backend) => {
    const { result, handlers, rerender } = renderController(backend);
    await typeAndSend(result, 'Inspect');
    const user = result.current.listData.find(message => message.role === 'user')!;
    const emit = (event: any) => handlers().onUpdate?.(mapAdapterSessionUpdate({ sessionKey: SESSION_KEY, runId: 'run-1', ...event }));
    act(() => {
      emit({ type: 'agent_message_chunk', text: 'First paragraph.' });
      emit({ type: 'tool_call', toolCallId: 'a', title: 'read', kind: 'read' });
      emit({ type: 'tool_call_update', toolCallId: 'a', status: 'success' });
      emit({ type: 'tool_call', toolCallId: 'b', title: 'read', kind: 'read' });
      emit({ type: 'tool_call_update', toolCallId: 'b', status: 'success' });
      emit({ type: 'agent_message_chunk', text: 'Second paragraph.' });
      emit({ type: 'tool_call', toolCallId: 'c', title: 'read', kind: 'read' });
      emit({ type: 'tool_call_update', toolCallId: 'c', status: 'success' });
      emit({ type: 'agent_message_chunk', text: 'Final answer.' });
    });
    const before = [...result.current.listData].reverse();
    expect(before.map(message => message.text)).toEqual(['Inspect', 'First paragraph.', '', '', 'Second paragraph.', '', 'Final answer.']);
    act(() => {
      emit({ type: 'run_finished', stopReason: 'end_turn', message: { role: 'assistant', content: 'First paragraph.\nSecond paragraph.\nFinal answer.' } });
    });
    const finished = [...result.current.listData].reverse();
    expect(finished.map(message => message.text)).toEqual(before.map(message => message.text));
    expect(finished.map(message => message.renderKey ?? message.id)).toEqual(before.map(message => message.renderKey ?? message.id));
    // An aggregate final payload/history snapshot must not collapse the shown rows.
    act(() => handlers().onUpdate?.({ type: 'history_reconciled', sessionKey: SESSION_KEY,
      history: { key: SESSION_KEY, messages: [], hasActiveRun: false }, hasActiveRun: false,
      messages: [{ ...user, id: 'server-user' },
        { id: 'server-answer', role: 'assistant', text: 'First paragraph.\nSecond paragraph.\nFinal answer.' },
        ...finished.filter(message => message.role === 'tool')],
    }));
    expect([...result.current.listData].reverse().map(message => message.text)).toEqual(before.map(message => message.text));
  });

  it.each(['openclaw', 'hermes'] as const)('renders %s multi-tool wire text once during streaming, history refresh and completion', async (backend) => {
    const { result, handlers, rerender } = renderController(backend);
    await typeAndSend(result, 'Inspect');
    const user = result.current.listData.find(message => message.role === 'user')!;
    const emit = (event: any) => handlers().onUpdate?.(mapAdapterSessionUpdate({ sessionKey: SESSION_KEY, runId: 'run-1', ...event }));
    const paragraphs = ['Checking the configuration.', 'Checking the provider.', 'Checking the credentials.'];
    let accumulated = '';
    for (const [index, text] of paragraphs.entries()) {
      act(() => {
        // OpenClaw chat.message.content is a run snapshot; Hermes sends a delta.
        accumulated += text;
        emit({ type: 'agent_message_chunk', text: backend === 'openclaw' ? accumulated : text,
          textMode: backend === 'openclaw' ? 'snapshot' : 'delta' });
      });
      expect([...result.current.listData].reverse().filter(row => row.role === 'assistant' && row.text).map(row => row.text))
        .toEqual(paragraphs.slice(0, index + 1));
      act(() => {
        emit({ type: 'tool_call', toolCallId: `tool-${index}`, title: 'read', kind: 'read' });
        emit({ type: 'tool_call_update', toolCallId: `tool-${index}`, status: 'success' });
      });
    }
    const remote = [user, ...paragraphs.flatMap((text, index) => [
      { id: `server-${index}`, role: 'assistant' as const, text },
      { id: `toolcall_tool-${index}`, role: 'tool' as const, text: '', toolName: 'read', toolStatus: 'success' as const },
    ])];
    act(() => handlers().onUpdate?.({ type: 'history_reconciled', sessionKey: SESSION_KEY,
      history: { key: SESSION_KEY, messages: [], hasActiveRun: true }, hasActiveRun: true, messages: remote }));
    rerender(undefined);
    expect([...result.current.listData].reverse().filter(row => row.role === 'assistant' && row.text).map(row => row.text)).toEqual(paragraphs);
    act(() => {
      emit({ type: 'agent_message_chunk', text: backend === 'openclaw' ? `${accumulated}Done.` : 'Done.',
        textMode: backend === 'openclaw' ? 'snapshot' : 'delta' });
      emit({ type: 'run_finished', stopReason: 'end_turn', message: { role: 'assistant', content: `${accumulated}Done.` } });
    });
    const expected = ['Inspect', ...paragraphs.flatMap(text => [text, '']), 'Done.'];
    expect([...result.current.listData].reverse().map(row => row.text)).toEqual(expected);
    act(() => handlers().onUpdate?.({ type: 'history_reconciled', sessionKey: SESSION_KEY,
      history: { key: SESSION_KEY, messages: [], hasActiveRun: false }, hasActiveRun: false,
      messages: [...remote, { id: 'server-final', role: 'assistant', text: 'Done.' }] }));
    rerender(undefined);
    expect([...result.current.listData].reverse().map(row => row.text)).toEqual(expected);
  });

  it('keeps repeated Hermes delta tokens and words verbatim', async () => {
    const { result, handlers } = renderController('hermes');
    await typeAndSend(result, 'Repeat');
    jest.setSystemTime(Date.now() + 1_000);
    act(() => {
      for (const text of ['ha', 'ha', ' ha', ' ha']) handlers().onUpdate?.(mapAdapterSessionUpdate({
        type: 'agent_message_chunk', sessionKey: SESSION_KEY, runId: 'run-1', text, textMode: 'delta',
      } as any));
    });
    expect(result.current.listData.find(row => row.id === 'streaming')?.text).toBe('haha ha ha');
  });

  it.each(['cancelled', 'error'] as const)('preserves snapshot paragraphs and tool order on %s', async (stopReason) => {
    const { result, handlers } = renderController();
    await typeAndSend(result, 'Inspect');
    const emit = (event: any) => handlers().onUpdate?.(mapAdapterSessionUpdate({ sessionKey: SESSION_KEY, runId: 'run-1', ...event }));
    act(() => {
      emit({ type: 'agent_message_chunk', text: 'Checking the files.', textMode: 'snapshot' });
      emit({ type: 'tool_call', toolCallId: 'a', title: 'read', kind: 'read' });
      emit({ type: 'agent_message_chunk', text: 'Checking the files.', textMode: 'snapshot' });
      emit({ type: 'agent_message_chunk', text: 'Checking the files.Found the issue.', textMode: 'snapshot' });
      // A replayed tool start must not commit the next paragraph again.
      emit({ type: 'tool_call', toolCallId: 'a', title: 'read', kind: 'read' });
      emit({ type: 'run_finished', stopReason });
    });
    expect([...result.current.listData].reverse().filter(row => row.role !== 'system').map(row => row.text))
      .toEqual(['Inspect', 'Checking the files.', '', 'Found the issue.']);
    expect(result.current.isSending).toBe(false);
  });

  it('replaces a corrected OpenClaw snapshot instead of concatenating two drafts', async () => {
    const { result, handlers } = renderController();
    await typeAndSend(result, 'Inspect');
    act(() => {
      for (const text of ['The preliminary answer is incorrect.', 'Corrected answer.']) handlers().onUpdate?.(mapAdapterSessionUpdate({
        type: 'agent_message_chunk', sessionKey: SESSION_KEY, runId: 'run-1', text, textMode: 'snapshot',
      }));
    });
    expect(result.current.listData.find(row => row.id === 'streaming')?.text).toBe('Corrected answer.');
  });

  it.each(['openclaw', 'hermes'] as const)(
    '%s immediately shows one pending bubble before network or backend health resolves',
    async (backendKind) => {
      const network = deferred<Awaited<ReturnType<typeof Network.getNetworkStateAsync>>>();
      const health = deferred<boolean>();
      jest.mocked(Network.getNetworkStateAsync).mockReturnValueOnce(network.promise);
      const { result, adapter, handlers } = renderController(backendKind);
      // Expire the existing 3s health window without changing its policy.
      jest.setSystemTime(Date.now() + 4_000);
      adapter.probe.mockReturnValueOnce(health.promise);
      act(() => { result.current.setInput('instant'); });
      const send = result.current.onSend;
      act(() => { send(); send(); });

      expect(result.current.input).toBe('');
      expect(result.current.listData[0]).toMatchObject({ text: 'instant', delivery: 'sending' });
      expect(result.current.queuedMessages).toHaveLength(1);
      const id = result.current.queuedMessages[0].id;
      const pending = result.current.listData[0];
      const scrollRequest = result.current.scrollToBottomRequestAt;
      expect(result.current.isSending).toBe(false);
      expect(adapter.prompt).not.toHaveBeenCalled();
      expect(adapter.probe).not.toHaveBeenCalled();
      await act(async () => {
        network.resolve({ type: 'WIFI' as any, isConnected: true, isInternetReachable: true });
      });
      expect(adapter.probe).toHaveBeenCalledWith(1500);
      expect(adapter.prompt).not.toHaveBeenCalled();
      act(() => { result.current.setInput('next draft'); });
      await act(async () => { health.resolve(true); });
      expect(adapter.prompt).toHaveBeenCalledTimes(1);
      expect(result.current.input).toBe('next draft');
      expect(result.current.queuedMessages).toHaveLength(0);
      expect(result.current.listData.filter((message) => message.id === id)).toHaveLength(1);
      expect(result.current.listData.find((message) => message.id === id)).toMatchObject({
        renderKey: pending.renderKey, timestampMs: pending.timestampMs, text: pending.text,
      });
      expect(result.current.listData.find((message) => message.id === id)?.delivery).toBeUndefined();
      expect(result.current.scrollToBottomRequestAt).toBe(scrollRequest);
      const replyKey = result.current.listData.find(message => message.id === 'streaming')?.renderKey;
      expect(replyKey).toBeTruthy();
      finishRun(handlers, 'run-1');
      expect(result.current.listData.find(message => message.role === 'assistant')?.renderKey).toBe(replyKey);
    },
  );

  it.each((['openclaw', 'hermes'] as const).flatMap((backend) =>
    ['relay', 'local', 'tailscale', 'cloudflare', 'custom'].map((transport) => ({ backend, transport })),
  ))('preserves failed preflight and explicit retry for $backend over $transport', async ({ backend, transport }) => {
    const adapter = createAdapter(backend, transport);
    const { result, rerender } = renderController(backend, adapter);
    jest.setSystemTime(Date.now() + 4_000);
    adapter.probe.mockResolvedValueOnce(false);
    await typeAndSend(result, 'keep me');
    expect(adapter.prompt).not.toHaveBeenCalled();
    expect(result.current.input).toBe('');
    expect(result.current.listData[0]).toMatchObject({ text: 'keep me', delivery: 'held' });
    const id = result.current.queuedMessages[0].id;
    expect(result.current.heldFailureId).toBe(id);
    rerender(undefined);
    await flush();
    expect(adapter.probe).toHaveBeenCalledTimes(1);
    await act(async () => { result.current.sendQueuedMessageNow(id); });
    expect(result.current.heldFailureId).toBeUndefined();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.listData.filter((message) => message.text === 'keep me')).toHaveLength(1);
    expect(result.current.listData.find((message) => message.id === id)?.sendUncertain).toBeUndefined();
  });

  it('keeps image preparation behind the bubble without overwriting the next draft attachments', async () => {
    const preparation = deferred<Awaited<ReturnType<typeof imagePreparation.preparePendingImagesForSend>>>();
    jest.spyOn(imagePreparation, 'preparePendingImagesForSend').mockReturnValueOnce(preparation.promise);
    const original = { uri: 'file:///original.png', base64: 'AAA', mimeType: 'image/png', width: 400, height: 300 };
    imagePickerMock.pendingImages = [original];
    const { result, adapter } = renderController();
    await typeAndSend(result, 'photo');
    expect(result.current.input).toBe('');
    expect(imagePickerMock.pendingImages).toEqual([]);
    expect(result.current.listData[0]).toMatchObject({ text: 'photo', imageUris: [original.uri], delivery: 'sending' });
    expect(adapter.prompt).not.toHaveBeenCalled();

    const next = { uri: 'file:///next.png', base64: 'BBB', mimeType: 'image/png' };
    imagePickerMock.pendingImages = [next];
    act(() => { result.current.setInput('next'); });
    await act(async () => {
      preparation.resolve({ changed: true, images: [{ ...original, uri: 'file:///compressed.jpg', width: 200, height: 150, base64: 'CCC' }] });
    });
    expect(adapter.prompt).toHaveBeenCalledWith(SESSION_KEY, expect.objectContaining({
      attachments: [expect.objectContaining({ content: 'CCC' })],
    }));
    expect(result.current.listData.find(message => message.role === 'user')).toMatchObject({ imageUris: [original.uri], imageMetas: [{ uri: original.uri, width: 400, height: 300 }] });
    expect(result.current.input).toBe('next');
    expect(imagePickerMock.pendingImages).toEqual([next]);
  });

  it.each(['openclaw', 'hermes'] as const)('does not claim a local file failure after dispatching a %s attachment', async backend => {
    imagePickerMock.pendingImages = [{ uri: 'file:///picnic.pdf', base64: 'QUJD', mimeType: 'application/pdf' }];
    const { result, adapter } = renderController(backend);
    adapter.prompt.mockRejectedValueOnce(new Error('file unavailable'));
    await typeAndSend(result, 'document');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.sendFailure).toBe('This message may have arrived. Check the chat before sending it again.');
    expect(result.current.sendFailureDetails).toBe('file unavailable');
    expect(result.current.sendReceiptMessageId).toBe(result.current.listData.find(message => message.role === 'user')!.id);
    expect(result.current.queuedMessages).toHaveLength(0);
  });

  it('holds an unreadable attachment for editing without creating a run or losing the message', async () => {
    jest.spyOn(imagePreparation, 'preparePendingImagesForSend').mockRejectedValueOnce(new Error('file unavailable'));
    imagePickerMock.pendingImages = [{ uri: 'file:///missing.pdf', base64: '', mimeType: 'application/pdf' }];
    const { result, adapter } = renderController();
    await typeAndSend(result, 'document');
    expect(adapter.prompt).not.toHaveBeenCalled();
    expect(result.current.isSending).toBe(false);
    expect(result.current.listData[0]).toMatchObject({ text: 'document', delivery: 'held' });
    expect(result.current.sendFailure).toBe('Not sent · Unable to attach file');
    expect(result.current.sendFailureDetails).toBe('file unavailable');
    expect(result.current.sendReceiptMessageId).toBeUndefined();
    await typeAndSend(result, 'Separate question');
    act(() => result.current.queueReview!.cancel());
    expect(result.current.sendFailure).toBe('Not sent · Unable to attach file');
    expect(result.current.sendFailureDetails).toBe('file unavailable');
    expect(adapter.prompt).not.toHaveBeenCalled();
    act(() => { result.current.setInput(''); });
    act(() => { result.current.editQueuedMessage(result.current.queuedMessages[0].id); });
    expect(result.current.sendFailure).toBeNull();
    expect(result.current.sendFailureDetails).toBeNull();
    expect(result.current.input).toBe('document');
    expect(imagePickerMock.pendingImages[0].uri).toBe('file:///missing.pdf');
  });

  it.each(['session', 'adapter', 'unmount'] as const)(
    'retires an in-flight preflight after %s changes and keeps the source bubble recoverable',
    async (change) => {
      const health = deferred<boolean>();
      const adapter = createAdapter();
      adapter.probe.mockReturnValueOnce(health.promise);
      const { result, rerender, unmount } = renderHook(({ activeAdapter }: { activeAdapter: ReturnType<typeof createAdapter> }) => useChatController({
        adapter: activeAdapter as any, debugMode: false, showAgentAvatar: true,
      }), { initialProps: { activeAdapter: adapter } });
      await typeAndSend(result, 'source');
      expect(adapter.probe).toHaveBeenCalledTimes(1);
      const replacement = createAdapter('hermes');
      if (change === 'session') {
        historyMock.sessionKey = 'agent:main:other';
        rerender({ activeAdapter: adapter });
        act(() => { result.current.setInput('other draft'); });
      } else if (change === 'adapter') {
        rerender({ activeAdapter: replacement });
        act(() => { result.current.setInput('other draft'); });
      } else unmount();
      await act(async () => { health.resolve(true); });
      expect(adapter.prompt).not.toHaveBeenCalled();
      expect(replacement.prompt).not.toHaveBeenCalled();
      const source = getMessageQueueStore().read(messageQueueScopeKey(adapter.connection.id, SESSION_KEY));
      expect(source.held).toBe(true);
      expect(source.items).toHaveLength(1);
      if (change !== 'unmount') {
        expect(result.current.input).toBe('other draft');
        expect(result.current.sendFailure).toBeNull();
        expect(result.current.listData.some((message) => message.text === 'source')).toBe(false);
      }
    },
  );

  it('does not send a local bubble removed during preflight', async () => {
    const health = deferred<boolean>();
    const { result, adapter } = renderController();
    jest.setSystemTime(Date.now() + 4_000);
    adapter.probe.mockReturnValueOnce(health.promise);
    await typeAndSend(result, 'removed');
    act(() => { result.current.removeQueuedMessage(result.current.queuedMessages[0].id); });
    await act(async () => { health.resolve(true); });
    expect(adapter.prompt).not.toHaveBeenCalled();
    expect(result.current.queuedMessages).toHaveLength(0);
  });

  it('closes only the preflight notice and retires late menu actions on a session round trip', async () => {
    const { result, adapter, rerender } = renderController();
    jest.setSystemTime(Date.now() + 4_000);
    adapter.probe.mockResolvedValueOnce(false);
    await typeAndSend(result, 'keep this');
    const before = result.current;
    const id = before.queuedMessages[0].id;
    expect(before.heldFailureId).toBe(id);
    act(() => { before.clearSendFailure(); });
    expect(result.current.sendFailure).toBeNull();
    expect(result.current.heldFailureId).toBeUndefined();
    expect(result.current.queuedMessages[0].id).toBe(id);
    historyMock.sessionKey = 'agent:main:other';
    rerender(undefined);
    await flush();
    historyMock.sessionKey = SESSION_KEY;
    rerender(undefined);
    await flush();
    act(() => {
      result.current.setInput('next draft');
      before.editQueuedMessage(id);
      before.sendQueuedMessageNow(id);
      before.removeQueuedMessage(id);
    });
    expect(result.current.input).toBe('next draft');
    expect(result.current.queuedMessages[0].id).toBe(id);
    expect(result.current.queueHeld).toBe(true);
    expect(adapter.prompt).not.toHaveBeenCalled();
  });

  it.each(['openclaw', 'hermes', 'local-model'] as const)('never automatically replays an unacknowledged %s prompt', async (backend) => {
    const acknowledgement = deferred<{ runId: string }>();
    const { result, adapter, rerender } = renderController(backend);
    adapter.prompt.mockReturnValueOnce(acknowledgement.promise);
    await typeAndSend(result, 'receipt may be lost');
    const id = result.current.listData.find((message) => message.role === 'user')!.id;
    expect(result.current.unconfirmedMessageIds.has(id)).toBe(true);
    expect(result.current.queuedMessages).toHaveLength(0);
    act(() => { result.current.setInput('next draft'); });
    await act(async () => { acknowledgement.reject(new Error('socket closed')); });
    rerender(undefined);
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.input).toBe('next draft');
    expect(result.current.listData.filter((message) => message.text === 'receipt may be lost')).toHaveLength(1);
    expect(result.current.listData.find((message) => message.id === id)).toMatchObject({ sendUncertain: true });
    expect(result.current.sendReceiptMessageId).toBe(id);
    expect(result.current.sendFailure).toBe('This message may have arrived. Check the chat before sending it again.');
    expect(result.current.heldFailureId).toBeUndefined();
    expect(result.current.queuedMessages).toHaveLength(0);
  });

  it.each(['codex', 'claude-code', 'pi', 'deepseek-harness'] as const)('explains a durable %s receipt without claiming native execution or replaying it', async backend => {
    const adapter = Object.assign(createAdapter(backend), {
      getPromptStatus: jest.fn().mockResolvedValue({ status: 'recorded', runId: 'recorded-only' }),
    });
    const { result } = renderController(backend, adapter);
    const acknowledgement = deferred<{ runId: string }>();
    adapter.prompt.mockReturnValueOnce(acknowledgement.promise);
    await typeAndSend(result, 'receipt uncertainty');
    await typeAndSend(result, 'hold this next message');
    await act(async () => { acknowledgement.reject(new Error('acknowledgement lost')); });
    await flush();
    const sent = historyMock.messages.find(message => message.role === 'user')!;
    expect(adapter.getPromptStatus).toHaveBeenCalledWith(SESSION_KEY, sent.idempotencyKey);
    expect(result.current.sendFailure).toBe('Your computer received this message. It’s unclear whether the Agent started working on it. Check progress before sending again.');
    expect(result.current.listData.find(message => message.id === sent.id)).toMatchObject({ sendUncertain: true, bridgeRecordedRunId: 'recorded-only' });
    expect(result.current.sendReceiptMessageId).toBe(sent.id);
    expect(result.current.sendFailureDetails).toBeNull();
    expect(getMessageQueueStore().read(messageQueueScopeKey(adapter.connection.id, SESSION_KEY)).held).toBe(true);
    expect(result.current.queuedMessages).toHaveLength(1);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.isSending).toBe(false);
  });

  it('reconciles a cold-start uncertain cache row without replay, and clears it only on an exact native echo', async () => {
    clearUncertainSends('pi-connection');
    const cached = { id: 'cached-cold-send', role: 'user', text: 'cold uncertainty', idempotencyKey: 'cold-key', sendUncertain: true };
    historyMock.messages = [cached];
    const adapter = Object.assign(createAdapter('pi'), {
      getPromptStatus: jest.fn().mockResolvedValue({ status: 'recorded', runId: 'cold-receipt' }),
    });
    const { result, rerender } = renderController('pi', adapter);
    await flush(); rerender(undefined); await flush();
    expect(adapter.getPromptStatus).toHaveBeenCalledWith(SESSION_KEY, 'cold-key');
    expect(historyMock.messages[0]).toMatchObject({ sendUncertain: true, bridgeRecordedRunId: 'cold-receipt' });
    expect(result.current.sendReceiptMessageId).toBe(cached.id);
    expect(result.current.sendFailure).toBe('Your computer received this message. It’s unclear whether the Agent started working on it. Check progress before sending again.');
    expect(adapter.prompt).not.toHaveBeenCalled();
    act(() => result.current.clearSendFailure());
    rerender(undefined); await flush();
    expect(result.current.sendFailure).toBeNull();
    expect(adapter.getPromptStatus).toHaveBeenCalledTimes(1);
    historyMock.messages = [historyMock.messages[0], { ...cached, id: 'native-exact', sendUncertain: undefined }];
    rerender(undefined); await flush();
    expect(result.current.listData.filter(message => message.text === 'cold uncertainty')).toHaveLength(1);
    expect(result.current.listData.find(message => message.text === 'cold uncertainty')?.sendUncertain).toBeFalsy();
    expect(result.current.sendReceiptMessageId).toBeUndefined();
    expect(adapter.prompt).not.toHaveBeenCalled();
  });

  it('saves a message whose send is still unanswered as unconfirmed, and as sent once the computer accepts it', async () => {
    const { useChatAutoCache } = jest.requireMock('../hooks/useChatAutoCache') as { useChatAutoCache: jest.Mock };
    const accepted = deferred<{ runId: string }>();
    const { result, adapter } = renderController();
    adapter.prompt.mockReturnValueOnce(accepted.promise);
    await typeAndSend(result, 'still in flight');
    const saved = () => (useChatAutoCache.mock.calls.at(-1)![0].messages as Array<{ text?: string; sendUncertain?: boolean; idempotencyKey?: string }>)
      .find(message => message.text === 'still in flight');
    expect(saved()).toMatchObject({ sendUncertain: true });
    expect(saved()?.idempotencyKey).toBeTruthy();
    // On screen it is an ordinary sending bubble, not an unconfirmed one.
    expect(result.current.listData.find((message: { text?: string }) => message.text === 'still in flight')?.sendUncertain).toBeFalsy();
    await act(async () => { accepted.resolve({ runId: 'accepted-run' }); });
    await flush();
    expect(saved()?.sendUncertain).toBeFalsy();
  });

  it('holds the pending message if recovery discovers an existing remote run', async () => {
    const health = deferred<boolean>();
    const { result, adapter, handlers } = renderController();
    jest.setSystemTime(Date.now() + 4_000);
    adapter.probe.mockReturnValueOnce(health.promise);
    await typeAndSend(result, 'after recovery');
    act(() => {
      handlers().onUpdate?.(mapAdapterSessionUpdate({
        type: 'run_started', sessionKey: SESSION_KEY, runId: 'remote-run',
      }, { now: () => Date.now() }));
    });
    await act(async () => { health.resolve(true); });
    expect(adapter.prompt).not.toHaveBeenCalled();
    expect(result.current.listData.find((message) => message.text === 'after recovery')).toMatchObject({ delivery: 'held' });
    expect(result.current.isSending).toBe(true);
  });

  it.each(['openclaw', 'hermes', 'pi'] as const)(
    'queues a message sent during a %s run and delivers it once the turn ends',
    async (backendKind) => {
      const { result, adapter, handlers } = renderController(backendKind);

      await typeAndSend(result, 'first');
      expect(adapter.prompt).toHaveBeenCalledTimes(1);
      expect(result.current.isSending).toBe(true);

      await act(async () => {
        result.current.setInput('second');
      });
      expect(result.current.canSend).toBe(true);
      await act(async () => {
        result.current.onSend();
      });
      await flush();

      expect(adapter.prompt).toHaveBeenCalledTimes(1);
      expect(result.current.input).toBe('');
      expect(result.current.queuedMessages).toHaveLength(1);
      expect(result.current.listData[0]).toMatchObject({
        role: 'user',
        text: 'second',
        delivery: 'queued',
      });
      expect(result.current.listData[0].timestampMs).toBe(result.current.queuedMessages[0].createdAt);
      expect(mockedAnalytics.chatMessageQueued).toHaveBeenCalledWith({
        backend: backendKind,
        queue_length: 1,
        has_attachments: false,
      });

      finishRun(handlers, 'run-1');
      await flush();

      expect(adapter.prompt).toHaveBeenCalledTimes(2);
      expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'second' }));
      expect(result.current.isSending).toBe(true);
      expect(result.current.queuedMessages).toHaveLength(0);
      const ids = result.current.listData.map((message: any) => message.id);
      expect(new Set(ids).size).toBe(ids.length);
      const delivered = historyMock.messages.find((message) => message.text === 'second');
      expect(delivered).toMatchObject({ role: 'user', timestampMs: expect.any(Number) });
      expect(delivered.delivery).toBeUndefined();
      expect(queuedRows(result)).toHaveLength(0);
      expect(mockedAnalytics.chatQueuedMessageDelivered).toHaveBeenCalledWith(expect.objectContaining({
        backend: backendKind,
        remaining: 0,
      }));
    },
  );

  it('keeps the queued bubble id when the message settles into history', async () => {
    const { result, handlers } = renderController();
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');
    const queuedId = result.current.queuedMessages[0].id;
    expect(queuedId).toMatch(/^usr_/);

    finishRun(handlers, 'run-1');
    await flush();

    expect(historyMock.messages.some((message) => message.id === queuedId && !message.delivery)).toBe(true);
  });

  it('delivers several queued messages in order, one per turn', async () => {
    const { result, adapter, handlers } = renderController();
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');
    await typeAndSend(result, 'third');
    expect(result.current.queuedMessages.map((item: any) => item.text)).toEqual(['second', 'third']);
    // Newest-first list keeps the queue tail at index 0 so it renders last.
    expect(result.current.listData.slice(0, 2).map((message: any) => message.text)).toEqual(['third', 'second']);

    finishRun(handlers, 'run-1');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'second' }));
    expect(result.current.queuedMessages.map((item: any) => item.text)).toEqual(['third']);

    finishRun(handlers, 'run-2');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(3);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'third' }));
    expect(result.current.queuedMessages).toHaveLength(0);
  });

  it('keeps messages written during an outage and sends each once, in order, when it ends', async () => {
    const adapter = createAdapter('openclaw');
    const { result, rerender } = renderHook(({ outage }: { outage: boolean }) => useChatController({
      adapter: adapter as any, debugMode: false, showAgentAvatar: true, outage,
    }), { initialProps: { outage: true } });
    act(() => { latestAdapterHandlers().onState?.('offline'); });
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');
    expect(adapter.prompt).not.toHaveBeenCalled();
    expect(result.current.input).toBe('');
    expect(queuedRows(result).map((row: any) => [row.text, row.delivery])).toEqual([['second', 'queued'], ['first', 'queued']]);

    act(() => { latestAdapterHandlers().onState?.('ready'); });
    rerender({ outage: false });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'first' }));
    // The connection flaps while the first is being answered: nothing goes out twice.
    rerender({ outage: true });
    rerender({ outage: false });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    finishRun(latestAdapterHandlers, 'run-1');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'second' }));
    expect(result.current.queuedMessages).toHaveLength(0);
  });

  it('leaves messages that were already paused for review paused when another is written offline', async () => {
    const adapter = createAdapter('openclaw');
    const { result, rerender } = renderHook(({ outage }: { outage: boolean }) => useChatController({
      adapter: adapter as any, debugMode: false, showAgentAvatar: true, outage,
    }), { initialProps: { outage: false } });
    act(() => { latestAdapterHandlers().onState?.('ready'); });
    adapter.prompt.mockImplementationOnce(() => { throw new AdapterError('bridge_offline', 'Offline'); });
    await typeAndSend(result, 'paused');
    expect(queuedRows(result).map((row: any) => row.delivery)).toEqual(['held']);
    rerender({ outage: true });
    await typeAndSend(result, 'later');
    rerender({ outage: false });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(queuedRows(result).map((row: any) => row.delivery)).toEqual(['held', 'held']);
  });

  it('waits for the post-reply history refresh before delivering', async () => {
    const { result, adapter, handlers, rerender } = renderController();
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');

    historyMock.refreshing = true;
    finishRun(handlers, 'run-1');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.listData[0]).toMatchObject({ text: 'second', delivery: 'queued' });

    historyMock.refreshing = false;
    rerender(undefined);
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'second' }));
  });

  it.each(['openclaw', 'hermes'] as const)('%s keeps an acknowledged stop observable while the backend is active', async (backend) => {
    const { result, adapter, handlers } = renderController(backend);
    await typeAndSend(result, 'Run');
    const received = deferred<void>();
    adapter.cancel.mockReturnValueOnce(received.promise);
    adapter.loadSession.mockResolvedValue({ key: SESSION_KEY, messages: [], hasActiveRun: true });
    act(() => {
      result.current.abortCurrentRun();
      result.current.abortCurrentRun();
      result.current.setInput('Keep this draft');
    });
    expect(adapter.cancel).toHaveBeenCalledTimes(1);
    expect(result.current.stopping).toMatchObject({ pending: true, label: 'Requesting stop…' });
    received.resolve();
    await flush();
    expect(result.current.stopping).toMatchObject({ pending: false, label: 'Stop requested', action: 'Request stop again' });
    await act(async () => { jest.advanceTimersByTime(5_001); });
    await flush();
    expect(result.current.isSending).toBe(true);
    expect(result.current.stopping?.label).toBe('Stop requested');
    expect(adapter.cancel).toHaveBeenCalledTimes(1);
    act(() => result.current.abortCurrentRun());
    await flush();
    expect(adapter.cancel).toHaveBeenCalledTimes(2);
    finishRun(handlers, 'run-1', 'cancelled');
    await flush();
    expect(result.current.isSending).toBe(false);
    expect(result.current.stopping).toBeUndefined();
    expect(result.current.input).toBe('Keep this draft');
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
  });

  it.each(['acknowledged', 'rejected'])('keeps the new stop locked if an earlier run is %s late', async (response) => {
    const { result, adapter, handlers } = renderController();
    const first = deferred<void>(), second = deferred<void>();
    adapter.cancel.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await typeAndSend(result, 'First');
    const stopFirst = result.current.abortCurrentRun;
    act(stopFirst);
    finishRun(handlers, 'run-1', 'cancelled');
    await flush();
    await typeAndSend(result, 'Next');
    expect(result.current.stopping).toBeUndefined();
    act(stopFirst);
    expect(adapter.cancel).toHaveBeenCalledTimes(1);
    act(() => result.current.abortCurrentRun());
    expect(adapter.cancel).toHaveBeenLastCalledWith(SESSION_KEY, 'run-2');
    if (response === 'acknowledged') first.resolve();
    else first.reject(new Error('timeout'));
    await flush();
    expect(result.current.stopping?.pending).toBe(true);
    expect(result.current.sendFailure).toBeFalsy();
    act(() => result.current.abortCurrentRun());
    await act(async () => { jest.advanceTimersByTime(5_001); });
    expect(adapter.cancel).toHaveBeenCalledTimes(2);
    expect(result.current.isSending).toBe(true);
    second.resolve();
    await flush();
    expect(result.current.stopping?.label).toBe('Stop requested');
  });

  it('retires a stop across reconnection and waits for an explicit new request', async () => {
    const { result, adapter, handlers } = renderController();
    const first = deferred<void>();
    adapter.cancel.mockReturnValueOnce(first.promise);
    await typeAndSend(result, 'Run');
    adapter.loadSession.mockResolvedValue({ key: SESSION_KEY, messages: [], hasActiveRun: true });
    act(() => result.current.abortCurrentRun());
    act(() => handlers().onState?.('reconnecting'));
    expect(result.current.stopping).toBeUndefined();
    expect(result.current.canAbortCurrentRun).toBe(false);
    act(() => result.current.abortCurrentRun());
    act(() => handlers().onState?.('ready'));
    first.resolve();
    await flush();
    expect(result.current.stopping).toBeUndefined();
    expect(adapter.cancel).toHaveBeenCalledTimes(1);
    act(() => result.current.abortCurrentRun());
    await flush();
    expect(result.current.stopping?.label).toBe('Stop requested');
    expect(adapter.cancel).toHaveBeenCalledTimes(2);
  });

  it('retains activity and exposes a failed stop instead of timing out into false success', async () => {
    const { result, adapter } = renderController('hermes');
    await typeAndSend(result, 'Run');
    adapter.cancel.mockRejectedValueOnce(new Error('offline'));
    act(() => result.current.abortCurrentRun());
    await flush();
    await act(async () => { jest.advanceTimersByTime(5_001); });
    expect(result.current.isSending).toBe(true);
    expect(result.current.sendFailure).toBe('Could not stop the task. Check its status and try again.');
    expect(result.current.stopping).toBeUndefined();
    act(() => result.current.abortCurrentRun());
    await flush();
    expect(result.current.sendFailure).toBeFalsy();
    expect(result.current.stopping?.pending).toBe(false);
    expect(adapter.cancel).toHaveBeenCalledTimes(2);
  });

  it('pauses the queue when the user stops the run and resumes on Send now', async () => {
    const { result, adapter, handlers } = renderController();
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');

    act(() => {
      result.current.abortCurrentRun();
    });
    expect(result.current.queueHeld).toBe(true);
    expect(mockedAnalytics.chatQueueHeld).toHaveBeenCalledWith({ reason: 'abort', queue_length: 1 });

    finishRun(handlers, 'run-1', 'cancelled');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.isSending).toBe(false);
    expect(result.current.listData[0]).toMatchObject({ text: 'second', delivery: 'held' });
    expect(result.current.canSendQueuedNow).toBe(true);

    const queuedId = result.current.queuedMessages[0].id;
    await act(async () => {
      result.current.sendQueuedMessageNow(queuedId);
    });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'second' }));
    expect(result.current.queuedMessages).toHaveLength(0);
    expect(result.current.canSendQueuedNow).toBe(false);
  });

  it('does not reopen an earlier paused message just because the user submits a fresh draft', async () => {
    const { result, adapter } = renderController();
    jest.setSystemTime(Date.now() + 4_000);
    adapter.probe.mockResolvedValueOnce(false);
    await typeAndSend(result, 'Bring a map.');
    expect(result.current.queueHeld).toBe(true);
    await typeAndSend(result, 'Pack water.');
    expect(adapter.prompt).not.toHaveBeenCalled();
    expect(result.current.queueHeld).toBe(true);
    expect(result.current.queuedMessages.map(message => message.text)).toEqual(['Bring a map.']);
    expect(result.current.input).toBe('Pack water.');
    act(() => result.current.queueReview!.cancel());
    expect(result.current.sendFailure).toBeNull();
    expect(result.current.heldFailureId).toBeUndefined();
    expect(result.current.listData[0]).toMatchObject({ text: 'Bring a map.', delivery: 'held' });
    expect(result.current.input).toBe('Pack water.');
    expect(adapter.prompt).not.toHaveBeenCalled();
  });

  it.each(['openclaw', 'hermes'] as const)('%s keeps approved messages serial when reconnect history still reports idle', async backend => {
    const { result, adapter, handlers, rerender } = renderController(backend);
    jest.setSystemTime(Date.now() + 4_000);
    adapter.probe.mockResolvedValueOnce(false);
    await typeAndSend(result, 'Bring a map.');
    // A successful reconnect loaded an idle snapshot just before we tapped Send.
    const idle = { key: SESSION_KEY, messages: [], hasActiveRun: false, requestedAtMs: Date.now() };
    historyMock.activitySnapshot = idle;
    rerender(undefined);
    await typeAndSend(result, 'Pack water.');
    expect(adapter.prompt).not.toHaveBeenCalled();
    await act(async () => { result.current.queueReview!.confirm(); });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'Pack water.' }));
    // An overlapping older read can also finish after the optimistic row.
    historyMock.activitySnapshot = { ...idle };
    rerender(undefined);
    await flush();
    expect(result.current.activeRunId).toBe('run-1');
    expect(result.current.listData[0]).toMatchObject({ text: 'Bring a map.', delivery: 'queued' });
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    const createdAt = result.current.queuedMessages[0].createdAt;
    jest.setSystemTime(Date.now() + 25_000);
    const submittedAt = Date.now();
    finishRun(handlers, 'run-1');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'Bring a map.' }));
    expect(result.current.listData.find(row => row.text === 'Bring a map.')).toMatchObject({
      timestampMs: createdAt, localSubmittedAtMs: submittedAt,
    });
  });

  it.each(['openclaw', 'hermes'] as const)('%s keeps dictation and attachments intact until one explicit approval', async backend => {
    const { result, adapter, handlers } = renderController(backend);
    const oldFile = { uri: 'file:///old.png', mimeType: 'image/png', base64: 'AAAA' };
    const newFile = { uri: 'file:///new.png', mimeType: 'image/png', base64: 'BBBB' };
    jest.setSystemTime(Date.now() + 4_000);
    adapter.probe.mockResolvedValueOnce(false);
    imagePickerMock.pendingImages = [oldFile];
    await typeAndSend(result, 'First');
    imagePickerMock.pendingImages = [newFile];
    act(() => result.current.setInput('Second'));
    act(() => {
      result.current.setInput('Second voice note');
      result.current.onSend('Second voice note');
    });
    const first = result.current.queueReview!;
    expect(first.rows).toEqual([
      { text: 'Second voice note', images: [newFile], paused: false },
      { text: 'First', images: [oldFile], paused: true },
    ]);
    act(() => first.cancel());
    expect(result.current.queueReview).toBeNull();
    expect(result.current.input).toBe('Second voice note');
    expect(imagePickerMock.pendingImages).toEqual([newFile]);
    expect(result.current.queuedMessages[0].images).toEqual([oldFile]);
    act(() => result.current.onSend());
    const second = result.current.queueReview!;
    act(() => { first.confirm(); first.cancel(); });
    expect(result.current.queueReview).toBe(second);
    expect(adapter.prompt).not.toHaveBeenCalled();
    await act(async () => { second.confirm(); second.confirm(); });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'Second voice note' }));
    expect(result.current.input).toBe('');
    expect(imagePickerMock.pendingImages).toEqual([]);
    finishRun(handlers, 'run-1');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'First' }));
  });

  it('keeps the next message behind paused work if the current run is still active', async () => {
    const { result, adapter, handlers } = renderController();
    await typeAndSend(result, 'Working');
    await typeAndSend(result, 'Earlier');
    expect(result.current.queueReview).toBeNull();
    act(() => result.current.abortCurrentRun());
    expect(result.current.isSending).toBe(true);
    await typeAndSend(result, 'Next');
    const review = result.current.queueReview!;
    expect(review.rows.map(row => row.text)).toEqual(['Earlier', 'Next']);
    expect(result.current.input).toBe('Next');
    expect(result.current.queuedMessages).toHaveLength(1);
    act(() => review.confirm());
    expect(result.current.queueHeld).toBe(false);
    expect(result.current.queuedMessages.map(row => row.text)).toEqual(['Earlier', 'Next']);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    // A later stop still has priority over an earlier approval.
    finishRun(handlers, 'run-1', 'cancelled');
    await flush();
    expect(result.current.queueHeld).toBe(true);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
  });

  it('confirms the promoted message first and leaves a separate ordinary draft untouched', async () => {
    const { result, adapter, handlers } = renderController();
    await typeAndSend(result, 'Working');
    await typeAndSend(result, 'A');
    await typeAndSend(result, 'B');
    act(() => result.current.abortCurrentRun());
    finishRun(handlers, 'run-1', 'cancelled');
    await flush();
    act(() => result.current.setInput('Unrelated draft'));
    const id = result.current.queuedMessages[1].id;
    act(() => result.current.sendQueuedMessageNow(id));
    const review = result.current.queueReview!;
    expect(review.rows.map(row => row.text)).toEqual(['B', 'A']);
    expect(review.rows.every(row => row.paused)).toBe(true);
    expect(result.current.queuedMessages.map(row => row.text)).toEqual(['A', 'B']);
    act(() => review.cancel());
    expect(result.current.queueHeld).toBe(true);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    act(() => result.current.sendQueuedMessageNow(id));
    await act(async () => { result.current.queueReview!.confirm(); });
    await flush();
    expect(result.current.input).toBe('Unrelated draft');
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'B' }));
    finishRun(handlers, 'run-2');
    await flush();
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'A' }));
  });

  it('requires a fresh review after leaving the app and after a live recipient is revoked', async () => {
    const adapter = createAdapter();
    const subscribers = new Set<(state: AppStateStatus) => void>();
    const listen = jest.mocked(AppState.addEventListener);
    const original = listen.getMockImplementation()!;
    listen.mockImplementation((_event, handler) => {
      subscribers.add(handler);
      return { remove: () => { subscribers.delete(handler); } };
    });
    let allowed = true;
    const { result, unmount } = renderHook(() => useChatController({
      adapter: adapter as any, queueReviewAccess: () => allowed,
    }));
    try {
      act(() => latestAdapterHandlers().onState?.('ready'));
      jest.setSystemTime(Date.now() + 4_000);
      adapter.probe.mockResolvedValueOnce(false);
      await typeAndSend(result, 'Held');
      await typeAndSend(result, 'Next');
      const first = result.current.queueReview!;
      expect(first.rows).toHaveLength(2);
      act(() => {
        subscribers.forEach(listener => listener('background'));
        subscribers.forEach(listener => listener('active'));
        first.confirm();
      });
      expect(result.current.queueReview).toBeNull();
      expect(result.current.sendFailure).toBe('Review the conversation and messages again before sending.');
      expect(result.current.input).toBe('Next');
      act(() => result.current.onSend());
      const second = result.current.queueReview!;
      allowed = false;
      act(() => second.confirm());
      allowed = true;
      act(() => second.confirm());
      expect(result.current.queueReview).toBeNull();
      expect(result.current.queueHeld).toBe(true);
      expect(result.current.input).toBe('Next');
      expect(adapter.prompt).not.toHaveBeenCalled();
    } finally {
      unmount();
      listen.mockImplementation(original);
    }
  });

  it.each(['draft', 'photos', 'queue', 'route', 'adapter', 'permission', 'blur', 'disconnect'] as const)(
    'retires a confirmation after a change to %s, even if the old state comes back',
    async change => {
      const original = createAdapter();
      const { result, rerender } = renderHook(({ adapter, readOnly }: { adapter: typeof original; readOnly: boolean }) => useChatController({
        adapter: adapter as any, readOnly,
      }), { initialProps: { adapter: original, readOnly: false } });
      act(() => latestAdapterHandlers().onState?.('ready'));
      jest.setSystemTime(Date.now() + 4_000);
      original.probe.mockResolvedValueOnce(false);
      await typeAndSend(result, 'Held');
      await typeAndSend(result, 'Unsent');
      const review = result.current.queueReview!;
      expect(review.rows).toHaveLength(2);
      const other = createAdapter();
      const render = (adapter = original, readOnly = false) => rerender({ adapter, readOnly });
      if (change === 'draft') {
        act(() => { result.current.setInput('Edited'); review.confirm(); });
        expect(result.current.input).toBe('Edited');
      } else if (change === 'photos') {
        imagePickerMock.pendingImages = [{ uri: 'file:///new.png', mimeType: 'image/png', base64: 'BBBB' }];
        render();
        expect(result.current.pendingImages).toHaveLength(1);
      } else if (change === 'queue') {
        act(() => {
          result.current.removeQueuedMessage(result.current.queuedMessages[0].id);
          review.confirm();
        });
      } else if (change === 'route') {
        historyMock.sessionKey = 'agent:main:other';
        render();
        historyMock.sessionKey = SESSION_KEY;
        render();
      } else if (change === 'adapter') {
        render(other);
        render();
      } else if (change === 'permission') {
        render(original, true);
        render();
      } else if (change === 'blur') {
        jest.mocked(useIsFocused).mockReturnValue(false);
        render();
        jest.mocked(useIsFocused).mockReturnValue(true);
        render();
      } else {
        act(() => latestAdapterHandlers().onState?.('reconnecting'));
        act(() => latestAdapterHandlers().onState?.('ready'));
      }
      await flush();
      expect(result.current.queueReview).toBeNull();
      act(() => review.confirm());
      await flush();
      expect(original.prompt).not.toHaveBeenCalled();
      expect(other.prompt).not.toHaveBeenCalled();
    },
  );

  it('pauses the queue after a reply failure and resumes when the user sends again', async () => {
    const { result, adapter, handlers } = renderController();
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');

    act(() => {
      handlers().onUpdate?.(mapAdapterSessionUpdate({
        type: 'error',
        sessionKey: SESSION_KEY,
        runId: 'run-1',
        code: 'server',
        message: 'model unavailable',
      }, { now: () => 900 }));
    });
    await flush();
    expect(result.current.isSending).toBe(false);
    expect(result.current.queueHeld).toBe(true);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.listData[0]).toMatchObject({ text: 'second', delivery: 'held' });

    // A new message goes out first; the paused item follows on the next turn.
    await typeAndSend(result, 'third');
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    await act(async () => { result.current.queueReview!.confirm(); });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'third' }));
    expect(result.current.queueHeld).toBe(false);
    expect(result.current.listData[0]).toMatchObject({ text: 'second', delivery: 'queued' });

    finishRun(handlers, 'run-2');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(3);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'second' }));
  });

  it.each([
    ['openclaw', 'local'], ['hermes', 'local'], ['openclaw', 'tailscale'],
    ['openclaw', 'custom'], ['hermes', 'relay'], ['codex', 'relay'],
  ] as const)('checks the live %s %s path before sending without public internet', async (backend, transport) => {
    const { result, adapter } = renderController(backend, createAdapter(backend, transport));
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      type: 'WIFI' as any, isConnected: true, isInternetReachable: false,
    });
    const check = deferred<boolean>();
    adapter.probe.mockReturnValueOnce(check.promise);
    await typeAndSend(result, 'From the local network');
    expect(adapter.probe).toHaveBeenCalledTimes(1);
    expect(adapter.probe).toHaveBeenCalledWith(1500);
    expect(adapter.prompt).not.toHaveBeenCalled();
    await act(async () => { check.resolve(true); });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(adapter.prompt).toHaveBeenCalledWith(SESSION_KEY, expect.objectContaining({ text: 'From the local network' }));
  });

  it('does not reuse the previous turn’s health to drain a queue after internet validation fails', async () => {
    const { result, adapter, handlers } = renderController('openclaw', createAdapter('openclaw', 'local'));
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');
    adapter.probe.mockClear().mockResolvedValue(false);
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      type: 'WIFI' as any, isConnected: true, isInternetReachable: false,
    });
    finishRun(handlers, 'run-1');
    await flush();
    expect(adapter.probe).toHaveBeenCalledTimes(1);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.queueHeld).toBe(true);
    expect(result.current.queuedMessages).toHaveLength(1);
    expect(result.current.queuedMessages[0].text).toBe('second');
    adapter.probe.mockResolvedValue(true);
    await act(async () => { latestAdapterHandlers().onState?.('ready'); });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
  });

  it('holds the queue when delivery preflight fails instead of dropping the message', async () => {
    const { result, adapter, handlers } = renderController();
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');

    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      type: 'NONE' as any,
      isConnected: false,
      isInternetReachable: false,
    });
    finishRun(handlers, 'run-1');
    await flush();

    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.queueHeld).toBe(true);
    expect(result.current.queuedMessages).toHaveLength(1);
    expect(result.current.sendFailure).toBeTruthy();
    expect(mockedAnalytics.chatQueueHeld).toHaveBeenCalledWith({ reason: 'preflight_failed', queue_length: 1 });
  });

  it('does not drop a newer attachment or the held message when editing would exceed the tray limit', async () => {
    const { result, adapter } = renderController();
    const earlier = { uri: 'file:///old.png', base64: 'AAA', mimeType: 'image/png' };
    imagePickerMock.pendingImages = [earlier];
    jest.setSystemTime(Date.now() + 4_000);
    adapter.probe.mockResolvedValueOnce(false);
    await typeAndSend(result, 'old');
    const id = result.current.queuedMessages[0].id;
    const edit = result.current.editQueuedMessage;
    const next = Array.from({ length: MAX_IMAGES }, (_, i) => ({ ...earlier, uri: `file:///next-${i}.png` }));
    imagePickerMock.pendingImages = [...next];
    act(() => { result.current.setInput('new'); });
    act(() => { edit(id); });
    expect(result.current.sendFailure).toBe(`You can attach up to ${MAX_IMAGES} files.`);
    expect(result.current.heldFailureId).toBeUndefined();
    expect(result.current.queuedMessages[0]).toMatchObject({ id, images: [earlier] });
    expect(result.current.input).toBe('new');
    expect(imagePickerMock.pendingImages).toEqual(next);
    imagePickerMock.pendingImages.pop();
    act(() => { result.current.editQueuedMessage(id); });
    expect(result.current.queuedMessages).toHaveLength(0);
    expect(result.current.input).toBe('old\n\nnew');
    expect(result.current.sendFailure).toBeNull();
    expect(imagePickerMock.pendingImages).toEqual([earlier, ...next.slice(0, -1)]);
    expect(adapter.prompt).not.toHaveBeenCalled();
  });

  it('returns a queued message with its attachments to the composer on edit', async () => {
    const { result } = renderController();
    await typeAndSend(result, 'first');
    imagePickerMock.pendingImages = [{ uri: 'file:///a.png', base64: 'AAA', mimeType: 'image/png', width: 10, height: 10 }];
    await typeAndSend(result, 'with image');
    const queued = result.current.queuedMessages[0];
    expect(queued.images).toHaveLength(1);
    expect(result.current.listData[0]).toMatchObject({ text: 'with image', delivery: 'queued', imageUris: ['file:///a.png'] });

    await act(async () => {
      result.current.setInput('draft');
    });
    await act(async () => {
      result.current.editQueuedMessage(queued.id);
    });
    expect(result.current.queuedMessages).toHaveLength(0);
    expect(result.current.input).toBe('with image\n\ndraft');
    expect(imagePickerMock.pendingImages).toEqual([expect.objectContaining({ uri: 'file:///a.png' })]);
    expect(mockedAnalytics.chatQueuedMessageEdited).toHaveBeenCalledWith({ backend: 'openclaw' });
  });

  it('removes a queued message and ignores unknown ids', async () => {
    const { result } = renderController();
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');
    const queued = result.current.queuedMessages[0];

    act(() => {
      result.current.removeQueuedMessage('missing');
    });
    expect(mockedAnalytics.chatQueuedMessageRemoved).not.toHaveBeenCalled();
    act(() => {
      result.current.removeQueuedMessage(queued.id);
    });
    expect(result.current.queuedMessages).toHaveLength(0);
    expect(queuedRows(result)).toHaveLength(0);
    expect(mockedAnalytics.chatQueuedMessageRemoved).toHaveBeenCalledWith({ backend: 'openclaw' });
  });

  it('stops accepting new messages once the queue is full', async () => {
    const { result } = renderController();
    await typeAndSend(result, 'first');
    for (let index = 0; index < MESSAGE_QUEUE_LIMIT; index += 1) {
      await typeAndSend(result, `queued ${index}`);
    }
    expect(result.current.queuedMessages).toHaveLength(MESSAGE_QUEUE_LIMIT);

    await act(async () => {
      result.current.setInput('one too many');
    });
    expect(result.current.canSend).toBe(false);
    await act(async () => {
      result.current.onSend();
    });
    await flush();
    expect(result.current.queuedMessages).toHaveLength(MESSAGE_QUEUE_LIMIT);
    expect(result.current.input).toBe('one too many');
  });

  it('keeps queued messages across a Thread remount and resumes once the session is idle', async () => {
    const adapter = createAdapter();
    const first = renderController('openclaw', adapter);
    await typeAndSend(first.result, 'first');
    await typeAndSend(first.result, 'second');
    first.unmount();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);

    // The remounted Thread sees an idle session in this harness, so the
    // surviving queue starts delivering right away.
    const second = renderController('openclaw', adapter);
    expect(second.result.current.listData[0]).toMatchObject({
      text: 'second',
      delivery: expect.stringMatching(/^(queued|sending)$/),
    });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'second' }));
    expect(second.result.current.queuedMessages).toHaveLength(0);
  });

  it('does not deliver while the session is read-only', async () => {
    const adapter = createAdapter();
    const { result, handlers } = renderController('openclaw', adapter);
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');

    const readOnly = renderHook(() => useChatController({
      adapter: adapter as any,
      debugMode: false,
      showAgentAvatar: true,
      readOnly: true,
    }));
    act(() => {
      latestAdapterHandlers().onState?.('ready');
    });
    finishRun(handlers, 'run-1');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(readOnly.result.current.queuedMessages).toHaveLength(1);
    readOnly.unmount();
  });

  describe('with a disk, after the app was killed', () => {
    const scope = (adapter: ReturnType<typeof createAdapter>) => messageQueueScopeKey(adapter.connection.id, SESSION_KEY);
    /** The next process: only what is on the disk is left. */
    function restart(disk: MemorySendDisk, adapter: ReturnType<typeof createAdapter>, unmount: () => void): MemorySendDisk {
      const left = disk.snapshot();
      unmount();
      startOn(null);
      clearUncertainSends(adapter.connection.id);
      startOn(left);
      return left;
    }

    it.each(['openclaw', 'hermes', 'codex'] as const)('shows the %s queue held and sends it only when the user says so', async backend => {
      const disk = new MemorySendDisk();
      startOn(disk);
      const before = createAdapter(backend);
      const first = renderController(backend, before);
      for (const text of ['first', 'second', 'third']) await typeAndSend(first.result, text);
      expect(before.prompt).toHaveBeenCalledTimes(1);

      const after = createAdapter(backend);
      restart(disk, after, first.unmount);
      const { result } = renderController(backend, after);
      await flush();
      await act(async () => { jest.advanceTimersByTime(60_000); });
      // The list is drawn from the newest up.
      expect(queuedRows(result).map((row: any) => [row.text, row.delivery])).toEqual([['third', 'held'], ['second', 'held']]);
      expect(after.prompt).not.toHaveBeenCalled();

      // A new message asks first, as for every held queue.
      await typeAndSend(result, 'new');
      expect(result.current.queueReview?.rows.map(({ text, paused }: any) => [text, paused])).toEqual([['new', false], ['second', true], ['third', true]]);
      expect(after.prompt).not.toHaveBeenCalled();
      act(() => result.current.queueReview!.cancel());
      act(() => result.current.setInput(''));

      act(() => result.current.sendQueuedMessageNow(result.current.queuedMessages[0]!.id));
      if (result.current.queueReview) act(() => result.current.queueReview!.confirm());
      await flush();
      expect(after.prompt).toHaveBeenCalledTimes(1);
      expect(after.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'second' }));
    });

    it('says that a message under way may not have arrived and never sends it again', async () => {
      const disk = new MemorySendDisk();
      startOn(disk);
      const before = createAdapter();
      before.prompt.mockImplementation(() => new Promise(() => undefined));
      const first = renderController('openclaw', before);
      await typeAndSend(first.result, 'under way');
      const sentAs = (before.prompt.mock.calls as any)[0][1].idempotencyKey;

      const after = createAdapter();
      restart(disk, after, first.unmount);
      const { result, rerender } = renderController('openclaw', after);
      await flush();
      await act(async () => { jest.advanceTimersByTime(60_000); });
      expect(result.current.queuedMessages).toHaveLength(0);
      const rows = () => result.current.listData.filter((row: any) => row.text === 'under way');
      expect(rows()).toEqual([expect.objectContaining({ sendUncertain: true, idempotencyKey: sentAs })]);
      expect(after.prompt).not.toHaveBeenCalled();

      // Its own echo is the evidence, and stays so after the next start.
      historyMock.messages = [{ id: 'native-1', role: 'user', text: 'under way', idempotencyKey: sentAs }] as any;
      rerender(undefined);
      await flush();
      expect(rows()).toEqual([expect.not.objectContaining({ sendUncertain: true })]);
      expect(getSendFiles().of(after.connection.id).sends.get(sentAs)).toMatchObject({ state: 'done', to: 'sent' });
    });

    it('holds what waited behind an unanswered message, and both survive', async () => {
      const disk = new MemorySendDisk();
      startOn(disk);
      const adapter = createAdapter('hermes');
      const answer = deferred<{ runId: string }>();
      adapter.prompt.mockImplementationOnce(() => answer.promise);
      const first = renderController('hermes', adapter);
      await typeAndSend(first.result, 'lost answer');
      await typeAndSend(first.result, 'waiting');
      await act(async () => { answer.reject(new AdapterError('network', 'socket closed')); });
      await flush();
      expect(getMessageQueueStore().read(scope(adapter)).held).toBe(true);

      const after = createAdapter('hermes');
      restart(disk, after, first.unmount);
      const { result } = renderController('hermes', after);
      await flush();
      expect(result.current.listData.filter((row: any) => row.sendUncertain).map((row: any) => row.text)).toEqual(['lost answer']);
      expect(queuedRows(result).map((row: any) => [row.text, row.delivery])).toEqual([['waiting', 'held']]);
      expect(after.prompt).not.toHaveBeenCalled();
    });

    it('sends nothing while the phone cannot record it, and keeps it', async () => {
      const disk = new MemorySendDisk();
      startOn(disk);
      const { result, adapter, handlers } = renderController();
      await typeAndSend(result, 'first');
      await typeAndSend(result, 'second');
      disk.full = true;
      finishRun(handlers, 'run-1');
      await flush();
      expect(adapter.prompt).toHaveBeenCalledTimes(1);
      expect(queuedRows(result).map((row: any) => [row.text, row.delivery])).toEqual([['second', 'held']]);
      disk.full = false;
      act(() => result.current.sendQueuedMessageNow(result.current.queuedMessages[0]!.id));
      await flush();
      expect(adapter.prompt).toHaveBeenCalledTimes(2);
    });
  });

  it('lets a message go again that a disconnected adapter turned away before writing anything', async () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    const adapter = createAdapter('codex');
    const { result } = renderController('codex', adapter);
    // The coding Agents' adapters throw instead of returning a rejected promise.
    adapter.prompt.mockImplementationOnce(() => { throw new AdapterError('bridge_offline', 'Codex Bridge is offline'); });
    await typeAndSend(result, 'keep me');
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(queuedRows(result).map((row: any) => [row.text, row.delivery])).toEqual([['keep me', 'held']]);
    const item = result.current.queuedMessages[0]!;

    // A restart now finds it waiting, not under way.
    const { queues, sends } = new SendFiles(disk.snapshot()).of(adapter.connection.id);
    expect([queues.get(SESSION_KEY)?.map(({ nonce }) => nonce), sends.size]).toEqual([[item.nonce], 0]);

    // Nothing went out, so no run holds the conversation and Send now works at once.
    expect(result.current.isSending).toBe(false);
    act(() => result.current.sendQueuedMessageNow(item.id));
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt).toHaveBeenLastCalledWith(SESSION_KEY, expect.objectContaining({ text: 'keep me', idempotencyKey: item.nonce }));
    expect(result.current.queuedMessages).toHaveLength(0);
    expect(result.current.listData.filter((row: any) => row.text === 'keep me')).toHaveLength(1);
  });

  it('delivers instead of the source while the Thread is mounted, and once', async () => {
    const { result, adapter, handlers, unmount } = renderController();
    const source = claimConversation(messageQueueScopeKey(adapter.connection.id, SESSION_KEY), 'source');
    await typeAndSend(result, 'first');
    await typeAndSend(result, 'second');
    expect(getMessageQueueStore().take(source)).toBeNull();
    finishRun(handlers, 'run-1');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(getMessageQueueStore().take(source)).toBeNull();
    await typeAndSend(result, 'third');
    unmount();
    expect(getMessageQueueStore().take(source)?.text).toBe('third');
    source.release();
  });
});
