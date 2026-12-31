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
import { PairingValidationError, type PairingValidationReason } from '../connection/pairing/pairing-validation';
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
import { resolveOfficialRelayEnvironment, resolvePairingServerBackend } from '../services/relay-environment';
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
  inPlace: boolean;
  resolve: (connected: boolean) => void;
  reject: (error: unknown) => void;
}>;

type SecurePairingExpectation = Readonly<{
  /** Omitted for a link opened from outside the app: its Registry already names the Agent. */
  expectedBackendKind?: PairingBackendKind;
  environment?: RelayServiceEnvironment;
  /** The caller shows progress and failures in place: nothing covers its page and a failure is thrown to it. */
  inPlace?: boolean;
}>;

/** A pairing that ended for a known reason: what an alert says about it, and the error behind it. */
class PairingEnded extends Error {
  constructor(
    public readonly notice: string,
    public readonly reason: SecurePairingOutcomeReason,
    public readonly failure: unknown,
  ) {
    super(notice);
  }
}

type GatewayScannerContextType = {
  /** Opens the camera scanner; its photo action reads a saved QR through the same callbacks. */
  openGatewayScanner: (options: GatewayScannerOptions) => void;
  connectScannedCode: (raw: string) => Promise<boolean>;
  connectPairingLink: (url: string, expectation?: SecurePairingExpectation) => Promise<boolean>;
  connectPairingCode: (input: SecurePairingExpectation & Readonly<{
    serverUrl: string;
    pairingCode: string;
  }>) => Promise<boolean>;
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

  const claimAndSave = useCallback(async (payload: GatewayScanPayload, inPlace: boolean): Promise<boolean> => {
    let resolved = payload;
    if (!inPlace) showOverlay(i18n.t('Connecting', { ns: 'common' }));
    try {
      resolved = payload.relay?.accessCode ? await claimRelayPairing(payload, relayClaimInFlightRef) : payload;
    } catch (error) {
      throw new PairingEnded(error instanceof Error ? error.message : 'Could not claim this Bridge pairing code.', 'claim_failed', error);
    }
    if (!resolved.url.trim()) {
      hideOverlay();
      return false;
    }
    if (isUnsupportedDirectLocalTlsConfig({
      url: resolved.url,
      hasRelayConfig: Boolean(resolved.relay?.gatewayId),
    })) {
      const notice = i18n.t('Direct local TLS gateway connections are not supported in Clawket mobile yet. Disable OpenClaw gateway TLS for LAN pairing, or use Relay/Tailscale instead.', { ns: 'chat' });
      throw new PairingEnded(notice, 'claim_failed', new PairingValidationError('invalid_backend', notice));
    }

    try {
      await savePairedConnection({
        runtime: getConnectionRuntime(),
        payload: resolved,
        debugMode,
        source: 'gateway_scanner',
      });
    } catch {
      const notice = i18n.t('Could not save this connection. Try again.', { ns: 'config' });
      throw new PairingEnded(notice, 'claim_failed', new PairingValidationError('saved_connection_mismatch', notice));
    }
    hideOverlay();
    return true;
  }, [debugMode, hideOverlay, showOverlay]);

  const createFromScan = useCallback(async (payload: GatewayScanPayload): Promise<void> => {
    try {
      await claimAndSave(payload, false);
    } catch (error) {
      showPairingFailedAlert(pairingFailureMessage(error));
    }
  }, [claimAndSave, showPairingFailedAlert]);

  /** Resolves false when the user declines; every other ending without a connection is thrown. */
  const confirmResolvedPairing = useCallback(async (
    resolved: ResolvedPairingSession,
    expectation?: SecurePairingExpectation,
  ): Promise<boolean> => {
    const invalid = (reason: PairingValidationReason, notice: string) => new PairingEnded(notice, 'invalid_invitation', new PairingValidationError(reason, notice));
    const parsed = parseQRPayload(resolved.rawQrPayload);
    if (!parsed) {
      throw invalid('invalid_backend', i18n.t('This pairing invitation does not contain valid connection info.', { ns: 'config' }));
    }
    const assessment = assessPairingPayload({
      payload: parsed,
      expectedBackendKind: expectation?.expectedBackendKind ?? resolvePairingServerBackend(resolved.serverUrl) ?? 'openclaw',
      selectedEnvironment: expectation?.environment ?? (debugMode ? 'preview' : 'production'),
      debugMode,
      sourceServerUrl: resolved.serverUrl,
    });
    if (assessment.kind === 'rejected') {
      throw invalid(assessment.reason, assessment.reason === 'preview_requires_debug_mode'
        ? i18n.t('Enable Debug Mode before pairing with the Preview environment.', { ns: 'config' })
        : i18n.t('This pairing invitation does not contain valid connection info.', { ns: 'config' }));
    }
    const displayName = resolved.displayName?.trim()
      || parsed.relay?.displayName?.trim()
      || i18n.t('your computer', { ns: 'config' });
    return new Promise<boolean>((resolve, reject) => {
      pendingPairingConfirmationRef.current?.resolve(false);
      const pending = { displayName, payload: parsed, inPlace: expectation?.inPlace === true, resolve, reject };
      pendingPairingConfirmationRef.current = pending;
      setPendingPairingConfirmation(pending);
    });
  }, [debugMode]);

  const dismissPairingConfirmation = useCallback(() => {
    const pending = pendingPairingConfirmationRef.current;
    pendingPairingConfirmationRef.current = null;
    setPendingPairingConfirmation(null);
    pending?.resolve(false);
  }, []);

  const acceptPairingConfirmation = useCallback(() => {
    const pending = pendingPairingConfirmationRef.current;
    pendingPairingConfirmationRef.current = null;
    setPendingPairingConfirmation(null);
    if (!pending) return;
    void claimAndSave(pending.payload, pending.inPlace).then(pending.resolve, pending.reject);
  }, [claimAndSave]);

  useEffect(() => () => {
    const pending = pendingPairingConfirmationRef.current;
    pendingPairingConfirmationRef.current = null;
    pending?.resolve(false);
  }, []);

  /** Resolves, confirms and saves one secure invitation, then reports its outcome once. */
  const connectSecureInvitation = useCallback(async (
    method: 'link' | 'code',
    serverUrl: string,
    resolveInvitation: () => Promise<ResolvedPairingSession>,
    expectation?: SecurePairingExpectation,
  ): Promise<boolean> => {
    const environment = resolveOfficialRelayEnvironment(serverUrl) ?? 'production';
    try {
      const connected = await confirmResolvedPairing(await resolveInvitation(), expectation);
      analyticsEvents.gatewaySecurePairingFinished({ method, environment, connected, reason: connected ? 'connected' : 'declined' });
      return connected;
    } catch (error) {
      hideOverlay();
      analyticsEvents.gatewaySecurePairingFinished({ method, environment, connected: false, reason: securePairingFailureReason(error) });
      if (expectation?.inPlace) throw error instanceof PairingEnded ? error.failure : error;
      showPairingFailedAlert(pairingFailureMessage(error));
      return false;
    }
  }, [confirmResolvedPairing, hideOverlay, showPairingFailedAlert]);

  const connectPairingLink = useCallback(async (
    url: string,
    expectation?: SecurePairingExpectation,
  ): Promise<boolean> => {
    const descriptor = parsePairingLink(url);
    if (!descriptor) return false;
    return connectSecureInvitation('link', descriptor.serverUrl, async () => {
      if (!expectation?.inPlace) showOverlay(i18n.t('Opening secure pairing invitation...', { ns: 'config' }));
      const resolved = await resolvePairingLink(url);
      hideOverlay();
      return resolved;
    }, expectation);
  }, [connectSecureInvitation, hideOverlay, showOverlay]);

  const connectPairingCode = useCallback((input: SecurePairingExpectation & Readonly<{
    serverUrl: string;
    pairingCode: string;
  }>): Promise<boolean> => (
    connectSecureInvitation('code', input.serverUrl, () => resolvePairingCode(input), input)
  ), [connectSecureInvitation]);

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
  if (error instanceof PairingEnded) return error.reason;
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
  if (error instanceof PairingEnded) return error.notice;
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
