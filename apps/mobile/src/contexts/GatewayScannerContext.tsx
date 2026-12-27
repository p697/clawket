import { readInvite } from '@clawket/link/invite';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Linking, Modal } from 'react-native';
import { Camera } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import i18n from '../i18n';
import { showNoticeAlert } from '../utils/notice-alert';
import { useAppContext } from './AppContext';
import { useGatewayOverlay } from './GatewayOverlayContext';
import { PresentationSafeAreaProvider } from '../components/ui/PresentationSafeAreaProvider';
import { ConfirmationModal } from '../components/ui/ConfirmationModal';
import { QRScannerScreen } from '../connection/pairing/QRScannerScreen';
import { desktopKey } from '../web-access/desktop-ticket';
import { parseQRPayload, type QRScanResult } from '../connection/pairing/qrPayload';
import {
  assessPairingPayload,
  claimRelayPairing,
  resolvePairingPayloadBackend,
  type GatewayScanPayload,
  type PairingBackendKind,
} from '../connection/pairing/gateway-scan-flow';
import { savePairedConnection } from '../connection/pairing/save-paired-connection';
import { getConnectionRuntime } from '../connection';
import { isUnsupportedDirectLocalTlsConfig, shouldSuppressDuplicatePairingAlert } from '../connection/pairing/connection-form-utils';
import { getGatewayCameraPermissionAction } from '../utils/gateway-camera-permission';
import { isMacCatalyst } from '../utils/platform';
import {
  parsePairingLink,
  PairingSessionError,
  resolvePairingCode,
  resolvePairingLink,
  type ResolvedPairingSession,
} from '../services/pairing-session';
import { resolveOfficialRelayEnvironment } from '../services/relay-environment';
import { analyticsEvents, type SecurePairingOutcomeReason } from '../services/analytics/events';
import type { RelayServiceEnvironment } from '../types';

type GatewayScannerOptions = {
  /** Return the raw value to the invitation reader only for an explicit computer scan. */
  onRaw?: (value: string) => void;
  onDesktop?: (key: string) => void;
  /** Only onboarding can start a validated claim while the camera closes. */
  claimDuringDismiss?: boolean;
  onScanned: (result: QRScanResult, scannerDismissed?: Promise<void>) => void | Promise<void>;
  onCancel?: () => void;
  onPermissionDenied?: () => void;
};

type PendingPairingConfirmation = Readonly<{
  displayName: string;
  payload: GatewayScanPayload;
  resolve: (connected: boolean) => void;
}>;

type SecurePairingExpectation = Readonly<{
  expectedBackendKind?: PairingBackendKind;
  environment?: RelayServiceEnvironment;
}>;

type GatewayScannerContextType = {
  /** Opens the camera scanner; its photo action reads a saved QR through the same callbacks. */
  openGatewayScanner: (options: GatewayScannerOptions) => void;
  connectScannedCode: (raw: string) => Promise<boolean>;
  connectPairingLink: (url: string, expectation?: SecurePairingExpectation) => Promise<boolean>;
  connectPairingCode: (input: {
    serverUrl: string;
    pairingCode: string;
    expectedBackendKind?: PairingBackendKind;
    environment?: RelayServiceEnvironment;
  }) => Promise<boolean>;
};

const GatewayScannerContext = React.createContext<GatewayScannerContextType | null>(null);

/** The full-screen scanner slides away before its result, cancellation or photo picker runs. */
const SCANNER_DISMISS_MS = 350;

export function GatewayScannerProvider({ children, openInvitation }: { children: React.ReactNode; openInvitation?: (address: string) => void }): React.JSX.Element {
  const [scannerVisible, setScannerVisible] = useState(false);
  const [scannerOptions, setScannerOptions] = useState<GatewayScannerOptions | null>(null);
  const [pendingPairingConfirmation, setPendingPairingConfirmation] = useState<
    PendingPairingConfirmation | null
  >(null);
  const relayClaimInFlightRef = useRef<Map<string, Promise<GatewayScanPayload>>>(new Map());
  const pendingPairingConfirmationRef = useRef<PendingPairingConfirmation | null>(null);
  const lastPairingAlertRef = useRef<{ message: string; atMs: number }>({ message: '', atMs: 0 });
  const {
    pendingAddGateway,
    clearPendingAddGateway,
    debugMode,
  } = useAppContext();
  const { showOverlay, hideOverlay } = useGatewayOverlay();

  // Why the last secure invitation ended as it did, for analytics only: `confirmResolvedPairing`
  // resolves a bare boolean for a declined sheet, an unusable invitation and a failed claim alike.
  const securePairingOutcomeRef = useRef<SecurePairingOutcomeReason>('unknown');

  const showPairingFailedAlert = useCallback((message: string) => {
    const now = Date.now();
    if (
      shouldSuppressDuplicatePairingAlert(
        lastPairingAlertRef.current.message,
        lastPairingAlertRef.current.atMs,
        message,
        now,
      )
    ) {
      return;
    }
    lastPairingAlertRef.current = { message, atMs: now };
    hideOverlay();
    showNoticeAlert(i18n.t('Connection failed', { ns: 'common' }), message);
  }, [hideOverlay]);

  const connectFromScan = useCallback(async (payload: GatewayScanPayload): Promise<boolean> => {
    let resolved = payload;
    showOverlay(i18n.t('Connecting', { ns: 'common' }));
    try {
      resolved = payload.relay?.accessCode ? await claimRelayPairing(payload, relayClaimInFlightRef) : payload;
    } catch (error) {
      showPairingFailedAlert(error instanceof Error ? error.message : 'Could not claim this Bridge pairing code.');
      return false;
    }
    if (!resolved.url.trim()) {
      hideOverlay();
      return false;
    }
    if (isUnsupportedDirectLocalTlsConfig({
      url: resolved.url,
      hasRelayConfig: Boolean(resolved.relay?.gatewayId),
    })) {
      showPairingFailedAlert(i18n.t('Direct local TLS gateway connections are not supported in Clawket mobile yet. Disable OpenClaw gateway TLS for LAN pairing, or use Relay/Tailscale instead.', { ns: 'chat' }));
      return false;
    }

    try {
      await savePairedConnection({
        runtime: getConnectionRuntime(),
        payload: resolved,
        debugMode,
        source: 'gateway_scanner',
      });
    } catch {
      showPairingFailedAlert(i18n.t('Could not save this connection. Try again.', { ns: 'config' }));
      return false;
    }
    hideOverlay();
    return true;
  }, [debugMode, hideOverlay, showOverlay, showPairingFailedAlert]);

  const createFromScan = useCallback(async (payload: GatewayScanPayload): Promise<void> => {
    await connectFromScan(payload);
  }, [connectFromScan]);

  const confirmResolvedPairing = useCallback((
    resolved: ResolvedPairingSession,
    expectation?: SecurePairingExpectation,
  ): Promise<boolean> => {
    const parsed = parseQRPayload(resolved.rawQrPayload);
    securePairingOutcomeRef.current = 'invalid_invitation';
    if (!parsed) {
      showPairingFailedAlert(i18n.t('This pairing invitation does not contain valid connection info.', { ns: 'config' }));
      return Promise.resolve(false);
    }
    const assessment = assessPairingPayload({
      payload: parsed,
      expectedBackendKind: expectation?.expectedBackendKind ?? 'openclaw',
      selectedEnvironment: expectation?.environment ?? (debugMode ? 'preview' : 'production'),
      debugMode,
      sourceServerUrl: resolved.serverUrl,
    });
    if (assessment.kind === 'rejected') {
      const message = assessment.reason === 'preview_requires_debug_mode'
        ? i18n.t('Enable Debug Mode before pairing with the Preview environment.', { ns: 'config' })
        : i18n.t('This pairing invitation does not contain valid connection info.', { ns: 'config' });
      showPairingFailedAlert(message);
      return Promise.resolve(false);
    }
    const displayName = resolved.displayName?.trim()
      || parsed.relay?.displayName?.trim()
      || i18n.t('your computer', { ns: 'config' });
    securePairingOutcomeRef.current = 'unknown';
    return new Promise<boolean>((resolve) => {
      pendingPairingConfirmationRef.current?.resolve(false);
      const pending = { displayName, payload: parsed, resolve };
      pendingPairingConfirmationRef.current = pending;
      setPendingPairingConfirmation(pending);
    });
  }, [debugMode, showPairingFailedAlert]);

  const dismissPairingConfirmation = useCallback(() => {
    const pending = pendingPairingConfirmationRef.current;
    pendingPairingConfirmationRef.current = null;
    setPendingPairingConfirmation(null);
    securePairingOutcomeRef.current = 'declined';
    pending?.resolve(false);
  }, []);

  const acceptPairingConfirmation = useCallback(() => {
    const pending = pendingPairingConfirmationRef.current;
    pendingPairingConfirmationRef.current = null;
    setPendingPairingConfirmation(null);
    if (!pending) return;
    securePairingOutcomeRef.current = 'claim_failed';
    void connectFromScan(pending.payload).then(pending.resolve, () => pending.resolve(false));
  }, [connectFromScan]);

  useEffect(() => () => {
    const pending = pendingPairingConfirmationRef.current;
    pendingPairingConfirmationRef.current = null;
    pending?.resolve(false);
  }, []);

  const connectPairingLink = useCallback(async (
    url: string,
    expectation?: SecurePairingExpectation,
  ): Promise<boolean> => {
    const descriptor = parsePairingLink(url);
    if (!descriptor) return false;
    const environment = resolveOfficialRelayEnvironment(descriptor.serverUrl) ?? 'production';
    showOverlay(i18n.t('Opening secure pairing invitation...', { ns: 'config' }));
    try {
      const resolved = await resolvePairingLink(url);
      hideOverlay();
      const connected = await confirmResolvedPairing(resolved, expectation);
      analyticsEvents.gatewaySecurePairingFinished({
        method: 'link', environment, connected, reason: connected ? 'connected' : securePairingOutcomeRef.current,
      });
      return connected;
    } catch (error) {
      hideOverlay();
      analyticsEvents.gatewaySecurePairingFinished({
        method: 'link', environment, connected: false, reason: securePairingFailureReason(error),
      });
      showPairingFailedAlert(pairingFailureMessage(error));
      return false;
    }
  }, [confirmResolvedPairing, hideOverlay, showOverlay, showPairingFailedAlert]);

  const connectPairingCode = useCallback(async (input: {
    serverUrl: string;
    pairingCode: string;
    expectedBackendKind?: PairingBackendKind;
    environment?: RelayServiceEnvironment;
  }): Promise<boolean> => {
    const environment = resolveOfficialRelayEnvironment(input.serverUrl) ?? 'production';
    try {
      const connected = await confirmResolvedPairing(await resolvePairingCode(input), {
        expectedBackendKind: input.expectedBackendKind,
        environment: input.environment,
      });
      analyticsEvents.gatewaySecurePairingFinished({
        method: 'code', environment, connected, reason: connected ? 'connected' : securePairingOutcomeRef.current,
      });
      return connected;
    } catch (error) {
      analyticsEvents.gatewaySecurePairingFinished({
        method: 'code', environment, connected: false, reason: securePairingFailureReason(error),
      });
      showPairingFailedAlert(pairingFailureMessage(error));
      return false;
    }
  }, [confirmResolvedPairing, showPairingFailedAlert]);

  const importGatewayQrImage = useCallback(async (options?: GatewayScannerOptions) => {
    const resolvedOptions: GatewayScannerOptions = options ?? { onScanned: createFromScan };

    analyticsEvents.gatewayScanStep('photo');
    const pickerResult = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 1,
    }).catch(() => null);
    if (!pickerResult) {
      analyticsEvents.gatewayScanStep('error');
      resolvedOptions.onCancel?.();
      showNoticeAlert(i18n.t('Scan Failed', { ns: 'config' }), i18n.t('Please try again later.', { ns: 'common' }));
      return;
    }

    if (pickerResult.canceled || !pickerResult.assets?.[0]?.uri) {
      analyticsEvents.gatewayScanStep('cancel');
      resolvedOptions.onCancel?.();
      return;
    }

    try {
      const barcodes = await Camera.scanFromURLAsync(pickerResult.assets[0].uri, ['qr']);
      if (barcodes.length === 0) {
        if (resolvedOptions.onRaw) resolvedOptions.onCancel?.();
        analyticsEvents.gatewayScanStep('invalid');
        showNoticeAlert(
          i18n.t('No QR Code Found', { ns: 'config' }),
          i18n.t('The selected image does not contain a recognizable QR code.', { ns: 'config' }),
        );
        return;
      }

      if (resolvedOptions.onRaw) {
        resolvedOptions.onRaw(barcodes[0].data);
        return;
      }
      if (resolvedOptions.onDesktop && openInvitation && readInvite(barcodes[0].data)) {
        openInvitation(barcodes[0].data);
        return;
      }
      const key = resolvedOptions.onDesktop && desktopKey(barcodes[0].data);
      if (key && resolvedOptions.onDesktop) {
        analyticsEvents.gatewayScanStep('parsed');
        resolvedOptions.onDesktop(key);
        return;
      }
      const parsed = parseQRPayload(barcodes[0].data);
      if (!parsed) {
        analyticsEvents.gatewayScanStep('invalid');
        showNoticeAlert(
          i18n.t('Invalid QR Code', { ns: 'config' }),
          i18n.t('This QR code does not contain valid connection info.', { ns: 'config' }),
        );
        return;
      }

      analyticsEvents.gatewayScanStep('parsed');
      await resolvedOptions.onScanned(parsed);
    } catch {
      if (resolvedOptions.onRaw) resolvedOptions.onCancel?.();
      analyticsEvents.gatewayScanStep('error');
      showNoticeAlert(
        i18n.t('Scan Failed', { ns: 'config' }),
        i18n.t('Could not decode the QR code from this image.', { ns: 'config' }),
      );
    }
  }, [createFromScan, openInvitation]);

  const openGatewayScanner = useCallback(async (options: GatewayScannerOptions) => {
    if (isMacCatalyst) {
      await importGatewayQrImage(options);
      return;
    }

    const permissionError = () => {
      analyticsEvents.gatewayScanStep('error');
      options.onCancel?.();
      showNoticeAlert(i18n.t('Scan Failed', { ns: 'config' }), i18n.t('Please try again later.', { ns: 'common' }));
    };
    const currentPermission = await Camera.getCameraPermissionsAsync().catch(() => null);
    if (!currentPermission) return permissionError();
    const action = getGatewayCameraPermissionAction(currentPermission);

    if (action === 'show-settings') {
      analyticsEvents.gatewayScanStep('denied');
      options.onPermissionDenied?.();
      Alert.alert(
        i18n.t('Camera Access Required', { ns: 'config' }),
        i18n.t('Camera access is required to scan a pairing QR code. Enable Camera in Settings and try again.', { ns: 'config' }),
        [
          {
            text: i18n.t('Cancel', { ns: 'common' }),
            style: 'cancel',
            onPress: () => {
              options.onCancel?.();
            },
          },
          {
            text: i18n.t('Open Settings', { ns: 'common' }),
            onPress: () => {
              options.onCancel?.();
              void Linking.openSettings();
            },
          },
        ],
      );
      return;
    }

    if (action === 'request-system-permission') {
      const requestedPermission = await Camera.requestCameraPermissionsAsync().catch(() => null);
      if (!requestedPermission) return permissionError();
      if (!requestedPermission.granted) {
        analyticsEvents.gatewayScanStep('denied');
        options.onPermissionDenied?.();
        options.onCancel?.();
        return;
      }
    }

    analyticsEvents.gatewayScanStep('camera');
    setScannerOptions(options);
    setScannerVisible(true);
  }, [importGatewayQrImage]);

  useEffect(() => {
    if (!pendingAddGateway || scannerVisible) return;
    clearPendingAddGateway();
    const openPendingFlow = isMacCatalyst ? importGatewayQrImage : openGatewayScanner;
    void openPendingFlow({ onScanned: createFromScan });
  }, [clearPendingAddGateway, createFromScan, importGatewayQrImage, openGatewayScanner, pendingAddGateway, scannerVisible]);

  const handleScanned = useCallback((result: QRScanResult | string, invitation = false) => {
    const options = scannerOptions;
    setScannerVisible(false);
    setScannerOptions(null);
    if (options?.claimDuringDismiss && typeof result !== 'string' &&
        result.relay?.accessCode && resolvePairingPayloadBackend(result)) {
      const dismissed = new Promise<void>(resolve => setTimeout(resolve, SCANNER_DISMISS_MS));
      analyticsEvents.gatewayScanStep('parsed');
      void options.onScanned(result, dismissed);
      return;
    }
    setTimeout(() => {
      if (!options) return;
      analyticsEvents.gatewayScanStep('parsed');
      if (invitation && options.onDesktop && typeof result === 'string') openInvitation?.(result);
      else if (typeof result === 'string') (options.onRaw ?? options.onDesktop)?.(result);
      else void options.onScanned(result);
    }, SCANNER_DISMISS_MS);
  }, [scannerOptions, openInvitation]);

  const handleCancel = useCallback(() => {
    analyticsEvents.gatewayScanStep('cancel');
    const options = scannerOptions;
    setScannerVisible(false);
    setScannerOptions(null);
    setTimeout(() => {
      options?.onCancel?.();
    }, SCANNER_DISMISS_MS);
  }, [scannerOptions]);

  // The library opens only once the scanner has gone, so the native picker never presents over the
  // closing modal; the opener's callbacks receive the photo's QR or its cancellation.
  const handleChoosePhoto = useCallback(() => {
    const options = scannerOptions;
    setScannerVisible(false);
    setScannerOptions(null);
    setTimeout(() => {
      if (!options) return;
      void importGatewayQrImage(options);
    }, SCANNER_DISMISS_MS);
  }, [importGatewayQrImage, scannerOptions]);

  const connectScannedCode = useCallback(async (raw: string) => {
    const payload = parseQRPayload(raw);
    if (!payload) return false;
    await createFromScan(payload);
    return true;
  }, [createFromScan]);
  const value = useMemo(
    () => ({ openGatewayScanner, connectPairingLink, connectPairingCode, connectScannedCode }),
    [connectPairingCode, connectPairingLink, openGatewayScanner, connectScannedCode],
  );

  return (
    <GatewayScannerContext.Provider value={value}>
      {children}
      <Modal onRequestClose={handleCancel} visible={scannerVisible} animationType="slide" presentationStyle="fullScreen">
        <PresentationSafeAreaProvider>
          {scannerOptions?.onRaw ?
            <QRScannerScreen onWebCode={handleScanned} onCancel={handleCancel} onChoosePhoto={handleChoosePhoto} /> :
            <QRScannerScreen onInvalid={() => analyticsEvents.gatewayScanStep('invalid')} onScanned={handleScanned}
              onInvitation={openInvitation && scannerOptions?.onDesktop ? address => handleScanned(address, true) : undefined}
              onDesktop={scannerOptions?.onDesktop ? handleScanned : undefined} onCancel={handleCancel} onChoosePhoto={handleChoosePhoto} />}
        </PresentationSafeAreaProvider>
      </Modal>
      <ConfirmationModal
        visible={pendingPairingConfirmation !== null}
        title={i18n.t('Connect to {{name}}?', {
          ns: 'config',
          name: pendingPairingConfirmation?.displayName
            ?? i18n.t('your computer', { ns: 'config' }),
        })}
        message={i18n.t(
          'This secure pairing invitation will add the computer to Clawket.',
          { ns: 'config' },
        )}
        cancelLabel={i18n.t('Cancel', { ns: 'common' })}
        confirmLabel={i18n.t('Connect', { ns: 'config' })}
        testID="gateway-secure-pairing-confirmation"
        onClose={dismissPairingConfirmation}
        onConfirm={acceptPairingConfirmation}
      />
    </GatewayScannerContext.Provider>
  );
}

export function useGatewayScanner(): GatewayScannerContextType {
  const context = React.useContext(GatewayScannerContext);
  if (!context) {
    throw new Error('useGatewayScanner must be used within GatewayScannerProvider');
  }
  return context;
}

/** The fixed analytics category of a failed secure invitation; never the error text. */
export function securePairingFailureReason(error: unknown): SecurePairingOutcomeReason {
  if (!(error instanceof PairingSessionError)) return 'unknown';
  switch (error.code) {
    case 'PAIRING_NETWORK_ERROR':
      return 'network';
    case 'INVALID_PAIRING_CODE':
      return 'invalid_code';
    case 'PAIRING_CODE_RATE_LIMITED':
      return 'rate_limited';
    case 'PAIRING_SESSION_NOT_FOUND':
    case 'PAIRING_SESSION_EXPIRED':
    case 'ACCESS_CODE_EXPIRED':
      return 'expired';
    case 'PAIRING_HANDSHAKE_TIMEOUT':
    case 'PAIRING_HANDSHAKE_FAILED':
    case 'PAIRING_HANDSHAKE_REJECTED':
      return 'handshake';
    case 'INVALID_PAIRING_LINK':
    case 'INVALID_PAIRING_SECRET':
    case 'PAIRING_DECRYPT_FAILED':
    case 'UNTRUSTED_PAIRING_SERVER':
      return 'invalid_invitation';
    default:
      return 'unknown';
  }
}

function pairingFailureMessage(error: unknown): string {
  if (!(error instanceof PairingSessionError)) {
    return i18n.t('Could not load this pairing invitation.', { ns: 'config' });
  }
  switch (error.code) {
    case 'PAIRING_NETWORK_ERROR':
      return i18n.t('Could not reach the pairing service. Check your connection and try again.', { ns: 'config' });
    case 'INVALID_PAIRING_CODE':
      return i18n.t('Enter the 6-digit pairing code shown on your computer.', { ns: 'config' });
    case 'PAIRING_CODE_RATE_LIMITED':
      return i18n.t('Too many pairing attempts. Wait a few minutes and try again.', { ns: 'config' });
    case 'PAIRING_SESSION_NOT_FOUND':
    case 'PAIRING_SESSION_EXPIRED':
    case 'ACCESS_CODE_EXPIRED':
      return i18n.t('This pairing invitation is invalid or has expired. Create a new one on your computer.', { ns: 'config' });
    case 'PAIRING_HANDSHAKE_TIMEOUT':
    case 'PAIRING_HANDSHAKE_FAILED':
    case 'PAIRING_HANDSHAKE_REJECTED':
      return i18n.t('The computer did not complete the secure pairing request. Create a new code and try again.', { ns: 'config' });
    case 'INVALID_PAIRING_LINK':
    case 'INVALID_PAIRING_SECRET':
    case 'PAIRING_DECRYPT_FAILED':
    case 'UNTRUSTED_PAIRING_SERVER':
      return i18n.t('This pairing invitation is invalid or was copied incompletely.', { ns: 'config' });
    default:
      return i18n.t('Could not load this pairing invitation.', { ns: 'config' });
  }
}
