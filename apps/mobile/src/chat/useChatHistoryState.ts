import { validTurnIdentity } from './turnIdentity';
import { onSessionReset } from '../connection/session-reset';
import { extractHistoryAttachments } from '../connection/adapters/gateway-attachments';
import { normalizeMessageAttribution } from './messageAttribution';
import { RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentAdapter,
  ChatMessage,
  SessionHistory,
} from '@clawket/agent-protocol';
import { CachedSessionMeta, ChatCacheService } from '../services/chat-cache';
import { cacheMessageImages, findCachedEntry, generateStableKey, getAllCachedForSession } from '../services/image-cache';
import { LastOpenedSessionSnapshot, StorageService } from '../services/storage';
import { markHermesConnectTrace } from '../connection/hermes-connect-trace';
import { SessionCatalogSupersededError } from '../connection/adapters/session-catalog';
import { SessionInfo } from '../types';
import { ImageMeta, ToolPresentation, UiFileAttachment, UiMessage } from '../types/chat';
import { sessionKeysMatch } from '../utils/session-key';
import {
  extractAssistantDisplayText,
  extractFileAttachments,
  extractIdempotencyKey,
  extractImageRawData,
  extractImageUris,
  extractText,
  hasImageBlocks,
  isAssistantDeliveryMirrorMessage,
  isAssistantSilentReplyMessage,
  parseMessageTimestamp,
  sanitizeUserMessageText,
  shouldHideMessage,
  stableMessageId,
} from '../utils/chat-message';
import { formatToolOneLinerLocalized, stripToolStatusPrefix } from '../utils/tool-display';
import { HISTORY_PAGE_SIZE } from './constants';
import { CursorHistoryWindow } from './cursorHistoryWindow';
import { mapAdapterSession } from './adapterChatMapping';
import { shouldSuppressHistoryLoadError } from './historyErrorPolicy';
import { shouldPreserveOptimisticAssistant } from './cacheHydrationPolicy';
import { preserveLocalTimelineRows, preserveHydratedMessageKeys, preserveMessagePresentation, preserveOptimisticAssistantMessage, preserveToolTiming, prependOlderCachedMessages, retireAliasedTools } from './historyMergePolicy';
import { shouldRestoreCacheBeforeHistoryRefresh } from './historyRefreshPolicy';
import { ReconcileAssistantOptions, shouldAppendReconciledAssistant } from './historyReconcile';
import { selectSessionForCurrentAgent } from './sessionSelection';
import { agentIdFromSessionKey } from './agentActivity';
import { cachedMessageToUiMessage } from './historyLineage';
import {
  buildCachedPreviewSessions,
  buildSnapshotPreviewSession,
} from './startupPreview';
import { useChatLocalHistoryPaging } from './useChatLocalHistoryPaging';
import {
  isBackendScopedMainSessionKey,
  isSessionKeyInAgentScope,
  sanitizeSnapshotForAgent,
} from '../connection/session-scope';

let msgCounter = 0;
function makeId(prefix: string): string {
  return `${prefix}_${++msgCounter}`;
}

function appendUniqueUris(target: string[], uris?: string[]): void {
  if (!uris?.length) return;
  for (const uri of uris) {
    if (!target.includes(uri)) target.push(uri);
  }
}

function appendUniqueFileAttachments(
  target: UiFileAttachment[],
  attachments?: UiFileAttachment[],
): void {
  if (!attachments?.length) return;
  for (const attachment of attachments) {
    const exists = target.some((candidate) => (
      candidate.mimeType === attachment.mimeType
      && candidate.fileName === attachment.fileName
      && candidate.uri === attachment.uri
    ));
    if (!exists) target.push(attachment);
  }
}

function readToolName(source: Record<string, unknown>): string {
  return String(
    source.toolName
    ?? source.name
    ?? source.tool
    ?? (source.function as Record<string, unknown> | undefined)?.name
    ?? 'tool',
  );
}

function readToolCallId(source: Record<string, unknown>): string | undefined {
  const id = source.toolCallId ?? source.tool_call_id ?? source.id;
  return typeof id === 'string' && id.trim().length > 0 ? id : undefined;
}

function stringifyUnknown(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value ?? '');
  }
}

function areStringArraysEqual(a?: string[], b?: string[]): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function areFileAttachmentsEqual(a?: UiFileAttachment[], b?: UiFileAttachment[]): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index].mimeType !== b[index].mimeType) return false;
    if (a[index].fileName !== b[index].fileName) return false;
    if (a[index].uri !== b[index].uri) return false;
  }
  return true;
}

function areToolPresentationsEqual(a?: ToolPresentation[], b?: ToolPresentation[]): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const left = a[index];
    const right = b[index];
    if (left.kind !== right.kind) return false;
    if (left.kind === 'image-gallery' && right.kind === 'image-gallery') {
      if (!areStringArraysEqual(left.imageUris, right.imageUris)) return false;
      if (!areStringArraysEqual(left.originalImageUris, right.originalImageUris)) return false;
    }
  }
  return true;
}

function areUiMessagesEquivalent(prev: UiMessage[], next: UiMessage[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let index = 0; index < prev.length; index++) {
    const a = prev[index];
    const b = next[index];
    if (a.id !== b.id) return false;
    if (a.historyMessageId !== b.historyMessageId) return false;
    if (a.turnId !== b.turnId || a.startsTurn !== b.startsTurn) return false;
    if (a.renderKey !== b.renderKey) return false;
    if (a.presentationRunId !== b.presentationRunId) return false;
    if (a.role !== b.role) return false;
    if (a.sentLocally !== b.sentLocally || JSON.stringify(a.attribution) !== JSON.stringify(b.attribution)) return false;
    if (a.sendUncertain !== b.sendUncertain) return false;
    if (a.text !== b.text) return false;
    if (a.idempotencyKey !== b.idempotencyKey) return false;
    if (a.timestampMs !== b.timestampMs) return false;
    if (a.streaming !== b.streaming) return false;
    if (a.modelLabel !== b.modelLabel) return false;
    if (!areStringArraysEqual(a.imageUris, b.imageUris)) return false;
    if (!areFileAttachmentsEqual(a.fileAttachments, b.fileAttachments)) return false;
    if (JSON.stringify(a.artifactAttachments) !== JSON.stringify(b.artifactAttachments)) return false;
    if (a.imageMetas !== b.imageMetas) return false;
    if (a.toolName !== b.toolName) return false;
    if (a.toolStatus !== b.toolStatus) return false;
    if (a.toolSummary !== b.toolSummary) return false;
    if (a.toolArgs !== b.toolArgs) return false;
    if (a.toolDetail !== b.toolDetail) return false;
    if (a.toolDurationMs !== b.toolDurationMs) return false;
    if (a.toolStartedAt !== b.toolStartedAt) return false;
    if (a.toolFinishedAt !== b.toolFinishedAt) return false;
    if (!areToolPresentationsEqual(a.toolPresentation, b.toolPresentation)) return false;
  }
  return true;
}

function summarizeMessage(message: UiMessage | undefined): string {
  if (!message) return 'none';
  const text = (message.text ?? '').replace(/\s+/g, ' ').trim();
  const preview = text.length > 36 ? `${text.slice(0, 36)}...` : text;
  return `${message.id}|${message.role}|${message.timestampMs ?? 'na'}|${preview || '(empty)'}`;
}

function summarizeMessages(label: string, list: UiMessage[]): string {
  const last = list[list.length - 1];
  const lastAssistant = [...list].reverse().find((message) => message.role === 'assistant');
  return `${label}: len=${list.length} last=${summarizeMessage(last)} lastAssistant=${summarizeMessage(lastAssistant)}`;
}

function prependUniqueMessages(previousMessages: UiMessage[], olderMessages: UiMessage[]): UiMessage[] {
  return prependOlderCachedMessages(previousMessages, olderMessages);
}

function requireAdapter(adapter: AgentAdapter | null): AgentAdapter {
  if (!adapter) throw new Error('No active agent adapter.');
  return adapter;
}

async function listAdapterSessions(
  adapter: AgentAdapter | null,
  currentAgentId: string,
  isCurrent: () => boolean,
): Promise<SessionInfo[]> {
  const requestAdapter = requireAdapter(adapter);
  let sessions;
  try {
    sessions = await requestAdapter.listSessions(currentAgentId);
  } catch (error) {
    // A completed management action may retire the shared catalog flight.
    // Retry only that local cancellation, once on the same ready adapter.
    if (!(error instanceof SessionCatalogSupersededError) || requestAdapter.state !== 'ready' || !isCurrent()) throw error;
    sessions = await requestAdapter.listSessions(currentAgentId);
  }
  return sessions.map(mapAdapterSession);
}

function projectHistoryMessage(message: ChatMessage): Record<string, unknown> {
  const raw = message as unknown as Record<string, unknown>;
  if ('content' in raw || raw.role === 'toolResult') return raw;

  const content: Array<Record<string, unknown>> = [];
  if (message.text) content.push({ type: 'text', text: message.text });
  for (const attachment of message.attachments ?? []) {
    if (attachment.artifactId) { content.push({ ...attachment }); continue; }
    if (attachment.type === 'image') {
      if (attachment.uri) {
        content.push({ type: 'image', uri: attachment.uri, mimeType: attachment.mimeType });
      } else if (attachment.content) {
        content.push({ type: 'image', data: attachment.content, mimeType: attachment.mimeType });
      }
      continue;
    }
    if (attachment.type === 'file') {
      content.push({
        type: 'file',
        mimeType: attachment.mimeType,
        ...(attachment.name ? { name: attachment.name } : {}),
        ...(attachment.uri
          ? { uri: attachment.uri }
          : attachment.content
            ? { data: attachment.content }
            : {}),
      });
    }
  }

  if (message.role === 'tool') {
    return {
      ...raw,
      role: 'toolResult',
      content: message.text || '',
      normalizedToolId: message.id,
      toolStatus: message.tool?.status,
      ...(message.tool?.statusReported ? { toolStatusReported: true } : {}),
      timestamp: message.timestampMs,
      toolCallId: message.tool?.callId ?? message.id.replace(/^tool(?:call|result)_/, ''),
      name: message.tool?.name ?? 'tool',
      args: message.tool?.input,
      output: message.tool?.output,
      isError: message.tool?.status === 'error',
      toolDurationMs: message.tool?.durationMs,
      toolStartedAt: message.tool?.startedAtMs,
      toolFinishedAt: message.tool?.finishedAtMs,
    };
  }

  if (message.tool) {
    content.push({
      type: 'toolCall',
      id: message.tool.callId ?? message.id.replace(/^toolcall_/, ''),
      name: message.tool.name,
      arguments: message.tool.input,
    });
  }

  return {
    ...raw,
    normalizedMessageId: message.id,
    // Normalized system rows are deliberate transcript notices. Raw backend
    // system envelopes above remain hidden (they can contain model prompts).
    displaySystem: message.role === 'system',
    content: content.length === 1 && content[0].type === 'text'
      ? message.text
      : content,
    timestamp: message.timestampMs,
  };
}

function projectSessionHistory(history: SessionHistory): Record<string, unknown>[] {
  return history.messages.map(projectHistoryMessage);
}

function latestUserTurnKey(messages: UiMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'user') return message.idempotencyKey ?? message.renderKey ?? message.id;
  }
  return null;
}

type Params = {
  adapter: AgentAdapter | null;
  dbg: (msg: string) => void;
  t: (key: string, options?: Record<string, unknown>) => string;
  sessionKeyRef: RefObject<string | null>;
  mainSessionKey: string;
  gatewayConfigId: string | null;
  currentAgentId: string;
  initialPreview?: LastOpenedSessionSnapshot | null;
  routeSessionKey?: string;
  /** Finished live steps with the times this phone measured (`preserveToolTiming`). */
  measuredToolsRef?: RefObject<UiMessage[]>;
};

export function useChatHistoryState({
  adapter,
  dbg,
  t,
  sessionKeyRef,
  mainSessionKey,
  gatewayConfigId,
  currentAgentId,
  initialPreview,
  routeSessionKey,
  measuredToolsRef,
}: Params) {
  const initialPreviewSession = buildSnapshotPreviewSession(initialPreview ?? null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [sessionKey, setSessionKeyState] = useState<string | null>(routeSessionKey ?? initialPreview?.sessionKey ?? null);
  const [sessions, setSessions] = useState<SessionInfo[]>(initialPreviewSession);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshingSessions, setRefreshingSessions] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [historyLoadMoreError, setHistoryLoadMoreError] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [activitySnapshot, setActivitySnapshot] = useState<(SessionHistory & { requestedAtMs: number }) | null>(null);
  const [thinkingLevel, setThinkingLevel] = useState<string | null>(null);

  const historyLimitRef = useRef(HISTORY_PAGE_SIZE);
  const historyRawCountRef = useRef(0);
  const loadMoreLockRef = useRef(false);
  const historyRequestIdRef = useRef(0);
  const historyCommitVersionRef = useRef(0);
  const cacheRestoreRequestRef = useRef(0);
  const historyScopeVersionRef = useRef(0);
  const sessionReadIdsRef = useRef({ bootstrap: 0, refresh: 0, sessions: 0 });
  const catalogReadIdRef = useRef(0);
  const refreshIdRef = useRef(0);
  const sessionRefreshIdRef = useRef(0);
  const mountedRef = useRef(true);
  const readScope = useMemo(() => ({ adapter, gatewayConfigId, currentAgentId, mainSessionKey, routeSessionKey }),
    [adapter, gatewayConfigId, currentAgentId, mainSessionKey, routeSessionKey]);
  const readScopeRef = useRef(readScope);
  readScopeRef.current = readScope;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const beginSessionRead = useCallback((kind: 'bootstrap' | 'refresh' | 'sessions') => {
    const active = mountedRef.current && readScopeRef.current === readScope;
    const requestId = active ? ++sessionReadIdsRef.current[kind] : -1;
    const catalogId = active ? ++catalogReadIdRef.current : -1;
    let selectionVersion = historyScopeVersionRef.current;
    const isCurrent = () => mountedRef.current && readScopeRef.current === readScope
      && sessionReadIdsRef.current[kind] === requestId && historyScopeVersionRef.current === selectionVersion;
    return {
      isCurrent,
      isCurrentCatalog: () => isCurrent() && catalogReadIdRef.current === catalogId,
      // A pure directory refresh must not cancel an unfinished bootstrap's
      // history. Its newer catalog still supersedes older directory results.
      didSelect: () => { selectionVersion = historyScopeVersionRef.current; },
    };
  }, [readScope]);
  const resetCacheReadBlockedRef = useRef<number | null>(null);
  const cursorWindowRef = useRef<{ scope: typeof readScope; key: string; window: CursorHistoryWindow } | null>(null);
  const historyTransportVersionRef = useRef(0);
  useEffect(() => {
    if (!adapter?.on) return;
    return adapter.on('state', state => {
      if (state === 'ready') return;
      historyTransportVersionRef.current += 1;
      historyRequestIdRef.current += 1;
      historyLoadInFlightRef.current.clear();
      loadMoreLockRef.current = false;
      setLoadingMoreHistory(false);
    });
  }, [adapter]);
  const messageSessionKeyRef = useRef(sessionKey);
  const historyLoadInFlightRef = useRef(new Map<string, Promise<number>>());
  const historyLoadTailRef = useRef<{
    scope: typeof readScope; key: string; selection: number; transport: number; promise: Promise<number>;
  } | null>(null);
  const historyLoadScopeRef = useRef(readScope);
  if (historyLoadScopeRef.current !== readScope) {
    historyLoadScopeRef.current = readScope;
    historyLoadInFlightRef.current = new Map();
  }
  useEffect(() => {
    loadMoreLockRef.current = false;
    setLoadingMoreHistory(false);
    setHistoryLoadMoreError(false);
  }, [readScope]);
  const historyReconcileInFlightRef = useRef(new Map<string, Promise<void>>());
  const startupPreviewRestoredRef = useRef(false);
  const cacheHydrationSessionKeyRef = useRef<string | null>(null);
  const cacheHydrationMessageIdsRef = useRef(new Set<string>());
  const messagesRef = useRef<UiMessage[]>(messages);
  const historyLoadedRef = useRef(historyLoaded);
  const previousGatewayScopeRef = useRef<string | null>(gatewayConfigId);
  const localOlderMessagesRef = useRef<UiMessage[]>([]);
  const localHistoryPaging = useChatLocalHistoryPaging({
    gatewayConfigId,
    currentAgentId,
    dbg,
  });
  const { resetLocalHistoryPaging } = localHistoryPaging;
  const retireHistory = useCallback((key: string | null) => {
    // Key and content must change together. Otherwise the new session's list
    // mounts with the previous session's messages until asynchronous I/O ends.
    messageSessionKeyRef.current = key;
    historyScopeVersionRef.current += 1;
    historyRequestIdRef.current += 1;
    cacheRestoreRequestRef.current += 1;
    historyLoadInFlightRef.current.clear();
    historyReconcileInFlightRef.current.clear();
    cacheHydrationSessionKeyRef.current = key;
    cacheHydrationMessageIdsRef.current = new Set();
    messagesRef.current = [];
    localOlderMessagesRef.current = [];
    historyRawCountRef.current = 0;
    historyLimitRef.current = HISTORY_PAGE_SIZE;
    loadMoreLockRef.current = false;
    resetLocalHistoryPaging(key);
    setMessages([]);
    setHistoryLoaded(false);
    setActivitySnapshot(null);
    setLoadingMoreHistory(false);
    setHistoryLoadMoreError(false);
    cursorWindowRef.current = null;
    setHasMoreHistory(true);
    historyCommitVersionRef.current += 1;
    historyLoadedRef.current = false;
  }, [resetLocalHistoryPaging]);
  const setSessionKey = useCallback((key: string | null) => {
    if (messageSessionKeyRef.current !== key) retireHistory(key);
    sessionKeyRef.current = key;
    setSessionKeyState(key);
  }, [retireHistory, sessionKeyRef]);

  const captureSessionScope = useCallback((key: string) => {
    const version = historyScopeVersionRef.current;
    return () => mountedRef.current && readScopeRef.current === readScope
      && historyScopeVersionRef.current === version && sessionKeyRef.current === key;
  }, [readScope, sessionKeyRef]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    historyLoadedRef.current = historyLoaded;
  }, [historyLoaded]);

  useEffect(() => {
    if (previousGatewayScopeRef.current === gatewayConfigId) return;
    previousGatewayScopeRef.current = gatewayConfigId;
    historyScopeVersionRef.current += 1;
    cacheRestoreRequestRef.current += 1;
    startupPreviewRestoredRef.current = false;
    cacheHydrationSessionKeyRef.current = null;
    historyRequestIdRef.current += 1;
    sessionKeyRef.current = null;
    setMessages([]);
    setSessionKey(null);
    setSessions([]);
    setRefreshing(false);
    setRefreshingSessions(false);
    setHasMoreHistory(true);
    setLoadingMoreHistory(false);
    setHistoryLoaded(false);
    setActivitySnapshot(null);
    setThinkingLevel(null);
    historyLimitRef.current = HISTORY_PAGE_SIZE;
    historyRawCountRef.current = 0;
    loadMoreLockRef.current = false;
    localOlderMessagesRef.current = [];
    localHistoryPaging.resetLocalHistoryPaging(null);
    historyLoadInFlightRef.current.clear();
    historyReconcileInFlightRef.current.clear();
  }, [gatewayConfigId, localHistoryPaging, sessionKeyRef, setSessionKey]);

  const restoreCachedMessages = useCallback(async (
    key: string,
    options?: { clearWhenEmpty?: boolean; sessionId?: string },
  ): Promise<boolean> => {
    if (!gatewayConfigId || resetCacheReadBlockedRef.current === historyScopeVersionRef.current) return false;

    const restoreRequest = ++cacheRestoreRequestRef.current;
    const commitVersion = historyCommitVersionRef.current;
    const isStaleRestore = () => restoreRequest !== cacheRestoreRequestRef.current
      || commitVersion !== historyCommitVersionRef.current
      || gatewayConfigId !== previousGatewayScopeRef.current
      || (!!sessionKeyRef.current && !sessionKeysMatch(sessionKeyRef.current, key));
    const visibleIdsAtStart = new Set(messagesRef.current.map(message => message.id));
    try {
      const cacheAgentId = agentIdFromSessionKey(key) ?? currentAgentId;
      // Entry needs one current snapshot. The archive timeline concatenates
      // generations by their first timestamp: a shorter legacy snapshot can
      // otherwise displace the latest tail of a newer, more complete snapshot.
      let cached = await ChatCacheService.getMessages(gatewayConfigId, cacheAgentId, key, options?.sessionId);
      if (cached.length === 0 && options?.sessionId && !isStaleRestore()) {
        cached = await ChatCacheService.getMessages(gatewayConfigId, cacheAgentId, key);
      }
      if (isStaleRestore()) {
        dbg(`cache: drop stale restore for key=${key}`);
        return false;
      }
      const restored = cached.slice(-HISTORY_PAGE_SIZE).map(message => cachedMessageToUiMessage(message, key));
      if (restored.length === 0) {
        if (options?.clearWhenEmpty) {
          setMessages(previous => previous.filter(message => !visibleIdsAtStart.has(message.id)));
        }
        localOlderMessagesRef.current = [];
        localHistoryPaging.resetLocalHistoryPaging(key);
        return false;
      }
      cacheHydrationMessageIdsRef.current = new Set(restored.map(message => message.id));
      setMessages((prev) => {
        const fresh = prev.filter(message => !visibleIdsAtStart.has(message.id));
        const merged = preserveMessagePresentation(fresh, preserveOptimisticAssistantMessage(fresh, restored));
        return areUiMessagesEquivalent(prev, merged) ? prev : merged;
      });
      localOlderMessagesRef.current = [];
      localHistoryPaging.resetLocalHistoryPaging(key);
      dbg(
        `cache: restored ${restored.length} msgs for key=${key} `
        + `| ${summarizeMessages('cache', restored)}`,
      );
      return true;
    } catch {
      if (isStaleRestore()) return false;
      if (options?.clearWhenEmpty) {
        setMessages(previous => previous.filter(message => !visibleIdsAtStart.has(message.id)));
      }
      localOlderMessagesRef.current = [];
      localHistoryPaging.resetLocalHistoryPaging(key);
      return false;
    }
  }, [currentAgentId, dbg, gatewayConfigId, localHistoryPaging, sessionKeyRef]);

  useEffect(() => {
    if (!initialPreview?.sessionKey) return;
    if (sessionKeyRef.current) return;
    sessionKeyRef.current = initialPreview.sessionKey;
    cacheHydrationSessionKeyRef.current = initialPreview.sessionKey;
    void restoreCachedMessages(initialPreview.sessionKey, {
      clearWhenEmpty: true,
      sessionId: initialPreview.sessionId,
    }).then((restored) => {
      if (restored) {
        setHistoryLoaded(true);
      }
    });
  }, [initialPreview, restoreCachedMessages, sessionKeyRef]);

  useEffect(() => {
    if (!gatewayConfigId || startupPreviewRestoredRef.current) return;
    if (sessionKeyRef.current) return;

    startupPreviewRestoredRef.current = true;
    let cancelled = false;

    const restoreStartupPreview = async () => {
      const [rawSnapshot, cachedSessions] = await Promise.all([
        StorageService.getLastOpenedSessionSnapshot(gatewayConfigId, currentAgentId).catch(() => null),
        ChatCacheService.listSessions().catch((): CachedSessionMeta[] => []),
      ]);
      const snapshot = sanitizeSnapshotForAgent(rawSnapshot, currentAgentId, { mainSessionKey });
      if (cancelled || sessionKeyRef.current) return;

      const snapshotPreview = buildSnapshotPreviewSession(snapshot);
      const previewCacheKey = snapshot?.sessionKey ?? mainSessionKey;
      const cachedPreview = buildCachedPreviewSessions(cachedSessions, gatewayConfigId, previewCacheKey)
        .filter((session) => isSessionKeyInAgentScope(session.key, currentAgentId, { mainSessionKey }));
      const previewSessions = [...snapshotPreview, ...cachedPreview]
        .filter((session, index, list) => list.findIndex((item) => item.key === session.key) === index);
      if (previewSessions.length > 0) {
        setSessions((prev) => (prev.length > 0 ? prev : previewSessions));
      }

      const previewKey = snapshot?.sessionKey ?? previewSessions[0]?.key ?? null;
      if (!previewKey) return;
      const previewSession = previewSessions.find((session) => session.key === previewKey);

      sessionKeyRef.current = previewKey;
      setSessionKey(previewKey);
      historyLimitRef.current = HISTORY_PAGE_SIZE;
      setHasMoreHistory(true);
      historyRawCountRef.current = 0;
      localOlderMessagesRef.current = [];
      localHistoryPaging.resetLocalHistoryPaging(previewKey);

      cacheHydrationSessionKeyRef.current = previewKey;
      const restored = await restoreCachedMessages(previewKey, {
        clearWhenEmpty: true,
        sessionId: previewSession?.sessionId,
      });
      if (cancelled || !restored) return;
      setHistoryLoaded(true);
      dbg(`cache: startup preview restored for key=${previewKey}`);
    };

    void restoreStartupPreview();

    return () => {
      cancelled = true;
    };
  }, [currentAgentId, dbg, gatewayConfigId, localHistoryPaging, mainSessionKey, restoreCachedMessages, sessionKeyRef, setSessionKey]);

  const loadHistory = useCallback(async (key: string, limit = historyLimitRef.current,
    options?: { older?: boolean; head?: SessionHistory }): Promise<number> => {
    if (!mountedRef.current || readScopeRef.current !== readScope) return 0;
    const requestKey = `${key}::${limit}${options?.older ? '::older' : options?.head ? '::event' : ''}`;
    const inFlight = historyLoadInFlightRef.current.get(requestKey);
    if (inFlight && !options?.head) {
      dbg(`history: reuse in-flight load for key=${key} limit=${limit}`);
      return inFlight;
    }

    const scopeVersion = historyScopeVersionRef.current;
    const transportVersion = historyTransportVersionRef.current;
    // A supplied snapshot was observed before any queued wait. Do not make
    // old activity look freshly read when it finally reaches the cursor window.
    const reconciledAtMs = options?.head ? Date.now() : undefined;
    const previous = historyLoadTailRef.current;
    const precedingRead = previous?.scope === readScope && previous.key === key
      && previous.selection === scopeVersion && previous.transport === transportVersion ? previous.promise : null;
    const isRetiredScope = () => !mountedRef.current || readScopeRef.current !== readScope
      || scopeVersion !== historyScopeVersionRef.current || transportVersion !== historyTransportVersionRef.current
      || (!!sessionKeyRef.current && !sessionKeysMatch(sessionKeyRef.current, key));

    const request = (async (): Promise<number> => {
    // Head refreshes and earlier pages share one cursor window. A tool/result
    // refresh must not cancel a reader's page or let its older clone overwrite
    // a newer head. Execute in order and select the current cursor after waiting.
    if (precedingRead) await precedingRead.catch(() => 0);
    if (isRetiredScope()) return 0;
    markHermesConnectTrace('history_fetch_begin', {
      limit,
    });
    const requestId = ++historyRequestIdRef.current;
    const isStaleRequest = () => (
      isRetiredScope() || requestId !== historyRequestIdRef.current
    );

    let cursorAttempt = Boolean(options?.older || options?.head?.nextCursor);
    try {
      const requestedAtMs = reconciledAtMs ?? Date.now();
      const currentWindow = cursorWindowRef.current;
      let candidate = currentWindow?.scope === readScope && currentWindow.key === key ? currentWindow.window.clone() : null;
      let pageLimitReached = false;
      let historyResult: SessionHistory;
      if (options?.older) {
        if (!candidate?.nextCursor) return 0;
        let progress = 0;
        for (let pages = 0; pages < 8; pages++) {
          const cursor = candidate.nextCursor;
          if (!cursor || isStaleRequest()) return 0;
          const page = await requireAdapter(adapter).loadSession(key, { limit: HISTORY_PAGE_SIZE, cursor });
          if (isStaleRequest()) return 0;
          progress = candidate.append(page, cursor);
          if (progress > 0 || !candidate.nextCursor) break;
          if (pages === 7) pageLimitReached = true;
        }
        historyResult = candidate.snapshot();
      } else {
        const head = options?.head ?? await requireAdapter(adapter).loadSession(key, { limit });
        if (isStaleRequest()) return 0;
        if (head.pagination === 'cursor' || head.nextCursor !== undefined || candidate) {
          cursorAttempt = true;
          if (head.key !== key) throw new Error('History belongs to another conversation');
          // A reset may keep the route key while replacing its native thread.
          if (candidate && candidate.snapshot().sessionId !== head.sessionId) candidate = null;
          candidate ??= new CursorHistoryWindow();
          candidate.acceptHead(head);
          // A first native page can contain only hidden items. Reach visible
          // content within a bounded read, otherwise expose manual continuation.
          for (let pages = 0; candidate.snapshot().messages.length === 0 && candidate.nextCursor && pages < 8; pages++) {
            const cursor = candidate.nextCursor;
            const page = await requireAdapter(adapter).loadSession(key, { limit: HISTORY_PAGE_SIZE, cursor });
            if (isStaleRequest()) return 0;
            candidate.append(page, cursor);
            if (pages === 7 && candidate.nextCursor && candidate.snapshot().messages.length === 0) pageLimitReached = true;
          }
          historyResult = candidate.snapshot();
        } else historyResult = head;
      }
      markHermesConnectTrace('history_fetch_done', {
        limit,
        messageCount: historyResult.messages.length,
      });
      const history = projectSessionHistory(historyResult);
      const currentSessionId = historyResult.sessionId;

      if (isStaleRequest()) {
        dbg(`history: drop stale fetch result for key=${key}`);
        return history.length;
      }

      if (!options?.older && currentSessionId) {
        setSessions((prev) => {
          let matched = false;
          const next = prev.map((session) => {
            if (!sessionKeysMatch(session.key, key)) return session;
            matched = true;
            return session.sessionId !== currentSessionId
              ? { ...session, sessionId: currentSessionId }
              : session;
          });
          if (matched) return next;
          return [...next, { key, kind: 'unknown', sessionId: currentSessionId }];
        });
      }

      if (!options?.older && historyResult.thinkingLevel) {
        setThinkingLevel(historyResult.thinkingLevel);
      }

      const cachedImages = await getAllCachedForSession(key).catch(() => []);
      if (isStaleRequest()) {
        dbg(`history: drop stale cache result for key=${key}`);
        return history.length;
      }

      const usedCacheIndices = new Set<number>();

      dbg(`history: ${history.length} msgs, cache: ${cachedImages.length} entries`);
      for (const cached of cachedImages) {
        dbg(`  cached: stableKey=${cached.stableKey?.slice(0, 16)}... ts=${cached.timestamp} uris=${cached.uris.length}`);
      }

      const uiMessages: UiMessage[] = [];
      const toCache: Array<{ text: string; ts: number; images: Array<{ base64: string; mimeType: string }>; idempotencyKey?: string }> = [];

      let currentTurnText = '';
      let currentTurnImages: string[] = [];
      let currentTurnFiles: UiFileAttachment[] = [];
      let currentTurnArtifacts: NonNullable<UiMessage['artifactAttachments']> = [];
      let currentTurnTimestamp = 0;
      let currentHistoryMessageId: string | undefined;
      let currentNormalizedMessageId: string | undefined;
      let currentNativeTurnId: string | undefined;
      let currentStartsTurn = false;
      let currentTurnModel = '';
      let hasAssistantTurn = false;
      const currentTurnHasContent = () => (
        currentTurnText.trim().length > 0
        || currentTurnImages.length > 0
        || currentTurnFiles.length > 0
        || currentTurnArtifacts.length > 0
      );

      const flushAssistantTurn = () => {
        if (!hasAssistantTurn) return;
        const hasTurnContent = currentTurnHasContent();
        if (hasTurnContent) {
          const idSeed = currentTurnText
            || (currentTurnArtifacts.length ? currentTurnArtifacts.map(a => a.artifactId).join('_') : `${currentTurnImages.length}_img_${currentTurnFiles.length}_file`);
          uiMessages.push({
            id: currentNormalizedMessageId ?? stableMessageId('assistant', currentTurnTimestamp, idSeed),
            historyMessageId: currentHistoryMessageId,
            turnId: currentNativeTurnId,
            ...(currentStartsTurn ? { startsTurn: true as const } : {}),
            role: 'assistant',
            text: currentTurnText,
            timestampMs: currentTurnTimestamp > 0 ? currentTurnTimestamp : undefined,
            imageUris: currentTurnImages.length > 0 ? currentTurnImages : undefined,
            artifactAttachments: currentTurnArtifacts.length ? currentTurnArtifacts : undefined,
            fileAttachments: currentTurnFiles.length > 0 ? currentTurnFiles : undefined,
            modelLabel: currentTurnModel || undefined,
          });
        }

        currentTurnText = '';
        currentTurnImages = [];
        currentTurnFiles = [];
        currentTurnArtifacts = [];
        currentTurnTimestamp = 0;
        currentHistoryMessageId = undefined;
        currentNormalizedMessageId = undefined;
        currentNativeTurnId = undefined;
        currentStartsTurn = false;
        currentTurnModel = '';
        hasAssistantTurn = false;
      };

      let prevRole: string | undefined;

      for (const message of history) {
        if (message.role === 'system' && message.displaySystem === true) {
          flushAssistantTurn();
          const text = extractText(message.content);
          const timestampMs = parseMessageTimestamp(message);
          const id = typeof message.id === 'string' ? `system_history_${message.id}` : stableMessageId('system', timestampMs, text);
          if (text.trim() && !uiMessages.some(row => row.id === id)) uiMessages.push({
            id, historyMessageId: typeof message.id === 'string' ? message.id : undefined,
            role: 'system', text, timestampMs: timestampMs > 0 ? timestampMs : undefined,
          });
          prevRole = 'system';
          continue;
        }

        if (message.role === 'user') {
          flushAssistantTurn();
          const rawText = extractText(message.content);
          const text = sanitizeUserMessageText(rawText);
          let imageUris = extractImageUris(message.content);
          const fileAttachments = extractFileAttachments(message.content);
          const rawImages = extractImageRawData(message.content);
          let displayText = text;

          const meta = (message as Record<string, unknown>).__openclaw as { truncated?: boolean } | undefined;
          const msgTs = parseMessageTimestamp(message);
          const idempotencyKey = extractIdempotencyKey(message);
          const hasImg = hasImageBlocks(message.content);
          const stableKey = generateStableKey('user', msgTs, text);
          dbg(`user: stableKey=${stableKey.slice(0, 16)}... ts=${msgTs} trunc=${!!meta?.truncated} hasImg=${hasImg} uris=${!!imageUris} idemp=${idempotencyKey ? 'yes' : 'no'}`);

          let imageDimensions: Array<{ width: number; height: number }> | undefined;

          const likelyMissingImagePayload = !imageUris
            && (meta?.truncated || hasImageBlocks(message.content) || text.startsWith('📷 ') || (text.trim() === '' && cachedImages.length > 0));

          if (likelyMissingImagePayload) {
            const match = findCachedEntry(
              cachedImages,
              { idempotencyKey, timestamp: msgTs, role: 'user', content: text },
              usedCacheIndices,
            );
            if (match) {
              usedCacheIndices.add(match.index);
              imageUris = match.entry.uris;
              imageDimensions = match.entry.imageDimensions;
              displayText = match.entry.messageText;
              dbg(`  matched: stableKey=${match.entry.stableKey.slice(0, 16)}... (by ${idempotencyKey && match.entry.idempotencyKey === idempotencyKey ? 'idempotencyKey' : 'stableKey'})`);
            } else {
              dbg(`  no match found for ts=${msgTs}`);
            }
          }

          if (rawImages && msgTs > 0) {
            const userStableKey = generateStableKey('user', msgTs, text);
            const alreadyCached = cachedImages.some((cached) => cached.stableKey === userStableKey);
            if (!alreadyCached) toCache.push({ text, ts: msgTs, images: rawImages, idempotencyKey });
          }

          if (shouldHideMessage({ role: 'user', text: displayText })) continue;
          if (displayText.trim() === '' && !imageUris && !fileAttachments) continue;

          // Build imageMetas from URIs + cached dimensions
          let imageMetas: ImageMeta[] | undefined;
          if (imageUris && imageUris.length > 0) {
            imageMetas = imageUris.map((uri, idx) => ({
              uri,
              width: imageDimensions?.[idx]?.width ?? 0,
              height: imageDimensions?.[idx]?.height ?? 0,
            }));
          }

          // Deduplicate exact same history item by stable ID only.
          const userIdSeed = displayText
            || fileAttachments?.map((file) => file.fileName ?? file.mimeType).join('|')
            || '';
          const attribution = normalizeMessageAttribution(message.attribution);
          const cacheRowId = typeof message.cacheRowId === 'string' && /^usr_/.test(message.cacheRowId)
            ? message.cacheRowId : undefined;
          const normalizedMessageId = typeof message.normalizedMessageId === 'string' && message.normalizedMessageId
            ? message.normalizedMessageId : undefined;
          const userMsgId = cacheRowId ?? normalizedMessageId ?? stableMessageId('user', msgTs, attribution
            ? `${typeof message.id === 'string' ? message.id : JSON.stringify(attribution)}:${userIdSeed}` : userIdSeed);
          if (uiMessages.some((item) => item.id === userMsgId)) continue;

          uiMessages.push({
            id: userMsgId,
            historyMessageId: typeof message.id === 'string' ? message.id : undefined,
            role: 'user',
            turnId: validTurnIdentity(message.turnId),
            ...(attribution ? { attribution } : {}),
            ...(message.sentLocally === true ? { sentLocally: true as const } : {}),
            ...(message.sendUncertain === true ? { sendUncertain: true } : {}),
            text: displayText,
            idempotencyKey,
            timestampMs: msgTs > 0 ? msgTs : undefined,
            imageUris,
            imageMetas,
            fileAttachments,
          });
          prevRole = 'user';
          continue;
        }

        if (message.role === 'assistant') {
          if (isAssistantDeliveryMirrorMessage(message)) {
            flushAssistantTurn();
            prevRole = 'assistant';
            continue;
          }
          if (isAssistantSilentReplyMessage(message)) {
            flushAssistantTurn();
            prevRole = 'assistant';
            continue;
          }
          const msgTs = parseMessageTimestamp(message);
          const text = extractAssistantDisplayText(message.content);
          const containsToolCallBlock = Array.isArray(message.content)
            && message.content.some((rawBlock) => {
              if (!rawBlock || typeof rawBlock !== 'object') return false;
              const block = rawBlock as Record<string, unknown>;
              return String(block.type ?? '').toLowerCase() === 'toolcall';
            });

          const shouldStartNewTurn = hasAssistantTurn
            && currentTurnHasContent()
            && (prevRole === 'user'
              || prevRole === 'assistant'
              || prevRole === 'toolResult'
              || containsToolCallBlock);
          if (shouldStartNewTurn) {
            flushAssistantTurn();
          }

          hasAssistantTurn = true;
          currentHistoryMessageId = typeof message.id === 'string' ? message.id : undefined;
          currentNormalizedMessageId = typeof message.normalizedMessageId === 'string' && message.normalizedMessageId
            ? message.normalizedMessageId : undefined;
          currentNativeTurnId = validTurnIdentity(message.turnId);
          currentStartsTurn ||= message.startsTurn === true;
          prevRole = 'assistant';
          if (msgTs > 0) currentTurnTimestamp = msgTs;

          const msgRec = message as Record<string, unknown>;
          if (!currentTurnModel) {
            const model = typeof msgRec.model === 'string' ? msgRec.model : '';
            const provider = typeof msgRec.provider === 'string' ? msgRec.provider : '';
            if (model) {
              currentTurnModel = provider ? `${provider}/${model}` : model;
            }
          }

          if (text.trim().length > 0) {
            currentTurnText = currentTurnText ? `${currentTurnText}\n${text}` : text;
          }

          currentTurnArtifacts.push(...extractHistoryAttachments(message.content).filter(a => a.artifactId));
          const inlineContent = Array.isArray(message.content) ? message.content.filter(block => !block?.artifactId && !block?.attachment?.artifactId) : message.content;
          appendUniqueUris(currentTurnImages, extractImageUris(inlineContent));
          appendUniqueFileAttachments(currentTurnFiles, extractFileAttachments(inlineContent));

          if (Array.isArray(message.content)) {
            for (let index = 0; index < message.content.length; index++) {
              const rawBlock = message.content[index];
              if (!rawBlock || typeof rawBlock !== 'object') continue;
              const block = rawBlock as Record<string, unknown>;
              const type = String(block.type ?? '').toLowerCase();
              if (type !== 'toolcall') continue;

              const name = readToolName(block);
              const argsRaw = block.arguments ?? block.args ?? block.input;
              const toolCallId = readToolCallId(block);
              const id = `toolcall_${toolCallId ?? `${msgTs}_${index}_${uiMessages.length}`}`;
              if (uiMessages.some((item) => item.id === id)) continue;

              // Text in the same assistant record precedes its tool calls.
              flushAssistantTurn();
              uiMessages.push({
                id,
                role: 'tool',
                turnId: validTurnIdentity(message.turnId),
                text: '',
                toolName: name,
                toolStatus: 'running',
                toolSummary: formatToolOneLinerLocalized(name, argsRaw, t),
                toolArgs: argsRaw ? stringifyUnknown(argsRaw) : undefined,
                toolStartedAt: msgTs > 0 ? msgTs : undefined,
              });
            }
          }
          continue;
        }

        if (message.role === 'toolResult') {
          // Keep assistant/tool interleaving stable: if assistant text was buffered,
          // flush it before rendering the following tool result row.
          if (hasAssistantTurn && currentTurnHasContent()) {
            flushAssistantTurn();
          }
          prevRole = 'toolResult';
          const msgTs = parseMessageTimestamp(message);

          const msgRecord = message as Record<string, unknown>;
          const toolCallId = readToolCallId(msgRecord);
          const name = readToolName(msgRecord);
          const hasError = !!(msgRecord.isError || msgRecord.error);
          const toolArgs = typeof msgRecord.toolArgs === 'string'
            ? msgRecord.toolArgs
            : msgRecord.args !== undefined
              ? stringifyUnknown(msgRecord.args)
              : undefined;
          const toolStartedAt = typeof msgRecord.toolStartedAt === 'number'
            ? msgRecord.toolStartedAt
            : undefined;
          const reportedUnsettled = msgRecord.toolStatusReported === true
            && (msgRecord.toolStatus === 'unknown' || msgRecord.toolStatus === 'running');
          const toolFinishedAt = reportedUnsettled ? undefined : typeof msgRecord.toolFinishedAt === 'number'
            ? msgRecord.toolFinishedAt
            : (msgTs > 0 ? msgTs : undefined);
          const toolDurationMs = reportedUnsettled ? undefined : typeof msgRecord.toolDurationMs === 'number'
            ? msgRecord.toolDurationMs
            : (
              typeof toolStartedAt === 'number' && typeof toolFinishedAt === 'number'
                ? Math.max(0, toolFinishedAt - toolStartedAt)
                : undefined
            );

          const outputText = extractText(message.content);
          const outputValue = outputText
            || (typeof msgRecord.output === 'string' ? msgRecord.output : undefined)
            || msgRecord.output
            || msgRecord.result
            || msgRecord.toolOutput
            || msgRecord.text;
          const output = outputValue !== undefined ? stringifyUnknown(outputValue) : '';

          let existingIdx = -1;
          if (toolCallId) {
            const targetId = `toolcall_${toolCallId}`;
            for (let index = uiMessages.length - 1; index >= 0; index--) {
              if (uiMessages[index].id === targetId) {
                existingIdx = index;
                break;
              }
            }
          }

          if (existingIdx >= 0) {
            const existing = uiMessages[existingIdx];
            const baseSummary = stripToolStatusPrefix(existing.toolSummary ?? '', t)
              || formatToolOneLinerLocalized(name, undefined, t);
            const finishedAt = reportedUnsettled ? undefined : msgTs > 0 ? msgTs : existing.toolFinishedAt;
            const durationMs = (
              existing.toolStartedAt !== undefined
              && typeof finishedAt === 'number'
            )
              ? Math.max(0, finishedAt - existing.toolStartedAt)
              : reportedUnsettled ? undefined : existing.toolDurationMs;
            uiMessages[existingIdx] = {
              ...existing,
              toolName: existing.toolName ?? name,
              toolStatus: msgRecord.toolStatus === 'unknown' ? 'unknown'
                : msgRecord.toolStatus === 'running' ? 'running' : hasError ? 'error' : 'success',
              ...(msgRecord.toolStatusReported === true ? { toolStatusReported: true as const } : {}),
              toolSummary: reportedUnsettled ? baseSummary : hasError
                ? t('Failed {{name}}', { ns: 'chat', name: baseSummary })
                : t('Completed {{name}}', { ns: 'chat', name: baseSummary }),
              toolArgs: existing.toolArgs ?? toolArgs,
              toolDetail: output || undefined,
              toolDurationMs: durationMs ?? toolDurationMs,
              toolStartedAt: existing.toolStartedAt ?? toolStartedAt,
              toolFinishedAt: finishedAt ?? toolFinishedAt,
            };
          } else {
            const baseSummary = formatToolOneLinerLocalized(name, undefined, t);
            uiMessages.push({
              id: toolCallId && msgRecord.normalizedToolId === `toolcall_${toolCallId}`
                ? `toolcall_${toolCallId}` : `toolresult_${toolCallId ?? uiMessages.length}`,
              role: 'tool',
              turnId: validTurnIdentity(message.turnId),
              ...(message.startsTurn === true ? { startsTurn: true as const } : {}),
              text: '',
              toolName: name,
              toolStatus: msgRecord.toolStatus === 'unknown' ? 'unknown'
                : msgRecord.toolStatus === 'running' ? 'running' : hasError ? 'error' : 'success',
              ...(msgRecord.toolStatusReported === true ? { toolStatusReported: true as const } : {}),
              toolSummary: reportedUnsettled ? baseSummary : hasError
                ? t('Failed {{name}}', { ns: 'chat', name: baseSummary })
                : t('Completed {{name}}', { ns: 'chat', name: baseSummary }),
              toolArgs,
              toolDetail: output || undefined,
              toolDurationMs,
              toolStartedAt,
              toolFinishedAt,
            });
          }
          continue;
        }

        if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'toolResult') continue;
      }
      flushAssistantTurn();

      // An explicitly inactive session also closes the latest turn, even if the
      // user has not sent another message. Missing results are not proof of success.
      const lastUserIndex = uiMessages.findLastIndex(item => item.role === 'user');
      const inactiveToolBoundary = historyResult.hasActiveRun === false
        ? uiMessages.length
        : lastUserIndex;
      for (let index = 0; index < inactiveToolBoundary; index++) {
        if (uiMessages[index].role === 'tool' && uiMessages[index].toolStatus === 'running') {
          uiMessages[index] = { ...uiMessages[index], toolStatus: 'unknown' };
        }
      }

      if (toCache.length > 0) {
        for (const item of toCache) {
          await cacheMessageImages(key, item.text, item.images, { timestamp: item.ts, idempotencyKey: item.idempotencyKey, role: 'user' });
        }
        dbg(`cached ${toCache.length} new image(s) from history`);
      }

      if (isStaleRequest()) {
        dbg(`history: drop stale parsed result for key=${key}`);
        return history.length;
      }
      if (candidate) cursorWindowRef.current = { scope: readScope, key, window: candidate };
      historyRawCountRef.current = history.length;
      setHasMoreHistory(candidate ? Boolean(candidate.nextCursor) : history.length >= limit || history.length > 0);
      setHistoryLoadMoreError(pageLimitReached);
      historyCommitVersionRef.current += 1;
      const allowOptimisticPreservation = shouldPreserveOptimisticAssistant({
        pendingHydrationSessionKey: cacheHydrationSessionKeyRef.current,
        targetSessionKey: key,
      });
      setMessages((prev) => {
        const lineageMergedMessages = prependUniqueMessages(uiMessages, localOlderMessagesRef.current);
        // Exclude stale cached rows, not messages sent while initial hydration
        // was in flight. The latter must remain visible even on an empty page.
        const preservable = retireAliasedTools(allowOptimisticPreservation ? prev
          : prev.filter(message => !cacheHydrationMessageIdsRef.current.has(message.id)), lineageMergedMessages, historyResult.toolCallAliases);
        const reconciled = preserveMessagePresentation(preservable,
          preserveOptimisticAssistantMessage(preservable, lineageMergedMessages));
        const measured = measuredToolsRef?.current ?? [];
        const mergedMessages = preserveToolTiming(measured.length > 0 ? [...prev, ...measured] : prev,
          preserveLocalTimelineRows(prev, allowOptimisticPreservation ? reconciled
            : preserveHydratedMessageKeys(prev, reconciled)), historyResult.toolCallAliases);
        dbg(
          `history:setMessages key=${key} allowPreserve=${allowOptimisticPreservation} `
          + `currentSessionId=${currentSessionId ?? 'none'} `
          + `| ${summarizeMessages('prev', prev)} `
          + `| ${summarizeMessages('nextRaw', uiMessages)} `
          + `| ${summarizeMessages('nextMerged', mergedMessages)}`,
        );
        const same = areUiMessagesEquivalent(prev, mergedMessages);
        return same ? prev : mergedMessages;
      });
      if (cacheHydrationSessionKeyRef.current === key) {
        cacheHydrationSessionKeyRef.current = null;
      }
      if (!options?.older) setActivitySnapshot({ ...historyResult, requestedAtMs });
      setHistoryLoaded(true);
      markHermesConnectTrace('history_loaded', {
        messageCount: uiMessages.length,
        sessionKeyPresent: Boolean(sessionKeyRef.current),
      });
      return history.length;
    } catch {
      if (cursorAttempt && !isStaleRequest()) {
        setHistoryLoadMoreError(true);
        setHasMoreHistory(true);
      }
      if (cacheHydrationSessionKeyRef.current === key) {
        cacheHydrationSessionKeyRef.current = null;
      }
      if (!isStaleRequest()) {
        const connState = adapter?.state ?? 'idle';
        if (shouldSuppressHistoryLoadError(connState)) {
          dbg(`history: suppressed load error while connection state=${connState}`);
        } else {
          dbg(`history: failed to load for key=${key}; keeping cached/current messages`);
        }
        setHistoryLoaded(true);
        markHermesConnectTrace('history_loaded_error_path', {
          connectionState: connState,
          sessionKeyPresent: Boolean(sessionKeyRef.current),
        });
      }
      return 0;
    }
    })();

    historyLoadInFlightRef.current.set(requestKey, request);
    const tail = { scope: readScope, key, selection: scopeVersion, transport: transportVersion, promise: request };
    historyLoadTailRef.current = tail;
    try {
      return await request;
    } finally {
      const current = historyLoadInFlightRef.current.get(requestKey);
      if (current === request) {
        historyLoadInFlightRef.current.delete(requestKey);
      }
      if (historyLoadTailRef.current === tail) historyLoadTailRef.current = null;
    }
  }, [adapter, dbg, measuredToolsRef, readScope, sessionKeyRef, t]);

  const resetReloadRef = useRef(loadHistory);
  resetReloadRef.current = loadHistory;
  useEffect(() => {
    if (!adapter) return;
    let subscribed = true;
    const unsubscribe = onSessionReset(adapter, target => {
      const version = historyScopeVersionRef.current;
      const isCurrent = () => subscribed && mountedRef.current && readScopeRef.current === readScope
        && sessionKeyRef.current === target.key && target.agentId === currentAgentId;
      if (!isCurrent()) return null;
      let retiredVersion: number | null = null;
      return {
        isCurrent: () => isCurrent() && historyScopeVersionRef.current === version,
        retire() {
          retireHistory(target.key);
          retiredVersion = historyScopeVersionRef.current;
          resetCacheReadBlockedRef.current = retiredVersion;
          // Only this explicit ACK retires omitted native identity/preview.
          setSessions(previous => previous.map(session => {
            if (session.key !== target.key) return session;
            const { sessionId: _id, lastMessagePreview: _preview, ...remaining } = session;
            return remaining;
          }));
          setHasMoreHistory(false);
        },
        reload(cacheDeleted: boolean) {
          if (retiredVersion === null || !isCurrent() || historyScopeVersionRef.current !== retiredVersion) return;
          if (cacheDeleted) resetCacheReadBlockedRef.current = null;
          return resetReloadRef.current(target.key, HISTORY_PAGE_SIZE);
        },
      };
    });
    return () => { subscribed = false; unsubscribe(); };
  }, [adapter, currentAgentId, readScope, retireHistory, sessionKeyRef]);

  const onRefresh = useCallback(async () => {
    const request = beginSessionRead('refresh');
    if (!request.isCurrent()) return;
    const refreshId = ++refreshIdRef.current;
    setRefreshing(true);
    try {
      const startKey = sessionKeyRef.current;
      const startMessages = messagesRef.current;
      dbg(`refresh:start currentKey=${startKey ?? 'null'} | ${summarizeMessages('visible', startMessages)}`);
      const list = await listAdapterSessions(adapter, currentAgentId, request.isCurrentCatalog);
      if (!request.isCurrentCatalog()) return;
      setSessions(list);

      const currentKey = sessionKeyRef.current;
      const currentMessages = messagesRef.current;
      const currentHistoryLoaded = historyLoadedRef.current;

      const selected = routeSessionKey
        ? list.find((session) => session.key === routeSessionKey) ?? { key: routeSessionKey, kind: 'unknown' as const }
        : selectSessionForCurrentAgent({
        sessions: list,
        mainSessionKey,
        currentKey,
      });
      const fallbackKey = (
        selected?.key
        ?? (currentKey && isSessionKeyInAgentScope(currentKey, currentAgentId, { mainSessionKey }) ? currentKey : null)
        ?? mainSessionKey
      );

      if (!sessionKeyRef.current || sessionKeyRef.current !== fallbackKey) {
        sessionKeyRef.current = fallbackKey;
        setSessionKey(fallbackKey);
        request.didSelect();
      }

      const shouldRestoreCache = shouldRestoreCacheBeforeHistoryRefresh({
        targetKey: fallbackKey,
        currentKey,
        historyLoaded: currentHistoryLoaded,
        currentMessages,
      });
      if (shouldRestoreCache) {
        cacheHydrationSessionKeyRef.current = fallbackKey;
        await restoreCachedMessages(fallbackKey, { sessionId: selected?.sessionId });
        if (!request.isCurrent()) return;
      } else {
        dbg(`cache: skip restore for active session refresh key=${fallbackKey}`);
      }
      dbg(`refresh:loadHistory key=${fallbackKey} limit=${historyLimitRef.current}`);
      await loadHistory(fallbackKey, historyLimitRef.current);
      dbg(`refresh:done key=${fallbackKey}`);
    } catch {
      if (!request.isCurrent() || !sessionKeyRef.current) return;
      const currentMessages = messagesRef.current;
      const currentHistoryLoaded = historyLoadedRef.current;
      const shouldRestoreCache = shouldRestoreCacheBeforeHistoryRefresh({
        targetKey: sessionKeyRef.current,
        currentKey: sessionKeyRef.current,
        historyLoaded: currentHistoryLoaded,
        currentMessages,
      });
      if (shouldRestoreCache) {
        cacheHydrationSessionKeyRef.current = sessionKeyRef.current;
        await restoreCachedMessages(sessionKeyRef.current);
        if (!request.isCurrent()) return;
      } else {
        dbg(`cache: skip restore after refresh failure key=${sessionKeyRef.current}`);
      }
      dbg(`refresh:retryLoadHistory key=${sessionKeyRef.current} limit=${historyLimitRef.current}`);
      await loadHistory(sessionKeyRef.current, historyLimitRef.current);
    } finally {
      if (mountedRef.current && refreshId === refreshIdRef.current) setRefreshing(false);
    }
  }, [adapter, beginSessionRead, currentAgentId, dbg, loadHistory, mainSessionKey, routeSessionKey, restoreCachedMessages, sessionKeyRef, setSessionKey]);

  const onLoadMoreHistory = useCallback(async (retry = false) => {
    if (!sessionKey || loadingMoreHistory || refreshing || !hasMoreHistory || (historyLoadMoreError && !retry)) return;
    if (readScopeRef.current !== readScope || !mountedRef.current) return;
    if (retry) setHistoryLoadMoreError(false);
    if (loadMoreLockRef.current) return;
    loadMoreLockRef.current = true;
    const scopeVersion = historyScopeVersionRef.current;
    const transportVersion = historyTransportVersionRef.current;
    const isStalePage = () => !mountedRef.current || readScopeRef.current !== readScope
      || transportVersion !== historyTransportVersionRef.current || scopeVersion !== historyScopeVersionRef.current
      || !sessionKeysMatch(sessionKeyRef.current, sessionKey);

    const prevCount = historyRawCountRef.current;
    setLoadingMoreHistory(true);
    const nextLimit = historyLimitRef.current + HISTORY_PAGE_SIZE;

    try {
      const currentWindow = cursorWindowRef.current;
      if (currentWindow?.scope === readScope && currentWindow.key === sessionKey) {
        await loadHistory(sessionKey, historyLimitRef.current, { older: true });
        return;
      }
      const historyResult = await requireAdapter(adapter).loadSession(sessionKey, { limit: nextLimit });
      if (isStalePage()) return;
      const history = historyResult.messages;
      historyRawCountRef.current = history.length;

      if (history.length <= prevCount) {
        const localPage = await localHistoryPaging.loadOlderLocalPage(
          sessionKey,
          messagesRef.current,
          HISTORY_PAGE_SIZE,
        );
        if (isStalePage()) return;
        if (localPage.pageMessages.length > 0) {
          localOlderMessagesRef.current = prependUniqueMessages(
            localOlderMessagesRef.current,
            localPage.pageMessages,
          );
          setMessages((prev) => prependUniqueMessages(prev, localPage.pageMessages));
          setHasMoreHistory(localPage.hasMore);
        } else {
          setHasMoreHistory(false);
        }
        return;
      }

      await loadHistory(sessionKey, nextLimit);
      if (isStalePage()) return;
      historyLimitRef.current = nextLimit;
      setHasMoreHistory(history.length >= nextLimit);
    } catch {
      if (!isStalePage()) setHistoryLoadMoreError(true);
    } finally {
      if (!isStalePage()) {
        setLoadingMoreHistory(false);
        loadMoreLockRef.current = false;
      }
    }
  }, [adapter, hasMoreHistory, historyLoadMoreError, loadHistory, loadingMoreHistory, localHistoryPaging, readScope, refreshing, sessionKey, sessionKeyRef]);

  const applyReconciledHistory = useCallback((head: SessionHistory): boolean => {
    const current = cursorWindowRef.current;
    if (head.pagination !== 'cursor' && head.nextCursor === undefined && !(current?.scope === readScope && current.key === head.key)) return false;
    if (readScopeRef.current !== readScope || !sessionKeysMatch(sessionKeyRef.current, head.key)) return true;
    void loadHistory(head.key, historyLimitRef.current, { head });
    return true;
  }, [loadHistory, readScope, sessionKeyRef]);

  const reconcileLatestAssistantFromHistory = useCallback(async (
    key: string,
    options?: ReconcileAssistantOptions,
  ) => {
    const userTurnKey = latestUserTurnKey(messagesRef.current);
    const requestKey = JSON.stringify([buildReconcileRequestKey(key, options), userTurnKey]);
    const inFlight = historyReconcileInFlightRef.current.get(requestKey);
    if (inFlight) {
      dbg(`reconcile: reuse in-flight request for key=${requestKey}`);
      return inFlight;
    }

    const request = (async (): Promise<void> => {
    const scopeVersion = historyScopeVersionRef.current;
    try {
      const historyResult = await requireAdapter(adapter).loadSession(key, { limit: 12 });
      const history = projectSessionHistory(historyResult);

      let latestAssistant: (typeof history)[number] | undefined;
      for (let index = history.length - 1; index >= 0; index--) {
        const message = history[index];
        if (message.role === 'user') {
          // Some native transcripts wrap tool output in a user envelope. Only
          // an actual prompt starts another turn; never borrow its predecessor.
          const toolResultsOnly = Array.isArray(message.content) && message.content.length > 0
            && message.content.every(block => block?.type === 'tool_result');
          if (!toolResultsOnly) break;
        }
        if (message.role !== 'assistant') continue;
        if (isAssistantDeliveryMirrorMessage(message)) continue;
        if (isAssistantSilentReplyMessage(message)) continue;
        const text = extractAssistantDisplayText(message.content);
        if (!text.trim()) continue;
        latestAssistant = message;
        break;
      }
      if (!latestAssistant) return;

      const finalText = extractAssistantDisplayText(latestAssistant.content);
      const finalTimestamp = parseMessageTimestamp(latestAssistant);
      const latestRec = latestAssistant as Record<string, unknown>;
      const latestModel = typeof latestRec.model === 'string' ? latestRec.model : '';
      const latestProvider = typeof latestRec.provider === 'string' ? latestRec.provider : '';
      const finalModelLabel = latestModel ? (latestProvider ? `${latestProvider}/${latestModel}` : latestModel) : undefined;
      dbg(`reconcile: finalTextLen=${finalText.length}`);
      if (!finalText.trim()) return;

      setMessages((prev) => {
        if (scopeVersion !== historyScopeVersionRef.current || !sessionKeysMatch(sessionKeyRef.current, key)) return prev;
        if (latestUserTurnKey(prev) !== userTurnKey) return prev;
        const sourceId = typeof latestRec.id === 'string' ? latestRec.id : undefined;
        if (sourceId) {
          const userBoundary = prev.findLastIndex(message => message.role === 'user');
          if (prev.some((message, index) => index < userBoundary && message.role === 'assistant'
            && (message.historyMessageId ?? message.id) === sourceId)) return prev;
        }
        dbg(`reconcile:setMessages key=${key} | finalTextLen=${finalText.length} | ${summarizeMessages('prev', prev)}`);

        let currentRunIdx = -1;
        let lastAssistantIdx = -1;
        for (let index = prev.length - 1; index >= 0; index--) {
          // A prior final/abort row belongs to its own prompt. In particular,
          // reconnect may already have loaded a canonical reply for this turn.
          if (prev[index].role === 'user') break;
          if (prev[index].role !== 'assistant') continue;
          if (lastAssistantIdx < 0) lastAssistantIdx = index;
          if (prev[index].id.startsWith('final_') || prev[index].id.startsWith('abort_')) {
            currentRunIdx = index;
            break;
          }
        }

        if (currentRunIdx >= 0) {
          const target = prev[currentRunIdx];
          if (target.text === finalText) {
            dbg('reconcile: already up to date, skip');
            return prev;
          }
          dbg('reconcile: updating current run message with history data');
          const updated = [...prev];
          updated[currentRunIdx] = {
            ...target,
            text: finalText,
            timestampMs: finalTimestamp > 0 ? finalTimestamp : target.timestampMs,
            modelLabel: finalModelLabel ?? target.modelLabel,
          };
          dbg(`reconcile:updateCurrentRun key=${key} | ${summarizeMessages('updated', updated)}`);
          return updated;
        }

        if (lastAssistantIdx >= 0 && prev[lastAssistantIdx].text === finalText) {
          dbg('reconcile: last assistant already matches, skip');
          return prev;
        }

        if (!shouldAppendReconciledAssistant(finalTimestamp, options)) {
          dbg('reconcile: skip append without active recovery context');
          return prev;
        }

        dbg('reconcile: appending final assistant message');
        const appended = [...prev, {
          id: makeId('ast'),
          role: 'assistant' as const,
          text: finalText,
          timestampMs: finalTimestamp > 0 ? finalTimestamp : Date.now(),
          modelLabel: finalModelLabel,
        }];
        dbg(`reconcile:appended key=${key} | ${summarizeMessages('appended', appended)}`);
        return appended;
      });
    } catch {
    }
    })();

    historyReconcileInFlightRef.current.set(requestKey, request);
    try {
      await request;
    } finally {
      const current = historyReconcileInFlightRef.current.get(requestKey);
      if (current === request) {
        historyReconcileInFlightRef.current.delete(requestKey);
      }
    }
  }, [adapter, dbg, sessionKeyRef]);

  const loadSessionsAndHistory = useCallback(async () => {
    const request = beginSessionRead('bootstrap');
    if (!request.isCurrent()) return;
    const currentKey = sessionKeyRef.current;
    markHermesConnectTrace('history_bootstrap_begin', {
      currentKeyPresent: Boolean(currentKey),
    });

    // Fire both reads in parallel: cached snapshot + server session list
    const snapshotPromise = gatewayConfigId
      ? StorageService.getLastOpenedSessionSnapshot(gatewayConfigId, currentAgentId)
        .then((snapshot) => sanitizeSnapshotForAgent(snapshot, currentAgentId, { mainSessionKey }))
        .catch(() => null)
      : Promise.resolve(null);
    // Attach rejection handling immediately while the local snapshot is read.
    // Preserve the original fallback semantics when consuming the result below.
    const listPromise = listAdapterSessions(adapter, currentAgentId, request.isCurrentCatalog).then(
      sessions => ({ ok: true as const, sessions }),
      (error: unknown) => ({ ok: false as const, error }),
    );

    // Optimistic: prefer the currently visible main session; fall back to cached snapshot.
    const snapshot = await snapshotPromise;
    if (!request.isCurrent()) return;
    const snapshotPreview = buildSnapshotPreviewSession(snapshot);
    if (snapshotPreview.length > 0 && request.isCurrentCatalog()) {
      setSessions((prev) => (prev.length > 0 ? prev : snapshotPreview));
    }
    const preferredKey = routeSessionKey ?? (
      currentKey && isSessionKeyInAgentScope(currentKey, currentAgentId, { mainSessionKey })
        ? currentKey
        : snapshot?.sessionKey
          ?? (isBackendScopedMainSessionKey(mainSessionKey) ? mainSessionKey : null)
    );
    let optimisticHistoryPromise: Promise<number> | null = null;
    if (preferredKey) {
      // A reconnect refreshes the conversation already on screen: its rows keep
      // their place and render identity until canonical history merges into
      // them. Only another session, or one not loaded yet, starts from cache
      // (a cache snapshot lags the screen and carries no render keys).
      const restoreFromCache = shouldRestoreCacheBeforeHistoryRefresh({
        targetKey: preferredKey,
        currentKey,
        historyLoaded: historyLoadedRef.current,
        currentMessages: messagesRef.current,
      });
      sessionKeyRef.current = preferredKey;
      setSessionKey(preferredKey);
      request.didSelect();
      markHermesConnectTrace('session_key_selected', {
        source: 'preferred',
      });
      historyLimitRef.current = HISTORY_PAGE_SIZE;
      setHasMoreHistory(true);
      setHistoryLoaded(false);
      historyRawCountRef.current = 0;
      if (restoreFromCache) {
        cacheHydrationSessionKeyRef.current = preferredKey;
        void restoreCachedMessages(preferredKey, {
          sessionId: snapshot?.sessionKey === preferredKey ? snapshot.sessionId : undefined,
        });
      } else {
        dbg(`cache: skip restore for visible session reconnect key=${preferredKey}`);
      }
      optimisticHistoryPromise = loadHistory(preferredKey, HISTORY_PAGE_SIZE);
    }

    try {
      const result = await listPromise;
      if (!request.isCurrentCatalog()) return;
      if (!result.ok) throw result.error;
      const list = result.sessions;
      markHermesConnectTrace('sessions_list_done', {
        count: list.length,
      });
      setSessions(list);
      const selected = routeSessionKey
        ? list.find((session) => session.key === routeSessionKey) ?? { key: routeSessionKey, kind: 'unknown' as const }
        : selectSessionForCurrentAgent({
        sessions: list,
        mainSessionKey,
        currentKey: sessionKeyRef.current,
      });
      if (selected) {
        if (selected.key === preferredKey && optimisticHistoryPromise) {
          // Optimistic guess was correct — just await the already-running load
          await optimisticHistoryPromise;
        } else {
          // Different key than optimistic target — load the correct one
          // (stale optimistic result auto-dropped by historyRequestIdRef guard)
          sessionKeyRef.current = selected.key;
          setSessionKey(selected.key);
          request.didSelect();
          markHermesConnectTrace('session_key_selected', {
            source: 'selected',
          });
          historyLimitRef.current = HISTORY_PAGE_SIZE;
          setHasMoreHistory(true);
          setHistoryLoaded(false);
          historyRawCountRef.current = 0;
          cacheHydrationSessionKeyRef.current = selected.key;
          await restoreCachedMessages(selected.key, {
            clearWhenEmpty: true,
            sessionId: selected.sessionId,
          });
          if (!request.isCurrent()) return;
          await loadHistory(selected.key, HISTORY_PAGE_SIZE);
        }
      }
      if (!request.isCurrent()) return;
      markHermesConnectTrace('history_bootstrap_done', {
        sessionKeyPresent: Boolean(sessionKeyRef.current),
      });
    } catch {
      if (!request.isCurrent()) return;
      // If optimistic load is already running, let it finish
      if (optimisticHistoryPromise) {
        await optimisticHistoryPromise.catch(() => {});
        return;
      }
      const fallbackKey = preferredKey ?? mainSessionKey;
      sessionKeyRef.current = fallbackKey;
      setSessionKey(fallbackKey);
      request.didSelect();
      markHermesConnectTrace('session_key_selected', {
        source: 'fallback',
      });
      historyLimitRef.current = HISTORY_PAGE_SIZE;
      setHasMoreHistory(true);
      setHistoryLoaded(false);
      historyRawCountRef.current = 0;
      cacheHydrationSessionKeyRef.current = fallbackKey;
      void restoreCachedMessages(fallbackKey, { clearWhenEmpty: true });
      loadHistory(fallbackKey, HISTORY_PAGE_SIZE);
    }
  }, [adapter, beginSessionRead, currentAgentId, dbg, gatewayConfigId, loadHistory, mainSessionKey, routeSessionKey, restoreCachedMessages, setSessionKey]);

  const refreshCurrentSessionHistory = useCallback(async (options?: {
    afterInFlight?: boolean;
    isCurrent?: () => boolean;
  }) => {
    const currentKey = sessionKeyRef.current;
    if (!currentKey) return;
    const scopeVersion = historyScopeVersionRef.current;
    if (options?.afterInFlight) {
      // A read started on the old network cannot establish current history.
      // Wait once, then read again; newer concurrent reads still coalesce.
      const pending = historyLoadInFlightRef.current.get(`${currentKey}::${historyLimitRef.current}`);
      if (pending) await pending.catch(() => 0);
    }
    if (scopeVersion !== historyScopeVersionRef.current || sessionKeyRef.current !== currentKey
      || (options?.isCurrent && !options.isCurrent())) return;
    await loadHistory(currentKey, historyLimitRef.current);
  }, [loadHistory, sessionKeyRef]);

  return {
    messages,
    setMessages,
    sessionKey,
    setSessionKey,
    captureSessionScope,
    sessions,
    setSessions,
    refreshing,
    refreshingSessions,
    hasMoreHistory,
    historyLoadMoreError,
    retryLoadMoreHistory: () => {
      if (!sessionKey || readScopeRef.current !== readScope) return;
      const current = cursorWindowRef.current;
      if (current?.scope === readScope && current.key === sessionKey) return onLoadMoreHistory(true);
      setHistoryLoadMoreError(false);
      return loadHistory(sessionKey);
    },
    applyReconciledHistory,
    loadingMoreHistory,
    historyLoaded,
    activitySnapshot,
    thinkingLevel,
    setThinkingLevel,
    historyLimitRef,
    historyRawCountRef,
    loadMoreLockRef,
    setHasMoreHistory,
    setHistoryLoaded,
    onRefresh,
    onLoadMoreHistory,
    loadHistory,
    refreshCurrentSessionHistory,
    loadSessionsAndHistory,
    restoreCachedMessages,
    refreshSessions: useCallback(async () => {
      const request = beginSessionRead('sessions');
      if (!request.isCurrent()) return;
      const refreshId = ++sessionRefreshIdRef.current;
      setRefreshingSessions(true);
      try {
        const currentKey = sessionKeyRef.current;
        const list = await listAdapterSessions(adapter, currentAgentId, request.isCurrentCatalog);
        if (!request.isCurrentCatalog()) return;
        setSessions(list);

        const selected = routeSessionKey
        ? list.find((session) => session.key === routeSessionKey) ?? { key: routeSessionKey, kind: 'unknown' as const }
        : selectSessionForCurrentAgent({
          sessions: list,
          mainSessionKey,
          currentKey,
        });
        if (!selected) return;
        if (selected.key !== currentKey) {
          sessionKeyRef.current = selected.key;
          setSessionKey(selected.key);
          request.didSelect();
          setHistoryLoaded(false);
          cacheHydrationSessionKeyRef.current = selected.key;
          await restoreCachedMessages(selected.key, {
            clearWhenEmpty: true,
            sessionId: selected.sessionId,
          });
          if (!request.isCurrent()) return;
          await loadHistory(selected.key, historyLimitRef.current);
        }
      } catch {
        // silent
      } finally {
        if (mountedRef.current && refreshId === sessionRefreshIdRef.current) setRefreshingSessions(false);
      }
    }, [adapter, beginSessionRead, currentAgentId, gatewayConfigId, loadHistory, mainSessionKey, routeSessionKey, restoreCachedMessages, sessionKeyRef, setSessionKey]),
    reconcileLatestAssistantFromHistory,
  };
}

function buildReconcileRequestKey(
  sessionKey: string,
  options?: ReconcileAssistantOptions,
): string {
  const appendIfMissing = options?.appendIfMissing ? '1' : '0';
  const minTimestampMs = typeof options?.minTimestampMs === 'number' && Number.isFinite(options.minTimestampMs)
    ? String(options.minTimestampMs)
    : '0';
  return `${sessionKey}::append=${appendIfMissing}::min=${minTimestampMs}`;
}
