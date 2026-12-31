import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Share } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { BackendKind } from '@clawket/agent-protocol';
import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import { Settings, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import {
  connectBackendPairingCode,
  connectBackendPairingLink,
  connectBackendPairingPayload,
  getConnectionRuntime,
  resolvePairingPayloadBackend,
  type BackendPairingPayload,
  type BackendPairingResult,
  useConnections,
} from '../../connection';
import { liveRecipient, readyForChat } from '../../connection/pairing/chat-recipient';
import type { ConnectedThreadTarget } from '../../connection/session-scope';
import { FloatingButton } from '../../components/ui/FloatingButton';
import { useAppContext } from '../../contexts/AppContext';
import { useGatewayScanner } from '../../contexts/GatewayScannerContext';
import { useProPaywall } from '../../contexts/ProPaywallContext';
import type { RootStackParamList } from '../../navigation/root-stack';
import type { RelayServiceEnvironment } from '../../types';
import { triggerSuccessHaptic, triggerWarningHaptic } from '../../services/haptics';
import { readPairingText, type PairingText } from './pairing-text';
import { AgentListScreen } from './AgentListScreen';
import { CodeScreen } from './CodeScreen';
import { CONNECTED_MOMENT_MS } from './ConnectingStage';
import { ConnectScreen, type ConnectSend } from './ConnectScreen';
import { DesktopPairing } from './DesktopPairing';
import { DesktopStartScreen } from './DesktopStartScreen';
import { DoorwayScreen } from './DoorwayScreen';
import { NoAssistantScreen } from './NoAssistantScreen';
import type { InstallCopyKind } from './AgentInstallSheet';
import { AGENT_INSTALL_GUIDES, type InstallableBackendKind } from './install-guide';
import { agentName, pairingCliVersion, type OnboardingConnectionPhase, type PairableBackendKind } from './model';
import { resolvePairingFailure, type PairingFailure, type PairingFailureKind, type PairingMethodKind } from './pairing-failure';
import type { PairingPageActions } from './PairingPage';
import { normalizePairableBackendKind, resolveOnboardingRouteStatus } from './route-model';

type NavigationProps = NativeStackScreenProps<RootStackParamList, 'Onboarding'>;

export type OnboardingConnectedResult = Readonly<{
  connectionId: string;
  backendKind: BackendKind;
  reviewedChat?: ConnectedThreadTarget;
}>;

export type OnboardingRouteProps = NavigationProps & Readonly<{
  onConnected?: (result: OnboardingConnectedResult) => void;
  onViewed?: () => void;
  /** What the first page was answered with. */
  onDoorwayChosen?: (choice: 'openclaw' | 'hermes' | 'others' | 'code' | 'no_assistant') => void;
  /** An Agent picked from the quiet list (`others`) or as the owner of a refused code (`code`). */
  onPlatformChosen?: (backendKind: PairableBackendKind, source: 'others' | 'code') => void;
  onDocsOpened?: (backendKind: BackendKind, target: 'windows_install') => void;
  onInstallGuideOpened?: (backendKind: InstallableBackendKind) => void;
  /** Text left the page: `message` for an assistant, `command` for a terminal, `install` for the install pages. */
  onShared?: (what: ConnectSend | 'install', backendKind?: PairableBackendKind) => void;
  onAgentPromptCopied?: (backendKind: PairableBackendKind) => void;
  onCommandCopied?: (command: 'pair' | InstallCopyKind, backendKind: PairableBackendKind) => void;
  onPairingCodeSubmitted?: (backendKind: PairableBackendKind | 'unconfigured') => void;
  onScanQrTapped?: (backendKind: PairableBackendKind | 'any') => void;
  /** A pairing started here ended in an error the page shows. Fixed categories only. */
  onPairingFailed?: (input: { backendKind: PairableBackendKind; method: PairingMethodKind; reason: PairingFailureKind }) => void;
  onOpenPaywall?: (reason: 'gatewayConnections', onContinue?: () => void) => void;
  onClose?: () => void;
  /** The Bridge release npm serves now, when the app already knows it. */
  publishedVersion?: string;
}>;

type PairingOperation = Readonly<{
  active: boolean;
  backendKind: PairableBackendKind;
  phase: OnboardingConnectionPhase;
  targetConnectionId: string | null;
  method: PairingMethodKind;
  /** The code belonged to another Agent than the page's, and the page followed it. */
  corrected?: boolean;
  failure?: PairingFailure;
}>;

const IDLE: PairingOperation = { active: false, backendKind: 'openclaw', phase: 'pairing', targetConnectionId: null, method: 'code' };

/** One attempt: which Agent it is for, and the claim to run for that Agent. */
type Attempt = Readonly<{
  method: PairingMethodKind;
  backendKind: PairableBackendKind;
  corrected?: boolean;
  claim: (backendKind: PairableBackendKind) => Promise<BackendPairingResult | null>;
}>;

export function OnboardingRoute({
  navigation, route, onConnected, onViewed, onDoorwayChosen, onPlatformChosen, onDocsOpened, onInstallGuideOpened, onShared,
  onAgentPromptCopied, onCommandCopied, onPairingCodeSubmitted, onScanQrTapped, onPairingFailed, onOpenPaywall, onClose, publishedVersion,
}: OnboardingRouteProps): React.JSX.Element {
  const { t } = useTranslation('config');
  const runtime = useConnections();
  const { debugMode } = useAppContext();
  const { connectPairingCode, connectPairingLink, openGatewayScanner } = useGatewayScanner();
  const { isPro, requirePro } = useProPaywall();
  const environment: RelayServiceEnvironment = debugMode ? 'preview' : 'production';
  const params = route.params;
  const page = params?.page ?? (params?.initialBackend ? 'connect' : 'doorway');
  const pageBackend = params?.initialBackend ? normalizePairableBackendKind(params.initialBackend) : undefined;

  const [desktop, setDesktop] = useState<string>();
  const [operation, setOperation] = useState<PairingOperation>(() => ({ ...IDLE, backendKind: pageBackend ?? 'openclaw' }));
  const requestIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const handledUrlRef = useRef<string | null>(null);
  const announcedRef = useRef<string | null>(null);
  const lastAttemptRef = useRef<Attempt | null>(null);
  const lastCodeRef = useRef('');
  const lastScanBackendRef = useRef<PairableBackendKind | undefined>(undefined);
  useEffect(() => () => { requestIdRef.current += 1; }, []);

  const canBeginPairing = useCallback((onContinue?: () => void): boolean => {
    if (runtime.connections.length === 0 || isPro) return true;
    if (onOpenPaywall) {
      onOpenPaywall('gatewayConnections', onContinue);
      return false;
    }
    return requirePro('gatewayConnections');
  }, [isPro, onOpenPaywall, requirePro, runtime.connections.length]);

  const fail = useCallback((backendKind: PairableBackendKind, failure: PairingFailure) => {
    triggerWarningHaptic();
    setOperation((current) => ({ ...current, active: false, backendKind, method: failure.method, failure }));
    onPairingFailed?.({ backendKind, method: failure.method, reason: failure.kind });
  }, [onPairingFailed]);

  /** Runs one attempt to its end. A code the Registry says belongs to another Agent goes there by itself, once. */
  const run = useCallback(async (attempt: Attempt) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    lastAttemptRef.current = attempt;
    announcedRef.current = null;
    const requestId = ++requestIdRef.current;
    let { backendKind } = attempt;
    let corrected = attempt.corrected === true;
    const begin = () => setOperation({ active: true, backendKind, phase: 'pairing', targetConnectionId: null, method: attempt.method, corrected });
    begin();
    try {
      let result: BackendPairingResult | null;
      try {
        result = await attempt.claim(backendKind);
      } catch (error) {
        const failure = resolvePairingFailure(error, attempt.method);
        if (failure.kind !== 'other_backend' || !failure.backendKind || failure.backendKind === backendKind) throw error;
        if (requestId !== requestIdRef.current) return;
        backendKind = normalizePairableBackendKind(failure.backendKind);
        corrected = true;
        lastAttemptRef.current = { ...attempt, backendKind, corrected };
        begin();
        result = await attempt.claim(backendKind);
      }
      if (requestId !== requestIdRef.current) return;
      if (!result) {
        // The person said no to the computer's name; the page is simply back.
        setOperation((current) => ({ ...current, active: false }));
        return;
      }
      const snapshot = getConnectionRuntime().getSnapshot();
      const saved = snapshot.connections.some((connection) => connection.id === result.connectionId);
      if (!saved) throw new Error('Pairing did not create the expected backend connection.');
      setOperation((current) => ({ ...current, backendKind: normalizePairableBackendKind(result.backendKind), phase: 'waiting_bridge', targetConnectionId: result.connectionId }));
    } catch (error) {
      if (requestId === requestIdRef.current) fail(backendKind, resolvePairingFailure(error, attempt.method));
    } finally {
      inFlightRef.current = false;
    }
  }, [fail]);

  const begin = useCallback((attempt: Attempt) => {
    if (inFlightRef.current) return;
    if (canBeginPairing(() => { void run(attempt); })) void run(attempt);
  }, [canBeginPairing, run]);

  const pairing = useMemo(() => ({
    environment, debugMode,
    secureInvitation: { connectCode: connectPairingCode, connectLink: connectPairingLink },
  }), [connectPairingCode, connectPairingLink, debugMode, environment]);

  const submitCode = useCallback((code: string, backendKind: PairableBackendKind, corrected = false) => {
    lastCodeRef.current = code;
    begin({
      method: 'code', backendKind, corrected,
      claim: (kind) => connectBackendPairingCode({ ...pairing, backendKind: kind, runtime: getConnectionRuntime(), pairingCode: code }),
    });
  }, [begin, pairing]);

  const submitLink = useCallback((url: string, backendKind: PairableBackendKind, corrected = false) => {
    begin({
      method: 'link', backendKind, corrected,
      claim: (kind) => connectBackendPairingLink({ ...pairing, backendKind: kind, runtime: getConnectionRuntime(), url }),
    });
  }, [begin, pairing]);

  const submitScan = useCallback((payload: BackendPairingPayload, expected: PairableBackendKind | undefined, scannerDismissed?: Promise<void>) => {
    const backendKind = resolvePairingPayloadBackend(payload);
    if (!backendKind) {
      fail(expected ?? 'openclaw', { kind: 'wrong_qr', method: 'scan' });
      return undefined;
    }
    // The scanner already asked for a second connection, and a claim may only be sent once.
    return run({
      method: 'scan', backendKind, corrected: expected !== undefined && expected !== backendKind,
      claim: (kind) => connectBackendPairingPayload({
        runtime: getConnectionRuntime(), payload, backendKind: kind, environment, debugMode,
        ...(scannerDismissed && { scannerDismissed }),
      }),
    });
  }, [debugMode, environment, fail, run]);
  // The camera answers later than the render that opened it.
  const submitScanRef = useRef(submitScan);
  useLayoutEffect(() => { submitScanRef.current = submitScan; }, [submitScan]);

  const openDesktop = useCallback((key: string) => {
    if (debugMode || navigation.isFocused?.() === false || inFlightRef.current || !canBeginPairing()) return;
    // A late second scan cannot replace a scope the person is already reviewing.
    setDesktop((current) => current ?? key);
  }, [canBeginPairing, debugMode, navigation]);
  const openDesktopRef = useRef(openDesktop);
  useLayoutEffect(() => { openDesktopRef.current = openDesktop; }, [openDesktop]);
  useEffect(() => {
    if (debugMode || operation.active || params?.pairingUrl) setDesktop(undefined);
  }, [debugMode, operation.active, params?.pairingUrl]);
  useEffect(() => navigation.addListener?.('blur', () => setDesktop(undefined)), [navigation]);

  const clearFailure = useCallback(() => {
    setOperation((current) => current.failure ? { ...current, failure: undefined } : current);
  }, []);

  // One scanner for every page: a QR names its own Agent, and only Production accepts a desktop ticket.
  const scan = useCallback((expected?: PairableBackendKind) => {
    const open = () => {
      if (inFlightRef.current) return;
      lastScanBackendRef.current = expected;
      onScanQrTapped?.(expected ?? 'any');
      clearFailure();
      void openGatewayScanner({
        onDesktop: debugMode ? undefined : (key) => openDesktopRef.current(key),
        claimDuringDismiss: true,
        onScanned: (result, scannerDismissed) => submitScanRef.current(result, expected, scannerDismissed),
      });
    };
    if (canBeginPairing(open)) open();
  }, [canBeginPairing, clearFailure, debugMode, onScanQrTapped, openGatewayScanner]);

  const submitText = useCallback((text: PairingText, chosen: PairableBackendKind | undefined) => {
    switch (text.kind) {
      case 'desktop':
        openDesktop(text.key);
        return;
      case 'broken_link':
        fail(chosen ?? 'openclaw', { kind: 'broken_link', method: 'link' });
        return;
      case 'link': {
        const owner = normalizePairableBackendKind(text.backendKind ?? chosen);
        submitLink(text.url, owner, chosen !== undefined && owner !== chosen);
        return;
      }
      case 'code': {
        // Hermes prints no 0 or 1, so such a code is OpenClaw's even on Hermes's own page.
        const proven = text.backendKind ?? (chosen === 'hermes' && /[01]/.test(text.code) ? 'openclaw' : undefined);
        const owner = proven ?? chosen ?? 'openclaw';
        onPairingCodeSubmitted?.(chosen ?? 'unconfigured');
        submitCode(text.code, owner, chosen !== undefined && owner !== chosen);
      }
    }
  }, [fail, onPairingCodeSubmitted, openDesktop, submitCode, submitLink]);

  // A link tapped outside the app while a pairing page is open lands here, not in an alert over it.
  useEffect(() => {
    const url = params?.pairingUrl?.trim();
    // One pairing at a time: a second link waits for the first to end.
    if (!runtime.initialized || !url || handledUrlRef.current === url || operation.active) return;
    handledUrlRef.current = url;
    submitText(readPairingText(url) ?? { kind: 'broken_link' }, pageBackend);
  }, [operation.active, pageBackend, params?.pairingUrl, runtime.initialized, submitText]);

  const onConnectedRef = useRef(onConnected);
  useLayoutEffect(() => { onConnectedRef.current = onConnected; }, [onConnected]);
  const { active, targetConnectionId, backendKind: operationBackend } = operation;
  const ready = active && targetConnectionId !== null && runtime.activeConnectionId === targetConnectionId && runtime.activeState === 'ready';
  useEffect(() => {
    if (!ready || !targetConnectionId || announcedRef.current === targetConnectionId) return;
    announcedRef.current = targetConnectionId;
    const requestId = requestIdRef.current;
    // The one moment the whole flow builds to: the paired Agent answered.
    triggerSuccessHaptic();
    setOperation((current) => ({ ...current, phase: 'ready' }));
    // Not an effect cleanup: a connection that blinks during the smile still opens its conversation.
    setTimeout(() => {
      if (requestId !== requestIdRef.current) return;
      const target = { connectionId: targetConnectionId, backendKind: operationBackend };
      const coordinator = getConnectionRuntime();
      const snapshot = coordinator.getSnapshot();
      // Nobody meets a paywall in the first minute with their own assistant.
      coordinator.markLaunchPaywallShown();
      onConnectedRef.current?.({ ...target, reviewedChat: readyForChat(snapshot, target) ? liveRecipient(snapshot, target) : undefined });
    }, CONNECTED_MOMENT_MS);
  }, [operationBackend, ready, targetConnectionId]);

  const status = useMemo(() => resolveOnboardingRouteStatus({
    activeConnectionId: runtime.activeConnectionId,
    activeState: runtime.activeState,
    runtimeError: runtime.error?.message,
    operation,
  }), [operation, runtime.activeConnectionId, runtime.activeState, runtime.error?.message]);

  const retry = useCallback(() => {
    // Only the connection this pairing created is probed, never an unrelated one.
    if (operation.targetConnectionId) {
      setOperation((current) => ({ ...current, active: true, failure: undefined }));
      void getConnectionRuntime().probeActive().catch((error) => fail(operation.backendKind, resolvePairingFailure(error, operation.method)));
      return;
    }
    if (lastAttemptRef.current) void run(lastAttemptRef.current);
  }, [fail, operation.backendKind, operation.method, operation.targetConnectionId, run]);

  const back = onClose ?? (params?.page || params?.presentation === 'modal' || params?.initialBackend ? navigation.goBack : undefined);
  const open = (next: NonNullable<NonNullable<RootStackParamList['Onboarding']>['page']>, initialBackend?: PairableBackendKind) => (
    navigation.push('Onboarding', { presentation: params?.presentation, page: next, ...(initialBackend ? { initialBackend } : {}) })
  );
  const share = useCallback(async (text: string): Promise<boolean> => {
    try {
      return (await Share.share({ message: text })).action !== Share.dismissedAction;
    } catch {
      return false;
    }
  }, []);
  const readClipboard = useCallback(() => Clipboard.getStringAsync(), []);

  if (desktop && !debugMode && !operation.active && !params?.pairingUrl) {
    return <DesktopPairing pairingKey={desktop} isPro={isPro} onClose={() => setDesktop(undefined)}
      snapshot={runtime} onOpenChat={onConnected}
      onNewCode={() => {
        // A partial success has real Chats to return to; the ordinary add flow starts blank.
        if (navigation.isFocused?.() === false) return;
        navigation.reset({ index: 1, routes: [{ name: 'Roster' }, { name: 'Onboarding', params: { presentation: 'modal' } }] });
      }}
      onPro={() => onOpenPaywall ? onOpenPaywall('gatewayConnections') : requirePro('gatewayConnections')}
      onDone={() => navigation.reset({ index: 0, routes: [{ name: 'Roster' }] })} />;
  }

  // A pairing that starts on a page without cells (a tapped link, a scan) borrows the Agent's own page, so
  // whatever comes of it has a place to be said.
  const borrowed = page !== 'connect' && page !== 'code' && (status.kind === 'connecting' || status.kind === 'offline' || status.kind === 'error');
  const chosen = operation.corrected || borrowed || (pageBackend && operation.targetConnectionId) ? operation.backendKind : pageBackend;
  const actions: PairingPageActions = {
    onText: (text) => submitText(text, page === 'code' ? undefined : chosen),
    onNothingFound: () => fail(chosen ?? 'openclaw', { kind: 'no_code', method: 'code' }),
    onEdit: clearFailure,
    onRetry: retry,
    onScan: () => scan(operation.failure?.method === 'scan' ? lastScanBackendRef.current : page === 'code' ? undefined : chosen),
    onChooseAgent: (kind) => {
      onPlatformChosen?.(kind, 'code');
      submitCode(lastCodeRef.current, kind, true);
    },
    readClipboard,
    onBack: borrowed && !operation.active
      ? () => { requestIdRef.current += 1; setOperation({ ...IDLE }); }
      : back ?? (() => { requestIdRef.current += 1; setOperation({ ...IDLE }); }),
  };
  const stageNote = operation.corrected ? t('Connecting to {{name}} instead', { name: agentName(operation.backendKind, t) }) : undefined;

  if (page === 'code') {
    return <CodeScreen status={status} actions={actions} stageNote={stageNote} onDesktop={debugMode ? undefined : () => open('desktop')} />;
  }
  if (page === 'connect' || borrowed) {
    const backendKind = chosen ?? 'openclaw';
    return <ConnectScreen backendKind={backendKind} status={status} actions={actions} stageNote={stageNote}
      version={pairingCliVersion(publishedVersion)} preview={environment === 'preview'}
      onShare={async (text, what) => {
        const sent = await share(text);
        if (sent) onShared?.(what, backendKind);
        return sent;
      }}
      onCopy={async (text, what) => {
        await Clipboard.setStringAsync(text);
        if (what === 'message') onAgentPromptCopied?.(backendKind);
        else onCommandCopied?.('pair', backendKind);
      }}
      onOpenCustomConnection={() => navigation.navigate('OpenClawDirect')}
      onInstallGuideOpened={onInstallGuideOpened}
      onInstallCopy={async (text, kind, backend) => { await Clipboard.setStringAsync(text); onCommandCopied?.(kind, backend); }}
      onOpenWindowsInstall={(backend) => {
        const url = AGENT_INSTALL_GUIDES[backend].windowsGuideUrl;
        if (!url) return;
        onDocsOpened?.(backend, 'windows_install');
        void Linking.openURL(url);
      }} />;
  }
  const goBack = back ?? navigation.goBack;
  if (page === 'agents') {
    return <AgentListScreen onBack={goBack} onDesktop={debugMode ? undefined : () => open('desktop')}
      onChoose={(kind) => { onPlatformChosen?.(kind, 'others'); open('connect', kind); }} />;
  }
  if (page === 'desktop') {
    return <DesktopStartScreen onBack={goBack} onScan={() => scan()} onTicket={openDesktop} readClipboard={readClipboard} />;
  }
  if (page === 'no-assistant') {
    return <NoAssistantScreen onBack={goBack} onShare={async (text) => { if (await share(text)) onShared?.('install'); }} />;
  }
  const choose = (choice: Parameters<NonNullable<typeof onDoorwayChosen>>[0], go: () => void) => { onDoorwayChosen?.(choice); go(); };
  return <DoorwayScreen onViewed={onViewed}
    headerRight={back
      ? <FloatingButton testID="onboarding-close" icon={X} appearance="plain" onPress={back} accessibilityLabel={t('Close', { ns: 'common' })} />
      : <FloatingButton testID="onboarding-settings" icon={Settings} appearance="plain" onPress={() => navigation.navigate('AccountSettings')} accessibilityLabel={t('Settings')} />}
    onAssistant={(kind) => choose(kind, () => open('connect', kind))}
    onOthers={() => choose('others', () => open('agents'))}
    onHaveCode={() => choose('code', () => open('code'))}
    onNoAssistant={() => choose('no_assistant', () => open('no-assistant'))} />;
}
