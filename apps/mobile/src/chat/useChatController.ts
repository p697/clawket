import { originalRunUserIndex } from './turnIdentity';
import { approvalMessage } from './approval-message';
import { appendDraftText } from './appendDraftText';
import { canFillStarter } from './conversation-starters';
import { requestExpired } from './request-deadline';
import { sameLiveToolCall, withToolMessage } from './liveToolMessages';
import { hasBackendEcho, rememberUncertainSend, recoverUncertainSends, reconcilePromptReceipts, useUncertainSends } from './sendRecovery';
import { deepSeekReplyFailureNotice } from "./agentSystemNotice";
import { describeReplyFailure, sanitizeReplyFailure } from './reply-failure';
import { localizeSendFailure, localizeSendRefusal } from './sendFailureNotice';
import { unconfirmedSendCopy } from './send-confirmation';
import { triggerRigidImpact, triggerSendHaptic, triggerSuccessHaptic, triggerWarningHaptic } from '../services/haptics';
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import {
  AppState,
  AppStateStatus,
  Keyboard,
  Platform,
} from "react-native";
import { useIsFocused } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import * as Network from "expo-network";
import { useTranslation } from "react-i18next";
import {
  AdapterError,
  isImageAttachmentMimeType,
  normalizeAttachmentMimeType,
  slashCommandRoute,
  supportsFileAttachments,
  LocalSendRejectedError,
  unsentSlashCommand,
  type AgentAdapter,
  type AgentDescriptor,
  type ConnectionState as AdapterConnectionState,
  type PendingApproval,
  type SessionDescriptor,
  type SessionHistory,
} from "@clawket/agent-protocol";
import {
  type AdapterChatUpdate,
  useAdapterChatEvents,
} from "./useAdapterChatEvents";
import type { ComposerHandle } from "../components/ui/Composer";
import { SLASH_COMMANDS, SlashCommand } from "../data/slash-commands";
import { useChatImagePicker } from "../hooks/useChatImagePicker";
import * as DocumentPicker from "expo-document-picker";

import { useChatImagePreview } from "../hooks/useChatImagePreview";
import { analyticsEvents } from "../services/analytics/events";
import { recordCompletedTurnForAutomaticReview } from "../services/auto-app-review";
import { cacheMessageImages } from "../services/image-cache";
import { StorageService } from "../services/storage";
import { ConnectionState, SessionInfo } from "../types";
import { PendingImage, UiMessage } from "../types/chat";
import { isAssistantSilentReplyMessage, sessionLabel } from "../utils/chat-message";
import { isAssistantDeliveryMirrorMessage, shouldHideMessage } from "@clawket/inbox";
import { sessionKeysMatch } from "../utils/session-key";
import { useChatAutoCache } from "../hooks/useChatAutoCache";
import { APPROVE_COMMAND, HISTORY_PAGE_SIZE, MAX_IMAGES } from "./constants";
import type { ChatControllerOptions } from "./types";
import { useAppContext } from "../contexts/AppContext";
import { onAdapterPathRecovered, recoverAdapterConnection } from '../connection/adapter-recovery';
import { networkPathHint } from '../connection/network-recovery';
import { onSessionReset } from '../connection/session-reset';
import {
  AgentActivity,
  agentIdFromSessionKey,
  applyDelta as applyActivityDelta,
  applyRunEnd,
  applyRunStart,
  applyToolStart as applyActivityToolStart,
} from "./agentActivity";
import {
  applyChildDelta,
  applyChildRunEnd,
  applyChildRunStart,
  applyChildToolStart,
  ChildSessionActivity,
} from "./childSessionActivity";
import { resolveCachedAgentIdentity } from "./cacheAgentIdentity";
import { shouldClearComposerInput } from "./composerClearPolicy";
import { canQueueMessage, canSendMessage } from "./composerInteractionPolicy";
import { deriveCurrentSessionActivity } from "./currentSessionActivity";
import { hasCompletedAssistantForRememberedRun } from "./runStateValidation";
import { useChatHistoryState } from "./useChatHistoryState";
import {
  buildLiveRunListData,
  liveReplyRenderKey,
  finalReplyTail,
  recoverLiveRunPresentation,
  extendRecoveredLiveRun,
  finishLiveRunPresentation,
  hasVisibleStreamText,
  mergeNewestFirstMessages,
  replyTextSegments,
  StreamSegment,
} from "./liveRunThread";
import {
  clearSessionRunState,
  markSessionRunDelta,
  markSessionRunStarted,
  rememberSessionRunIdentity,
  rememberSessionRunTool,
  SessionRunState,
  settleSessionRunTool,
} from "./sessionRunState";
import { shouldAdoptPendingOptimisticRunId } from "./pendingOptimisticRun";
import { validTurnIdentity, type RunWorkIdentity } from './turnIdentity';
import { preserveLocalTimelineRows, preserveMessagePresentation, preserveOptimisticAssistantMessage, preserveToolTiming, reconcileAcceptedSteeringMessage, retireAliasedTools } from "./historyMergePolicy";
import {
  FOREGROUND_REFRESH_AFTER_RECONNECT_TIMEOUT_MS,
  getForegroundRefreshDelayMs,
  shouldReconnectBeforeForegroundRefresh,
} from "./foregroundRefreshPolicy";
import {
  formatToolActivity,
  formatToolOneLinerLocalized,
  unwrapToolCall,
} from "@clawket/inbox";
import { useChatVoiceInput } from "./useChatVoiceInput";
import { useChatModelPicker } from "./useChatModelPicker";
import { useChatCommandPicker } from "./useChatCommandPicker";
import { isMacCatalyst } from "../utils/platform";
import {
  buildUserUiMessage,
  extractSlashCommand,
  readFileAsBase64,
  buildPromptAttachments,
  resolveAttachmentOnlyFallbackKey,
  sanitizeVisibleStreamText,
  summarizeAttachmentFormats,
} from "./chatControllerUtils";
import { useChatComposerDraft } from "./useChatComposerDraft";
import { useChatMessageQueue } from "./useChatMessageQueue";
import { useQueueReview } from "./useQueueReview";
import { stopNotice, type StopRequest } from "./stop-request";
import {
  canEnqueueMessage,
  holdMessageQueue,
  markQueuedMessageSending,
  nextDeliverableMessage,
  queuedMessageDelivery,
  removeQueuedMessage,
} from "./messageQueue";
import { useChatPasteAttachments } from "./useChatPasteAttachments";
import { useChatAgentIdentity } from "./useChatAgentIdentity";
import { useBufferedDebugLog } from "./useBufferedDebugLog";
import { preparePendingImagesForSend } from "./preparePendingImagesForSend";
import { mapAdapterSession, mapAdapterSessionPatch } from "./adapterChatMapping";
import {
  getConnectionPairApprovalStore,
  type ConnectionPairApprovalStore,
  type PairApprovalEntry,
} from "../connection/pair-approval-store";

/** Finished steps whose times this phone measured, newest last; enough for several long turns. */
const MEASURED_TOOL_LIMIT = 200;

type SilentCommandProbe = {
  sessionKey: string;
  latestText: string;
  finishing: boolean;
  timeout: ReturnType<typeof setTimeout> | null;
  resolve: (value: string) => void;
  reject: (reason: Error) => void;
};

function mapAdapterConnectionState(state: AdapterConnectionState): ConnectionState {
  switch (state) {
    case "idle":
      return "idle";
    case "connecting":
      return "connecting";
    case "handshaking":
      return "challenging";
    case "ready":
      return "ready";
    case "reconnecting":
      return "reconnecting";
    case "offline":
    case "error":
      return "closed";
  }
}

/** Conversation haptics play only for the conversation in front of an active app, never from the background. */
function conversationHapticsAllowed(focusedRef: { current: boolean }): boolean {
  return focusedRef.current && AppState.currentState === 'active';
}

/** One closing beat per run: OpenClaw reports a failed run as an error and then as a finished run. */
function playRunEndHaptic(runId: string, endedRunRef: { current: string | null }, play: () => void): void {
  if (endedRunRef.current === runId) return;
  endedRunRef.current = runId;
  play();
}

function mapAdapterAgent(agent: AgentDescriptor) {
  return {
    connectionId: agent.connectionId,
    id: agent.agentId,
    name: agent.name,
    identity: {
      name: agent.name,
      emoji: agent.emoji,
      avatarUrl: agent.avatarUrl,
    },
  };
}

function validStreamTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15 ? value : undefined;
}

function latestVisibleAssistant(history: SessionHistory): {
  text: string;
  timestampMs: number;
} | null {
  for (let index = history.messages.length - 1; index >= 0; index -= 1) {
    const message = history.messages[index];
    if (message.role !== "assistant") continue;
    if (isAssistantDeliveryMirrorMessage(message)) continue;
    if (isAssistantSilentReplyMessage(message)) continue;
    const text = message.text.trim();
    if (!text) continue;
    return { text: message.text, timestampMs: message.timestampMs ?? 0 };
  }
  return null;
}

async function readSendNetworkHint() {
  try {
    return networkPathHint(await Network.getNetworkStateAsync());
  } catch {
    return 'normal' as const;
  }
}

function reconnectAdapter(adapter: AgentAdapter | null): void {
  void recoverAdapterConnection(adapter).catch(() => undefined);
}

function mergeStreamText(previous: string | null, incoming: string, textMode?: 'snapshot' | 'delta'): string {
  if (textMode === 'snapshot') return incoming;
  if (textMode === 'delta') return `${previous ?? ''}${incoming}`;
  if (!previous || incoming.startsWith(previous)) return incoming;
  if (previous.startsWith(incoming)) return previous;
  return `${previous}${incoming}`;
}

function appendUniqueMessage(previous: UiMessage[], message: UiMessage): UiMessage[] {
  return previous.some((candidate) => candidate.id === message.id)
    ? previous
    : [...previous, message];
}

function shouldMergeFinalMessage(
  candidate: UiMessage,
  finalText: string,
  activeRunStartedAt: number | null,
): boolean {
  if (candidate.role !== "assistant") return false;
  if (candidate.id.startsWith("final_") || candidate.id.startsWith("abort_")) return false;
  const candidateText = candidate.text.replace(/\s+/g, " ").trim();
  const normalizedFinal = finalText.replace(/\s+/g, " ").trim();
  if (!candidateText || !normalizedFinal) return false;
  const candidateTimestamp = candidate.timestampMs ?? 0;
  if (
    activeRunStartedAt
    && candidateTimestamp > 0
    && candidateTimestamp + 1_000 < activeRunStartedAt
  ) {
    return false;
  }
  return candidateText.includes(normalizedFinal) || normalizedFinal.includes(candidateText);
}

// A local preflight never submitted this exact queue item. An uncertain
// acknowledgement, a failed run and an unrelated draft have no such target.
type SendFailure = string | { itemId: string; scope: string; reason: 'connection' | 'attachmentLimit' | 'attachmentRead' } | null;

export function useChatController({
  readOnly = false,
  adapter,
  routeConnectionId,
  routeAgentId,
  routeSessionKey,
  attachmentDraftScope,
  queueReviewAccess,
  debugMode,
  showAgentAvatar,
  chatSessionRequest,
  clearChatSessionRequest,
}: ChatControllerOptions) {
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const appContext = useAppContext();
  const { t } = useTranslation("chat");
  const [connectionState, setConnectionState] = useState<ConnectionState>(
    adapter ? mapAdapterConnectionState(adapter.state) : "idle",
  );
  const [input, setInputState] = useState("");
  const inputRevisionRef = useRef(0);
  const setInput = useCallback((next: SetStateAction<string>) => {
    inputRevisionRef.current += 1;
    setInputState(next);
  }, []);
  const [sendIssue, setSendFailureMessage] = useState<SendFailure>(null);
  const [sendFailureDetails, setSendFailureDetails] = useState<string | null>(null);
  const uncertainFailureRef = useRef<{ scope: string | null; message: UiMessage; specificReason?: boolean } | null>(null);
  const setSendFailure = useCallback((message: SendFailure) => {
    uncertainFailureRef.current = null;
    setSendFailureMessage(message);
    setSendFailureDetails(null);
  }, []);
  const composerRef = useRef<ComposerHandle>(null);
  const [isSending, setIsSending] = useState(false);
  // Delivery evidence for the user's own bubbles: optimistic ids whose prompt
  // the backend has not answered yet, and whether the current run was reported.
  const [unconfirmedMessageIds, setUnconfirmedMessageIds] = useState<ReadonlySet<string>>(() => new Set());
  const [runAcknowledged, setRunAcknowledged] = useState(false);
  const [isPreparingSend, setIsPreparingSend] = useState(false);
  const [pairingPending, setPairingPending] = useState(false);
  const [pairApprovalProjection, setPairApprovalProjection] = useState<Readonly<{
    adapter: AgentAdapter | null;
    entries: ReadonlyArray<PairApprovalEntry>;
  }>>({ adapter: null, entries: [] });
  const pairApprovalStoreRef = useRef<ConnectionPairApprovalStore | null>(null);
  const [copied, setCopied] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [compactionNotice, setCompactionNotice] = useState<string | null>(null);
  const [activityLabel, setActivityLabel] = useState<string | null>(null);
  const [slashSuggestionsDismissed, setSlashSuggestionsDismissed] =
    useState(false);
  const [staticThinkPickerVisible, setStaticThinkPickerVisible] =
    useState(false);
  const showDebug = debugMode ?? false;
  const { logs: debugLog, appendDebugLog: dbg } = useBufferedDebugLog(showDebug);
  const hasAdapter = adapter !== null;

  const sessionKeyRef = useRef<string | null>(routeSessionKey ?? null);
  const lastAdapterStateRef = useRef<AdapterConnectionState>("idle");
  const lastAdapterRef = useRef<AgentAdapter | null>(adapter);
  const resolvedExecApprovalsRef = useRef({ adapter, ids: new Set<string>() });
  if (resolvedExecApprovalsRef.current.adapter !== adapter) resolvedExecApprovalsRef.current = { adapter, ids: new Set() };
  const sendPreflightInFlightRef = useRef(false);
  const sendTriggerGuardRef = useRef(false);

  const [nativeRunIdentityEpoch, setNativeRunIdentityEpoch] = useState(0);
  const [chatStream, setChatStream] = useState<string | null>(null);
  const [chatStreamTimestampMs, setChatStreamTimestampMs] = useState<number | null>(null);
  const chatStreamTimestampRef = useRef<number | null>(null);
  const [chatStreamSegments, setChatStreamSegments] = useState<StreamSegment[]>(
    [],
  );
  const [chatToolMessages, setChatToolMessages] = useState<UiMessage[]>([]);
  const currentRunIdRef = useRef<string | null>(null);
  const chatStreamRef = useRef<string | null>(null);
  // The commentary item the live tail shows; null while the tail is reply text.
  const liveCommentaryItemRef = useRef<string | null>(null);
  const chatStreamSegmentsRef = useRef<StreamSegment[]>([]);
  const chatToolMessagesRef = useRef<UiMessage[]>([]);
  // Outlives the live rows: Codex, Claude Code and Pi history carries no step
  // timing, and its reloads land before and after the live rows are cleared.
  const measuredToolsRef = useRef<UiMessage[]>([]);
  const streamStartedAtRef = useRef<number | null>(null);
  const lastRunSignalAtRef = useRef(0);
  const lastRunRecoveryProbeAtRef = useRef(0);
  const pendingRunTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const foregroundRunRecoveryTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const foregroundRefreshTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const foregroundRefreshProbeSeqRef = useRef(0);
  const toolSettledRecoveryTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const postStreamHistoryRefreshTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const runRecoveryInFlightRef = useRef<{
    sessionKey: string;
    promise: Promise<void>;
  } | null>(null);
  const recentRunRecoveryRef = useRef<{
    sessionKey: string;
    at: number;
  } | null>(null);
  const historyReloadInFlightRef = useRef<{
    sessionKey: string;
    promise: Promise<number>;
  } | null>(null);
  const recentHistoryReloadRef = useRef<{
    sessionKey: string;
    at: number;
  } | null>(null);
  const sessionRunStateRef = useRef<Map<string, SessionRunState>>(new Map());
  const lastLiveRunEventRef = useRef<{ key: string; at: number } | null>(null);
  const recoveredActiveSessionRef = useRef<string | null>(null);
  const sessionAbortableRunRef = useRef<string | null>(null);
  const pendingOptimisticRunIdsRef = useRef<Map<string, string>>(new Map());
  const agentActivityRef = useRef<Map<string, AgentActivity>>(new Map());
  const childSessionActivityRef = useRef<Map<string, ChildSessionActivity>>(new Map());
  const lastConfirmedTransportAtRef = useRef(0);
  const forceSendProbeUntilRef = useRef(0);
  const [agentActiveCount, setAgentActiveCount] = useState(0);
  const [childSessionActivityVersion, setChildSessionActivityVersion] = useState(0);
  const onAgentActiveCountChange = useCallback((delta: 1 | -1) => {
    setAgentActiveCount((prev) => Math.max(0, prev + delta));
  }, []);
  const resetAgentActiveCount = useCallback(() => setAgentActiveCount(0), []);
  const onChildSessionActivityChange = useCallback(() => {
    setChildSessionActivityVersion((prev) => prev + 1);
  }, []);
  const compactionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silentCommandProbesRef = useRef<Map<string, SilentCommandProbe>>(new Map());


  // Quiet runs need verification, never a synthetic completion. A missing
  // response can mean a disconnected transport or a tool still running.
  const PENDING_RUN_INACTIVITY_MS = 22_000;
  const HISTORY_COMPLETION_IDLE_MS = 8_000;
  const POST_STREAM_HISTORY_REFRESH_DELAY_MS = 300;
  const RUN_RECOVERY_MIN_INTERVAL_MS = 1_500;
  const HISTORY_RELOAD_MIN_INTERVAL_MS = 1_500;
  const ORPHAN_RUNNING_TOOL_GRACE_MS = 20_000;
  const requestPendingRunRecoveryRef = useRef<((key: string, reason: string) => Promise<void>) | null>(null);
  const SEND_FAST_PROBE_TIMEOUT_MS = 1500;
  const SEND_HEALTH_WINDOW_MS = 3_000;
  const SEND_FORCE_PROBE_GRACE_MS = 8_000;

  const clearPendingRunTimeout = useCallback(() => {
    if (pendingRunTimeoutRef.current) {
      clearTimeout(pendingRunTimeoutRef.current);
      pendingRunTimeoutRef.current = null;
    }
  }, []);

  const clearToolSettledRecoveryTimer = useCallback(() => {
    if (toolSettledRecoveryTimerRef.current) {
      clearTimeout(toolSettledRecoveryTimerRef.current);
      toolSettledRecoveryTimerRef.current = null;
    }
  }, []);

  const clearPostStreamHistoryRefreshTimer = useCallback(() => {
    if (postStreamHistoryRefreshTimerRef.current) {
      clearTimeout(postStreamHistoryRefreshTimerRef.current);
      postStreamHistoryRefreshTimerRef.current = null;
    }
  }, []);

  const clearTransientRunPresentation = useCallback(
    (options?: { preserveCurrentStream?: boolean }) => {
      if (chatStreamSegmentsRef.current.length > 0) {
        chatStreamSegmentsRef.current = [];
        setChatStreamSegments([]);
      }
      if (chatToolMessagesRef.current.length > 0) {
        chatToolMessagesRef.current = [];
        setChatToolMessages([]);
      }
      if (options?.preserveCurrentStream) {
        return;
      }
      chatStreamRef.current = null;
      liveCommentaryItemRef.current = null;
      setChatStream(null);
      chatStreamTimestampRef.current = null;
      setChatStreamTimestampMs(null);
    },
    [],
  );

  const commitCurrentStreamSegment = useCallback((timestampMs?: number) => {
    const currentText = chatStreamRef.current ?? "";
    const commentaryItemId = liveCommentaryItemRef.current;
    liveCommentaryItemRef.current = null;
    if (!currentText.trim()) {
      return;
    }
    const ts = timestampMs ?? chatStreamTimestampRef.current ?? Date.now();
    const startedAt = streamStartedAtRef.current;
    const runId = currentRunIdRef.current;
    const previous = chatStreamSegmentsRef.current;
    const next = [...previous, {
      id: `stream_segment_${ts}_${previous.length}`,
      ...(runId ? { renderKey: liveReplyRenderKey(startedAt, runId, previous.length) } : {}),
      text: currentText, timestampMs: ts,
      afterToolCount: chatToolMessagesRef.current.length,
      ...(commentaryItemId ? { commentaryItemId } : {}),
    }];
    chatStreamSegmentsRef.current = next;
    setChatStreamSegments(next);
    chatStreamRef.current = null;
    setChatStream(null);
    chatStreamTimestampRef.current = null;
    setChatStreamTimestampMs(null);
    const key = sessionKeyRef.current;
    const remembered = key ? sessionRunStateRef.current.get(key) : undefined;
    if (remembered?.runId === runId) remembered.streamTimestampMs = undefined;
  }, []);

  const armPendingRunTimeout = useCallback(() => {
    clearPendingRunTimeout();
    const schedule = (delayMs: number) => { pendingRunTimeoutRef.current = setTimeout(() => {
      pendingRunTimeoutRef.current = null;
      // Only fire if a run is still tracked
      if (!currentRunIdRef.current) return;
      // Backend evidence without a stream event (a watchdog probe confirming a
      // quiet tool) keeps the run: silence alone never tears down live rows.
      const quietMs = Date.now() - lastRunSignalAtRef.current;
      if (lastRunSignalAtRef.current > 0 && quietMs < PENDING_RUN_INACTIVITY_MS) {
        schedule(PENDING_RUN_INACTIVITY_MS - quietMs);
        return;
      }
      const sessionKey = sessionKeyRef.current;
      if (sessionKey) {
        void requestPendingRunRecoveryRef.current?.(sessionKey, "quiet-run").catch(() => {});
      }
      schedule(PENDING_RUN_INACTIVITY_MS);
    }, delayMs); };
    schedule(PENDING_RUN_INACTIVITY_MS);
  }, [clearPendingRunTimeout]);

  const {
    initialChatPreview,
    mainSessionKey,
    currentAgentId,
    agents,
    setAgents,
    setCurrentAgentId,
    pendingAgentSwitch,
    clearPendingAgentSwitch,
    execApprovalEnabled,
    pendingChatInput,
    clearPendingChatInput,
    pendingMainSessionSwitch,
    clearPendingMainSessionSwitch,
  } = appContext;
  const showExecApprovalRequests = execApprovalEnabled || Boolean(adapter?.management?.approvals?.listExec);
  const gatewayConfigId = adapter?.connection.id ?? null;
  const history = useChatHistoryState({
    adapter,
    dbg,
    t,
    sessionKeyRef,
    mainSessionKey,
    gatewayConfigId,
    currentAgentId,
    initialPreview: initialChatPreview,
    routeSessionKey,
    measuredToolsRef,
  });

  const attachmentScope = attachmentDraftScope ?? JSON.stringify([
    routeConnectionId ?? gatewayConfigId ?? '',
    routeAgentId ?? currentAgentId,
    routeSessionKey ?? history.sessionKey ?? '',
  ]);
  const {
    pendingImages,
    dismissExpiredAttachments,
    setPendingImages,
    pickImage,
    attachLocalImages,
    clearPendingImages,
    removePendingImage,
    canAddMoreImages,
    isCurrentAttachmentScope,
    prependIfFits,
  } = useChatImagePicker(MAX_IMAGES, attachmentScope, attachmentDraftScope && !readOnly ? adapter ?? undefined : undefined);
  const preview = useChatImagePreview(pendingImages);
  const {
    onPasteFiles,
    onPasteFailed,
  } = useChatPasteAttachments({
    pendingAttachments: pendingImages,
    setPendingAttachments: setPendingImages,
    maxAttachments: MAX_IMAGES,
    capabilities: adapter?.capabilities,
    isCurrentAttachmentScope,
  });

  const pickFile = useCallback(async () => {
    if (!isCurrentAttachmentScope() || !supportsFileAttachments(adapter?.capabilities)) return;
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (!isCurrentAttachmentScope() || result.canceled || !result.assets?.length) return;
    const asset = result.assets[0];
    if (!asset.uri) return;
    try {
      const b64 = await readFileAsBase64(asset.uri);
      if (!isCurrentAttachmentScope()) return;
      const img = {
        uri: asset.uri,
        base64: b64,
        mimeType: normalizeAttachmentMimeType(asset.mimeType),
        fileName: asset.name,
      };
      setPendingImages((prev: PendingImage[]) =>
        [...prev, img].slice(0, MAX_IMAGES),
      );
    } catch {
      /* skip */
    }
  }, [adapter?.capabilities, isCurrentAttachmentScope, setPendingImages]);

  const takePhoto = useCallback(async () => {
    if (!isCurrentAttachmentScope() || !canAddMoreImages) return;
    const IP = await import("expo-image-picker");
    if (!isCurrentAttachmentScope() || !canAddMoreImages) return;
    const res = isMacCatalyst
      ? await IP.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: false,
        quality: 0.8,
        base64: true,
        exif: false,
      })
      : await (async () => {
        const perm = await IP.requestCameraPermissionsAsync();
        if (!perm.granted || !isCurrentAttachmentScope()) return { canceled: true, assets: [] };
        return IP.launchCameraAsync({
          quality: 0.8,
          base64: true,
          exif: false,
        });
      })();
    if (!isCurrentAttachmentScope()) return;
    if (!res.canceled && res.assets?.[0]?.base64) {
      const a = res.assets[0];
      setPendingImages((prev: PendingImage[]) =>
        [
          ...prev,
          {
            uri: a.uri,
            base64: a.base64!,
            mimeType: normalizeAttachmentMimeType(a.mimeType, "image/jpeg"),
            width: a.width,
            height: a.height,
          },
        ].slice(0, MAX_IMAGES),
      );
    }
  }, [setPendingImages, isCurrentAttachmentScope, canAddMoreImages]);

  const isFocused = useIsFocused();
  // Conversation haptics (A+) play only for the conversation in front of the user.
  const hapticsFocusedRef = useRef(isFocused);
  hapticsFocusedRef.current = isFocused;
  const approvalHapticIdsRef = useRef(new Set<string>());
  const endedRunHapticRef = useRef<string | null>(null);
  const voiceSubmitRef = useRef<(text: string) => void>(() => {});
  const {
    startVoiceInput, stopVoiceInput, cancelVoiceInput,
    toggleVoiceInput,
    voiceInputActive,
    voiceInputDisabled,
    voiceInputLevel,
    voiceInputState,
    voiceInputSupported,
    recoverVoiceInput, voiceRecoveryCount, voiceRecordingSaved,
  } = useChatVoiceInput({
    composerRef, input, setInput, t,
    scope: `${gatewayConfigId}:${history.sessionKey ?? ''}`,
    enabled: isFocused && !readOnly,
    onSubmit: (text) => { if (connectionState === 'ready') voiceSubmitRef.current(text); },
  });


  useEffect(() => {
    pairApprovalStoreRef.current = null;
    setPairApprovalProjection({ adapter: null, entries: [] });
    if (!adapter?.capabilities.pairRequests) return undefined;
    const store = getConnectionPairApprovalStore(adapter);
    pairApprovalStoreRef.current = store;
    const sync = () => setPairApprovalProjection({
      adapter,
      entries: store.getSnapshot(),
    });
    const unsubscribe = store.subscribe(sync);
    sync();
    void store.refresh();
    return () => {
      unsubscribe();
      if (pairApprovalStoreRef.current === store) pairApprovalStoreRef.current = null;
    };
  }, [adapter]);

  useEffect(() => {
    setCompactionNotice(null);
    if (compactionTimerRef.current) {
      clearTimeout(compactionTimerRef.current);
      compactionTimerRef.current = null;
    }
    return () => {
      if (compactionTimerRef.current) clearTimeout(compactionTimerRef.current);
    };
  }, [history.sessionKey]);

  // Auto-cache messages to local storage
  const scopedAgents = useMemo(
    () => gatewayConfigId
      ? agents.filter((agent) => agent.connectionId === gatewayConfigId)
      : [],
    [agents, gatewayConfigId],
  );
  const cacheAgentIdentity = resolveCachedAgentIdentity(
    scopedAgents,
    currentAgentId,
    history.sessionKey,
  );
  const cacheAgentName = cacheAgentIdentity.agentName;
  const currentSessionInfo = history.sessions.find(
    (s) => s.key === history.sessionKey,
  );
  const cacheSessionLabel = currentSessionInfo
    ? sessionLabel(currentSessionInfo, { currentAgentName: cacheAgentName })
    : undefined;
  const agentIdentity = useChatAgentIdentity({
    agents: scopedAgents,
    cacheAgentName,
    currentAgentId,
    currentSessionInfo,
    adapter,
    gatewayConfigId,
    initialPreview: initialChatPreview,
    mainSessionKey,
    sessionKey: history.sessionKey,
  });
  const messageQueue = useChatMessageQueue({
    connectionId: adapter?.connection.id ?? null,
    sessionKey: history.sessionKey,
  });
  const queueIssue = sendIssue && typeof sendIssue !== 'string' && !readOnly
    && sendIssue.scope === messageQueue.scopeKey
    && messageQueue.state.items.some(item => item.id === sendIssue.itemId)
    ? sendIssue : undefined;
  const heldFailureId = queueIssue?.reason === 'connection' && messageQueue.state.held ? queueIssue.itemId : undefined;
  const sendFailure = typeof sendIssue === 'string' ? sendIssue
    : heldFailureId ? t('Message not sent. Check your connection.')
    : queueIssue?.reason === 'attachmentRead' && messageQueue.state.held ? `${t('Not sent')} · ${t('Unable to attach file')}`
    : queueIssue?.reason === 'attachmentLimit' ? t('You can attach up to {{count}} files.', { count: MAX_IMAGES }) : null;
  const uncertainSends = useUncertainSends(messageQueue.scopeKey, history.messages);
  const [receiptRecoveryEpoch, setReceiptRecoveryEpoch] = useState(0);
  const receiptNoticeRef = useRef<{ scope: string; identity: string } | null>(null);
  // Look up receipts when the set of identities still lacking one changes, not on every new array:
  // a re-render would otherwise cancel a lookup in flight and repeat it.
  const receiptCandidates = useMemo(() => uncertainSends
    .flatMap(message => message.idempotencyKey && !message.bridgeRecordedRunId ? [message.idempotencyKey] : []).join('\u0000'), [uncertainSends]);
  const uncertainSendsRef = useRef(uncertainSends);
  uncertainSendsRef.current = uncertainSends;
  useEffect(() => {
    if (!adapter || connectionState !== 'ready' || !messageQueue.scopeKey || !history.sessionKey
      || !receiptCandidates || AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
    let current = true;
    void reconcilePromptReceipts(adapter, messageQueue.scopeKey, history.sessionKey, uncertainSendsRef.current, () => current).then(receipts => {
      if (!current || !receipts.size) return;
      history.setMessages(previous => {
        let changed = false;
        const next = previous.map(message => {
          const runId = message.sendUncertain && message.idempotencyKey ? receipts.get(message.idempotencyKey) : undefined;
          if (!runId || message.bridgeRecordedRunId === runId) return message;
          changed = true;
          return { ...message, bridgeRecordedRunId: runId };
        });
        return changed ? next : previous;
      });
    });
    return () => { current = false; };
  }, [adapter, connectionState, messageQueue.scopeKey, history.sessionKey, history.setMessages, receiptCandidates, receiptRecoveryEpoch]);
  useEffect(() => {
    const failure = uncertainFailureRef.current;
    const recovered = failure ? undefined : uncertainSends.findLast(message => message.bridgeRecordedRunId && message.idempotencyKey);
    if (!sendFailure && recovered?.idempotencyKey && messageQueue.scopeKey
      && (receiptNoticeRef.current?.scope !== messageQueue.scopeKey || receiptNoticeRef.current.identity !== recovered.idempotencyKey)) {
      receiptNoticeRef.current = { scope: messageQueue.scopeKey, identity: recovered.idempotencyKey };
      uncertainFailureRef.current = { scope: messageQueue.scopeKey, message: recovered };
      setSendFailureMessage(unconfirmedSendCopy(t, true).detail);
      setSendFailureDetails(null);
    }
    if (failure?.scope === messageQueue.scopeKey && hasBackendEcho(history.messages, failure.message)) {
      // Clear only the failure for this exact acknowledged send. A reconnect,
      // unrelated reply or matching text is not delivery evidence.
      setSendFailure(null);
    } else if (failure?.scope === messageQueue.scopeKey
      && uncertainSends.some(message => message.id === failure.message.id && message.bridgeRecordedRunId)) {
      // Durable receipt is weaker evidence than native acceptance. Retain both
      // the uncertain bubble and held queue, without claiming execution began.
      if (messageQueue.scopeKey && failure.message.idempotencyKey) {
        receiptNoticeRef.current = { scope: messageQueue.scopeKey, identity: failure.message.idempotencyKey };
      }
      if (failure.specificReason) uncertainFailureRef.current = { scope: failure.scope, message: failure.message };
      setSendFailureMessage(unconfirmedSendCopy(t, true).detail);
      setSendFailureDetails(null);
    }
  }, [history.messages, messageQueue.scopeKey, uncertainSends, sendFailure, setSendFailure, t]);
  const recoverableMessages = useMemo(
    () => recoverUncertainSends(history.messages, uncertainSends),
    [history.messages, uncertainSends],
  );
  // A message whose send has not been answered yet is saved as uncertain: if
  // the app is closed now, the next start shows it as unconfirmed (and drops it
  // once the computer echoes it) instead of losing it to the first history read.
  const cacheMessages = useMemo(() => (unconfirmedMessageIds.size
    ? recoverableMessages.map(message => message.role === 'user' && !message.sendUncertain && message.idempotencyKey
      && unconfirmedMessageIds.has(message.id) ? { ...message, sendUncertain: true } : message)
    : recoverableMessages), [recoverableMessages, unconfirmedMessageIds]);
  useChatAutoCache({
    adapter,
    gatewayConfigId,
    agentId: cacheAgentIdentity.agentId,
    agentName: cacheAgentIdentity.agentName,
    agentEmoji: cacheAgentIdentity.agentEmoji,
    sessionKey: history.sessionKey,
    sessionId: currentSessionInfo?.sessionId,
    sessionLabel: cacheSessionLabel,
    messages: cacheMessages,
    historyLoaded: history.historyLoaded,
  });

  const persistCurrentRunState = useCallback(
    (key: string | null, options?: { clear?: boolean }) => {
      if (!key) return;
      if (options?.clear) {
        sessionRunStateRef.current.delete(key);
        return;
      }
      const runId = currentRunIdRef.current;
      if (!runId) {
        sessionRunStateRef.current.delete(key);
        return;
      }
      const previous = sessionRunStateRef.current.get(key);
      const codex = adapter?.connection.backendKind === 'codex';
      sessionRunStateRef.current.set(key, {
        ...(previous?.runId === runId ? previous : {}),
        runId,
        streamText: codex && previous?.runId === runId ? previous.streamText : chatStreamRef.current,
        startedAt: streamStartedAtRef.current ?? Date.now(),
        streamTimestampMs: chatStreamTimestampRef.current ?? undefined,
        ...(codex ? { presentation: { owner: adapter!, segments: chatStreamSegmentsRef.current,
          tools: chatToolMessagesRef.current } } : {}),
      });
    },
    [adapter],
  );

  const {
    clearPersistedDraft,
    draftReadFailed,
    recoverableDraft,
    recoverLegacyDraft,
    resetDraftLoadState,
    draftReady,
  } = useChatComposerDraft({
    connectionId: gatewayConfigId,
    currentAgentId,
    input,
    sessionKey: history.sessionKey,
    setInput,
  });

  useEffect(() => {
    if (draftReadFailed) setSendFailure(t('Unable to restore draft.'));
  }, [draftReadFailed, setSendFailure, t]);

  const messageQueueRef = useRef(messageQueue);
  messageQueueRef.current = messageQueue;
  // A preflight may outlive navigation, an adapter replacement, or unmount.
  // Even returning to the same session must not revive an old continuation.
  const sendScope = useMemo(() => ({ active: true, reviewRunId: null as string | null }), [adapter, messageQueue.scopeKey]);
  const sendScopeRef = useRef(sendScope);
  sendScopeRef.current = sendScope;
  useEffect(() => {
    sendScope.active = true;
    return () => { sendScope.active = false; };
  }, [sendScope]);
  const holdQueuedMessages = useCallback((reason: "abort" | "run_error" | "send_failed" | "preflight_failed") => {
    const current = messageQueueRef.current.readCurrent();
    if (current.items.length === 0 || (current.held && current.sendingId === null)) return;
    messageQueueRef.current.hold();
    analyticsEvents.chatQueueHeld({ reason, queue_length: current.items.length });
  }, []);

  const clearActiveRunState = useCallback(
    (sessionKey: string | null, reason: string, runId?: string | null) => {
      if (showDebug) {
        dbg(
          `[isSending] → false | reason=${reason} | runId=${(runId ?? currentRunIdRef.current)?.slice(0, 8) ?? "null"} | session=${sessionKey ?? "null"}`,
        );
      }
      if (recoveredActiveSessionRef.current === sessionKey) recoveredActiveSessionRef.current = null;
      if (sessionKey) {
        pendingOptimisticRunIdsRef.current.delete(sessionKey);
        if (runId) {
          const remembered = sessionRunStateRef.current.get(sessionKey);
          if (remembered?.runId === runId) {
            sessionRunStateRef.current.delete(sessionKey);
          }
        } else {
          sessionRunStateRef.current.delete(sessionKey);
        }
      }
      currentRunIdRef.current = null;
      streamStartedAtRef.current = null;
      lastRunSignalAtRef.current = 0;
      lastRunRecoveryProbeAtRef.current = 0;
      clearToolSettledRecoveryTimer();
      clearTransientRunPresentation();
      setIsSending(false);
      setActivityLabel(null);
    },
    [
      clearToolSettledRecoveryTimer,
      clearTransientRunPresentation,
      dbg,
      showDebug,
    ],
  );

  /** Codex restores its tool-bounded rows; other backends restore the cumulative stream. */
  const restoreRememberedStream = useCallback((remembered: SessionRunState) => {
    const presentation = adapter?.connection.backendKind === 'codex' && remembered.presentation?.owner === adapter
      ? remembered.presentation : undefined;
    if (presentation) {
      chatStreamSegmentsRef.current = presentation.segments;
      setChatStreamSegments(presentation.segments);
      chatToolMessagesRef.current = presentation.tools;
      setChatToolMessages(presentation.tools);
    }
    const streamText = sanitizeVisibleStreamText(presentation
      ? finalReplyTail(remembered.streamText ?? '', presentation.segments) : remembered.streamText);
    chatStreamRef.current = streamText;
    liveCommentaryItemRef.current = null;
    setChatStream(streamText);
  }, [adapter]);

  const syncDerivedSessionActivity = useCallback(
    (reason: string) => {
      const key = history.sessionKey;
      const remembered = key
        ? (sessionRunStateRef.current.get(key) ?? null)
        : null;

      // During session/gateway switches, history can still be stale for the newly
      // selected key. Avoid deriving a false positive sending state from old rows.
      if (!history.historyLoaded && !remembered && !currentRunIdRef.current) {
        setIsSending(false);
        setActivityLabel(null);
        return;
      }

      const derived = deriveCurrentSessionActivity(
        history.messages,
        remembered,
      );

      if (!derived.isSending && recoveredActiveSessionRef.current !== key) {
        if (currentRunIdRef.current || chatStreamRef.current) {
          clearActiveRunState(key, `${reason}:derived-idle`);
          return;
        }
        setIsSending(false);
        if (!chatStreamRef.current) {
          setActivityLabel(null);
        }
        return;
      }

      if (!currentRunIdRef.current && remembered) {
        currentRunIdRef.current = remembered.runId;
        streamStartedAtRef.current = remembered.startedAt;
        chatStreamTimestampRef.current = remembered.streamTimestampMs ?? null;
        setChatStreamTimestampMs(chatStreamTimestampRef.current);
        restoreRememberedStream(remembered);
        lastRunSignalAtRef.current = Math.max(
          lastRunSignalAtRef.current,
          remembered.startedAt,
        );
      }

      if (
        !derived.hasTrackedRun &&
        derived.hasRunningTool &&
        !currentRunIdRef.current
      ) {
        const toolTimestampMs = derived.latestRunningToolTimestampMs ?? 0;
        const toolAgeMs =
          toolTimestampMs > 0
            ? Date.now() - toolTimestampMs
            : Number.POSITIVE_INFINITY;

        if (toolAgeMs >= ORPHAN_RUNNING_TOOL_GRACE_MS) {
          clearActiveRunState(key, `${reason}:stale-running-tool`);
          return;
        }

        if (key && Date.now() - lastRunRecoveryProbeAtRef.current >= 5_000) {
          lastRunRecoveryProbeAtRef.current = Date.now();
          history
            .loadHistory(key, history.historyLimitRef.current)
            .catch(() => {});
        }
      }

      setIsSending(true);
      if (
        !chatStreamRef.current &&
        !currentRunIdRef.current &&
        derived.hasRunningTool &&
        derived.latestRunningToolName
      ) {
        setActivityLabel(formatToolActivity(derived.latestRunningToolName, t));
      }
    },
    [
      clearActiveRunState,
      history.historyLimitRef,
      history.historyLoaded,
      history.loadHistory,
      history.messages,
      history.sessionKey,
      restoreRememberedStream,
      t,
    ],
  );

  const revalidateRecoveredRun = useCallback(
    async (sessionKey: string, reason: string) => {
      const scope = sendScopeRef.current;
      if (!scope.active || sessionKeyRef.current !== sessionKey) return;
      const remembered = sessionRunStateRef.current.get(sessionKey);
      if (!remembered) {
        if (showDebug)
          dbg(
            `revalidate:skip no-remembered session=${sessionKey} reason=${reason}`,
          );
        return;
      }

      try {
        if (showDebug) {
          dbg(
            `revalidate:start session=${sessionKey} reason=${reason} runId=${remembered.runId.slice(0, 8)} startedAt=${remembered.startedAt}`,
          );
        }
        if (!adapter) return;
        const requestedAt = Date.now();
        const historyResult = await adapter.loadSession(sessionKey, { limit: 12 });
        if (!scope.active || sendScopeRef.current !== scope
          || lastAdapterRef.current !== adapter || sessionKeyRef.current !== sessionKey
          || sessionRunStateRef.current.get(sessionKey)?.runId !== remembered.runId) return;

        if (historyResult.hasActiveRun) {
          // A quiet tool can still be working. Confirmed backend activity
          // resets both watchdogs without rebuilding any displayed rows.
          lastRunSignalAtRef.current = Date.now();
          armPendingRunTimeout();
          return;
        }
        if (lastRunSignalAtRef.current > requestedAt) return;
        if (historyResult.hasActiveRun !== false) return;
        const latestAssistant = latestVisibleAssistant(historyResult);
        const latestAssistantText = latestAssistant?.text ?? "";
        const latestAssistantTs = latestAssistant?.timestampMs ?? 0;

        if (!latestAssistantText.trim()) {
          if (showDebug)
            dbg(
              `revalidate:no-assistant session=${sessionKey} reason=${reason}`,
            );
          // This is an authoritative inactive response, unlike a timed-out or
          // failed read. Empty-output turns may legitimately have no assistant.
          if (Date.now() - lastRunSignalAtRef.current >= HISTORY_COMPLETION_IDLE_MS) {
            clearActiveRunState(sessionKey, `revalidateRecoveredRun:${reason}:inactive`, remembered.runId);
          }
          return;
        }
        const startedAt = remembered.startedAt || 0;
        if (latestAssistantTs > 0 && latestAssistantTs + 1000 < startedAt) {
          if (showDebug)
            dbg(
              `revalidate:stale-assistant session=${sessionKey} reason=${reason} latestTs=${latestAssistantTs} startedAt=${startedAt}`,
            );
          return;
        }

        await history.reconcileLatestAssistantFromHistory(sessionKey, {
          appendIfMissing: true,
          minTimestampMs: startedAt,
        });
        if (!scope.active || sendScopeRef.current !== scope
          || lastAdapterRef.current !== adapter || sessionKeyRef.current !== sessionKey
          || sessionRunStateRef.current.get(sessionKey)?.runId !== remembered.runId) return;
        const liveRunStillActive = currentRunIdRef.current === remembered.runId;
        const idleMs = Date.now() - lastRunSignalAtRef.current;
        if (liveRunStillActive && idleMs < HISTORY_COMPLETION_IDLE_MS) {
          if (showDebug)
            dbg(
              `revalidate:defer-clear session=${sessionKey} reason=${reason} idleMs=${idleMs}`,
            );
          return;
        }
        if (showDebug)
          dbg(
            `revalidate:resolved session=${sessionKey} reason=${reason} latestTs=${latestAssistantTs}`,
          );
        clearActiveRunState(
          sessionKey,
          `revalidateRecoveredRun:${reason}`,
          remembered.runId,
        );
        history.refreshSessions().catch(() => {});
      } catch {
        if (showDebug)
          dbg(`revalidate:error session=${sessionKey} reason=${reason}`);
        // Ignore recovery probe failures; normal streaming events can still recover state.
      }
    },
    [
      armPendingRunTimeout,
      clearActiveRunState,
      dbg,
      adapter,
      history.reconcileLatestAssistantFromHistory,
      history.refreshSessions,
      showDebug,
    ],
  );

  const requestRunRecovery = useCallback(
    (sessionKey: string, reason: string) => {
      const inFlight = runRecoveryInFlightRef.current;
      if (inFlight && inFlight.sessionKey === sessionKey) {
        if (showDebug) dbg(`revalidate:reuse session=${sessionKey} reason=${reason}`);
        return inFlight.promise;
      }

      const recent = recentRunRecoveryRef.current;
      if (
        recent &&
        recent.sessionKey === sessionKey &&
        Date.now() - recent.at < RUN_RECOVERY_MIN_INTERVAL_MS
      ) {
        if (showDebug) dbg(`revalidate:skip-recent session=${sessionKey} reason=${reason}`);
        return Promise.resolve();
      }

      const promise = revalidateRecoveredRun(sessionKey, reason).finally(() => {
        if (runRecoveryInFlightRef.current?.promise === promise) {
          runRecoveryInFlightRef.current = null;
          recentRunRecoveryRef.current = {
            sessionKey,
            at: Date.now(),
          };
        }
      });
      runRecoveryInFlightRef.current = { sessionKey, promise };
      return promise;
    },
    [dbg, revalidateRecoveredRun, showDebug],
  );
  requestPendingRunRecoveryRef.current = requestRunRecovery;

  const requestVisibleHistoryReload = useCallback(
    async (sessionKey: string, reason: string) => {
      const scope = sendScopeRef.current;
      const acceptedInput = reason === 'steer-accepted' || reason === 'queue-accepted';
      const afterNativeWrite = reason === 'post-stream' || acceptedInput;
      const inFlight = historyReloadInFlightRef.current;
      if (inFlight && inFlight.sessionKey === sessionKey) {
        if (afterNativeWrite) {
          // A tool-result read can precede a completed turn or accepted input.
          // Both require a read after it settles, inside the normal cooldown.
          await inFlight.promise.catch(() => 0);
          if (sessionKeyRef.current !== sessionKey
            || (reason === 'post-stream' && currentRunIdRef.current)
            || (acceptedInput && (!scope.active || sendScopeRef.current !== scope))) return 0;
          // Multiple accepted inputs may have waited for this same older read.
          // The first fresh read already follows all of those native writes.
          const following = historyReloadInFlightRef.current;
          if (acceptedInput && following?.sessionKey === sessionKey
            && following.promise !== inFlight.promise) return following.promise;
        } else {
          if (showDebug) dbg(`historyReload:reuse session=${sessionKey} reason=${reason}`);
          return inFlight.promise;
        }
      }

      const recent = recentHistoryReloadRef.current;
      if (
        !afterNativeWrite && recent &&
        recent.sessionKey === sessionKey &&
        Date.now() - recent.at < HISTORY_RELOAD_MIN_INTERVAL_MS
      ) {
        if (showDebug) dbg(`historyReload:skip-recent session=${sessionKey} reason=${reason}`);
        return Promise.resolve(0);
      }

      const promise = history
        .loadHistory(sessionKey, history.historyLimitRef.current)
        .finally(() => {
          if (historyReloadInFlightRef.current?.promise === promise) {
            historyReloadInFlightRef.current = null;
            recentHistoryReloadRef.current = {
              sessionKey,
              at: Date.now(),
            };
          }
        });
      historyReloadInFlightRef.current = { sessionKey, promise };
      return promise;
    },
    [dbg, history, showDebug],
  );

  // The native application owns execution. A short turn can finish between activity polls.
  // Coalesce one trailing canonical read without manufacturing a run or an optimistic message.
  const queueRead = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (queueRead.current) clearTimeout(queueRead.current);
    queueRead.current = null;
  }, [adapter, history.sessionKey]);
  const onNativeQueueAccepted = useCallback((key: string) => {
    const scope = sendScope;
    if (!scope.active || scope !== sendScopeRef.current || key !== sessionKeyRef.current || !adapter?.capabilities.sessionQueue) return;
    if (queueRead.current) clearTimeout(queueRead.current);
    queueRead.current = setTimeout(() => {
      queueRead.current = null;
      if (adapter.state !== 'ready' || !scope.active || scope !== sendScopeRef.current || key !== sessionKeyRef.current) return;
      void requestVisibleHistoryReload(key, 'queue-accepted').catch(() => undefined);
    }, 2_500);
  }, [adapter, requestVisibleHistoryReload, sendScope]);

  const restoreRunStateForSession = useCallback(
    (key: string | null) => {
      if (!key) {
        if (showDebug)
          dbg("[isSending] → false | reason=restoreRunState:no-key");
        currentRunIdRef.current = null;
        streamStartedAtRef.current = null;
        lastRunSignalAtRef.current = 0;
        lastRunRecoveryProbeAtRef.current = 0;
        clearTransientRunPresentation();
        setIsSending(false);
        setActivityLabel(null);
        return;
      }
      const remembered = sessionRunStateRef.current.get(key);
      if (!remembered) {
        if (showDebug)
          dbg(
            `[isSending] → false | reason=restoreRunState:no-entry | session=${key}`,
          );
        currentRunIdRef.current = null;
        streamStartedAtRef.current = null;
        lastRunSignalAtRef.current = 0;
        lastRunRecoveryProbeAtRef.current = 0;
        clearTransientRunPresentation();
        setIsSending(false);
        setActivityLabel(null);
        return;
      }
      if (showDebug)
        dbg(
          `[isSending] → true | reason=restoreRunState:remembered | runId=${remembered.runId.slice(0, 8)} | session=${key}`,
        );
      currentRunIdRef.current = remembered.runId;
      streamStartedAtRef.current = remembered.startedAt;
      chatStreamTimestampRef.current = remembered.streamTimestampMs ?? null;
      setChatStreamTimestampMs(chatStreamTimestampRef.current);
      lastRunSignalAtRef.current = Date.now();
      lastRunRecoveryProbeAtRef.current = 0;
      restoreRememberedStream(remembered);
      setIsSending(true);
    },
    [clearTransientRunPresentation, restoreRememberedStream],
  );

  useEffect(() => {
    sessionKeyRef.current = history.sessionKey;
    clearPostStreamHistoryRefreshTimer();
    clearTransientRunPresentation();
    // Delivery glyphs are per turn; a remembered run must prove itself again.
    setUnconfirmedMessageIds(new Set());
    setRunAcknowledged(false);
    restoreRunStateForSession(history.sessionKey);
  }, [
    clearPostStreamHistoryRefreshTimer,
    clearTransientRunPresentation,
    history.sessionKey,
    restoreRunStateForSession,
  ]);

  useEffect(() => {
    return () => {
      clearPostStreamHistoryRefreshTimer();
    };
  }, [clearPostStreamHistoryRefreshTimer]);

  useEffect(() => {
    chatStreamRef.current = chatStream;
  }, [chatStream]);

  // Track last refresh time to debounce auto-refreshes (min 5s apart)
  const lastAutoRefreshRef = useRef(0);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const backgroundedAtRef = useRef<number | null>(null);
  const [messageSubmittedAt, setMessageSubmittedAt] = useState<number | null>(null);
  const [messageAcceptedAt, setMessageAcceptedAt] = useState<number | null>(null);
  const [acceptedSubmission, setAcceptedSubmission] = useState<{ at: number; text: string; attachmentUris: string[] } | null>(null);
  const [scrollToBottomRequestAt, setScrollToBottomRequestAt] = useState<number | null>(null);
  const autoRefresh = useCallback(() => {
    if (!hasAdapter) {
      dbg("autoRefresh:skip no adapter");
      return;
    }
    // Skip refresh while a stream is active — reloading history mid-stream
    // causes the partial assistant message from gateway to duplicate the
    // streaming bubble.
    if (currentRunIdRef.current) {
      dbg(`autoRefresh:skip activeRun=${currentRunIdRef.current.slice(0, 8)}`);
      return;
    }
    const now = Date.now();
    if (now - lastAutoRefreshRef.current < 2000) {
      dbg(
        `autoRefresh:skip debounce delta=${now - lastAutoRefreshRef.current}`,
      );
      return;
    }
    lastAutoRefreshRef.current = now;
    dbg(`autoRefresh:start session=${history.sessionKey ?? "null"}`);
    const refreshedSessionKey = history.sessionKey;
    history.onRefresh().finally(() => {
      if (sessionKeyRef.current === refreshedSessionKey && !currentRunIdRef.current) {
        clearTransientRunPresentation({ preserveCurrentStream: true });
      }
    });
  }, [
    clearTransientRunPresentation,
    dbg,
    hasAdapter,
    history.onRefresh,
    history.sessionKey,
  ]);
  const autoRefreshRef = useRef(autoRefresh);
  autoRefreshRef.current = autoRefresh;

  const clearForegroundRunRecoveryTimer = useCallback(() => {
    if (!foregroundRunRecoveryTimerRef.current) return;
    clearTimeout(foregroundRunRecoveryTimerRef.current);
    foregroundRunRecoveryTimerRef.current = null;
  }, []);

  const clearForegroundRefreshWait = useCallback(() => {
    foregroundRefreshProbeSeqRef.current += 1;
    if (foregroundRefreshTimerRef.current) {
      clearTimeout(foregroundRefreshTimerRef.current);
      foregroundRefreshTimerRef.current = null;
    }
  }, []);

  const scheduleForegroundRefresh = useCallback(
    (awayMs: number, hasRunningChat: boolean) => {
      if (!hasAdapter) {
        dbg("foregroundRefresh:skip no adapter");
        clearForegroundRefreshWait();
        return;
      }
      const delayMs = getForegroundRefreshDelayMs(awayMs);
      clearForegroundRefreshWait();

      if (
        !shouldReconnectBeforeForegroundRefresh({
          platformOs: Platform.OS,
          awayMs,
          hasRunningChat,
          connectionState,
        })
      ) {
        foregroundRefreshTimerRef.current = setTimeout(() => {
          foregroundRefreshTimerRef.current = null;
          autoRefreshRef.current();
        }, delayMs);
        return;
      }

      const probeSeq = foregroundRefreshProbeSeqRef.current + 1;
      foregroundRefreshProbeSeqRef.current = probeSeq;
      foregroundRefreshTimerRef.current = setTimeout(() => {
        foregroundRefreshTimerRef.current = null;
        void (async () => {
          const ok = await recoverAdapterConnection(adapter,
            FOREGROUND_REFRESH_AFTER_RECONNECT_TIMEOUT_MS,
            'foreground',
          );
          if (foregroundRefreshProbeSeqRef.current !== probeSeq) return;
          if (ok) {
            autoRefreshRef.current();
          }
        })();
      }, delayMs);
    },
    [
      clearForegroundRefreshWait,
      connectionState,
      dbg,
      adapter,
      hasAdapter,
    ],
  );

  const previousGatewayScopeRef = useRef<string | null>(gatewayConfigId);
  useEffect(() => {
    if (previousGatewayScopeRef.current === gatewayConfigId) return;
    previousGatewayScopeRef.current = gatewayConfigId;

    // Clear all transient run-tracking state when gateway scope changes.
    // Session keys can overlap across gateways (e.g. agent:main:main), so
    // keeping remembered run state would leak stale "thinking" to new scopes.
    sessionRunStateRef.current.clear();
    recoveredActiveSessionRef.current = null;
    lastLiveRunEventRef.current = null;
    sessionAbortableRunRef.current = null;
    pendingOptimisticRunIdsRef.current.clear();
    setUnconfirmedMessageIds(new Set());
    setRunAcknowledged(false);
    agentActivityRef.current.clear();
    childSessionActivityRef.current.clear();
    runRecoveryInFlightRef.current = null;
    recentRunRecoveryRef.current = null;
    historyReloadInFlightRef.current = null;
    recentHistoryReloadRef.current = null;
    resetAgentActiveCount();
    onChildSessionActivityChange();
    currentRunIdRef.current = null;
    streamStartedAtRef.current = null;
    lastRunSignalAtRef.current = 0;
    lastRunRecoveryProbeAtRef.current = 0;
    clearPendingRunTimeout();
    clearToolSettledRecoveryTimer();
    clearPostStreamHistoryRefreshTimer();
    clearForegroundRunRecoveryTimer();
    clearForegroundRefreshWait();
    clearTransientRunPresentation();
    setIsSending(false);
    setActivityLabel(null);
  }, [
    gatewayConfigId,
    clearForegroundRefreshWait,
    clearForegroundRunRecoveryTimer,
    clearPendingRunTimeout,
    clearPostStreamHistoryRefreshTimer,
    clearToolSettledRecoveryTimer,
    clearTransientRunPresentation,
    resetAgentActiveCount,
  ]);

  const recoverForegroundRunIfStuck = useCallback(() => {
    const runIdSnapshot = currentRunIdRef.current;
    const sessionKeySnapshot = history.sessionKey;
    if (!runIdSnapshot || !sessionKeySnapshot) return;

    clearForegroundRunRecoveryTimer();
    foregroundRunRecoveryTimerRef.current = setTimeout(() => {
      foregroundRunRecoveryTimerRef.current = null;
      const stillSameRun =
        currentRunIdRef.current === runIdSnapshot &&
        history.sessionKey === sessionKeySnapshot;
      if (!stillSameRun) return;

      const idleMs = Date.now() - lastRunSignalAtRef.current;
      if (idleMs < 12_000) return;

      if (showDebug)
        dbg(
          `foregroundRecovery:start session=${sessionKeySnapshot} runId=${runIdSnapshot.slice(0, 8)} idleMs=${idleMs}`,
        );
      void recoverAdapterConnection(adapter, FOREGROUND_REFRESH_AFTER_RECONNECT_TIMEOUT_MS, 'foreground').catch(() => {});
      void requestRunRecovery(sessionKeySnapshot, "foreground");

      setTimeout(() => {
        if (
          currentRunIdRef.current !== runIdSnapshot ||
          history.sessionKey !== sessionKeySnapshot
        )
          return;
        if (showDebug)
          dbg(
            `foregroundRecovery:loadHistory session=${sessionKeySnapshot} runId=${runIdSnapshot.slice(0, 8)}`,
          );
        requestVisibleHistoryReload(sessionKeySnapshot, "foreground")
          .catch(() => {});
      }, 1200);

    }, 1200);
  }, [
    clearActiveRunState,
    clearForegroundRunRecoveryTimer,
    dbg,
    adapter,
    history.historyLimitRef,
    history.loadHistory,
    history.refreshSessions,
    history.sessionKey,
    requestRunRecovery,
    requestVisibleHistoryReload,
    showDebug,
  ]);

  // Render-time callbacks may change as history or draft state updates. They
  // must not tear down lifecycle listeners and cancel a scheduled recovery.
  const foregroundLifecycleRef = useRef({
    connectionState, scheduleForegroundRefresh, requestRunRecovery,
    recoverForegroundRunIfStuck, sessionKey: history.sessionKey,
  });
  foregroundLifecycleRef.current = {
    connectionState, scheduleForegroundRefresh, requestRunRecovery,
    recoverForegroundRunIfStuck, sessionKey: history.sessionKey,
  };

  useEffect(() => {
    if (!adapter) return;
    let subscribed = true;
    const unsubscribe = onSessionReset(adapter, target => {
      const capturedScope = sendScope;
      const historyCurrent = history.captureSessionScope(target.key);
      const isCurrent = () => subscribed && historyCurrent() && capturedScope.active && sendScopeRef.current === capturedScope
        && target.agentId === currentAgentId && sessionKeyRef.current === target.key;
      if (!isCurrent()) return null;
      return { isCurrent, retire() {
        // Keep all unsent input. Clearing run presentation must not release the outbox.
        messageQueueRef.current.hold();
        clearActiveRunState(target.key, 'session-reset');
        measuredToolsRef.current = [];
        sessionAbortableRunRef.current = null;
        lastLiveRunEventRef.current = null;
        runRecoveryInFlightRef.current = null;
        recentRunRecoveryRef.current = null;
        historyReloadInFlightRef.current = null;
        recentHistoryReloadRef.current = null;
        clearPendingRunTimeout();
        clearPostStreamHistoryRefreshTimer();
        clearForegroundRunRecoveryTimer();
      } };
    });
    return () => { subscribed = false; unsubscribe(); };
  }, [adapter, currentAgentId, sendScope, history.captureSessionScope, clearActiveRunState, clearPendingRunTimeout,
    clearPostStreamHistoryRefreshTimer, clearForegroundRunRecoveryTimer]);

  const pathRecoveryRef = useRef(history.refreshCurrentSessionHistory);
  pathRecoveryRef.current = history.refreshCurrentSessionHistory;
  useEffect(() => {
    if (!adapter || !history.sessionKey || !isFocused) return;
    let current = true;
    let refreshing = false;
    let pendingRefresh = false;
    let lastRecoveryGeneration = -1;
    const sessionKey = history.sessionKey;
    const isCurrent = () => current && appStateRef.current === 'active'
      && sessionKeyRef.current === sessionKey && adapter.state === 'ready';
    const unsubscribe = onAdapterPathRecovered(adapter, generation => {
      if (!isCurrent() || generation <= lastRecoveryGeneration) return;
      lastRecoveryGeneration = generation;
      pendingRefresh = true;
      if (refreshing) return;
      refreshing = true;
      // Merge authoritative history in place: preserve the draft, rows and
      // viewport, and let native run/echo evidence reconcile uncertain sends.
      // One bit retains a newer genuine path recovery during a slow read; no
      // parallel reads, replay queue or timer retry is introduced.
      void (async () => {
        while (pendingRefresh && isCurrent()) {
          pendingRefresh = false;
          setReceiptRecoveryEpoch(epoch => epoch + 1);
          await pathRecoveryRef.current({ afterInFlight: true, isCurrent }).catch(() => undefined);
        }
      })().finally(() => { refreshing = false; });
    });
    return () => { current = false; unsubscribe(); };
  }, [adapter, history.sessionKey, isFocused]);

  useEffect(() => {
    const showEvt =
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt =
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const onShow = Keyboard.addListener(showEvt, () =>
      setKeyboardVisible(true),
    );
    const onHide = Keyboard.addListener(hideEvt, () =>
      setKeyboardVisible(false),
    );
    // Preserve editing focus while reconnecting/refreshing on foreground.
    const appStateSub = AppState.addEventListener(
      "change",
      (nextState: AppStateStatus) => {
        const prevState = appStateRef.current;
        appStateRef.current = nextState;
        if (prevState !== nextState) setReceiptRecoveryEpoch(epoch => epoch + 1);

        if (nextState === "background" || nextState === "inactive") {
          backgroundedAtRef.current = Date.now();
          clearForegroundRefreshWait();
          clearForegroundRunRecoveryTimer();
          return;
        }
        if (nextState !== "active" || prevState === "active") return;

        const awayMs = backgroundedAtRef.current
          ? Date.now() - backgroundedAtRef.current
          : 0;
        backgroundedAtRef.current = null;
        // Even a brief network switch invalidates the send fast-path evidence.
        lastConfirmedTransportAtRef.current = 0;
        forceSendProbeUntilRef.current = Date.now() + SEND_FORCE_PROBE_GRACE_MS;
        const hasRunningChat = !!currentRunIdRef.current;
        const latest = foregroundLifecycleRef.current;
        // Refresh visible history after transport freshness has been re-established.
        latest.scheduleForegroundRefresh(awayMs, hasRunningChat);
        if (hasRunningChat) {
          if (awayMs >= 12_000 || latest.connectionState !== "ready") {
            void recoverAdapterConnection(adapter, FOREGROUND_REFRESH_AFTER_RECONNECT_TIMEOUT_MS, 'foreground');
          }
          if (latest.sessionKey) {
            void latest.requestRunRecovery(latest.sessionKey, "app-active");
          }
          latest.recoverForegroundRunIfStuck();
        }
      },
    );
    return () => {
      onShow.remove();
      onHide.remove();
      appStateSub.remove();
      clearForegroundRefreshWait();
      clearForegroundRunRecoveryTimer();
      clearPendingRunTimeout();
    };
  }, [
    clearForegroundRefreshWait,
    clearForegroundRunRecoveryTimer,
    clearPendingRunTimeout,
    adapter,
    history.sessionKey,
  ]);

  // Auto-refresh when Chat tab gains focus (switching from Console/My tab)
  const prevFocusedRef = useRef(isFocused);
  useEffect(() => {
    const wasFocused = prevFocusedRef.current;
    prevFocusedRef.current = isFocused;
    if (isFocused && !wasFocused && hasAdapter) {
      autoRefresh();
    }
  }, [isFocused, autoRefresh, hasAdapter]);

  useEffect(() => {
    if (!isSending) {
      clearPendingRunTimeout();
      clearForegroundRefreshWait();
      clearForegroundRunRecoveryTimer();
      lastRunRecoveryProbeAtRef.current = 0;
    }
  }, [
    clearForegroundRefreshWait,
    clearPendingRunTimeout,
    clearForegroundRunRecoveryTimer,
    isSending,
  ]);

  useEffect(() => {
    if (!isSending) return;

    const interval = setInterval(() => {
      const sessionKey = history.sessionKey;
      const runId = currentRunIdRef.current;
      if (!sessionKey || !runId) return;

      const now = Date.now();
      const idleMs = now - lastRunSignalAtRef.current;
      if (idleMs < 15_000) return;
      if (now - lastRunRecoveryProbeAtRef.current < 8_000) return;

      lastRunRecoveryProbeAtRef.current = now;

      if (showDebug)
        dbg(
          `watchdog:probe session=${sessionKey} runId=${runId.slice(0, 8)} idleMs=${idleMs}`,
        );
      void requestRunRecovery(sessionKey, "watchdog");

      if (
        idleMs >= 45_000 &&
        connectionState !== "connecting" &&
        connectionState !== "challenging" &&
        connectionState !== "reconnecting"
      ) {
        if (showDebug)
          dbg(
            `watchdog:reconnect session=${sessionKey} runId=${runId.slice(0, 8)} idleMs=${idleMs}`,
          );
        void recoverAdapterConnection(adapter).catch(() => {});
      }
    }, 4_000);

    return () => clearInterval(interval);
  }, [
    clearActiveRunState,
    connectionState,
    dbg,
    adapter,
    history.sessionKey,
    isSending,
    requestRunRecovery,
    showDebug,
  ]);

  const recoverNativeParagraphs = useCallback((text: string, identity?: SessionRunState) => {
    if (adapter?.connection.backendKind !== 'codex'
      || !identity?.turnId || !identity.inputMessageId) return;
    const recovered = recoverLiveRunPresentation(text, history.messages, identity?.turnId, identity?.inputMessageId, identity?.inputMessageKey);
    const previous = chatStreamSegmentsRef.current;
    const extended = extendRecoveredLiveRun(recovered, previous, chatToolMessagesRef.current);
    if (!extended) return;
    // Extend only a confirmed ordered prefix. Keep already mounted cells and
    // don't replace live-only boundaries with an incomplete canonical page.
    const tail = chatStreamRef.current?.trim();
    const runId = currentRunIdRef.current;
    const segments = extended.segments.map((segment, index) => {
      if (index !== extended.retainedCount || !runId || !tail || !(segment.text.trim().startsWith(tail) || tail.startsWith(segment.text.trim()))) return segment;
      return { ...segment, renderKey: liveReplyRenderKey(streamStartedAtRef.current, runId, previous.length),
        timestampMs: chatStreamTimestampRef.current ?? segment.timestampMs };
    });
    chatStreamSegmentsRef.current = segments;
    setChatStreamSegments(segments);
    chatToolMessagesRef.current = extended.tools;
    setChatToolMessages(extended.tools);
    chatStreamTimestampRef.current = validStreamTimestamp(recovered.tailTimestampMs) ?? null;
    setChatStreamTimestampMs(chatStreamTimestampRef.current);
    return true;
  }, [adapter, history.messages]);

  // A history response can land between text chunks (or while tools run).
  // Refine presentation immediately even if newer live activity fences its
  // execution snapshot; the next text event may be minutes away.
  useEffect(() => {
    const identity = history.sessionKey ? sessionRunStateRef.current.get(history.sessionKey) : undefined;
    if (!identity || identity.runId !== currentRunIdRef.current || !identity.streamText) return;
    if (!recoverNativeParagraphs(identity.streamText, identity)) return;
    const tail = finalReplyTail(identity.streamText, chatStreamSegmentsRef.current);
    chatStreamRef.current = tail;
    setChatStream(tail);
    identity.streamTimestampMs = chatStreamTimestampRef.current ?? undefined;
  }, [history.sessionKey, recoverNativeParagraphs]);

  useEffect(() => {
    const snapshot = history.activitySnapshot;
    if (!snapshot || snapshot.key !== history.sessionKey) return;
    const live = lastLiveRunEventRef.current;
    if (live?.key === snapshot.key && live.at >= snapshot.requestedAtMs) return;
    if (!snapshot.hasActiveRun) {
      recoveredActiveSessionRef.current = null;
      clearActiveRunState(snapshot.key, "history-inactive");
      return;
    }
    recoveredActiveSessionRef.current = snapshot.key;
    const run = snapshot.activeRun;
    if (run && (!currentRunIdRef.current || currentRunIdRef.current === run.runId)) {
      const previous = sessionRunStateRef.current.get(snapshot.key);
      const text = previous?.runId === run.runId && (previous.streamText?.length ?? 0) > run.text.length
        ? previous.streamText : sanitizeVisibleStreamText(run.text);
      const startedAt = (currentRunIdRef.current === run.runId ? streamStartedAtRef.current : null)
        ?? (previous?.runId === run.runId ? previous.startedAt : null)
        ?? run.startedAtMs ?? Date.now();
      sessionRunStateRef.current.set(snapshot.key, {
        ...(previous?.runId === run.runId ? previous : {}),
        runId: run.runId, streamText: text, startedAt,
        streamTimestampMs: previous?.runId === run.runId ? previous.streamTimestampMs : undefined,
      });
      if (rememberSessionRunIdentity(sessionRunStateRef.current, snapshot.key, run.runId, run.turnId, run.inputMessageId, run.inputMessageKey)) setNativeRunIdentityEpoch(epoch => epoch + 1);
      const identity = sessionRunStateRef.current.get(snapshot.key);
      currentRunIdRef.current = run.runId;
      streamStartedAtRef.current = startedAt;
      sessionAbortableRunRef.current = run.sessionAbortable ? run.runId : null;
      let recoveredTailTimestamp: number | undefined;
      if (!chatStreamSegmentsRef.current.length && !chatToolMessagesRef.current.length) {
        const recovered = recoverLiveRunPresentation(text ?? '', history.messages, identity?.turnId, identity?.inputMessageId, identity?.inputMessageKey);
        chatStreamSegmentsRef.current = recovered.segments;
        setChatStreamSegments(recovered.segments);
        chatToolMessagesRef.current = recovered.tools;
        setChatToolMessages(recovered.tools);
        recoveredTailTimestamp = recovered.tailTimestampMs;
      }
      recoverNativeParagraphs(text ?? '', identity);
      const tail = text === null ? null : finalReplyTail(text, replyTextSegments(chatStreamSegmentsRef.current));
      if (adapter?.connection.backendKind === 'codex') {
        const clock = validStreamTimestamp(recoveredTailTimestamp) ?? validStreamTimestamp(run.messageTimestampMs)
          ?? (previous?.runId === run.runId ? validStreamTimestamp(previous.streamTimestampMs) : undefined);
        chatStreamTimestampRef.current = tail?.trim() ? chatStreamTimestampRef.current ?? clock ?? Date.now() : null;
        setChatStreamTimestampMs(chatStreamTimestampRef.current);
      }
      // Commentary is never in the reply snapshot: it stays the live paragraph
      // until reply text follows it.
      if (!liveCommentaryItemRef.current || tail?.trim()) {
        if (liveCommentaryItemRef.current) commitCurrentStreamSegment();
        chatStreamRef.current = tail;
        setChatStream(tail);
      }
      const remembered = sessionRunStateRef.current.get(snapshot.key);
      if (remembered) remembered.streamTimestampMs = chatStreamTimestampRef.current ?? undefined;
      lastRunSignalAtRef.current = Date.now();
    }
    setIsSending(true);
  }, [adapter, history.activitySnapshot, history.sessionKey, clearActiveRunState, commitCurrentStreamSegment, recoverNativeParagraphs]);

  useEffect(() => {
    syncDerivedSessionActivity("messages-or-session");
  }, [syncDerivedSessionActivity]);

  useEffect(() => {
    const sessionKey = history.sessionKey;
    if (!sessionKey) return;
    const remembered = sessionRunStateRef.current.get(sessionKey);
    if (!remembered) return;
    if (!hasCompletedAssistantForRememberedRun(history.messages, remembered))
      return;
    if (currentRunIdRef.current) return;

    clearActiveRunState(
      sessionKey,
      "historyObservedCompleted",
      remembered.runId,
    );
  }, [clearActiveRunState, history.messages, history.sessionKey]);

  useEffect(() => {
    if (connectionState !== "ready" || !history.sessionKey) return;
    if (!sessionRunStateRef.current.has(history.sessionKey)) return;
    void requestRunRecovery(history.sessionKey, "connection-ready");
  }, [connectionState, history.sessionKey, requestRunRecovery]);

  // Consume pending chat input from cross-tab navigation (e.g. Ask AI from Cron, Install from ClawHub).
  // NOTE: session switching for pendingMainSessionSwitch is handled in a later effect
  // (after switchSession is defined) so that the session switch and input fill happen together.
  // This effect only handles the simple case (no session switch needed).
  useEffect(() => {
    if (pendingChatInput && !pendingMainSessionSwitch) {
      setInput(pendingChatInput);
      clearPendingChatInput();
    }
  }, [pendingChatInput, clearPendingChatInput, pendingMainSessionSwitch]);

  useEffect(() => {
    setSlashSuggestionsDismissed(false);
  }, [input]);

  const markTransportConfirmed = useCallback((timestampMs = Date.now()) => {
    lastConfirmedTransportAtRef.current = timestampMs;
    forceSendProbeUntilRef.current = 0;
  }, []);

  const markRunSignal = useCallback(() => {
    clearPostStreamHistoryRefreshTimer();
    lastRunSignalAtRef.current = Date.now();
    lastRunRecoveryProbeAtRef.current = 0;
    armPendingRunTimeout();
  }, [armPendingRunTimeout, clearPostStreamHistoryRefreshTimer]);

  const adoptPendingRunId = useCallback((sessionKey: string, runId: string) => {
    if (!shouldAdoptPendingOptimisticRunId({
      sessionKey,
      eventRunId: runId,
      currentRunId: currentRunIdRef.current,
      pendingRunIds: pendingOptimisticRunIdsRef.current,
    })) {
      if (pendingOptimisticRunIdsRef.current.get(sessionKey) === runId) {
        pendingOptimisticRunIdsRef.current.delete(sessionKey);
      }
      return false;
    }
    const previousRunId = currentRunIdRef.current;
    currentRunIdRef.current = runId;
    if (previousRunId && sendScopeRef.current.reviewRunId === previousRunId) sendScopeRef.current.reviewRunId = runId;
    pendingOptimisticRunIdsRef.current.delete(sessionKey);
    if (showDebug) {
      dbg(
        `adopt optimistic runId: ${previousRunId?.slice(0, 8) ?? "none"} -> ${runId.slice(0, 8)} session=${sessionKey}`,
      );
    }
    return true;
  }, [dbg, showDebug]);

  const finishSilentCommandProbe = useCallback(
    (runId: string, result: { text?: string; error?: Error }) => {
      const probe = silentCommandProbesRef.current.get(runId);
      if (!probe) return;
      silentCommandProbesRef.current.delete(runId);
      if (probe.timeout) clearTimeout(probe.timeout);
      if (result.error) probe.reject(result.error);
      else probe.resolve(result.text ?? probe.latestText);
    },
    [],
  );

  const consumeSilentCommandUpdate = useCallback(
    (update: AdapterChatUpdate): boolean => {
      if (!("runId" in update) || !update.runId) return false;
      const probe = silentCommandProbesRef.current.get(update.runId);
      if (!probe) return false;
      if ("sessionKey" in update && update.sessionKey !== probe.sessionKey) {
        return false;
      }

      switch (update.type) {
        case "agent_message_chunk":
          probe.latestText = mergeStreamText(probe.latestText, update.text, update.textMode);
          return true;
        case "run_finished":
          if (probe.finishing) return true;
          probe.finishing = true;
          if (update.stopReason === "cancelled") {
            finishSilentCommandProbe(update.runId, {
              error: new Error("Command probe aborted."),
            });
            return true;
          }
          if (update.stopReason === "error") {
            finishSilentCommandProbe(update.runId, {
              error: new Error("Command probe failed."),
            });
            return true;
          }
          void (async () => {
            let finalText = update.finalMessage?.text ?? probe.latestText;
            if (!finalText.trim() && adapter) {
              try {
                const historyResult = await adapter.loadSession(probe.sessionKey, { limit: 8 });
                finalText = latestVisibleAssistant(historyResult)?.text ?? "";
              } catch {
                finalText = probe.latestText;
              }
            }
            finishSilentCommandProbe(update.runId, { text: finalText });
          })();
          return true;
        case "error":
          finishSilentCommandProbe(update.runId, {
            error: new Error(update.errorMessage || "Command probe failed."),
          });
          return true;
        case "run_started":
        case "agent_thought_chunk":
        case "agent_commentary_chunk":
        case "tool_call":
        case "tool_call_update":
          return true;
        default:
          return false;
      }
    },
    [adapter, finishSilentCommandProbe],
  );

  const schedulePostStreamHistoryRefresh = useCallback(() => {
    const completedSessionKey = sessionKeyRef.current;
    clearPostStreamHistoryRefreshTimer();
    postStreamHistoryRefreshTimerRef.current = setTimeout(() => {
      postStreamHistoryRefreshTimerRef.current = null;
      if (!completedSessionKey) return;
      if (sessionKeyRef.current !== completedSessionKey) return;
      if (currentRunIdRef.current) return;
      if (streamStartedAtRef.current !== null) return;
      // Completion already committed and cleared this run. An old refresh
      // must never clear the next run that started while it was awaiting I/O.
      requestVisibleHistoryReload(completedSessionKey, "post-stream").catch(() => {});
    }, POST_STREAM_HISTORY_REFRESH_DELAY_MS);
  }, [
    clearPostStreamHistoryRefreshTimer,
    requestVisibleHistoryReload,
  ]);

  const handleAdapterState = useCallback((state: AdapterConnectionState) => {
    const previous = lastAdapterStateRef.current;
    const adapterChanged = lastAdapterRef.current !== adapter;
    lastAdapterRef.current = adapter;
    lastAdapterStateRef.current = state;
    setConnectionState(mapAdapterConnectionState(state));

    if (state === "ready") {
      markTransportConfirmed();
      setPairingPending(false);
      if (adapterChanged || previous !== "ready") {
        restoreRunStateForSession(sessionKeyRef.current);
        const activeAdapter = adapter;
        const sessionSync = Promise.resolve(history.loadSessionsAndHistory())
          .catch(() => undefined);
        if (activeAdapter) {
          void sessionSync.then(async () => {
            if (
              lastAdapterRef.current !== activeAdapter
              || lastAdapterStateRef.current !== "ready"
            ) return;
            const listedAgents = await activeAdapter.listAgents();
            if (
              lastAdapterRef.current !== activeAdapter
              || lastAdapterStateRef.current !== "ready"
            ) return;
            if (listedAgents.length === 0) return;
            setAgents(listedAgents.map(mapAdapterAgent));
            const defaultAgent = listedAgents.find((agent) => agent.isMain);
            if (!defaultAgent || defaultAgent.agentId === "main") return;
            StorageService.getCurrentAgentId()
              .then((persisted) => {
                if (
                  !persisted
                  && lastAdapterRef.current === activeAdapter
                  && lastAdapterStateRef.current === "ready"
                ) {
                  setCurrentAgentId(defaultAgent.agentId);
                }
              })
              .catch(() => {});
          }).catch(() => {});
        }
      }
      return;
    }

    forceSendProbeUntilRef.current = Date.now() + SEND_FORCE_PROBE_GRACE_MS;
    if (previous !== "ready") return;
    const sessionKey = sessionKeyRef.current;
    if (sessionKey && currentRunIdRef.current) {
      persistCurrentRunState(sessionKey);
    }
    agentActivityRef.current.clear();
    childSessionActivityRef.current.clear();
    onChildSessionActivityChange();
    resetAgentActiveCount();
    currentRunIdRef.current = null;
    streamStartedAtRef.current = null;
    clearTransientRunPresentation();
    setIsSending(false);
    setActivityLabel(null);
  }, [
    adapter,
    clearTransientRunPresentation,
    history.loadSessionsAndHistory,
    markTransportConfirmed,
    onChildSessionActivityChange,
    resetAgentActiveCount,
    restoreRunStateForSession,
    persistCurrentRunState,
    setAgents,
    setCurrentAgentId,
  ]);

  const handleAdapterSessions = useCallback((sessions: SessionDescriptor[]) => {
    history.setSessions((previous) => sessions.map((session) => {
      const existing = previous.find((candidate) => candidate.key === session.key);
      return { ...existing, ...mapAdapterSession(session) };
    }));
  }, [history.setSessions]);

  const handleAdapterUpdate = useCallback((update: AdapterChatUpdate) => {
    if (update.type === 'session_activity_update') return;
    if (consumeSilentCommandUpdate(update)) return;
    if ('runId' in update && update.runId && 'sessionKey' in update && update.sessionKey
      && sessionKeysMatch(update.sessionKey, sessionKeyRef.current)) {
      lastLiveRunEventRef.current = { key: update.sessionKey, at: Date.now() };
    }
    if (update.type !== "error") markTransportConfirmed();

    const markActivityStarted = (sessionKey: string, runId: string) => {
      markSessionRunStarted(sessionRunStateRef.current, sessionKey, runId);
      if ('turnId' in update && 'inputMessageId' in update
        && rememberSessionRunIdentity(sessionRunStateRef.current, sessionKey, runId, update.turnId, update.inputMessageId, update.inputMessageKey)) setNativeRunIdentityEpoch(epoch => epoch + 1);
      const agentId = agentIdFromSessionKey(sessionKey);
      if (agentId && agentId !== currentAgentId) {
        if (applyRunStart(agentActivityRef.current, agentId)) {
          onAgentActiveCountChange(1);
        }
      }
      if (sessionKey.includes(":subagent:")) {
        applyChildRunStart(childSessionActivityRef.current, sessionKey);
        onChildSessionActivityChange();
      }
    };

    const markActivityFinished = (sessionKey: string, runId: string, result?: { text?: string; failed?: boolean }) => {
      clearSessionRunState(sessionRunStateRef.current, sessionKey, runId);
      const agentId = agentIdFromSessionKey(sessionKey);
      if (agentId && agentId !== currentAgentId) {
        if (applyRunEnd(agentActivityRef.current, agentId)) {
          onAgentActiveCountChange(-1);
        }
      }
      if (sessionKey.includes(":subagent:")) {
        applyChildRunEnd(childSessionActivityRef.current, sessionKey, result);
        onChildSessionActivityChange();
      }
    };

    const matchesCurrentSession = (sessionKey: string) =>
      sessionKeysMatch(sessionKey, sessionKeyRef.current);

    const acceptRun = (sessionKey: string, runId: string) => {
      if (
        currentRunIdRef.current
        && currentRunIdRef.current !== runId
        && !adoptPendingRunId(sessionKey, runId)
      ) {
        return false;
      }
      if (!currentRunIdRef.current) {
        currentRunIdRef.current = runId;
        streamStartedAtRef.current = Date.now();
        chatStreamTimestampRef.current = null;
        setChatStreamTimestampMs(null);
      }
      setIsSending(true);
      setRunAcknowledged(true);
      return true;
    };

    switch (update.type) {
      case "history_reconciled": {
        if (!matchesCurrentSession(update.sessionKey)) return;
        const cursorHistoryApplied = history.applyReconciledHistory?.({ ...update.history, nextCursor: update.nextCursor });
        if (!cursorHistoryApplied) {
          history.setMessages((previous) => {
            const retained = retireAliasedTools(previous, update.messages, update.history.toolCallAliases);
            const reconciled = preserveMessagePresentation(retained, preserveOptimisticAssistantMessage(retained, update.messages));
            // A seq-gap reload keeps what only this phone knows, as a page load does.
            return preserveToolTiming([...previous, ...measuredToolsRef.current],
              preserveLocalTimelineRows(previous, reconciled), update.history.toolCallAliases);
          });
          history.historyRawCountRef.current = update.history.messages.length;
          history.setHistoryLoaded(true);
          history.setHasMoreHistory(Boolean(update.nextCursor));
        }
        if (!update.hasActiveRun) {
          const activeRunId = currentRunIdRef.current;
          clearSessionRunState(
            sessionRunStateRef.current,
            update.sessionKey,
            activeRunId ?? undefined,
          );
          pendingOptimisticRunIdsRef.current.delete(update.sessionKey);
          currentRunIdRef.current = null;
          streamStartedAtRef.current = null;
          clearTransientRunPresentation();
          setIsSending(false);
          setActivityLabel(null);
        }
        return;
      }
      case "run_started":
        if (lastAdapterStateRef.current !== "ready") return;
        markRunSignal();
        markActivityStarted(update.sessionKey, update.runId);
        if (!matchesCurrentSession(update.sessionKey)) return;
        // Foreign/channel turns have no optimistic user bubble. Hydrate their author
        // through the existing coalesced history path as soon as execution starts.
        if (!currentRunIdRef.current) {
          acceptRun(update.sessionKey, update.runId);
          void requestVisibleHistoryReload(update.sessionKey, 'incoming-run').catch(() => undefined);
        } else {
          acceptRun(update.sessionKey, update.runId);
        }
        return;
      case "agent_message_chunk": {
        if (lastAdapterStateRef.current !== "ready") return;
        if (!update.visible) return;
        markRunSignal();
        const remembered = sessionRunStateRef.current.get(update.sessionKey);
        const mergedText = mergeStreamText(
          remembered?.runId === update.runId ? remembered.streamText : null,
          update.text, update.textMode,
        );
        markSessionRunDelta(
          sessionRunStateRef.current,
          update.sessionKey,
          update.runId,
          mergedText,
          undefined,
          update.textMode !== undefined,
          adapter?.connection.backendKind === 'codex' && update.text.trim()
            ? (remembered?.runId === update.runId ? validStreamTimestamp(remembered.streamTimestampMs) : undefined)
              ?? validStreamTimestamp(update.timestampMs) ?? Date.now() : undefined,
        );
        if (rememberSessionRunIdentity(sessionRunStateRef.current, update.sessionKey, update.runId, update.turnId, update.inputMessageId, update.inputMessageKey)) setNativeRunIdentityEpoch(epoch => epoch + 1);
        const agentId = agentIdFromSessionKey(update.sessionKey);
        if (agentId && agentId !== currentAgentId) {
          applyActivityDelta(agentActivityRef.current, agentId, mergedText);
        }
        if (update.sessionKey.includes(":subagent:")) {
          applyChildDelta(childSessionActivityRef.current, update.sessionKey, mergedText);
          onChildSessionActivityChange();
        }
        if (!matchesCurrentSession(update.sessionKey)) return;
        if (!acceptRun(update.sessionKey, update.runId)) return;
        if (update.textMode === 'snapshot') recoverNativeParagraphs(update.text, sessionRunStateRef.current.get(update.sessionKey));
        // OpenClaw snapshots cover the entire run's reply text, including text
        // committed before tools, but never commentary. Delta backends must
        // retain repeated tokens.
        const replyTail = () => update.textMode === 'snapshot'
          ? finalReplyTail(update.text, replyTextSegments(chatStreamSegmentsRef.current))
          : mergeStreamText(chatStreamRef.current, update.text, update.textMode);
        if (liveCommentaryItemRef.current) {
          // A live commentary paragraph ends only when reply text follows it.
          if (!replyTail().trim()) return;
          commitCurrentStreamSegment();
        }
        const nextText = replyTail();
        if (adapter?.connection.backendKind === 'codex' && nextText.trim() && chatStreamTimestampRef.current === null) {
          chatStreamTimestampRef.current = validStreamTimestamp(update.timestampMs) ?? Date.now();
          setChatStreamTimestampMs(chatStreamTimestampRef.current);
        }
        if (adapter?.connection.backendKind === 'codex') sessionRunStateRef.current.get(update.sessionKey)!.streamTimestampMs = chatStreamTimestampRef.current ?? undefined;
        chatStreamRef.current = nextText;
        setChatStream(nextText);
        setActivityLabel(null);
        return;
      }
      case "agent_thought_chunk":
        if (lastAdapterStateRef.current !== "ready") return;
        markRunSignal();
        markActivityStarted(update.sessionKey, update.runId);
        if (matchesCurrentSession(update.sessionKey)) {
          acceptRun(update.sessionKey, update.runId);
        }
        return;
      case "agent_commentary_chunk": {
        if (lastAdapterStateRef.current !== "ready") return;
        markRunSignal();
        markActivityStarted(update.sessionKey, update.runId);
        if (!matchesCurrentSession(update.sessionKey)) return;
        if (!acceptRun(update.sessionKey, update.runId) || !update.text.trim()) return;
        // Each commentary item is its own paragraph. A late update refreshes the
        // row that already shows it instead of opening a second one.
        const outdated = (shown: string) => shown === update.text || shown.startsWith(update.text);
        const settled = chatStreamSegmentsRef.current.findIndex((segment) => segment.commentaryItemId === update.itemId);
        if (settled >= 0) {
          if (outdated(chatStreamSegmentsRef.current[settled]!.text)) return;
          const next = chatStreamSegmentsRef.current.map((segment, index) => index === settled ? { ...segment, text: update.text } : segment);
          chatStreamSegmentsRef.current = next;
          setChatStreamSegments(next);
          return;
        }
        if (liveCommentaryItemRef.current !== update.itemId) {
          // Reply text that turns out to be this commentary continues in place.
          const shown = chatStreamRef.current?.trim() ?? "";
          if (liveCommentaryItemRef.current || !shown || !update.text.startsWith(shown)) commitCurrentStreamSegment();
          liveCommentaryItemRef.current = update.itemId;
        } else if (outdated(chatStreamRef.current ?? "")) return;
        chatStreamRef.current = update.text;
        setChatStream(update.text);
        setActivityLabel(null);
        return;
      }
      case "tool_call": {
        if (lastAdapterStateRef.current !== "ready") return;
        markRunSignal();
        markActivityStarted(update.sessionKey, update.runId);
        const agentId = agentIdFromSessionKey(update.sessionKey);
        const toolName = update.message.toolName ?? "tool";
        const running = update.message.toolStatus === "running";
        if (running && agentId && agentId !== currentAgentId) {
          applyActivityToolStart(agentActivityRef.current, agentId, toolName);
        }
        if (running && update.sessionKey.includes(":subagent:")) {
          applyChildToolStart(childSessionActivityRef.current, update.sessionKey, toolName);
          onChildSessionActivityChange();
        }
        if (!matchesCurrentSession(update.sessionKey)) {
          if (adapter?.connection.backendKind === 'codex') rememberSessionRunTool(sessionRunStateRef.current, update.sessionKey, update.runId, adapter,
            { ...update.message, toolSummary: formatToolOneLinerLocalized(toolName, update.message.toolArgs, t) });
          return;
        }
        if (!acceptRun(update.sessionKey, update.runId)) return;
        if (chatToolMessagesRef.current.some(message => sameLiveToolCall(message, update.message))) return;
        commitCurrentStreamSegment();
        if (running) setActivityLabel(formatToolActivity(unwrapToolCall(toolName, update.message.toolArgs).name, t));
        const message = {
          ...update.message,
          toolSummary: formatToolOneLinerLocalized(toolName, update.message.toolArgs, t),
        };
        chatToolMessagesRef.current = withToolMessage(chatToolMessagesRef.current, message);
        setChatToolMessages(chatToolMessagesRef.current);
        return;
      }
      case "tool_call_update": {
        if (lastAdapterStateRef.current !== "ready") return;
        markRunSignal();
        markSessionRunStarted(sessionRunStateRef.current, update.sessionKey, update.runId);
        if (rememberSessionRunIdentity(sessionRunStateRef.current, update.sessionKey, update.runId, update.turnId, update.inputMessageId, update.inputMessageKey)) setNativeRunIdentityEpoch(epoch => epoch + 1);
        // The producer's native run time wins; otherwise measure between this phone's clocks.
        const settleTool = (previousMessage: UiMessage | undefined): UiMessage => {
          const toolName = previousMessage?.toolName ?? "tool";
          const finishedAt = update.message.toolFinishedAt;
          const startedAt = update.message.toolStartedAt ?? previousMessage?.toolStartedAt;
          const localizedSummary = formatToolOneLinerLocalized(toolName, previousMessage?.toolArgs, t);
          return {
            ...previousMessage,
            ...update.message,
            toolName,
            toolSummary: update.message.toolStatus === "error"
              ? t("Failed {{name}}", { name: localizedSummary })
              : update.message.toolStatus === "success"
                ? t("Completed {{name}}", { name: localizedSummary })
                : localizedSummary,
            toolDurationMs: update.message.toolDurationMs
              ?? (finishedAt && startedAt ? Math.max(0, finishedAt - startedAt) : undefined),
          };
        };
        if (!matchesCurrentSession(update.sessionKey)) {
          if (adapter?.connection.backendKind === 'codex') settleSessionRunTool(sessionRunStateRef.current, update.sessionKey, update.runId, adapter, update.message, settleTool);
          return;
        }
        if (!acceptRun(update.sessionKey, update.runId)) return;
        const previousMessage = chatToolMessagesRef.current.find(
          (message) => sameLiveToolCall(message, update.message),
        );
        const toolName = previousMessage?.toolName ?? "tool";
        const message = settleTool(previousMessage);
        const durationMs = message.toolDurationMs;
        chatToolMessagesRef.current = withToolMessage(chatToolMessagesRef.current, message);
        setChatToolMessages(chatToolMessagesRef.current);
        if (update.message.toolStatus === "running" || update.message.toolStatus === "unknown") {
          measuredToolsRef.current = measuredToolsRef.current.filter((measured) => !sameLiveToolCall(measured, message));
          clearToolSettledRecoveryTimer();
        }
        if (update.message.toolStatus === "running") {
          setActivityLabel(formatToolActivity(unwrapToolCall(toolName, previousMessage?.toolArgs).name, t));
          return;
        }
        // Only confirmed running steps describe execution. Unknown clears an
        // obsolete label but does not produce completion timing or recovery.
        const settledLabel = formatToolActivity(unwrapToolCall(toolName, previousMessage?.toolArgs).name, t);
        const stillRunning = chatToolMessagesRef.current.findLast(
          (candidate) => candidate.toolStatus === "running" && !candidate.approval,
        );
        setActivityLabel((current) => current !== settledLabel ? current
          : stillRunning
            ? formatToolActivity(unwrapToolCall(stillRunning.toolName ?? "tool", stillRunning.toolArgs).name, t)
            : null);
        if (update.message.toolStatus === "unknown") return;
        if (durationMs !== undefined) {
          measuredToolsRef.current = [
            ...measuredToolsRef.current.filter((measured) => !sameLiveToolCall(measured, message)),
            message,
          ].slice(-MEASURED_TOOL_LIMIT);
        }
        clearToolSettledRecoveryTimer();
        requestVisibleHistoryReload(update.sessionKey, "tool-result").catch(() => {});
        toolSettledRecoveryTimerRef.current = setTimeout(() => {
          toolSettledRecoveryTimerRef.current = null;
          if (
            currentRunIdRef.current !== update.runId
            || !sessionKeysMatch(update.sessionKey, sessionKeyRef.current)
          ) return;
          void requestRunRecovery(update.sessionKey, "tool-settled");
        }, 1800);
        return;
      }
      case "run_finished": {
        const recovered = recoveredActiveSessionRef.current === update.sessionKey;
        if (recovered) recoveredActiveSessionRef.current = null;
        markRunSignal();
        const finishedIdentity = sessionRunStateRef.current.get(update.sessionKey)?.runId === update.runId
          ? sessionRunStateRef.current.get(update.sessionKey) : undefined;
        const finishedTurnId = finishedIdentity?.turnId;
        markActivityFinished(update.sessionKey, update.runId, {
          text: update.finalMessage?.text ?? update.systemMessage?.text,
          failed: update.stopReason === "error" || update.stopReason === "cancelled",
        });
        if (!matchesCurrentSession(update.sessionKey)) return;
        const activeRunId = currentRunIdRef.current;
        if (
          activeRunId !== update.runId
          && !adoptPendingRunId(update.sessionKey, update.runId)
        ) {
          // History can call a conversation active without naming the run, so this may be its end.
          if (recovered && !activeRunId) {
            clearActiveRunState(update.sessionKey, "recovered-run-finished");
            schedulePostStreamHistoryRefresh();
          }
          return;
        }
        if (update.unappliedInput?.trim()) {
          holdQueuedMessages("run_error");
          const returned = update.unappliedInput.trim();
          setInput((draft) => appendDraftText(draft, returned));
          setSendFailure(t('The task finished before using this input. Your draft is restored.'));
        }
        const activeRunStartedAt = streamStartedAtRef.current;
        // A reply watched live ends with Success, a failed one with Warning; a stop is the user's own act.
        if (activeRunStartedAt !== null && update.stopReason !== "cancelled" && conversationHapticsAllowed(hapticsFocusedRef)) {
          playRunEndHaptic(update.runId, endedRunHapticRef, update.stopReason === "error" ? triggerWarningHaptic : triggerSuccessHaptic);
        }
        // Commentary still live at the end stays its own row, never the final reply.
        if (liveCommentaryItemRef.current) commitCurrentStreamSegment();
        const streamText = chatStreamRef.current ?? "";
        const segments = chatStreamSegmentsRef.current;
        const tools = chatToolMessagesRef.current;
        const hasFinalAttachments = Boolean(update.finalMessage?.artifactAttachments?.length || update.finalMessage?.imageUris?.length || update.finalMessage?.fileAttachments?.length);
        const completedText = hasFinalAttachments ? update.finalMessage!.text : (update.finalMessage?.text || streamText);
        const reviewScope = sendScopeRef.current;
        if (reviewScope.reviewRunId === update.runId) {
          reviewScope.reviewRunId = null;
          if (reviewScope.active && update.stopReason === "end_turn" && !update.unappliedInput
            && (completedText.trim() || hasFinalAttachments || replyTextSegments(segments).some(segment => segment.text.trim()))
            && !isAssistantSilentReplyMessage({ role: "assistant", text: completedText })
            && !isAssistantDeliveryMirrorMessage(update.finalMessage)
            && AppState.currentState === "active") {
            void recordCompletedTurnForAutomaticReview();
          }
        }
        if (segments.length > 0 || tools.length > 0) {
          const completed = update.stopReason !== "cancelled" && update.stopReason !== "error";
          const finalText = completed
            ? completedText : streamText;
          const rows = finishLiveRunPresentation({
            segments, tools, tail: finalReplyTail(finalText, replyTextSegments(segments), streamText),
            runId: update.runId, startedAt: activeRunStartedAt, turnId: finishedTurnId,
            finalMessage: completed ? update.finalMessage : undefined,
            cancelled: update.stopReason === "cancelled",
          });
          // Any history fetched during tools is reconciled inside this turn,
          // then all live rows move into history together before clearing them.
          history.setMessages((previous) => {
            const original = originalRunUserIndex(previous, finishedIdentity?.turnId, finishedIdentity?.inputMessageId, finishedIdentity?.inputMessageKey);
            const anchored = previous.map((message, index) => index === original ? { ...message, turnId: finishedTurnId } : message);
            return preserveOptimisticAssistantMessage([
              ...anchored.filter(message => !rows.some(row => row.id === message.id)), ...rows,
            ], anchored);
          });
        } else if (update.stopReason === "cancelled") {
          // Markdown syntax alone (`#`) would leave an empty bubble until the transcript read below.
          if (hasVisibleStreamText(streamText.trim())) history.setMessages((previous) => appendUniqueMessage(previous, {
            id: `abort_${update.runId}`,
            renderKey: liveReplyRenderKey(activeRunStartedAt, update.runId, 0),
            role: "assistant", text: streamText, timestampMs: Date.now(), ...(finishedTurnId ? { turnId: finishedTurnId } : {}),
          }));
        } else if (update.stopReason !== "error") {
          const finalText = completedText;
          if (finalText.trim() || hasFinalAttachments) {
            const finalMessage: UiMessage = {
              ...(update.finalMessage ?? { id: `final_${update.runId}`, role: "assistant" as const, timestampMs: Date.now() }),
              text: finalText, renderKey: liveReplyRenderKey(activeRunStartedAt, update.runId, 0),
              ...(finishedTurnId ? { turnId: finishedTurnId } : {}),
            };
            history.setMessages((previous) => {
              if (previous.some((message) => message.id === finalMessage.id)) return previous;
              for (let index = previous.length - 1; index >= 0; index -= 1) {
                if (previous[index].role === "user") break;
                if (!shouldMergeFinalMessage(previous[index], finalText, activeRunStartedAt)) continue;
                const next = [...previous];
                next[index] = { ...previous[index], ...finalMessage };
                return next;
              }
              return [...previous, finalMessage];
            });
          } else {
            setTimeout(() => {
              history.reconcileLatestAssistantFromHistory(update.sessionKey, {
                appendIfMissing: true, minTimestampMs: activeRunStartedAt ?? undefined,
              }).catch(() => {});
            }, 30);
          }
        }
        if (update.systemMessage) history.setMessages((previous) => appendUniqueMessage(previous, update.systemMessage!));
        pendingOptimisticRunIdsRef.current.delete(update.sessionKey);
        currentRunIdRef.current = null;
        streamStartedAtRef.current = null;
        clearTransientRunPresentation();
        setIsSending(false);
        setActivityLabel(null);
        // A stopped reply keeps only what reached the phone; the transcript holds what was
        // generated before Stop. Reading it never resends anything.
        if (update.stopReason !== "error") schedulePostStreamHistoryRefresh();
        if (update.stopReason === "cancelled" || update.stopReason === "error") {
          // An interrupted or failed turn must not trigger the next queued
          // message on its own; the user decides whether it still applies.
          holdQueuedMessages(update.stopReason === "cancelled" ? "abort" : "run_error");
        }
        return;
      }
      case "agent_message":
        if (!matchesCurrentSession(update.sessionKey) || !update.message) return;
        history.setMessages((previous) => appendUniqueMessage(previous, update.message!));
        schedulePostStreamHistoryRefresh();
        return;
      case "compaction":
        if (!matchesCurrentSession(update.sessionKey)) return;
        if (compactionTimerRef.current) clearTimeout(compactionTimerRef.current);
        compactionTimerRef.current = null;
        setCompactionNotice(update.notice);
        if (update.notice) {
          compactionTimerRef.current = setTimeout(() => {
            setCompactionNotice(null);
            compactionTimerRef.current = null;
          }, 5000);
        }
        return;
      case "pairing_required":
        setPairingPending(true);
        return;
      case "pairing_resolved":
        setPairingPending(false);
        return;
      case "approval_requested":
        if (update.approval.kind === "pair") return;
        if (
          showExecApprovalRequests
          && (!update.sessionKey || matchesCurrentSession(update.sessionKey))
          && update.message
          && !resolvedExecApprovalsRef.current.ids.has(update.message.id)
        ) {
          history.setMessages((previous) =>
            appendUniqueMessage(previous, update.message!),
          );
          const approvalHaptics = approvalHapticIdsRef.current;
          if (!approvalHaptics.has(update.message.id) && conversationHapticsAllowed(hapticsFocusedRef)) {
            approvalHaptics.add(update.message.id);
            if (approvalHaptics.size > 512) approvalHaptics.delete(approvalHaptics.values().next().value!);
            triggerWarningHaptic();
          }
        }
        return;
      case "approval_resolved":
        if (update.kind === "pair") return;
        resolvedExecApprovalsRef.current.ids.add(update.messageId);
        if (resolvedExecApprovalsRef.current.ids.size > 512) resolvedExecApprovalsRef.current.ids.delete(resolvedExecApprovalsRef.current.ids.values().next().value!);
        history.setMessages((previous) => previous.map((message) => (
          message.id === update.messageId && message.approval
            ? {
                ...message,
                approval: { ...message.approval, status: update.status },
              }
            : message
        )));
        return;
      case "session_info_update":
        history.setSessions((previous) => {
          const existing = previous.find((session) => session.key === update.session.key);
          const partial = mapAdapterSessionPatch(update.session);
          if (!existing) return [...previous, partial];
          return previous.map((session) =>
            session.key === update.session.key ? { ...session, ...partial } : session,
          );
        });
        return;
      case "usage_update":
        history.setSessions((previous) => previous.map((session) =>
          session.key === update.sessionKey
            ? {
                ...session,
                totalTokens: update.contextUsed,
                contextTokens: update.contextWindow,
                totalTokensFresh: update.contextUsed !== undefined,
              }
            : session,
        ));
        return;
      case "system_event":
        if (matchesCurrentSession(update.sessionKey)) {
          history.setMessages((previous) =>
            appendUniqueMessage(previous, update.message),
          );
        }
        return;
      case "error": {
        forceSendProbeUntilRef.current = Date.now() + SEND_FORCE_PROBE_GRACE_MS;
        const matchesSession = !update.sessionKey
          || matchesCurrentSession(update.sessionKey);
        if (!matchesSession) return;
        const replyNotice = adapter?.connection.backendKind === 'deepseek-harness' && update.sessionKey && update.code === 'server'
          ? deepSeekReplyFailureNotice(update.errorMessage, update.runId ?? currentRunIdRef.current ?? update.message.id,
              update.message.timestampMs ?? Date.now())
          : undefined;
        if (replyNotice) history.setMessages(previous => appendUniqueMessage(previous, replyNotice));
        if (update.runId && currentRunIdRef.current === update.runId) {
          clearActiveRunState(
            update.sessionKey ?? sessionKeyRef.current,
            `adapter-error:${update.code}`,
            update.runId,
          );
        }
        if (update.runId) {
          if (conversationHapticsAllowed(hapticsFocusedRef)) playRunEndHaptic(update.runId, endedRunHapticRef, triggerWarningHaptic);
          const failure = describeReplyFailure(update.errorMessage, update.code);
          setSendFailure(t(failure.summaryKey));
          setSendFailureDetails(failure.details || null);
          holdQueuedMessages("run_error");
        } else if (update.sessionKey && !replyNotice) {
          history.setMessages((previous) => appendUniqueMessage(previous, update.message));
        }
        // Connection-scoped failures belong to the reconnect banner, not every
        // open transcript. Retry loops must never create persistent chat messages.
        return;
      }
    }
  }, [
    adoptPendingRunId,
    adapter,
    recoverNativeParagraphs,
    clearActiveRunState,
    clearToolSettledRecoveryTimer,
    clearTransientRunPresentation,
    commitCurrentStreamSegment,
    consumeSilentCommandUpdate,
    currentAgentId,
    showExecApprovalRequests,
    history,
    holdQueuedMessages,
    markRunSignal,
    markTransportConfirmed,
    onAgentActiveCountChange,
    onChildSessionActivityChange,
    requestRunRecovery,
    requestVisibleHistoryReload,
    schedulePostStreamHistoryRefresh,
    t,
  ]);

  useAdapterChatEvents({
    adapter,
    onState: handleAdapterState,
    onSessions: handleAdapterSessions,
    onUpdate: handleAdapterUpdate,
  });

  useEffect(() => {
    if (adapter) return;
    handleAdapterState("idle");
  }, [adapter, handleAdapterState]);

  // When switching agents, reconcile the agent activity ref:
  // 1. Clear the incoming agent's tracked activity (it becomes current, so its
  //    status is now managed locally via isSending/activityLabel). Without this,
  //    chatFinal for the current agent is skipped by the !== currentAgentId guard,
  //    leaving a stale streaming entry and an orphaned count.
  // 2. Seed the departing agent's activity if it was running — its chatRunStart
  //    was skipped while it was current, so agentActivityRef has no entry.
  const prevAgentIdRef = useRef(currentAgentId);
  useEffect(() => {
    const prevAgentId = prevAgentIdRef.current;
    prevAgentIdRef.current = currentAgentId;
    if (prevAgentId === currentAgentId) return;

    // Step 1: clear incoming agent's tracked activity
    const incomingActivity = agentActivityRef.current.get(currentAgentId);
    if (incomingActivity) {
      const wasActive = incomingActivity.status !== "idle";
      agentActivityRef.current.delete(currentAgentId);
      if (wasActive) {
        setAgentActiveCount((prev) => Math.max(0, prev - 1));
      }
    }

    // Step 2: seed departing agent from known run states
    for (const [sessionKey] of sessionRunStateRef.current.entries()) {
      const agentId = agentIdFromSessionKey(sessionKey);
      if (agentId && agentId !== currentAgentId) {
        if (applyRunStart(agentActivityRef.current, agentId)) {
          setAgentActiveCount((prev) => prev + 1);
        }
      }
    }
  }, [currentAgentId]);

  const hasComposerContent = !!input.trim() || pendingImages.length > 0;
  const canQueue = useMemo(
    () =>
      !readOnly && canQueueMessage({
        connectionState,
        hasSession: !!history.sessionKey,
        hasContent: hasComposerContent,
        isSending,
        composerAvailable: !isPreparingSend && !voiceInputActive,
        queueHasCapacity: canEnqueueMessage(messageQueue.state),
      }),
    [
      connectionState,
      hasComposerContent,
      history.sessionKey,
      isPreparingSend,
      isSending,
      messageQueue.state,
      readOnly,
      voiceInputActive,
    ],
  );
  const canSend = useMemo(
    () =>
      canQueue || (!readOnly && canEnqueueMessage(messageQueue.state) && canSendMessage({
        connectionState,
        hasSession: !!history.sessionKey,
        hasContent: hasComposerContent,
        isSending: isSending || isPreparingSend || voiceInputActive,
        refreshingConversation: history.refreshing,
        refreshingSessions: history.refreshingSessions,
      })),
    [
      canQueue,
      connectionState,
      hasComposerContent,
      history.refreshing,
      history.refreshingSessions,
      history.sessionKey,
      isPreparingSend,
      isSending,
      messageQueue.state,
      voiceInputActive,
      readOnly,
    ],
  );

  useEffect(() => {
    if (connectionState === "ready") return;
    forceSendProbeUntilRef.current = Date.now() + SEND_FORCE_PROBE_GRACE_MS;
  }, [connectionState, SEND_FORCE_PROBE_GRACE_MS]);

  const ensureConnectionReadyForSend =
    useCallback(async (): Promise<boolean> => {
      const isCurrent = () => sendScope.active && sendScopeRef.current === sendScope;
      if (!isCurrent()) return false;
      const hint = await readSendNetworkHint();
      if (!isCurrent()) return false;
      if (hint === 'offline' || (hint === 'unverified' && (connectionState !== 'ready' || adapter?.state !== 'ready'))) {
        forceSendProbeUntilRef.current = Date.now() + SEND_FORCE_PROBE_GRACE_MS;
        return false;
      }

      const now = Date.now();
      const inForcedProbeWindow = now < forceSendProbeUntilRef.current;
      const hasRecentConfirmedTransport =
        now - lastConfirmedTransportAtRef.current <= SEND_HEALTH_WINDOW_MS;
      if (
        connectionState === "ready" &&
        hint !== 'unverified' &&
        !inForcedProbeWindow &&
        hasRecentConfirmedTransport
      ) {
        return true;
      }

      try {
        if (!adapter) return false;
        const ok =
          connectionState === "ready"
            ? await recoverAdapterConnection(adapter, SEND_FAST_PROBE_TIMEOUT_MS)
            : await recoverAdapterConnection(adapter);
        if (!isCurrent()) return false;
        if (ok) {
          markTransportConfirmed();
        } else {
          forceSendProbeUntilRef.current =
            Date.now() + SEND_FORCE_PROBE_GRACE_MS;
        }
        return ok;
      } catch {
        if (isCurrent()) forceSendProbeUntilRef.current = Date.now() + SEND_FORCE_PROBE_GRACE_MS;
        return false;
      }
    }, [
      connectionState,
      adapter,
      markTransportConfirmed,
      sendScope,
      SEND_FAST_PROBE_TIMEOUT_MS,
      SEND_FORCE_PROBE_GRACE_MS,
      SEND_HEALTH_WINDOW_MS,
    ]);

  const acquireSendTriggerGuard = useCallback((): boolean => {
    if (sendTriggerGuardRef.current) return false;
    sendTriggerGuardRef.current = true;
    return true;
  }, []);

  const releaseSendTriggerGuard = useCallback(() => {
    sendTriggerGuardRef.current = false;
  }, []);

  useEffect(() => {
    // This guard only covers the gap before React commits disabled UI state.
    // Once render catches up, normal composer locking takes over.
    releaseSendTriggerGuard();
  }, [isPreparingSend, isSending, releaseSendTriggerGuard]);

  const {
    recentModels, modelScope,
    hasRuntimeSettings, runtimeSettingsBusy, runtimeSettingsPendingRef, runtimeSettingsUnconfirmed, runtimeSettingsUnconfirmedRef,
    fastMode, permissions, permissionPickerVisible, setPermissionPickerVisible,
    onSelectSpeed, onSelectPermissions, openPermissionPicker, requirePermissionsConfirmation,
    availableModels,
    availableProviders,
    configuredDefaultModel,
    currentModel,
    currentModelHeaderLabel,
    currentModelDisplayName,
    currentModelSupportsImages,
    selectNativeThinkingLevel,
    nativeThinkingLevel,
    nativeThinkingLevels,
    currentModelProvider,
    modelPickerError,
    modelPickerLoading,
    modelPickerVisible,
    onSelectModel,
    openModelPicker,
    retryModelPickerLoad,
    setModelPickerVisible,
  } = useChatModelPicker({
    connectionState,
    adapter,
    sessionKey: history.sessionKey,
    sessionMetadata: history.sessions.find((session) => session.key === history.sessionKey),
    setInput,
    setSessions: history.setSessions,
    setThinkingLevel: history.setThinkingLevel,
  });
  const getUserMessageText = useCallback((text: string, images: readonly PendingImage[]) => {
      const fallbackKey = resolveAttachmentOnlyFallbackKey(images);
      const attachmentFallbackCopy = {
        'Look at this image': t('Look at this image', { ns: 'chat' }),
        'Look at these images': t('Look at these images', { ns: 'chat' }),
        'Review this file': t('Review this file', { ns: 'chat' }),
        'Review these files': t('Review these files', { ns: 'chat' }),
        'Review these attachments': t('Review these attachments', { ns: 'chat' }),
      } as const;
      return text || (fallbackKey ? attachmentFallbackCopy[fallbackKey] : '');
  }, [t]);

  const submitMessage = useCallback(
    (text: string, images: PendingImage[], options?: { messageId?: string }) => {
      const sessionKey = history.sessionKey;
      if (!sessionKey || !adapter) return;
      const sourceQueue = { store: messageQueue.store, scopeKey: messageQueue.scopeKey };
      const queued = sourceQueue.store.read(sourceQueue.scopeKey).items.find((item) => item.id === options?.messageId);
      const submittedAt = Date.now();
      const submissionScope = sendScopeRef.current;
      const localTimestamp = queued?.createdAt ?? submittedAt;
      const idempotencyKey = `${submittedAt}_${Math.random().toString(36).slice(2, 10)}`;
      const effectiveText = getUserMessageText(text, images);
      const prompt = { text: effectiveText || " ", attachments: buildPromptAttachments(images), idempotencyKey };
      // Validate the prepared payload while its original outbox item still owns every attachment.
      adapter.validatePrompt?.(sessionKey, prompt);
      setMessageSubmittedAt(submittedAt);
      if (!queued) setScrollToBottomRequestAt(submittedAt);
      setSendFailure(null);
      const realImages = images.filter((image) => isImageAttachmentMimeType(image.mimeType));
      const uiMsg = buildUserUiMessage({
        // A queued message keeps its id so its bubble settles in place once sent.
        id: options?.messageId ?? `usr_${localTimestamp}`,
        text: effectiveText,
        images: queued?.images ?? images,
        idempotencyKey,
        timestampMs: localTimestamp,
      });
      if (submittedAt !== localTimestamp) uiMsg.localSubmittedAtMs = submittedAt;
      uiMsg.renderKey = uiMsg.id;
      if (!shouldHideMessage(uiMsg)) {
        history.setMessages((prev) => {
          const existing = prev.findIndex(message => message.id === uiMsg.id);
          if (existing < 0) return [...prev, uiMsg];
          const next = [...prev]; next[existing] = uiMsg; return next;
        });
        setUnconfirmedMessageIds((previous) => new Set(previous).add(uiMsg.id));
      }

      const claimsActiveRun = !currentRunIdRef.current;
      if (claimsActiveRun) {
        // Inserting the optimistic row can reapply the last idle history page.
        // A read started before this dispatch cannot release the next item.
        lastLiveRunEventRef.current = { key: sessionKey, at: submittedAt };
        submissionScope.reviewRunId = effectiveText.trimStart().startsWith("/") ? null : idempotencyKey;
        setRunAcknowledged(false);
        clearTransientRunPresentation({ preserveCurrentStream: true });
        currentRunIdRef.current = idempotencyKey;
        streamStartedAtRef.current = submittedAt;
        lastRunSignalAtRef.current = submittedAt;
        chatStreamRef.current = "";
        liveCommentaryItemRef.current = null;
        setChatStream("");
        sessionRunStateRef.current.set(sessionKey, {
          runId: idempotencyKey,
          streamText: "",
          startedAt: submittedAt,
        });
        pendingOptimisticRunIdsRef.current.set(sessionKey, idempotencyKey);
      }
      if (showDebug)
        dbg(
          `[isSending] → true | reason=submitMessage | runId=${currentRunIdRef.current?.slice(0, 8) ?? "null"} | session=${sessionKey}`,
        );
      setIsSending(true);
      armPendingRunTimeout();

      if (realImages.length > 0 && !shouldHideMessage(uiMsg)) {
        cacheMessageImages(
          sessionKey,
          uiMsg.text,
          realImages.map((image) => ({
            base64: image.base64,
            mimeType: normalizeAttachmentMimeType(image.mimeType),
            width: image.width,
            height: image.height,
          })),
          { timestamp: localTimestamp, role: "user", idempotencyKey },
        )
          .then(() =>
            dbg(`cache write ok: ts=${localTimestamp} images=${realImages.length}`),
          )
          .catch((err) => dbg(`cache write failed: ${String(err)}`));
      }

      adapter
        .prompt(sessionKey, prompt)
        .then(({ runId: serverRunId }) => {
          if (submissionScope.active && sendScopeRef.current === submissionScope && sessionKeyRef.current === sessionKey) {
            setMessageAcceptedAt(submittedAt);
            setAcceptedSubmission({ at: submittedAt, text: effectiveText, attachmentUris: images.map((image) => image.uri) });
          }
          markTransportConfirmed();
          setUnconfirmedMessageIds((previous) => {
            if (!previous.has(uiMsg.id)) return previous;
            const next = new Set(previous);
            next.delete(uiMsg.id);
            return next;
          });
          if (
            pendingOptimisticRunIdsRef.current.get(sessionKey) ===
            idempotencyKey
          ) {
            pendingOptimisticRunIdsRef.current.delete(sessionKey);
          }
          // If the server assigned a different runId, update our tracking refs
          if (
            claimsActiveRun &&
            serverRunId !== idempotencyKey &&
            currentRunIdRef.current === idempotencyKey
          ) {
            if (submissionScope.active && sendScopeRef.current === submissionScope && submissionScope.reviewRunId === idempotencyKey) {
              submissionScope.reviewRunId = serverRunId;
            }
            currentRunIdRef.current = serverRunId;
            const existing = sessionRunStateRef.current.get(sessionKey);
            if (existing && existing.runId === idempotencyKey) {
              sessionRunStateRef.current.set(sessionKey, {
                ...existing,
                runId: serverRunId,
              });
            }
          }
        })
        .catch((error: unknown) => {
          if (submissionScope.reviewRunId === idempotencyKey) submissionScope.reviewRunId = null;
          setUnconfirmedMessageIds((previous) => {
            if (!previous.has(uiMsg.id)) return previous;
            const next = new Set(previous);
            next.delete(uiMsg.id);
            return next;
          });
          if (
            pendingOptimisticRunIdsRef.current.get(sessionKey) ===
            idempotencyKey
          ) {
            pendingOptimisticRunIdsRef.current.delete(sessionKey);
          }
          if (claimsActiveRun && currentRunIdRef.current === idempotencyKey) {
            setIsSending(false);
            setChatStream(null);
            currentRunIdRef.current = null;
            streamStartedAtRef.current = null;
            sessionRunStateRef.current.delete(sessionKey);
          }
          sourceQueue.store.update(sourceQueue.scopeKey, holdMessageQueue);
          if (adapter.capabilities.sessionPermissions && error instanceof AdapterError
            && error.recoveryAction === 'confirm_permissions') {
            requirePermissionsConfirmation(adapter, sessionKey);
            // This fixed native guard rejects before dispatch. Keep the original
            // input reviewable and paused, without labelling it uncertain or replaying it.
            const restoredQueue = queued ? sourceQueue.store.update(sourceQueue.scopeKey, current => holdMessageQueue(
              !current.items.some(item => item.id === queued.id) && canEnqueueMessage(current)
                ? { ...current, items: [queued, ...current.items] } : current,
            )) : null;
            if (submissionScope.active && sendScopeRef.current === submissionScope && sessionKeyRef.current === sessionKey) {
              history.setMessages(previous => previous.map(message => message.id === uiMsg.id
                ? { ...message, delivery: restoredQueue?.items.some(item => item.id === uiMsg.id) ? 'held' : undefined } : message));
              setSendFailure(null);
              setSendFailureDetails(null);
            }
            return;
          }
          if (error instanceof LocalSendRejectedError) {
            const item = queued ?? { id: uiMsg.id, text, images, createdAt: localTimestamp };
            const held = sourceQueue.store.update(sourceQueue.scopeKey, current => holdMessageQueue(
              current.items.some(row => row.id === item.id) || !canEnqueueMessage(current)
                ? current : { ...current, items: [item, ...current.items] },
            ));
            if (submissionScope.active && sendScopeRef.current === submissionScope && sessionKeyRef.current === sessionKey) {
              if (held.items.some(row => row.id === item.id)) history.setMessages(previous => previous.filter(message => message.id !== uiMsg.id));
              setSendFailure(t('Message too large to send'));
              setSendFailureDetails(null);
            }
            return;
          }
          rememberUncertainSend(sourceQueue.scopeKey, uiMsg);
          if (messageQueueRef.current.scopeKey !== sourceQueue.scopeKey) return;
          const details = sanitizeReplyFailure(error instanceof Error ? error.message : String(error ?? ''));
          const reason = localizeSendRefusal(details, t);
          setSendFailure(reason ?? unconfirmedSendCopy(t).detail);
          uncertainFailureRef.current = { scope: sourceQueue.scopeKey, message: uiMsg, specificReason: Boolean(reason) };
          setSendFailureDetails(details || null);
          // Preserve one recoverable bubble; refilling the composer invites duplicate sends.
        });
    },
    [adapter, dbg, getUserMessageText, history, messageQueue.store, messageQueue.scopeKey, markTransportConfirmed, requirePermissionsConfirmation, setSendFailure, t],
  );

  const commandRoute = useCallback((text: string) => (
    adapter ? slashCommandRoute(text, adapter.connection.backendKind, adapter.capabilities) : 'text'
  ), [adapter]);
  const unsentCommand = useCallback((text: string) => (
    adapter ? unsentSlashCommand(text, adapter.connection.backendKind, adapter.capabilities) : undefined
  ), [adapter]);

  const submitMessageWithConnectionCheck = useCallback(
    async (
      text: string,
      images: PendingImage[],
      options?: {
        triggerGuardHeld?: boolean;
        messageId?: string;
        /** Last check after the asynchronous preflight; false skips the send quietly. */
        beforeSubmit?: () => boolean;
      },
    ): Promise<boolean> => {
      if (readOnlyRef.current) return false;
      const triggerGuardHeld = options?.triggerGuardHeld === true;
      const acquiredGuardLocally = !triggerGuardHeld;
      // Some settings fall back to writing their command. Every prompt passes
      // here, so that text cannot reach an Agent that would read it as a message.
      const command = unsentCommand(text);
      if (command) {
        if (triggerGuardHeld) releaseSendTriggerGuard();
        setSendFailure(t('This Agent does not support {{command}}.', { command }));
        return false;
      }
      if (acquiredGuardLocally && !acquireSendTriggerGuard()) return false;
      let shouldReleaseTriggerGuard = true;
      if (sendPreflightInFlightRef.current) {
        if (acquiredGuardLocally) {
          releaseSendTriggerGuard();
        }
        return false;
      }
      if (!history.sessionKey || !adapter) {
        if (acquiredGuardLocally) {
          releaseSendTriggerGuard();
        }
        return false;
      }

      sendPreflightInFlightRef.current = true;
      setIsPreparingSend(true);
      const isCurrent = () => sendScope.active && sendScopeRef.current === sendScope;
      let preparingAttachments = false;
      try {
        const ready = await ensureConnectionReadyForSend();
        if (!isCurrent()) return false;
        if (!ready) {
          // A local check cannot tell which end of the connection is down.
          setSendFailure(options?.messageId && messageQueue.scopeKey
            ? { itemId: options.messageId, scope: messageQueue.scopeKey, reason: 'connection' }
            : t('Message not sent. Check your connection.'));
          return false;
        }
        preparingAttachments = images.length > 0;
        const prepared = await preparePendingImagesForSend(images);
        preparingAttachments = false;
        if (!isCurrent() || readOnlyRef.current) return false;
        // Outbox attachments belong to this message, never to a newer draft.
        if (prepared.changed && !options?.messageId) {
          setPendingImages(prepared.images);
        }
        if (options?.beforeSubmit && !options.beforeSubmit()) return false;
        // Reconnection can discover a run that was already active remotely.
        if (options?.messageId && currentRunIdRef.current) return false;
        submitMessage(text, prepared.images, { messageId: options?.messageId });
        shouldReleaseTriggerGuard = false;
        return true;
      } catch (error) {
        if (isCurrent()) {
          // A local file read failed before dispatch. A later failure in the
          // adapter cannot establish the same fact, even with a photo attached.
          setSendFailure(error instanceof LocalSendRejectedError ? t('Message too large to send')
            : preparingAttachments && options?.messageId && messageQueue.scopeKey
              ? { itemId: options.messageId, scope: messageQueue.scopeKey, reason: 'attachmentRead' }
              : t('Sending failed. Check the conversation before trying again.'));
          setSendFailureDetails(error instanceof LocalSendRejectedError ? null : sanitizeReplyFailure(error instanceof Error ? error.message : String(error)) || null);
        }
        return false;
      } finally {
        sendPreflightInFlightRef.current = false;
        if (sendScopeRef.current.active) setIsPreparingSend(false);
        if (shouldReleaseTriggerGuard) {
          releaseSendTriggerGuard();
        }
      }
    },
    [
      acquireSendTriggerGuard,
      adapter,
      ensureConnectionReadyForSend,
      history.sessionKey,
      messageQueue.scopeKey,
      releaseSendTriggerGuard,
      sendScope,
      setPendingImages,
      setSendFailure,
      submitMessage,
      t,
      unsentCommand,
    ],
  );

  // The levels the backend reports for the session's current model come first
  // (OpenClaw 2026.x); a static list would offer levels the model refuses.
  const thinkingLevelOptions = useMemo(
    () => adapter?.capabilities.thinkingLevels
      ? (nativeThinkingLevels
        ?? availableModels.find(model => model.id === currentModel)?.reasoningLevels
        ?? adapter.management?.models?.listThinkingLevels?.()
        ?? [])
      : [],
    [adapter, availableModels, currentModel, nativeThinkingLevels],
  );

  const runSilentCommandProbe = useCallback(
    (commandText: string): Promise<string> => {
      const sessionKey = history.sessionKey;
      if (!sessionKey) {
        return Promise.reject(new Error("No active session."));
      }
      // The user never sees this text, so only an Agent that answers it may get it.
      if (commandRoute(commandText) !== 'command') {
        return Promise.reject(new Error("This Agent does not answer this command."));
      }

      const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      return new Promise<string>((resolve, reject) => {
        const probe: SilentCommandProbe = {
          sessionKey,
          latestText: "",
          finishing: false,
          timeout: null,
          resolve,
          reject,
        };
        silentCommandProbesRef.current.set(runId, probe);
        void (async () => {
          const ready = await ensureConnectionReadyForSend();
          if (!ready) {
            finishSilentCommandProbe(runId, {
              error: new Error("Gateway is not connected."),
            });
            return;
          }
          if (!adapter) {
            finishSilentCommandProbe(runId, {
              error: new Error("Gateway is not connected."),
            });
            return;
          }
          adapter
            .prompt(sessionKey, { text: commandText, idempotencyKey: runId })
            .catch((err: unknown) => {
              finishSilentCommandProbe(runId, {
                error: err instanceof Error ? err : new Error(String(err)),
              });
            });
        })();

        probe.timeout = setTimeout(() => {
          finishSilentCommandProbe(runId, {
            error: new Error("Timed out while loading command options."),
          });
        }, 15_000);
      });
    },
    [
      commandRoute,
      ensureConnectionReadyForSend,
      finishSilentCommandProbe,
      adapter,
      history.sessionKey,
    ],
  );

  const {
    closeCommandPicker,
    commandPickerError,
    commandPickerLoading,
    commandPickerOptions,
    commandPickerTitle,
    commandPickerVisible,
    onSelectCommandOption,
    openCommandPicker,
    retryCommandPickerLoad,
  } = useChatCommandPicker({
    connectionState,
    runSilentCommandProbe,
    sessionKey: history.sessionKey,
    setInput,
    setThinkingLevel: history.setThinkingLevel,
    submitMessage: submitMessageWithConnectionCheck,
    t,
  });

  /**
   * Settles a command the Agent would only read as a message, instead of
   * sending it: opens the setting it names, or says it is not supported and
   * leaves the draft. Returns false for everything that should be sent.
   */
  const settleUnsentCommand = useCallback((text: string): boolean => {
    const command = unsentCommand(text);
    if (!command) return false;
    if (commandRoute(text) === 'unsupported') setSendFailure(t('This Agent does not support {{command}}.', { command }));
    else if (openModelPicker()) {
      composerRef.current?.blur();
      setInput('');
    } else setSendFailure(t('Message not sent. Check your connection.'));
    return true;
  }, [commandRoute, openModelPicker, setInput, setSendFailure, t, unsentCommand]);

  const reviewOwner = useMemo(() => ({}), [
    sendScope, routeConnectionId, routeAgentId, routeSessionKey, currentAgentId, currentSessionInfo?.sessionId,
    currentModelSupportsImages,
  ]);
  const { queueReview, reviewBeforeResume, reviewExpired, dismissReviewNotice } = useQueueReview({
    owner: reviewOwner, queue: messageQueue, sending: isSending, run: currentRunIdRef,
    input, revision: inputRevisionRef, images: pendingImages,
    ready: () => !!(isFocused && sendScope.active && sendScopeRef.current === sendScope && !readOnlyRef.current
      && adapter?.capabilities.chat && adapter.state === 'ready' && connectionState === 'ready'
      && history.sessionKey && sessionKeyRef.current === history.sessionKey
      && (!routeSessionKey || routeSessionKey === history.sessionKey)
      && !sendPreflightInFlightRef.current && !runtimeSettingsPendingRef.current && !runtimeSettingsUnconfirmedRef.current
      && isCurrentAttachmentScope(pendingImages) && queueReviewAccess?.() !== false),
  });
  // The review already shows the held item. Its previous connection banner
  // would look like a failure of the draft we leave in place after Cancel.
  useEffect(() => {
    if (queueReview && heldFailureId) {
      setSendFailureMessage(issue => issue === queueIssue ? null : issue);
    }
  }, [queueReview, heldFailureId, queueIssue]);

  const onSend = useCallback((voiceText?: string, beforeAccept?: () => void) => {
    if (!sendScope.active || sendScopeRef.current !== sendScope || queueReview) return;
    if (readOnlyRef.current || sendPreflightInFlightRef.current || runtimeSettingsPendingRef.current || runtimeSettingsUnconfirmedRef.current) return;
    void (async () => {
      const text = (voiceText ?? input).trim();
      const images = [...pendingImages];
      if ((!text && images.length === 0) || !history.sessionKey) return;
      if (currentModelSupportsImages === false && images.some(image => isImageAttachmentMimeType(image.mimeType))) {
        setSendFailure(t('This model does not accept images. Choose another model or remove the photo.'));
        setSendFailureDetails(null);
        return;
      }
      if (settleUnsentCommand(text)) return;
      if (!acquireSendTriggerGuard()) return;

      analyticsEvents.chatSendTapped({
        has_text: text.length > 0,
        text_length: text.length,
        attachment_count: images.length,
        image_count: images.filter((image) => isImageAttachmentMimeType(image.mimeType)).length,
        file_count: images.filter((image) => !isImageAttachmentMimeType(image.mimeType)).length,
        attachment_formats: summarizeAttachmentFormats(images) ?? undefined,
        is_command: text.startsWith("/"),
        slash_command: extractSlashCommand(text) ?? undefined,
        session_key_present: Boolean(history.sessionKey),
      });

      if (
        text.toLowerCase() === "/models" &&
        images.length === 0 &&
        openModelPicker()
      ) {
        releaseSendTriggerGuard();
        setInput("");
        clearPendingImages();
        return;
      }

      if (
        text.toLowerCase() === "/think" &&
        images.length === 0 &&
        openCommandPicker("think")
      ) {
        releaseSendTriggerGuard();
        setInput("");
        clearPendingImages();
        return;
      }

      if (
        text.toLowerCase() === "/fast" &&
        images.length === 0 &&
        openCommandPicker("fast")
      ) {
        releaseSendTriggerGuard();
        setInput("");
        clearPendingImages();
        return;
      }

      if (
        text.toLowerCase() === "/reasoning" &&
        images.length === 0 &&
        openCommandPicker("reasoning")
      ) {
        releaseSendTriggerGuard();
        setInput("");
        clearPendingImages();
        return;
      }

      const submit = async () => {
        beforeAccept?.();
        const clearComposer = () => {
          // Clear input without remounting TextInput (preserves keyboard)
          if (shouldClearComposerInput("send-button")) {
            setInput("");
            composerRef.current?.clear();
          }
          clearPendingImages();
          clearPersistedDraft();
        };

        if (isSending) {
          // The Agent is still replying: keep the message on the device and
          // deliver it in order once this turn settles.
          const queued = messageQueue.enqueue({ text, images });
          releaseSendTriggerGuard();
          if (!queued) return;
          triggerSendHaptic();
          analyticsEvents.chatMessageQueued({
            backend: adapter?.connection.backendKind,
            queue_length: messageQueue.readCurrent().items.length,
            has_attachments: images.length > 0,
          });
          setScrollToBottomRequestAt(Date.now());
          clearComposer();
          return;
        }

        triggerSendHaptic();

        // Local acceptance is synchronous. Network checks and image preparation
        // happen behind the visible bubble, with the existing delivery safeguards.
        const queued = messageQueue.enqueue({ text, images });
        if (!queued) {
          releaseSendTriggerGuard();
          return;
        }
        const { scopeKey, store } = messageQueue;
        store.update(scopeKey, (current) => markQueuedMessageSending(current, queued.id));
        setSendFailure(null);
        setScrollToBottomRequestAt(queued.createdAt);
        clearComposer();
        const sent = await submitMessageWithConnectionCheck(text, images, {
          triggerGuardHeld: true,
          messageId: queued.id,
          beforeSubmit: () => store.read(scopeKey).items.some((item) => item.id === queued.id),
        });
        store.update(scopeKey, (current) => sent
          ? removeQueuedMessage(current, queued.id)
          : holdMessageQueue(current));
      };
      if (reviewBeforeResume({ draft: { text, images } }, () => {
        if (acquireSendTriggerGuard()) void submit();
      })) {
        releaseSendTriggerGuard();
        return;
      }
      await submit();
    })();
  }, [
    adapter,
    clearPendingImages,
    clearPersistedDraft,
    acquireSendTriggerGuard,
    queueReview,
    reviewBeforeResume,
    sendScope,
    settleUnsentCommand,
    history.sessionKey,
    input,
    isSending,
    messageQueue,
    openCommandPicker,
    openModelPicker,
    currentModelSupportsImages,
    runtimeSettingsPendingRef,
    runtimeSettingsUnconfirmedRef,
    t,
    pendingImages,
    releaseSendTriggerGuard,
    submitMessageWithConnectionCheck,
    voiceInputActive,
  ]);

  voiceSubmitRef.current = (text) => onSend(text);

  // Deliver the head of the queue as soon as the session is idle again. The
  // same locks that gate a manual send apply, so a queued message never races
  // the post-reply history refresh; the sending marker keeps its bubble in
  // place until history adopts the optimistic message with the same id.
  const steeringBusyRef = useRef(false);
  const steeringSequenceRef = useRef(0);
  const [steeringPending, setSteeringPending] = useState(false);
  const onSteer = useCallback((expectedRunId?: string) => {
    const key = history.sessionKey;
    const runId = currentRunIdRef.current;
    const text = input.trim();
    if (expectedRunId && runId !== expectedRunId) {
      setSendFailure(t('Sending failed. Check the conversation before trying again.'));
      return;
    }
    if (readOnly || steeringBusyRef.current || !key || !runId || !text || pendingImages.length
      || !adapter?.capabilities.steer || !adapter.steer || connectionState !== 'ready') return;
    if (settleUnsentCommand(text)) return;
    const scope = sendScopeRef.current;
    const dispatchedMessages = [...history.messages];
    const dispatchedAt = Date.now();
    const codex = adapter.connection.backendKind === 'codex';
    const steeringSequence = codex ? ++steeringSequenceRef.current : undefined;
    const draftRevision = inputRevisionRef.current;
    const rememberedRun = sessionRunStateRef.current.get(key);
    const steeredTurnId = adapter.connection.backendKind === 'codex' && rememberedRun?.runId === runId ? rememberedRun.turnId : undefined;
    steeringBusyRef.current = true;
    setSteeringPending(true);
    setSendFailure(null);
    void adapter.steer(key, runId, text).then(() => {
      if (!scope.active || sendScopeRef.current !== scope || sessionKeyRef.current !== key) return;
      const timestampMs = codex ? dispatchedAt : Date.now();
      const accepted: UiMessage = { id: `usr_${timestampMs}_steer_${runId}${codex ? `_${steeringSequence}` : ''}`, role: 'user', sentLocally: true, text, timestampMs, ...(steeredTurnId ? { turnId: steeredTurnId } : {}) };
      if (codex) accepted.renderKey = accepted.id;
      history.setMessages((messages) => codex
        ? reconcileAcceptedSteeringMessage(dispatchedMessages, messages, accepted)
        : [...messages, accepted]);
      if (inputRevisionRef.current === draftRevision) {
        setInput((current) => current === input ? '' : current);
      }
      if (!codex || currentRunIdRef.current === runId) {
        setMessageSubmittedAt(timestampMs);
        setMessageAcceptedAt(timestampMs);
        setAcceptedSubmission({ at: timestampMs, text, attachmentUris: [] });
      }
      if (codex) void requestVisibleHistoryReload(key, 'steer-accepted').catch(() => undefined);
    }).catch((error: unknown) => {
      if (!scope.active || sendScopeRef.current !== scope) return;
      const details = sanitizeReplyFailure(error instanceof Error ? error.message : String(error));
      setSendFailure(localizeSendFailure(details, t));
      setSendFailureDetails(details || null);
    }).finally(() => {
      steeringBusyRef.current = false;
      if (sendScopeRef.current.active) setSteeringPending(false);
    });
  }, [adapter, connectionState, history.messages, history.sessionKey, history.setMessages, input, pendingImages.length, readOnly, requestVisibleHistoryReload, settleUnsentCommand, t]);

  const queueDeliveryReady = !readOnly && !runtimeSettingsBusy && !runtimeSettingsUnconfirmed
    && history.historyLoaded
    && canSendMessage({
      connectionState,
      hasSession: !!history.sessionKey,
      hasContent: true,
      isSending: isSending || isPreparingSend,
      refreshingConversation: history.refreshing,
      refreshingSessions: history.refreshingSessions,
    });
  const nextQueuedMessage = queueDeliveryReady
    ? nextDeliverableMessage(messageQueue.state)
    : null;
  const queueDeliveryInFlightRef = useRef(false);
  useEffect(() => {
    if (!nextQueuedMessage || queueDeliveryInFlightRef.current || runtimeSettingsPendingRef.current || runtimeSettingsUnconfirmedRef.current) return;
    const item = nextQueuedMessage;
    const { scopeKey, store } = messageQueue;
    const stillQueued = () => store.read(scopeKey).items.some((entry) => entry.id === item.id);
    queueDeliveryInFlightRef.current = true;
    store.update(scopeKey, (current) => markQueuedMessageSending(current, item.id));
    void (async () => {
      let sent = false;
      try {
        sent = await submitMessageWithConnectionCheck(item.text, [...item.images], {
          messageId: item.id,
          beforeSubmit: stillQueued,
        });
      } finally {
        queueDeliveryInFlightRef.current = false;
        if (sent) {
          store.update(scopeKey, (current) => removeQueuedMessage(current, item.id));
          analyticsEvents.chatQueuedMessageDelivered({
            backend: adapter?.connection.backendKind,
            wait_ms: Math.max(0, Date.now() - item.createdAt),
            remaining: store.read(scopeKey).items.length,
          });
        } else if (stillQueued()) {
          store.update(scopeKey, holdMessageQueue);
          analyticsEvents.chatQueueHeld({
            reason: "preflight_failed",
            queue_length: store.read(scopeKey).items.length,
          });
        }
      }
    })();
  }, [adapter, messageQueue, nextQueuedMessage, submitMessageWithConnectionCheck, runtimeSettingsPendingRef, runtimeSettingsUnconfirmedRef]);

  // The lifted menu hands actions back after its closing animation. Read the
  // current queue again before changing an item or the user's next draft.
  const queuedForAction = useCallback((id: string) => {
    if (!sendScope.active || sendScopeRef.current !== sendScope || readOnlyRef.current
        || !isCurrentAttachmentScope()) return undefined;
    return messageQueue.readCurrent().items.find(item => item.id === id);
  }, [isCurrentAttachmentScope, messageQueue, sendScope]);

  const editQueuedMessage = useCallback((id: string) => {
    const item = queuedForAction(id);
    if (!item || !messageQueue.scopeKey || messageQueue.readCurrent().sendingId === id) return;
    if (item.images.length && !prependIfFits(item.images)) {
      setSendFailure({ itemId: id, scope: messageQueue.scopeKey, reason: 'attachmentLimit' });
      return;
    }
    messageQueue.remove(id);
    analyticsEvents.chatQueuedMessageEdited({ backend: adapter?.connection.backendKind });
    if (item.text) setInput(previous => previous ? `${item.text}\n\n${previous}` : item.text);
    composerRef.current?.focus();
  }, [adapter, messageQueue, prependIfFits, queuedForAction, setInput, setSendFailure]);

  const removeQueuedMessageById = useCallback((id: string) => {
    if (!queuedForAction(id) || !messageQueue.remove(id)) return;
    analyticsEvents.chatQueuedMessageRemoved({ backend: adapter?.connection.backendKind });
  }, [adapter, messageQueue, queuedForAction]);

  const sendQueuedMessageNow = useCallback((id: string) => {
    if (!queuedForAction(id) || !messageQueue.readCurrent().held) return;
    const promote = () => {
      if (!queuedForAction(id) || !messageQueue.readCurrent().held) return;
      triggerSendHaptic();
      messageQueue.promote(id);
    };
    if (!reviewBeforeResume({ id }, promote)) promote();
  }, [messageQueue, queuedForAction, reviewBeforeResume]);

  const onSelectSlashCommand = useCallback(
    (command: SlashCommand, source: "slash_suggestions" | "commands_sheet" = "slash_suggestions") => {
      setSlashSuggestionsDismissed(false);

      // Clear the input when user typed a slash-prefixed query (e.g. "/s")
      // so the suggestion popup dismisses and stale text is removed.
      // Fill-type commands will overwrite the input below, so this is safe.
      if (input.startsWith("/")) {
        setInput("");
      }

      analyticsEvents.chatSlashCommandTriggered({
        command_key: command.key,
        command: command.command,
        action: command.action,
        source,
        session_key_present: Boolean(history.sessionKey),
      });

      if (settleUnsentCommand(command.command)) return;

      if (
        (command.key === "think" || command.key === "reasoning" || command.key === "fast") &&
        openCommandPicker(command.key)
      ) {
        return;
      }

      if (command.action === "fill") {
        setInput(`${command.command} `);
        return;
      }

      if (command.action === "custom") {
        if (command.key === "models" && openModelPicker()) {
          return;
        }

        if (connectionState === "ready" && !!history.sessionKey) {
          void submitMessageWithConnectionCheck(command.command, []).then(
            (sent) => {
              if (!sent) {
                setInput(command.command);
              }
            },
          );
          return;
        }

        setInput(command.command);
        return;
      }

      if (connectionState === "ready" && !!history.sessionKey) {
        void submitMessageWithConnectionCheck(command.command, []).then(
          (sent) => {
            if (!sent) {
              setInput(command.command);
            }
          },
        );
        return;
      }

      setInput(command.command);
    },
    [
      connectionState,
      history.sessionKey,
      input,
      openCommandPicker,
      openModelPicker,
      settleUnsentCommand,
      submitMessageWithConnectionCheck,
    ],
  );

  const dismissSlashSuggestions = useCallback(() => {
    setSlashSuggestionsDismissed(true);
  }, []);

  const slashToken = useMemo(() => {
    if (!input.startsWith("/")) return "";
    return input.slice(1).split(/\s/, 1)[0] ?? "";
  }, [input]);

  // Typed autocomplete only; the Add sheet's Commands entry opens the full
  // list in its own sheet.
  const slashSuggestions = useMemo(() => {
    if (slashSuggestionsDismissed) return [] as SlashCommand[];
    if (!input.startsWith("/")) return [] as SlashCommand[];
    if (/\s/.test(input.slice(1))) return [] as SlashCommand[];

    const normalized = slashToken.toLowerCase();
    const prefix = `/${normalized}`;
    return SLASH_COMMANDS.filter((item) => {
      if (!item.command.toLowerCase().startsWith(prefix)) return false;
      const route = commandRoute(item.command);
      return route === 'command' || route === 'setting';
    });
    // A connected computer reports its capabilities on the same adapter object.
  }, [commandRoute, connectionState, input, slashSuggestionsDismissed, slashToken]);

  const showSlashSuggestions = slashSuggestions.length > 0;

  const openStaticThinkPicker = useCallback(() => {
    setStaticThinkPickerVisible(true);
  }, []);

  const closeStaticThinkPicker = useCallback(() => {
    setStaticThinkPickerVisible(false);
  }, []);

  const onSelectStaticThinkLevel = useCallback(
    (level: string) => {
      setStaticThinkPickerVisible(false);

      if (selectNativeThinkingLevel(level)) return;
      const commandText = `/think ${level}`;
      // Nothing was changed, so neither the sheet nor the draft may say otherwise.
      if (commandRoute(commandText) !== 'command') {
        setSendFailure(t('This Agent does not support {{command}}.', { command: '/think' }));
        return;
      }
      const effectiveLevel = level === "off" ? null : level;
      history.setThinkingLevel(effectiveLevel);

      if (connectionState !== "ready" || !history.sessionKey) {
        setInput(commandText);
        return;
      }
      void submitMessageWithConnectionCheck(commandText, []).then((sent) => {
        if (!sent) {
          setInput(commandText);
        }
      });
    },
    [commandRoute, connectionState, history, selectNativeThinkingLevel, setSendFailure, submitMessageWithConnectionCheck, t],
  );

  const openSession = useCallback(
    (
      session: SessionInfo,
      options?: {
        forceReload?: boolean;
        clearInput?: boolean;
        clearWhenEmpty?: boolean;
      },
    ) => {
      if (!options?.forceReload && session.key === history.sessionKey) {
        return;
      }

      if (session.key !== history.sessionKey) {
        persistCurrentRunState(history.sessionKey);
      }
      sessionKeyRef.current = session.key;
      history.setSessionKey(session.key);
      setSendFailure(null);
      history.setHistoryLoaded(false);
      if (options?.clearInput !== false) {
        setInput("");
      }
      resetDraftLoadState();
      restoreRunStateForSession(session.key);
      history.historyLimitRef.current = HISTORY_PAGE_SIZE;
      history.setHasMoreHistory(true);
      history.historyRawCountRef.current = 0;
      history.loadMoreLockRef.current = false;
      void history.restoreCachedMessages(session.key, {
        clearWhenEmpty: options?.clearWhenEmpty ?? true,
        sessionId: session.sessionId,
      });
      history.loadHistory(session.key, HISTORY_PAGE_SIZE);
    },
    [
      history,
      persistCurrentRunState,
      resetDraftLoadState,
      restoreRunStateForSession,
    ],
  );

  const switchSession = useCallback(
    (session: SessionInfo) => {
      openSession(session);
    },
    [openSession],
  );

  const reloadSession = useCallback(
    (
      session: SessionInfo,
      options?: { clearInput?: boolean; clearWhenEmpty?: boolean },
    ) => {
      openSession(session, {
        forceReload: true,
        clearInput: options?.clearInput ?? false,
        clearWhenEmpty: options?.clearWhenEmpty ?? true,
      });
    },
    [openSession],
  );

  // React to agent switches from outside Chat.
  useEffect(() => {
    if (!pendingAgentSwitch) return;
    const mainKey = `agent:${pendingAgentSwitch}:main`;
    clearPendingAgentSwitch();
    const found = history.sessions.find((s: SessionInfo) => s.key === mainKey);
    if (found) {
      switchSession(found);
    } else {
      switchSession({ key: mainKey, kind: "unknown", label: "Main session" });
    }
  }, [
    pendingAgentSwitch,
    clearPendingAgentSwitch,
    history.sessions,
    switchSession,
  ]);

  // Consume pending chat input that also requires switching to main session
  useEffect(() => {
    if (pendingChatInput && pendingMainSessionSwitch) {
      const found = history.sessions.find(
        (s: SessionInfo) => s.key === mainSessionKey,
      );
      if (found) {
        switchSession(found);
      } else if (mainSessionKey) {
        switchSession({
          key: mainSessionKey,
          kind: "unknown",
          label: "Main session",
        });
      }
      clearPendingMainSessionSwitch();
      setInput(pendingChatInput);
      clearPendingChatInput();
    }
  }, [
    pendingChatInput,
    pendingMainSessionSwitch,
    clearPendingMainSessionSwitch,
    clearPendingChatInput,
    mainSessionKey,
    history.sessions,
    switchSession,
  ]);

  useEffect(() => {
    const targetKey = routeSessionKey ?? chatSessionRequest?.sessionKey?.trim();
    if (!targetKey) return;
    if (history.sessionKey === targetKey) {
      if (chatSessionRequest) clearChatSessionRequest?.();
      return;
    }

    const targetSession = history.sessions.find((session) => session.key === targetKey);
    // The navigation target is already authoritative. Metadata refresh must not
    // delay switching the visible conversation or keep another Agent's history.
    switchSession(targetSession ?? { key: targetKey, kind: "unknown", label: targetKey });
    if (chatSessionRequest) clearChatSessionRequest?.();
  }, [
    clearChatSessionRequest,
    adapter,
    currentAgentId,
    history.sessionKey,
    history.sessions,
    history.setSessions,
    chatSessionRequest,
    routeSessionKey,
    switchSession,
  ]);

  const handleCopyCommand = useCallback(async () => {
    await Clipboard.setStringAsync(APPROVE_COMMAND);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, []);

  const handlePairingRetry = useCallback(() => {
    setPairingPending(false);
    reconnectAdapter(adapter);
  }, [adapter]);

  // Recovery can retire a remembered run while its stream is already null.
  // The timeline must observe that identity change even when history and text
  // are unchanged, otherwise an empty streaming row survives the final reply.
  const presentationRunId = currentRunIdRef.current;
  const presentationStartedAt = streamStartedAtRef.current;
  const rememberedPresentationRun = history.sessionKey ? sessionRunStateRef.current.get(history.sessionKey) : undefined;
  const runWorkIdentity: RunWorkIdentity | undefined = adapter?.connection.backendKind === 'codex'
    && lastAdapterRef.current === adapter && sendScope.active && history.sessionKey
    && sessionKeyRef.current === history.sessionKey && (!routeSessionKey || routeSessionKey === history.sessionKey) && rememberedPresentationRun?.runId === presentationRunId
    && validTurnIdentity(rememberedPresentationRun.turnId) && validTurnIdentity(rememberedPresentationRun.inputMessageId)
    ? { scope: sendScope, sessionKey: history.sessionKey, runId: rememberedPresentationRun.runId,
      turnId: rememberedPresentationRun.turnId!, inputMessageId: rememberedPresentationRun.inputMessageId!,
      inputMessageKey: rememberedPresentationRun.inputMessageKey, startedAt: rememberedPresentationRun.startedAt }
    : undefined;
  const listData = useMemo((): UiMessage[] => {
    const sessionMessages = buildLiveRunListData({
      historyMessages: recoverableMessages,
      streamSegments: chatStreamSegments,
      toolMessages: chatToolMessages,
      liveStreamText: chatStream,
      liveStreamStartedAt: presentationStartedAt,
      liveMessageTimestampMs: chatStreamTimestampMs,
      activeRunId: presentationRunId,
      ...(adapter?.connection.backendKind === 'codex' && history.sessionKey
        && sessionRunStateRef.current.get(history.sessionKey)?.runId === presentationRunId ? {
          activeTurnId: sessionRunStateRef.current.get(history.sessionKey)?.turnId,
          inputMessageId: sessionRunStateRef.current.get(history.sessionKey)?.inputMessageId,
          inputMessageKey: sessionRunStateRef.current.get(history.sessionKey)?.inputMessageKey,
        } : {}),
      includePlaceholder: true,
    });
    const pairApprovals = pairApprovalProjection.adapter === adapter
      ? pairApprovalProjection.entries.filter((approval) => approval.status === 'pending')
      : [];
    const pairMessages: UiMessage[] = pairApprovals.map((approval) => ({
      id: `approval_pair_${approval.target}_${approval.id}`,
      role: "system",
      text: "",
      timestampMs: approval.receivedAtMs,
      approval,
    }));
    const merged = mergeNewestFirstMessages(sessionMessages, pairMessages);
    if (messageQueue.state.items.length === 0) return merged;
    const queuedIds = new Set(messageQueue.state.items.map(item => item.id));
    const withDelivery = merged.map(message => queuedIds.has(message.id) && !message.sendUncertain
      ? { ...message, delivery: queuedMessageDelivery(messageQueue.state, message.id) } : message);
    // Queued bubbles sit below everything else; an item whose
    // optimistic message already entered history is rendered from history.
    const known = new Set(history.messages.map((message) => message.id));
    const queued = messageQueue.state.items
      .filter((item) => !known.has(item.id))
      .map((item) => ({ ...buildUserUiMessage({
        id: item.id,
        text: getUserMessageText(item.text, item.images),
        images: item.images,
        timestampMs: item.createdAt,
        delivery: queuedMessageDelivery(messageQueue.state, item.id),
      }), renderKey: item.id }))
      .reverse();
    return queued.length > 0 ? [...queued, ...withDelivery] : withDelivery;
  }, [adapter, chatStream, chatStreamTimestampMs, chatStreamSegments, chatToolMessages, nativeRunIdentityEpoch, getUserMessageText, history.messages, messageQueue.state, pairApprovalProjection, presentationRunId, presentationStartedAt, recoverableMessages]);

  useEffect(() => {
    const approvals = adapter?.management?.approvals;
    const list: ((key: string) => Promise<PendingApproval[]>) | undefined = approvals?.listPending ?? approvals?.listExec;
    const key = history.sessionKey;
    if (!showExecApprovalRequests || connectionState !== 'ready' || !history.historyLoaded || !key || !list) return;
    let active = true;
    void list(key).then((requests) => {
      if (!active) return;
      history.setMessages((messages) => requests.filter((request) => request.sessionKey === key
        && !resolvedExecApprovalsRef.current.ids.has(`approval_${request.approval.id}`))
        .reduce((current, { approval }) => appendUniqueMessage(current, approvalMessage(approval, Date.now)), messages));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [adapter, connectionState, showExecApprovalRequests, history.historyLoaded, history.sessionKey, history.setMessages]);

  const approvalResolutionRef = useRef(new Set<string>());
  const resolveApproval = useCallback(
    (
      id: string,
      decision: "allow-once" | "allow-always" | "deny" | "approve" | "reject",
      target?: "device" | "node",
    ): Promise<void> | void => {
      if (target) {
        const pairDecision = decision === "reject" ? "reject" : "approve";
        const store = pairApprovalStoreRef.current;
        if (!store?.beginResolution(id, target)) return;
        const operations = target === "device"
          ? adapter?.management?.devices
          : adapter?.management?.nodes;
        const operation = pairDecision === "approve" ? operations?.approve : operations?.reject;
        if (!operation) {
          store.failResolution(id, target);
          return;
        }
        return operation(id).then(() => {
          const resolved = store.completeResolution(id, target, pairDecision);
          if (resolved?.status !== "allowed" && resolved?.status !== "denied") return;
          analyticsEvents.approvalResolved({
            kind: "pair",
            decision: resolved.status === "allowed" ? "approve" : "reject",
          });
        }).catch(() => {
          store.failResolution(id, target);
        });
      }
      const request = history.messages.find((message) => message.approval?.id === id)?.approval;
      const approvals = adapter?.management?.approvals;
      const operation = request?.kind === 'plugin' ? approvals?.resolvePlugin : approvals?.resolveExec;
      if (!operation || !request || request.kind === 'pair' || request.status !== 'pending' || requestExpired(request.expiresAtMs, Date.now())) return;
      const execDecision = decision === 'approve' ? 'allow-once' : decision === 'reject' ? 'deny' : decision;
      if (request.decisions && !request.decisions.includes(execDecision)) return;
      const scope = sendScopeRef.current;
      const lock = `${history.sessionKey}:${id}`;
      if (approvalResolutionRef.current.has(lock)) return;
      approvalResolutionRef.current.add(lock);
      const patch = (changes: { resolving: boolean; resolutionError: boolean; status?: 'allowed' | 'denied' }) => {
        if (!scope.active || sendScopeRef.current !== scope) return;
        history.setMessages((messages) => messages.map((message) => message.approval?.id === id
          ? { ...message, approval: { ...message.approval, ...changes } } : message));
      };
      patch({ resolving: true, resolutionError: false });
      return operation(id, execDecision).then(() => {
        patch({ resolving: false, resolutionError: false, status: execDecision === 'deny' ? 'denied' : 'allowed' });
        analyticsEvents.approvalResolved({ kind: request.kind ?? 'exec', decision: execDecision });
      }).catch(() => {
        patch({ resolving: false, resolutionError: true });
      }).finally(() => { approvalResolutionRef.current.delete(lock); });
    },
    [adapter, history],
  );

  const stopRunId = currentRunIdRef.current;
  const canAbortCurrentRun = !!adapter?.capabilities.abort && !readOnly && connectionState === 'ready';
  const stopOwner = useMemo(() => ({}), [
    sendScope, history.sessionKey, currentSessionInfo?.sessionId, canAbortCurrentRun, isSending, stopRunId,
  ]);
  const latestStopOwner = useRef(stopOwner);
  latestStopOwner.current = stopOwner;
  const [stopRequest, setStopRequest] = useState<StopRequest>();
  const abortReviewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortInFlightRef = useRef<object | null>(null);
  useEffect(() => () => { if (abortReviewTimerRef.current) clearTimeout(abortReviewTimerRef.current); }, [stopOwner]);
  const abortCurrentRun = useCallback(() => {
    const key = history.sessionKey;
    if (!key || !adapter || !canAbortCurrentRun || abortInFlightRef.current === stopOwner || readOnlyRef.current
        || latestStopOwner.current !== stopOwner || !sendScope.active || sendScopeRef.current !== sendScope
        || currentRunIdRef.current !== stopRunId || sessionKeyRef.current !== key || !isSending) return;
    triggerRigidImpact();
    holdQueuedMessages("abort");
    const runIdAtAbort = stopRunId;
    const stillCurrent = () => latestStopOwner.current === stopOwner && sendScope.active
      && sendScopeRef.current === sendScope && sessionKeyRef.current === key
      && currentRunIdRef.current === runIdAtAbort;
    abortInFlightRef.current = stopOwner;
    setStopRequest({ owner: stopOwner, pending: true });
    const stopFailure = t('Could not stop the task. Check its status and try again.');
    setSendFailureMessage(issue => issue === stopFailure ? null : issue);
    void adapter.cancel(key, runIdAtAbort === sessionAbortableRunRef.current ? undefined : runIdAtAbort ?? undefined)
      .then(() => {
        if (!stillCurrent()) return;
        setStopRequest({ owner: stopOwner, pending: false });
        if (!runIdAtAbort) return;
        if (abortReviewTimerRef.current) clearTimeout(abortReviewTimerRef.current);
        // Acknowledgement can mean cooperative stopping. Quiet tools remain
        // observable until the backend confirms that this session is idle.
        abortReviewTimerRef.current = setTimeout(() => {
          abortReviewTimerRef.current = null;
          if (!stillCurrent()) return;
          void adapter.loadSession(key, { limit: 12 }).then((snapshot) => {
            if (!stillCurrent() || snapshot.hasActiveRun !== false) return;
            clearActiveRunState(key, 'abort:confirmed-idle', runIdAtAbort);
            void requestVisibleHistoryReload(key, 'abort:confirmed-idle').catch(() => undefined);
          }).catch(() => undefined);
        }, 5000);
      }).catch((err) => {
        if (!stillCurrent()) return;
        dbg(`Abort failed: ${String(err)}`);
        setStopRequest(undefined);
        setSendFailure(stopFailure);
      }).finally(() => {
        if (abortInFlightRef.current === stopOwner) abortInFlightRef.current = null;
      });
  }, [adapter, canAbortCurrentRun, clearActiveRunState, dbg, history.sessionKey, holdQueuedMessages, isSending,
    requestVisibleHistoryReload, sendScope, setSendFailure, stopOwner, stopRunId, t]);

  const handleRefresh = useCallback(async () => {
    if (connectionState !== "ready") {
      const ok = await recoverAdapterConnection(adapter);
      if (!ok) return;
    }
    await history.onRefresh();
  }, [adapter, connectionState, history]);

  // A command that will not be sent has nowhere to go but `onSend`, which settles it.
  const canChooseRunInput = Boolean(adapter?.capabilities.steer && adapter.steer && isSending
    && currentRunIdRef.current && !pendingImages.length && input.trim() && !unsentCommand(input));

  // An empty composer cannot send yet. Reuse the send gates that apply once
  // it has text, after both the transcript and its own draft have settled.
  const starterReady = useRef(false);
  starterReady.current = Boolean(isFocused && adapter?.capabilities.chat && queueDeliveryReady
    && draftReady && !draftReadFailed && !recoverableDraft && !pendingChatInput && !pendingMainSessionSwitch
    && !pendingAgentSwitch && !pairingPending && !sendFailure && !voiceInputActive && !currentRunIdRef.current
    && !listData.length && !history.hasMoreHistory && !history.loadingMoreHistory && !history.historyLoadMoreError
    && canFillStarter({
      text: input,
      hasAttachments: !!pendingImages.length,
      pendingDelivery: !!(unconfirmedMessageIds.size || messageQueue.state.items.length || messageQueue.state.sendingId),
    }));
  const starterRevision = inputRevisionRef.current;
  const chooseStarter = starterReady.current ? (text: string) => {
    // A native press may finish after typing, switching sessions, or queuing a send.
    if (!starterReady.current || !sendScope.active || sendScopeRef.current !== sendScope
        || adapter?.state !== 'ready' || starterRevision !== inputRevisionRef.current
        || messageQueue.readCurrent().items.length || runtimeSettingsPendingRef.current
        || runtimeSettingsUnconfirmedRef.current || !isCurrentAttachmentScope()) return;
    setInput(current => current || text);
    composerRef.current?.focus();
  } : undefined;

  const notice = uncertainFailureRef.current;
  const previousChat = notice && notice.scope !== messageQueue.scopeKey;
  return {
    draftReady,
    chooseStarter,
    recoverableDraft,
    recoverLegacyDraft,
    connectionState,
    queueReview,
    sendFailure: reviewExpired ? t('Review the conversation and messages again before sending.') : previousChat ? null : sendFailure,
    heldFailureId: reviewExpired ? undefined : heldFailureId,
    sendFailureDetails: reviewExpired || previousChat || !sendFailure ? null : sendFailureDetails,
    // Only the matching bubble can host the notice. Keep named refusals and
    // preflight errors visible even when an older send is unresolved.
    sendReceiptMessageId: !reviewExpired && notice && !previousChat && !notice.specificReason
      ? notice.message.id : undefined,
    clearSendFailure: reviewExpired ? dismissReviewNotice : () => setSendFailure(null),
    input,
    setInput,
    composerRef,
    isSending,
    sessionKey: history.sessionKey,
    sessions: history.sessions,
    agentAvatarUri: agentIdentity.avatarUri,
    agentDisplayName: agentIdentity.displayName,
    agentEmoji: agentIdentity.emoji,
    refreshSessions: history.refreshSessions,
    refreshing: history.refreshing,
    refreshingSessions: history.refreshingSessions,
    hasMoreHistory: history.hasMoreHistory,
    loadingMoreHistory: history.loadingMoreHistory,
    historyLoadMoreError: history.historyLoadMoreError,
    retryLoadMoreHistory: history.retryLoadMoreHistory,
    historyLoaded: history.historyLoaded,
    scrollToBottomRequestAt,
    messageSubmittedAt,
    messageAcceptedAt,
    acceptedSubmission,
    pairingPending,
    copied,
    debugLog,
    keyboardVisible,
    compactionNotice,
    pendingImages,
    dismissExpiredAttachments,
    setPendingImages,
    pickImage,
    attachLocalImages,
    takePhoto,
    pickFile,
    onPasteFiles,
    onPasteFailed,
    removePendingImage,
    canAddMoreImages,
    preview,
    showDebug,
    showAgentAvatar: showAgentAvatar ?? false,
    onRefresh: handleRefresh,
    onNativeQueueAccepted,
    onLoadMoreHistory: history.onLoadMoreHistory,
    canSend: canSend && !runtimeSettingsBusy && !runtimeSettingsUnconfirmed,
    onSend,
    onSteer,
    activeRunId: currentRunIdRef.current,
    runWorkIdentity,
    canChooseRunInput,
    canSteer: canChooseRunInput && !steeringPending,
    steeringPending,
    startVoiceInput, stopVoiceInput, cancelVoiceInput,
    voiceInputSupported,
    recoverVoiceInput, voiceRecoveryCount, voiceRecordingSaved,
    voiceInputState,
    voiceInputActive,
    voiceInputDisabled,
    voiceInputLevel,
    toggleVoiceInput,
    slashSuggestions,
    showSlashSuggestions,
    onSelectSlashCommand,
    dismissSlashSuggestions,
    hasRuntimeSettings, runtimeSettingsBusy, runtimeSettingsUnconfirmed, fastMode, permissions,
    permissionPickerVisible, setPermissionPickerVisible, onSelectSpeed, onSelectPermissions, openPermissionPicker,
    recentModels,
    modelScope,
    modelPickerVisible,
    setModelPickerVisible,
    modelPickerLoading,
    modelPickerError,
    availableModels,
    availableProviders,
    configuredDefaultModel,
    retryModelPickerLoad,
    onSelectModel,
    openModelPicker,
    currentModel,
    currentModelHeaderLabel,
    currentModelDisplayName,
    currentModelSupportsImages,
    currentModelProvider,
    thinkingLevel: hasRuntimeSettings ? nativeThinkingLevel : nativeThinkingLevel ?? history.thinkingLevel,
    openThinkPicker: openStaticThinkPicker,
    staticThinkPickerVisible,
    closeStaticThinkPicker,
    onSelectStaticThinkLevel,
    commandPickerVisible,
    commandPickerTitle,
    commandPickerLoading,
    commandPickerError,
    commandPickerOptions,
    retryCommandPickerLoad,
    closeCommandPicker,
    onSelectCommandOption,
    switchSession,
    reloadSession,
    handleCopyCommand,
    handlePairingRetry,
    listData,
    approveCommand: APPROVE_COMMAND,
    activityLabel,
    unconfirmedMessageIds,
    runAcknowledged,
    thinkingLevelOptions,
    abortCurrentRun,
    stopping: stopNotice(stopRequest, isSending && canAbortCurrentRun ? stopOwner : undefined, t),
    canAbortCurrentRun,
    queuedMessages: messageQueue.state.items,
    queueHeld: messageQueue.state.held,
    /** A local send is leaving the device and its run has not started yet. */
    sendInFlight: messageQueue.state.sendingId !== null,
    canSendQueuedNow: queueDeliveryReady && messageQueue.state.held,
    editQueuedMessage,
    removeQueuedMessage: removeQueuedMessageById,
    sendQueuedMessageNow,
    resolveApproval,
    agentActivityRef,
    agentActiveCount,
    childSessionActivityRef,
    childSessionActivityVersion,
  };
}
