import { LINK_JOIN_METHOD } from '@clawket/agent-protocol';
import { analyticsEvents } from '../../services/analytics/events';
import type {
  DoctorResult,
  PermissionsReport,
  RepairResult,
} from '@clawket/agent-protocol';
import nacl from 'tweetnacl';
import type {
  ChannelsStatusResult,
  CronJob,
  CronJobCreate,
  CronJobPatch,
  CronListResult,
  CronRunsResult,
  DeviceIdentity,
  DevicePairListResult,
  GatewayConfig,
  NodeListResult,
  NodePairListResult,
  SessionInfo,
  SkillContentDetail,
  SkillStatusReport,
  ToolsCatalogResult,
} from '../../types';
import type {
  AgentCreateResult,
  AgentDeleteResult,
  AgentUpdateResult,
  AgentsListResult,
} from '../../types/agent';
import type {
  HermesCronJob,
  HermesCronJobUpsert,
  HermesCronOutputDetail,
  HermesCronOutputEntry,
} from '../../types/hermes-cron';
import type { CostSummary, UsageResult } from '../../types/usage';
import { APP_PACKAGE_VERSION } from '../../constants/app-version';
import {
  buildDeviceAuthPayload,
  bytesToBase64Url,
  ensureIdentity,
  generateId,
  hexToBytes,
  normalizeWsUrl,
} from '../../services/gateway-auth';
import { StorageService } from '../../services/storage';
import {
  HeadlessReplies,
  isSilentReplyPrefixText,
  OpenClawReplies,
  routeGatewayEvent,
  sanitizeSilentPreviewText,
  type HeadlessReply,
} from '@clawket/inbox';
import {
  getRuntimeClientId,
  getRuntimeDeviceFamily,
  getRuntimePlatform,
} from '../../utils/platform';
import {
  BaseWebSocketTransport,
  DirectWsTransport,
  RelayWsTransport,
  type TransportStateChange,
} from '../transports';
import { scheduleRequestTimeout } from '../transports/request-timeout';
import {
  buildRelayClientWsUrl,
  buildRelayControlFrame,
  isRecord,
  OPENCLAW_MOBILE_SETUP_CAPABILITY,
  parseRelayControlFrame,
  readBootstrapCredential,
  readRelayControlError,
  readString,
  RELAY_CONTROL_PREFIX,
  RELAY_CLIENT_CAPABILITIES,
  relaySupportsBootstrapV2,
  selectConnectAuth,
  type RelayBootstrapCredential,
  type RelayConnectAuthSelection,
  type RelayControlFrame,
} from './relay-control';
import {
  GatewayRequestError,
  type DeviceTokenRecord,
  type DeviceTokenStorageScope,
  type GatewayInfo,
  type GatewayProtocolClientOptions,
  type GatewayProtocolEvents,
  type GatewayProtocolProfile,
  type GatewayProtocolListener,
} from './types';

const MIN_PROTOCOL_VERSION = 3;
const PROTOCOL_VERSION = 4;
const REQUEST_TIMEOUT_MS = 15_000;
const CONNECT_REQUEST_TIMEOUT_MS = 8_000;
const HANDSHAKE_TIMEOUT_MS = 20_000;
const RELAY_BOOTSTRAP_TIMEOUT_MS = 12_000;
const RELAY_CONTROL_TIMEOUT_MS = 30_000;
const HEADLESS_REPLY_READ_TIMEOUT_MS = 5_000;

const DEFAULT_CONNECT_SCOPES = Object.freeze([
  'operator.admin',
  'operator.approvals',
  'operator.pairing',
  'operator.questions',
  'operator.read',
  'operator.talk.secrets',
  'operator.write',
]);

type PendingRequest = {
  epoch: number;
  method: string;
  cancelTimeout: () => void;
  resolve: (payload: unknown) => void;
  reject: (error: Error) => void;
};

type PendingControl = {
  resultEvent: string;
  errorEvent: string;
  timeout: ReturnType<typeof setTimeout>;
  resolve: (control: RelayControlFrame) => void;
  reject: (error: Error) => void;
};

type ConnectPlan = {
  auth: RelayConnectAuthSelection;
  role: 'operator' | 'node';
  scopes: string[];
  storedRecord: DeviceTokenRecord | null;
};

type ConnectResponse = {
  server?: { version?: string; connId?: string };
  features?: {
    methods?: string[];
    events?: string[];
    capabilities?: string[];
  };
  auth?: {
    deviceToken?: string;
    role?: string;
    scopes?: string[];
    deviceTokens?: Array<{ deviceToken?: string; role?: string; scopes?: string[] }>;
  };
  policy?: { tickIntervalMs?: number };
  snapshot?: {
    uptimeMs?: number;
    presence?: Array<{ host?: string; ip?: string; platform?: string }>;
    authMode?: string;
    updateAvailable?: { currentVersion: string; latestVersion: string };
  };
};

type GatewayModelInfo = {
  id: string;
  name: string;
  provider: string;
  contextWindow?: number;
  reasoning?: boolean;
  input?: Array<'text' | 'image'>;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
};

type GatewayModelSelectionState = {
  currentModel: string;
  currentProvider: string;
  currentBaseUrl: string;
  models: GatewayModelInfo[];
  providers?: Array<{
    slug: string;
    name: string;
    isCurrent: boolean;
    models: string[];
    totalModels: number;
    source?: string;
    apiUrl?: string;
  }>;
  note?: string | null;
};

type GatewayModelSelectionWriteResult = GatewayModelSelectionState & {
  ok: boolean;
  scope: 'global';
};

type GatewayAgentFileSummary = {
  name: string;
  path: string;
  missing: boolean;
  size?: number;
  updatedAtMs?: number;
};

type GatewayAgentFileDetail = GatewayAgentFileSummary & { content?: string };

const defaultCredentialStore = {
  getDeviceTokenRecord: (
    deviceId: string,
    scope?: DeviceTokenStorageScope,
  ): Promise<DeviceTokenRecord | null> => StorageService.getDeviceTokenRecord(deviceId, scope),
  setDeviceTokenRecord: (
    deviceId: string,
    record: DeviceTokenRecord,
    scope?: DeviceTokenStorageScope,
  ): Promise<void> => StorageService.setDeviceTokenRecord(deviceId, record, scope),
  deleteDeviceToken: (
    deviceId: string,
    scope?: DeviceTokenStorageScope,
  ): Promise<void> => StorageService.deleteDeviceToken(deviceId, scope),
};

/**
 * Protocol lifecycle above the backend-neutral WebSocket transports. Concrete
 * adapters inject the few handshake/readiness differences as an explicit
 * profile, so legacy config fields never select backend behavior here.
 */
export class GatewayProtocolClient {
  #config: GatewayConfig | null = null;
  private state: import('../../types').ConnectionState = 'idle';
  private route: 'direct' | 'relay' = 'direct';
  #transport: BaseWebSocketTransport | null = null;
  private transportUnsubscribers: Array<() => void> = [];
  private readonly listeners = createListenerStore();
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly pendingControls = new Map<string, PendingControl>();
  readonly #options: GatewayProtocolClientOptions;
  private profile: GatewayProtocolProfile;
  private readonly identityProvider: () => Promise<DeviceIdentity>;
  private readonly requestId: () => string;
  private readonly now: () => number;
  private epoch = 0;
  private handshakeSerial = 0;
  private lastChallengeNonce: string | null = null;
  private connectionPhaseStartedAt = 0;
  private connectionAttemptStartedAt = 0;
  private connectionAttempt = 0;
  private manuallyClosed = false;
  private pairingPending = false;
  private pendingSelfPairRequestId: string | null = null;
  private connectRequestInFlight = false;
  private connectRequestCompleted = false;
  private activeConnectAuthSource: RelayConnectAuthSelection['source'] | null = null;
  private bootstrapDisabledForConfig = false;
  private deviceTokenRepairAttempted = false;
  private deviceTokenRepair: { scope: string; completion: Promise<boolean> } | null = null;
  private readinessTimer: (() => void) | null = null;
  #identity: DeviceIdentity | null = null;
  private connectRequestMeta: { capabilities: string[] } | undefined;
  private connectResponseCapabilities: readonly string[] | undefined;
  private connectResponseBridgeVersion: string | undefined;
  private supportedMethods = new Set<string>();
  private readonly heartbeatRuns = new Set<string>();
  private readonly replies = new OpenClawReplies();
  private readonly headlessReplies = new HeadlessReplies({
    route: ({ event, payload }) => this.routeEvent(event, payload),
    read: (reply) => this.readReplyFromHistory(reply),
    show: (reply, text) => this.emit('chatDelta', { ...reply, text }),
  });
  private gatewayInfo: GatewayInfo | null = null;

  constructor(options: GatewayProtocolClientOptions) {
    this.#options = options;
    this.profile = options.profile;
    this.identityProvider = options.identityProvider ?? ensureIdentity;
    this.requestId = options.requestId ?? generateId;
    this.now = options.now ?? Date.now;
  }

  public configure(config: GatewayConfig | null, profile: GatewayProtocolProfile = this.profile): void {
    const changed = this.profile !== profile || !sameGatewayConfig(this.#config, config);
    this.#config = config;
    this.profile = profile;
    this.route = resolveRoute(config);
    if (!changed) return;
    this.epoch += 1;
    this.handshakeSerial += 1;
    this.bootstrapDisabledForConfig = false;
    this.deviceTokenRepairAttempted = false;
    this.connectResponseCapabilities = undefined;
    this.connectResponseBridgeVersion = undefined;
    this.supportedMethods.clear();
    this.gatewayInfo = null;
    this.pairingPending = false;
    this.pendingSelfPairRequestId = null;
    this.clearReadinessTimer();
    this.rejectPendingRequests('Configuration changed', 'connection_restarted');
    this.rejectPendingControls('Configuration changed');
    if (this.#transport) {
      this.stopTransport('Configuration changed');
      this.setState(config ? 'closed' : 'idle', 'Configuration changed');
    } else if (this.state !== 'idle') {
      this.setState(config ? 'closed' : 'idle', 'Configuration changed');
    } else if (!config) {
      this.setState('idle');
    }
  }

  public getConnectionState(): import('../../types').ConnectionState {
    return this.state;
  }

  public getConnectionRoute(): 'direct' | 'relay' {
    return this.route;
  }

  public getGatewayInfo(): GatewayInfo | null {
    return this.gatewayInfo ? { ...this.gatewayInfo } : null;
  }

  public getBaseUrl(): string | null {
    const raw = this.#config?.url?.trim();
    if (!raw) return null;
    const pattern = this.profile.baseUrlSocketPathPattern;
    try {
      const url = new URL(raw.replace(/^ws(s?):\/\//, 'http$1://'));
      url.hash = '';
      url.search = '';
      url.pathname = url.pathname.replace(pattern, '') || '/';
      return url.toString().replace(/\/+$/, '');
    } catch {
      return raw.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/+$/, '').replace(pattern, '');
    }
  }

  public on<K extends keyof GatewayProtocolEvents>(
    event: K,
    listener: GatewayProtocolListener<GatewayProtocolEvents[K]>,
  ): () => void {
    const set = this.listeners[event] as Set<GatewayProtocolListener<GatewayProtocolEvents[K]>>;
    set.add(listener);
    return () => set.delete(listener);
  }

  /** Compatibility hook: requests serialize into params.caps, never top-level meta. */
  public setConnectRequestMeta(meta?: { capabilities: string[] }): void {
    this.connectRequestMeta = meta
      ? { capabilities: normalizeStrings(meta.capabilities) }
      : undefined;
  }

  public getConnectResponseCapabilities(): readonly string[] | undefined {
    return this.connectResponseCapabilities
      ? [...this.connectResponseCapabilities]
      : undefined;
  }

  public getConnectResponseBridgeVersion(): string | undefined {
    return this.connectResponseBridgeVersion;
  }

  public async getDeviceIdentity(): Promise<DeviceIdentity> {
    const identity = this.#identity ?? await this.identityProvider();
    this.#identity = identity;
    return identity;
  }

  public resetDeviceIdentity(): void {
    this.#identity = null;
  }

  /** Read-only bound for the adapter’s outer handshake deadline. */
  /** Whether the current route goes through the Relay, which tells when the computer comes back. */
  public get usesRelay(): boolean { return this.route === 'relay'; }
  public getTransferGraceMs(): number { return this.#transport?.getTransferGraceMs() ?? 0; }

  public connect(): void {
    if (!this.#config?.url?.trim()) {
      this.emit('error', { code: 'config_missing', message: 'Gateway URL is not configured' });
      return;
    }
    if (this.state !== 'closed' && this.state !== 'idle') return;
    this.manuallyClosed = false;
    this.pairingPending = false;
    this.pendingSelfPairRequestId = null;
    this.deviceTokenRepairAttempted = false;
    const epoch = ++this.epoch;
    this.setState('connecting');
    void this.startTransport(epoch);
  }

  public disconnect(): void {
    this.manuallyClosed = true;
    this.pairingPending = false;
    this.pendingSelfPairRequestId = null;
    this.epoch += 1;
    this.handshakeSerial += 1;
    this.clearReadinessTimer();
    this.headlessReplies.reset();
    this.rejectPendingRequests('Connection closed', 'connection_closed');
    this.rejectPendingControls('Connection closed');
    this.stopTransport('Connection closed');
    this.setState('closed');
  }

  public reconnect(): void {
    if (!this.#config?.url?.trim()) {
      this.emit('error', { code: 'config_missing', message: 'Gateway URL is not configured' });
      return;
    }
    this.manuallyClosed = false;
    this.pairingPending = false;
    this.pendingSelfPairRequestId = null;
    this.connectRequestCompleted = false;
    this.connectRequestInFlight = false;
    this.activeConnectAuthSource = null;
    this.connectResponseCapabilities = undefined;
    this.connectResponseBridgeVersion = undefined;
    this.handshakeSerial += 1;
    this.clearReadinessTimer();
    this.rejectPendingRequests('Connection restarted', 'connection_restarted');
    this.rejectPendingControls('Connection restarted');
    if (this.#transport) {
      this.setState('reconnecting');
      this.#transport.reconnect();
    } else {
      this.setState('closed');
      this.connect();
    }
  }

  public async probeConnection(timeoutMs = 5_000): Promise<boolean> {
    if (this.manuallyClosed) return false;
    if (this.state === 'ready' && this.#transport?.isSocketOpen) {
      const epoch = this.epoch;
      const serial = this.handshakeSerial;
      const transport = this.#transport;
      const isCurrent = () => !this.manuallyClosed && this.epoch === epoch
        && this.handshakeSerial === serial && this.#transport === transport;
      try {
        const payload = await this.sendRequest<GatewayProtocolEvents['health']>('health', {}, timeoutMs);
        if (!isCurrent()) return false;
        if (this.profile.healthReadiness) {
          const hasPayload = isRecord(payload);
          const health = hasPayload ? payload : {};
          const readiness = this.profile.healthReadiness(health, { hasPayload });
          // A negative result belongs to coordinator recovery. Emitting it as
          // an unsolicited event would change phase mid-probe and skip recovery.
          if (readiness.state !== 'ready') return false;
          this.emit('health', health);
          return isCurrent();
        }
        return isCurrent();
      } catch {
        // Disposal rejects pending probes too. A retired adapter must never
        // reconnect and compete with its replacement for the same Relay ID.
        if (!isCurrent()) return false;
        return false;
      }
    }
    return false;
  }

  public async request<T = unknown>(method: string, params?: object, timeoutMs?: number): Promise<T> {
    return timeoutMs === undefined ? this.sendRequest<T>(method, params ?? {}) : this.sendRequest<T>(method, params ?? {}, timeoutMs);
  }

  private async startTransport(epoch: number): Promise<void> {
    try {
      const config = this.#config;
      if (!config || epoch !== this.epoch || this.manuallyClosed) return;
      const route = resolveRoute(config);
      let url: string;
      if (route === 'relay') {
        const identity = await this.getDeviceIdentity();
        if (epoch !== this.epoch || this.manuallyClosed) return;
        url = buildConfiguredRelayUrl(
          config,
          identity.deviceId,
          this.profile.relayIdQueryParam,
        );
      } else {
        url = normalizeWsUrl(config.url);
      }
      const shared = {
        url,
        webSocketFactory: this.#options.webSocketFactory,
        onDiagnostic: this.#options.onTransportDiagnostic,
        reconnectBaseMs: this.#options.reconnectBaseMs,
        reconnectMaxMs: this.#options.reconnectMaxMs,
        reconnectFactor: this.#options.reconnectFactor,
        reconnectJitter: this.#options.reconnectJitter,
        openTimeoutMs: this.#options.openTimeoutMs,
        random: this.#options.random,
      };
      const transport = route === 'relay'
        ? new RelayWsTransport({ ...shared, handshakeTimeoutMs: this.#options.handshakeTimeoutMs,
            onReachability: this.#options.onReachability })
        : new DirectWsTransport({
            ...shared,
            firstFrameTimeoutMs: this.#options.directFirstFrameTimeoutMs,
            autoReadyOnFirstFrame: false,
          });
      if (epoch !== this.epoch || this.manuallyClosed) {
        transport.disconnect();
        return;
      }
      this.route = route;
      this.installTransport(transport, epoch);
      transport.connect();
    } catch (error) {
      if (epoch !== this.epoch || this.manuallyClosed) return;
      const message = error instanceof Error ? error.message : String(error);
      this.emit('error', { code: 'connection_failed', message, retryable: true });
      this.setState('closed', message);
    }
  }

  private installTransport(transport: BaseWebSocketTransport, epoch: number): void {
    this.stopTransport();
    this.#transport = transport;
    this.transportUnsubscribers = [
      transport.onStateChange((change) => this.handleTransportState(change, epoch)),
      transport.onOpen(() => this.handleTransportOpen(epoch)),
      transport.onMessage((raw) => this.handleTransportMessage(raw, epoch)),
      transport.onError((error) => {
        if (epoch !== this.epoch || this.manuallyClosed) return;
        this.emit('error', {
          code: error.code,
          message: error.message,
          retryable: error.retryable,
        });
      }),
      transport.onSocketRetired((event) => {
        if (epoch !== this.epoch || this.manuallyClosed) return;
        const reason = event.reason || 'Connection closed';
        this.rejectPendingRequests(reason, closeErrorCode(event.code));
        this.rejectPendingControls(reason);
      }),
    ];
  }

  private handleTransportState(change: TransportStateChange, epoch: number): void {
    if (epoch !== this.epoch || this.manuallyClosed) return;
    if (change.state === 'connecting') {
      this.setState(change.reconnectAttempt > 0 ? 'reconnecting' : 'connecting', change.reason);
      return;
    }
    if (change.state === 'handshaking') {
      this.setState(this.pairingPending ? 'pairing_pending' : 'challenging', change.reason);
      return;
    }
    if (change.state === 'ready') {
      this.clearReadinessTimer();
      this.setState('ready', change.reason);
      return;
    }
    if (change.state === 'reconnecting') {
      this.handshakeSerial += 1;
      this.connectRequestInFlight = false;
      this.connectRequestCompleted = false;
      this.clearReadinessTimer();
      this.rejectPendingRequests(change.reason || 'Connection closed', 'connection_closed');
      this.rejectPendingControls(change.reason || 'Connection closed');
      this.setState(this.pairingPending ? 'pairing_pending' : 'reconnecting', change.reason);
      return;
    }
    if (change.state === 'closed') {
      this.clearReadinessTimer();
      this.rejectPendingRequests(change.reason || 'Connection closed', 'connection_closed');
      this.rejectPendingControls(change.reason || 'Connection closed');
      this.setState('closed', change.reason);
    }
  }

  private handleTransportOpen(epoch: number): void {
    if (epoch !== this.epoch || this.manuallyClosed) return;
    this.handshakeSerial += 1;
    this.lastChallengeNonce = null;
    this.connectionAttempt += 1;
    this.connectionAttemptStartedAt = this.now();
    this.connectionPhaseStartedAt = this.now();
    this.traceConnectionPhase('socket_open');
    this.connectRequestInFlight = false;
    this.connectRequestCompleted = false;
    this.activeConnectAuthSource = null;
    this.connectResponseCapabilities = undefined;
    this.connectResponseBridgeVersion = undefined;
    this.supportedMethods.clear();
    this.replies.reset();
    this.headlessReplies.reset();
    const serial = this.handshakeSerial;
    const timeoutMs = this.#options[this.profile.readinessTimeoutOption]
      ?? this.profile.readinessTimeoutMs;
    this.startReadinessTimer(epoch, serial, timeoutMs);
    // The relay's Bridge socket predates this client. Its initial health event
    // may already have passed; ask the live Bridge instead of replaying stale health.
    if (this.route === 'relay' && this.profile.relayHealthRequestMethod) {
      void this.sendRequest<GatewayProtocolEvents['health']>(
        this.profile.relayHealthRequestMethod, {}, timeoutMs, true,
      ).then((health) => {
        if (epoch !== this.epoch || serial !== this.handshakeSerial || this.manuallyClosed || this.state === 'ready') return;
        this.handleTransportMessage({ type: 'event', event: 'health', payload: health }, epoch);
      }).catch((error: unknown) => {
        if (epoch !== this.epoch || serial !== this.handshakeSerial || this.manuallyClosed || this.state === 'ready') return;
        // Say at once that no computer answered. The shared readiness timer still
        // owns the retry: a legacy unsolicited health event can complete the
        // handshake before that deadline.
        if (error instanceof GatewayRequestError && error.code === 'BRIDGE_UNAVAILABLE') {
          this.emit('error', { code: error.code, message: error.message, retryable: true });
        }
      });
    }
  }

  private handleTransportMessage(raw: unknown, epoch: number): void {
    if (epoch !== this.epoch || this.manuallyClosed) return;
    if (typeof raw === 'string' && raw.startsWith(RELAY_CONTROL_PREFIX)) {
      const control = parseRelayControlFrame(raw);
      if (control) this.handleRelayControl(control, epoch);
      return;
    }

    let frame: unknown;
    try {
      frame = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      this.emit('error', { code: 'invalid_json', message: 'Failed to parse server message' });
      return;
    }
    if (!isRecord(frame)) return;
    if (frame.type === 'tick') {
      this.emit('tick', {});
      return;
    }
    if (frame.type === 'res') {
      this.handleResponseFrame(frame);
      return;
    }
    if (frame.type !== 'event' || typeof frame.event !== 'string') return;
    this.replies.follow(frame.seq);

    if (frame.event === this.profile.challengeEvent) {
      const nonce = isRecord(frame.payload) ? readString(frame.payload.nonce) : undefined;
      if (this.connectRequestInFlight || (nonce && nonce === this.lastChallengeNonce)) return;
      if (this.connectRequestCompleted) {
        // A different challenge means the backend socket was replaced beneath
        // this Relay connection. Authenticate it instead of ignoring it forever.
        this.traceConnectionPhase('backend_restarted');
        if (!(this.#transport instanceof RelayWsTransport)) {
          this.reconnect();
          return;
        }
        this.rejectPendingRequests('Backend connection restarted', 'connection_restarted');
        this.rejectPendingControls('Backend connection restarted');
        this.handleTransportOpen(epoch);
        this.setState('challenging');
        if (this.#transport instanceof RelayWsTransport) this.#transport.markHandshakeStarted();
      }
      this.lastChallengeNonce = nonce ?? null;
      this.traceConnectionPhase('challenge_received');
      this.connectRequestInFlight = true;
      const serial = this.handshakeSerial;
      void this.handleOpenClawChallenge(frame.payload, epoch, serial)
        .catch((error) => this.handleHandshakeFailure(error, epoch, serial))
        .finally(() => {
          if (epoch === this.epoch && serial === this.handshakeSerial) {
            this.connectRequestInFlight = false;
          }
        });
      return;
    }

    if (frame.event === 'health') {
      const hasHealthPayload = isRecord(frame.payload);
      const health: GatewayProtocolEvents['health'] = hasHealthPayload
        ? frame.payload as GatewayProtocolEvents['health']
        : {};
      const readiness = this.state === 'ready'
        ? undefined
        : this.profile.healthReadiness?.(health, { hasPayload: hasHealthPayload });
      if (readiness?.state === 'ready') {
        this.connectRequestCompleted = true;
        this.markTransportReady();
        this.emit('health', health);
      } else if (readiness?.state === 'error') {
        this.emit('health', health);
        this.#options.onReachability?.({ kind: 'agent-stopped' });
        this.emit('error', {
          code: readiness.code,
          message: readiness.message,
          retryable: readiness.retryable ?? true,
        });
        this.recycleTransportAfterRefusal(epoch, this.handshakeSerial, 'backend_unhealthy');
      } else {
        this.emit('health', health);
      }
      return;
    }

    this.headlessReplies.receive({ event: frame.event, payload: frame.payload });
  }

  private routeEvent(event: string, payload: unknown): HeadlessReply | undefined {
    const { headlessReply, pairingResolution } = routeGatewayEvent(
      event, payload, (name, value) => this.emit(name, value as never), this.now, this.heartbeatRuns, this.replies,
    );
    if (
      pairingResolution?.requestId
      && this.pairingPending
      && pairingResolution.requestId === this.pendingSelfPairRequestId
    ) {
      this.emit('pairingResolved', pairingResolution);
      this.pairingPending = false;
      this.pendingSelfPairRequestId = null;
      if (pairingResolution.decision === 'approved') this.reconnect();
    }
    return headlessReply;
  }

  private async readReplyFromHistory({ runId, sessionKey }: HeadlessReply): Promise<string | undefined> {
    const { inFlightRun: run } = await this.request<{ inFlightRun?: { runId?: unknown; text?: unknown } }>(
      'chat.history', { sessionKey, limit: 1 }, HEADLESS_REPLY_READ_TIMEOUT_MS,
    );
    // A whole text or the end may have overtaken the answer.
    if (run?.runId !== runId || typeof run.text !== 'string' || !this.replies.isHeadless(runId, sessionKey)) return undefined;
    return isSilentReplyPrefixText(run.text) ? undefined : run.text;
  }

  private handleResponseFrame(frame: Record<string, unknown>): void {
    const id = readString(frame.id);
    if (!id) return;
    const pending = this.pendingRequests.get(id);
    if (!pending) return;
    this.pendingRequests.delete(id);
    pending.cancelTimeout();
    if (pending.epoch !== this.epoch) {
      pending.reject(new GatewayRequestError({
        code: 'connection_restarted',
        message: 'Connection restarted',
        retryable: true,
      }));
      return;
    }
    if (frame.ok === true) {
      if (pending.method === 'connect') {
        const meta = isRecord(frame.meta) ? frame.meta : {};
        const capabilities = normalizeStrings(meta.capabilities);
        const bridgeMetadataRequested = this.route === 'relay'
          && this.connectRequestMeta?.capabilities.includes('bridge.capabilities.v2') === true;
        this.connectResponseCapabilities = bridgeMetadataRequested ? capabilities : undefined;
        const bridgeMetadataNegotiated = bridgeMetadataRequested
          && capabilities.includes('bridge.capabilities.v2');
        this.connectResponseBridgeVersion = bridgeMetadataNegotiated
          ? readString(meta.bridgeVersion)
          : undefined;
      }
      pending.resolve(frame.payload);
      return;
    }
    const error = isRecord(frame.error) ? frame.error : {};
    pending.reject(new GatewayRequestError({
      code: readString(error.code) ?? 'unknown',
      message: readString(error.message) ?? 'Request failed',
      details: error.details,
      retryable: typeof error.retryable === 'boolean' ? error.retryable : undefined,
      retryAfterMs: typeof error.retryAfterMs === 'number' ? error.retryAfterMs : undefined,
    }));
  }

  private async handleOpenClawChallenge(
    payload: unknown,
    epoch: number,
    serial: number,
  ): Promise<void> {
    const challenge = isRecord(payload) ? payload : {};
    const nonce = readString(challenge.nonce);
    const signedAt = challenge.ts;
    if (!nonce || !Number.isSafeInteger(signedAt) || (signedAt as number) < 0) {
      throw new GatewayRequestError({
        code: 'invalid_connect_challenge',
        message: 'Gateway returned an invalid connection challenge.',
      });
    }
    const identity = await this.getDeviceIdentity();
    this.assertCurrentHandshake(epoch, serial);
    const publicKey = bytesToBase64Url(hexToBytes(identity.publicKeyHex));
    const plan = await this.resolveConnectPlan(identity, publicKey, epoch, serial);
    this.assertCurrentHandshake(epoch, serial);
    this.traceConnectionPhase('credentials_ready');
    this.activeConnectAuthSource = plan.auth.source;
    const client = this.#options.client ?? {
      id: getRuntimeClientId(),
      platform: getRuntimePlatform(),
      deviceFamily: getRuntimeDeviceFamily(),
      version: APP_PACKAGE_VERSION,
    };
    const clientMode = plan.role === 'node' ? 'node' : 'ui';
    const authPayload = buildDeviceAuthPayload({
      deviceId: identity.deviceId,
      clientId: client.id,
      clientMode,
      role: plan.role,
      scopes: plan.scopes,
      signedAtMs: signedAt as number,
      token: plan.auth.signatureToken,
      nonce,
      platform: client.platform,
      deviceFamily: client.deviceFamily,
    });
    const signature = nacl.sign.detached(
      new TextEncoder().encode(authPayload),
      hexToBytes(identity.secretKeyHex),
    );
    const params = {
      minProtocol: MIN_PROTOCOL_VERSION,
      maxProtocol: PROTOCOL_VERSION,
      client: {
        id: client.id,
        displayName: client.displayName ?? 'Clawket',
        version: client.version,
        platform: client.platform,
        mode: clientMode,
        deviceFamily: client.deviceFamily,
      },
      // Old Bridges forward this request unchanged. Use the Gateway's existing
      // extensible caps list; a new top-level meta field violates its closed schema.
      caps: [
        ...(plan.role === 'node' ? [] : ['tool-events']),
        ...(this.route === 'relay' ? this.connectRequestMeta?.capabilities ?? [] : []),
      ],
      commands: [],
      role: plan.role,
      scopes: plan.scopes,
      device: {
        id: identity.deviceId,
        publicKey,
        signature: bytesToBase64Url(signature),
        signedAt,
        nonce,
      },
      auth: plan.auth.auth,
    };
    const response = await this.sendRequest<ConnectResponse>(
      'connect',
      params,
      this.#options.connectRequestTimeoutMs ?? CONNECT_REQUEST_TIMEOUT_MS,
      true,
    );
    this.assertCurrentHandshake(epoch, serial);

    this.traceConnectionPhase('authenticated');
    const helloAuth = response?.auth;
    const responseRole = readString(helloAuth?.role) ?? plan.role;
    const responseScopes = normalizeStrings(helloAuth?.scopes);
    if (helloAuth?.deviceToken) {
      await this.persistDeviceToken(identity, helloAuth.deviceToken, responseRole, responseScopes);
      this.assertCurrentHandshake(epoch, serial);
    }
    if (plan.auth.source === 'bootstrap-token' && plan.auth.bootstrapStrategy === 'mobile-setup') {
      for (const issued of helloAuth?.deviceTokens ?? []) {
        const issuedToken = readString(issued.deviceToken);
        const issuedRole = readString(issued.role);
        if (!issuedToken || !issuedRole) continue;
        await this.persistDeviceToken(
          identity,
          issuedToken,
          issuedRole,
          normalizeStrings(issued.scopes),
        );
        this.assertCurrentHandshake(epoch, serial);
      }
      const operatorToken = responseRole === 'operator' && helloAuth?.deviceToken
        ? { deviceToken: helloAuth.deviceToken }
        : helloAuth?.deviceTokens?.find((entry) => (
          entry.role === 'operator' && Boolean(readString(entry.deviceToken))
        ));
      if (!readString(operatorToken?.deviceToken)) {
        throw new GatewayRequestError({
          code: 'bootstrap_handoff_failed',
          message: 'Secure connection setup did not return an operator device token.',
        });
      }
      this.traceConnectionPhase('bootstrap_handoff');
      this.reconnect();
      return;
    }

    this.supportedMethods = new Set(normalizeStrings(response?.features?.methods));
    const presence = response?.snapshot?.presence?.[0];
    this.gatewayInfo = {
      version: response?.server?.version ?? '',
      connId: response?.server?.connId ?? '',
      uptimeMs: response?.snapshot?.uptimeMs ?? 0,
      host: presence?.host,
      ip: presence?.ip,
      platform: presence?.platform,
      authMode: response?.snapshot?.authMode,
      updateAvailable: response?.snapshot?.updateAvailable,
    };
    if (
      this.#transport instanceof RelayWsTransport
      && typeof response?.policy?.tickIntervalMs === 'number'
      && response.policy.tickIntervalMs > 0
    ) {
      this.#transport.configureHeartbeat({ tickIntervalMs: response.policy.tickIntervalMs });
    }
    this.connectRequestCompleted = true;
    this.deviceTokenRepairAttempted = false;
    this.activeConnectAuthSource = null;
    this.pairingPending = false;
    this.pendingSelfPairRequestId = null;
    this.markTransportReady();
    this.subscribeToSessionChangesIfSupported(epoch);
  }

  private async resolveConnectPlan(
    identity: DeviceIdentity,
    publicKey: string,
    epoch: number,
    serial: number,
  ): Promise<ConnectPlan> {
    // A remote close can start a new socket while secure storage is still clearing.
    const repair = this.deviceTokenRepair;
    if (repair?.scope === JSON.stringify(this.getDeviceTokenStorageScope())) {
      const cleared = await repair.completion;
      this.assertCurrentHandshake(epoch, serial);
      if (this.deviceTokenRepair === repair) this.deviceTokenRepair = null;
      if (!cleared) throw new GatewayRequestError({
        code: 'auth_rejected', message: 'Could not clear the expired device credential.', retryable: false,
      });
    }
    this.assertCurrentHandshake(epoch, serial);
    const store = this.#options.credentialStore ?? defaultCredentialStore;
    const storedRecord = await store
      .getDeviceTokenRecord(identity.deviceId, this.getDeviceTokenStorageScope())
      .catch(() => null);
    this.assertCurrentHandshake(epoch, serial);
    if (storedRecord?.token && storedRecord.role === 'operator') {
      return {
        auth: selectConnectAuth({ storedDeviceToken: storedRecord.token }),
        role: 'operator',
        scopes: storedRecord.scopes.length > 0
          ? normalizeStrings(storedRecord.scopes)
          : [...DEFAULT_CONNECT_SCOPES],
        storedRecord,
      };
    }

    let bootstrap: RelayBootstrapCredential | null = null;
    if (
      this.route === 'relay'
      && !this.bootstrapDisabledForConfig
      && relaySupportsBootstrapV2(this.#config?.relay)
    ) {
      try {
        const control = await this.requestRelayControl(
          'bootstrap.request',
          'bootstrap.issued',
          'bootstrap.error',
          {
            deviceId: identity.deviceId,
            publicKey,
            role: 'operator',
            scopes: [...DEFAULT_CONNECT_SCOPES],
            capabilities: [OPENCLAW_MOBILE_SETUP_CAPABILITY],
          },
          RELAY_BOOTSTRAP_TIMEOUT_MS,
        );
        bootstrap = readBootstrapCredential(control);
        if (!bootstrap) throw new Error('Relay bootstrap response did not include a credential.');
      } catch (error) {
        if (!this.hasLegacyCredential()) throw error;
        this.bootstrapDisabledForConfig = true;
      }
      this.assertCurrentHandshake(epoch, serial);
    }
    const configured = this.#config?.bootstrap;
    if (
      !bootstrap
      && this.route === 'direct'
      && configured?.token?.trim()
      && (configured.expiresAtMs === undefined || configured.expiresAtMs > this.now())
    ) {
      bootstrap = {
        token: configured.token,
        strategy: configured.strategy,
        ...(configured.access ? { access: configured.access } : {}),
      };
    }
    const mobileSetup = bootstrap?.strategy === 'mobile-setup';
    return {
      auth: selectConnectAuth({
        token: this.#config?.token,
        password: this.#config?.password,
        bootstrapToken: bootstrap?.token,
        bootstrapStrategy: bootstrap?.strategy,
      }),
      role: mobileSetup ? 'node' : 'operator',
      scopes: mobileSetup ? [] : [...DEFAULT_CONNECT_SCOPES],
      storedRecord: null,
    };
  }

  private handleHandshakeFailure(error: unknown, epoch: number, serial: number): void {
    if (!this.isCurrentHandshake(epoch, serial)) return;
    const normalized = error instanceof GatewayRequestError
      ? error
      : new GatewayRequestError({
          code: 'challenge_failed',
          message: error instanceof Error ? error.message : String(error),
          retryable: true,
        });
    const message = normalized.message;
    if (normalized.code === 'auth_rejected') {
      this.failDeviceTokenRepair(normalized);
      return;
    }
    if (
      this.activeConnectAuthSource === 'bootstrap-token'
      && this.hasLegacyCredential()
      && isBootstrapAuthSchemaRejection(normalized)
    ) {
      this.activeConnectAuthSource = null;
      this.bootstrapDisabledForConfig = true;
      queueMicrotask(() => this.recycleTransport(epoch, serial));
      return;
    }
    const authSource = this.activeConnectAuthSource;
    this.activeConnectAuthSource = null;
    if (isPairingRequired(normalized)) {
      const details = isRecord(normalized.details) ? normalized.details : {};
      const requestId = readString(details.requestId)
        ?? message.match(/requestId[:\s]*([a-f0-9-]+)/i)?.[1];
      this.pairingPending = true;
      this.pendingSelfPairRequestId = requestId ?? null;
      this.setState('pairing_pending');
      this.emit('pairingRequired', { requestId });
      return;
    }
    if (
      normalized.code === 'AUTH_TOKEN_MISMATCH'
      || normalized.code === 'AUTH_SCOPE_MISMATCH'
      || message.toLowerCase().includes('device token mismatch')
    ) {
      const identity = this.#identity;
      if (authSource !== 'device-token' || !identity || this.deviceTokenRepairAttempted) {
        this.failDeviceTokenRepair(normalized);
        return;
      }
      this.deviceTokenRepairAttempted = true;
      // Keep the adapter/coordinator readiness promise alive during this bounded
      // repair instead of publishing a terminal authentication error.
      const scope = this.getDeviceTokenStorageScope();
      const repair = Promise.resolve().then(() => (
        (this.#options.credentialStore ?? defaultCredentialStore)
          .deleteDeviceToken(identity.deviceId, scope)
      ));
      this.deviceTokenRepair = {
        scope: JSON.stringify(scope),
        completion: repair.then(() => true, () => false),
      };
      void repair.then(() => {
        this.recycleTransport(epoch, serial);
      }, () => {
        if (this.isCurrentHandshake(epoch, serial)) this.failDeviceTokenRepair(normalized);
      });
      return;
    } else if (isFatalDeviceAuthError(normalized)) {
      this.#transport?.disconnect(4008, normalized.code);
    } else {
      // The peer answered and refused; an immediate retry repeats that answer at
      // network speed (observed 2026-11-30: about 760 attempts in two minutes).
      queueMicrotask(() => this.recycleTransportAfterRefusal(
        epoch, serial, 'handshake_failed', normalized.retryAfterMs,
      ));
    }
    this.emit('error', {
      code: normalized.code,
      message,
      retryable: normalized.retryable,
    });
  }

  private failDeviceTokenRepair(error: GatewayRequestError): void {
    this.deviceTokenRepair = null;
    // Retire automatic transport retries before exposing a terminal error.
    this.disconnect();
    this.emit('error', {
      code: 'auth_rejected',
      message: `auth_rejected: ${error.message}`,
      retryable: false,
    });
  }

  private markTransportReady(): void {
    const transport = this.#transport;
    if (transport instanceof RelayWsTransport || transport instanceof DirectWsTransport) {
      transport.markReady();
    }
    // On a direct address nothing else would clear what an earlier refusal proved.
    this.#options.onReachability?.({ kind: 'ready' });
  }

  private recycleTransport(epoch: number, serial: number): void {
    if (!this.isCurrentHandshake(epoch, serial)) return;
    this.handshakeSerial += 1;
    this.clearReadinessTimer();
    this.#transport?.reconnect();
  }

  /** A reachable peer that refused will answer the same at once; retry after a growing delay. */
  private recycleTransportAfterRefusal(
    epoch: number,
    serial: number,
    reason: string,
    requestedDelayMs?: number,
  ): void {
    if (!this.isCurrentHandshake(epoch, serial)) return;
    this.handshakeSerial += 1;
    this.clearReadinessTimer();
    this.#transport?.reconnectAfterRefusal(reason, requestedDelayMs);
  }

  private handleRelayControl(control: RelayControlFrame, epoch: number): void {
    if (control.event === 'relay.ready') {
      if (this.#transport instanceof RelayWsTransport) {
        const interval = control.payload.tickIntervalMs;
        if (typeof interval === 'number' && interval > 0) {
          this.#transport.configureHeartbeat({ tickIntervalMs: interval });
        }
      }
      return;
    }
    const pending = this.findPendingControl(control);
    if (!pending) return;
    clearTimeout(pending.value.timeout);
    this.pendingControls.delete(pending.id);
    if (control.event === pending.value.errorEvent) {
      pending.value.reject(readRelayControlError(control));
    } else if (epoch === this.epoch) {
      pending.value.resolve(control);
    } else {
      pending.value.reject(new Error('Connection restarted'));
    }
  }

  private findPendingControl(
    control: RelayControlFrame,
  ): { id: string; value: PendingControl } | null {
    if (control.requestId) {
      const value = this.pendingControls.get(control.requestId);
      if (value && (control.event === value.resultEvent || control.event === value.errorEvent)) {
        return { id: control.requestId, value };
      }
    }
    const matches = [...this.pendingControls.entries()].filter(([, value]) => (
      control.event === value.resultEvent || control.event === value.errorEvent
    ));
    return matches.length === 1 ? { id: matches[0][0], value: matches[0][1] } : null;
  }

  private requestRelayControl(
    requestEvent: string,
    resultEvent: string,
    errorEvent: string,
    payload?: Record<string, unknown>,
    timeoutMs = RELAY_CONTROL_TIMEOUT_MS,
  ): Promise<RelayControlFrame> {
    if (this.route !== 'relay' || !this.#transport?.isSocketOpen) {
      return Promise.reject(new Error('Relay socket is not connected.'));
    }
    const requestId = this.requestId();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingControls.delete(requestId);
        reject(new Error(`${requestEvent} timed out.`));
      }, timeoutMs);
      this.pendingControls.set(requestId, {
        resultEvent,
        errorEvent,
        timeout,
        resolve,
        reject,
      });
      try {
        this.#transport?.send(buildRelayControlFrame(requestEvent, requestId, payload));
      } catch (error) {
        clearTimeout(timeout);
        this.pendingControls.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private sendRequest<T>(
    method: string,
    params: object,
    timeoutMs = this.#options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    allowBeforeReady = false,
  ): Promise<T> {
    if (!this.#transport?.isSocketOpen || (!allowBeforeReady && this.state !== 'ready')) {
      return Promise.reject(new GatewayRequestError({
        code: 'not_connected',
        message: 'Gateway is not connected',
        retryable: true,
      }));
    }
    const transport = this.#transport;
    const id = this.requestId();
    const epoch = this.epoch;
    const frame = {
      type: 'req' as const,
      id,
      method,
      params,
    };
    return new Promise<T>((resolve, reject) => {
      const cancelTimeout = scheduleRequestTimeout(transport, timeoutMs, () => {
        this.pendingRequests.delete(id);
        reject(new GatewayRequestError({
          code: 'request_timeout',
          message: `${method} request timed out`,
          details: { method, timeoutMs, state: this.state, route: this.route },
          retryable: true,
        }));
      });
      this.pendingRequests.set(id, {
        epoch,
        method,
        cancelTimeout,
        resolve: (payload) => resolve(payload as T),
        reject,
      });
      try {
        transport.send(JSON.stringify(frame));
      } catch (error) {
        cancelTimeout();
        this.pendingRequests.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private subscribeToSessionChangesIfSupported(epoch: number): void {
    if (!this.supportedMethods.has('sessions.subscribe')) return;
    void this.request<{ sessions?: unknown[] }>('sessions.subscribe', {})
      .then((result) => {
        if (epoch !== this.epoch) return;
        if (Array.isArray(result?.sessions)) {
          this.emit('sessionsChanged', { sessions: result.sessions });
        }
      })
      .catch(() => {
        // Subscription is an additive optimization; polling remains valid.
      });
  }

  private startReadinessTimer(epoch: number, serial: number, timeoutMs: number): void {
    this.clearReadinessTimer();
    const transport = this.#transport;
    if (!transport) return;
    this.readinessTimer = scheduleRequestTimeout(transport, readPositiveNumber(timeoutMs, HANDSHAKE_TIMEOUT_MS), () => {
      this.readinessTimer = null;
      if (!this.isCurrentHandshake(epoch, serial) || this.state === 'ready') return;
      this.#options.onReachability?.({ kind: 'silent' });
      this.emit('error', {
        code: this.profile.readinessTimeoutError.code,
        message: this.profile.readinessTimeoutError.message,
        retryable: true,
      });
      this.recycleTransport(epoch, serial);
    });
  }

  private clearReadinessTimer(): void {
    if (!this.readinessTimer) return;
    this.readinessTimer();
    this.readinessTimer = null;
  }

  private stopTransport(reason?: string): void {
    const transport = this.#transport;
    this.#transport = null;
    for (const unsubscribe of this.transportUnsubscribers.splice(0)) unsubscribe();
    if (transport) transport.disconnect(undefined, reason);
  }

  private rejectPendingRequests(message: string, code: string): void {
    for (const pending of this.pendingRequests.values()) {
      pending.cancelTimeout();
      pending.reject(new GatewayRequestError({ code, message, retryable: true }));
    }
    this.pendingRequests.clear();
  }

  private rejectPendingControls(message: string): void {
    for (const pending of this.pendingControls.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error(message));
    }
    this.pendingControls.clear();
  }

  private traceConnectionPhase(phase: Parameters<typeof analyticsEvents.connectPhase>[0]['phase']): void {
    if (!this.connectionAttempt) return;
    const now = this.now();
    try {
      analyticsEvents.connectPhase({
        protocol: this.profile.challengeEvent ? 'challenge' : 'health',
        route: this.route,
        phase,
        elapsed_ms: Math.max(0, now - this.connectionAttemptStartedAt),
        phase_ms: Math.max(0, now - this.connectionPhaseStartedAt),
        attempt: this.connectionAttempt,
      });
    } catch {
      // Diagnostics must never interrupt authentication or socket recovery.
    }
    this.connectionPhaseStartedAt = now;
  }

  private setState(state: import('../../types').ConnectionState, reason?: string): void {
    if (this.state === state && !reason) return;
    this.state = state;
    if (state === 'ready' || state === 'reconnecting' || state === 'closed') this.traceConnectionPhase(state);
    this.emit('connection', { state, ...(reason ? { reason } : {}) });
  }

  private emit<K extends keyof GatewayProtocolEvents>(
    event: K,
    payload: GatewayProtocolEvents[K],
  ): void {
    if (event === 'error') this.traceConnectionPhase('error');
    const listeners = this.listeners[event] as Set<GatewayProtocolListener<GatewayProtocolEvents[K]>>;
    for (const listener of listeners) {
      try {
        listener(payload);
      } catch {
        // A consumer cannot interrupt protocol processing for other listeners.
      }
    }
  }

  private assertCurrentHandshake(epoch: number, serial: number): void {
    if (!this.isCurrentHandshake(epoch, serial)) {
      throw new GatewayRequestError({
        code: 'connection_restarted',
        message: 'Connection restarted',
        retryable: true,
      });
    }
  }

  private isCurrentHandshake(epoch: number, serial: number): boolean {
    return epoch === this.epoch
      && serial === this.handshakeSerial
      && !this.manuallyClosed
      && Boolean(this.#transport?.isSocketOpen);
  }

  private async persistDeviceToken(
    identity: DeviceIdentity,
    token: string,
    role: string,
    scopes: string[],
  ): Promise<void> {
    await (this.#options.credentialStore ?? defaultCredentialStore).setDeviceTokenRecord(
      identity.deviceId,
      { token, role, scopes: normalizeStrings(scopes) },
      this.getDeviceTokenStorageScope(role),
    );
  }

  private getDeviceTokenStorageScope(role?: string): DeviceTokenStorageScope | undefined {
    const roleScope = role && role !== 'operator' ? { role } : {};
    const serverUrl = this.#config?.relay?.serverUrl?.trim().replace(/\/+$/, '');
    const gatewayId = this.#config?.relay?.gatewayId?.trim();
    if (serverUrl && gatewayId) return { serverUrl, gatewayId, ...roleScope };
    const gatewayUrl = this.#config?.url?.trim().replace(/\/+$/, '');
    return gatewayUrl ? { gatewayUrl, ...roleScope } : undefined;
  }

  private hasLegacyCredential(): boolean {
    return Boolean(this.#config?.token?.trim() || this.#config?.password?.trim());
  }

  // Thin management helpers intentionally stay mechanical: backend semantics
  // and capability gating remain in OpenClawAdapter/HermesAdapter.

  public async listSessions(options?: { limit?: number }): Promise<SessionInfo[]> {
    const result = await this.request<{
      sessions?: SessionInfo[];
      defaults?: { contextTokens?: number | null };
    }>('sessions.list', {
      limit: options?.limit ?? 100,
      includeLastMessage: true,
      includeDerivedTitles: true,
    });
    const defaultContext = result?.defaults?.contextTokens;
    return (result?.sessions ?? []).map((session) => ({
      ...session,
      lastMessagePreview: sanitizeSilentPreviewText(session.lastMessagePreview),
      ...(typeof session.contextTokens !== 'number' && typeof defaultContext === 'number'
        ? { contextTokens: defaultContext }
        : {}),
    }));
  }

  public async patchSession(
    key: string,
    patch: { label?: string | null },
  ): Promise<{ ok: boolean; key: string }> {
    const result = await this.request<{ ok?: boolean; key?: string }>('sessions.patch', { key, ...patch });
    return { ok: result?.ok ?? true, key: result?.key ?? key };
  }

  public async resetSession(
    key: string,
    reason: 'new' | 'reset' = 'reset',
  ): Promise<{ ok: boolean; key: string }> {
    const result = await this.request<{ ok?: boolean; key?: string }>('sessions.reset', { key, reason });
    return { ok: result?.ok ?? true, key: result?.key ?? key };
  }

  public async deleteSession(
    key: string,
    options?: { deleteTranscript?: boolean },
  ): Promise<{ ok: boolean; key: string }> {
    const result = await this.request<{ ok?: boolean; key?: string }>('sessions.delete', {
      key,
      ...(typeof options?.deleteTranscript === 'boolean'
        ? { deleteTranscript: options.deleteTranscript }
        : {}),
    });
    return { ok: result?.ok ?? true, key: result?.key ?? key };
  }

  public async sendChat(
    sessionKey: string,
    text: string,
    attachments?: Array<{ type: string; mimeType: string; content: string }>,
    options?: { idempotencyKey?: string; thinkingLevel?: string },
  ): Promise<{ runId: string }> {
    const idempotencyKey = options?.idempotencyKey ?? this.requestId();
    const result = await this.request<{ runId?: string }>('chat.send', {
      sessionKey,
      message: text,
      ...(options?.thinkingLevel !== undefined ? { thinking: options.thinkingLevel } : {}),
      deliver: false,
      idempotencyKey,
      ...(attachments?.length ? { attachments } : {}),
    });
    return { runId: result?.runId ?? idempotencyKey };
  }

  public async fetchHistory(
    sessionKey: string,
    limit = 50,
  ): Promise<{
    messages: Array<{ role: string; content: unknown }>;
    sessionId?: string;
    thinkingLevel?: string;
  }> {
    const result = await this.request<{
      messages?: Array<{ role: string; content: unknown }>;
      sessionId?: string;
      thinkingLevel?: string;
    }>('chat.history', { sessionKey, limit });
    return {
      messages: result?.messages ?? [],
      sessionId: result?.sessionId,
      thinkingLevel: result?.thinkingLevel,
    };
  }

  public async abortChat(sessionKey: string, runId?: string): Promise<void> {
    await this.request('chat.abort', { sessionKey, ...(runId ? { runId } : {}) });
  }

  public async fetchIdentity(
    agentId = 'main',
  ): Promise<{ name?: string; avatar?: string; emoji?: string }> {
    try {
      const result = await this.request<{
        name?: string;
        avatar?: string;
        avatarUrl?: string;
        emoji?: string;
      }>('agent.identity.get', { agentId });
      return {
        name: result?.name,
        avatar: result?.avatarUrl ?? result?.avatar,
        emoji: result?.emoji,
      };
    } catch {
      return {};
    }
  }

  public async listAgents(): Promise<AgentsListResult> {
    try {
      const result = await this.request<AgentsListResult>('agents.list', {});
      return result ?? { defaultId: 'main', mainKey: 'main', agents: [] };
    } catch {
      return { defaultId: 'main', mainKey: 'main', agents: [] };
    }
  }

  public async createAgent(input: {
    name: string;
    emoji?: string;
    avatar?: string;
  }): Promise<AgentCreateResult> {
    const agentId = input.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
    if (!agentId || agentId === 'main') {
      throw new Error('Invalid agent name.');
    }
    return this.request('agents.create', {
      name: input.name,
      workspace: `~/.openclaw/workspace-${agentId}`,
      emoji: input.emoji,
      avatar: input.avatar,
    });
  }

  public async updateAgent(
    agentId: string,
    patch: { name?: string; workspace?: string; model?: string; emoji?: string; avatar?: string },
  ): Promise<AgentUpdateResult> {
    return this.request('agents.update', { agentId, ...patch });
  }

  public async deleteAgent(agentId: string, deleteFiles = false): Promise<AgentDeleteResult> {
    return this.request('agents.delete', { agentId, deleteFiles });
  }

  public async listModels(): Promise<GatewayModelInfo[]> {
    const result = await this.request<{ models?: GatewayModelInfo[] }>('models.list', {});
    return result?.models ?? [];
  }

  public async getCurrentModelState(): Promise<{
    currentModel: string;
    currentProvider: string;
    currentBaseUrl: string;
    note?: string | null;
  }> {
    const result = await this.request<Partial<GatewayModelSelectionState>>(
      this.profile.currentModelMethod,
      {},
    );
    return {
      currentModel: result?.currentModel ?? '',
      currentProvider: result?.currentProvider ?? '',
      currentBaseUrl: result?.currentBaseUrl ?? '',
      note: result?.note ?? null,
    };
  }

  public async getModelSelectionState(): Promise<GatewayModelSelectionState> {
    const result = await this.request<Partial<GatewayModelSelectionState>>('model.get', {});
    return {
      currentModel: result?.currentModel ?? '',
      currentProvider: result?.currentProvider ?? '',
      currentBaseUrl: result?.currentBaseUrl ?? '',
      models: result?.models ?? [],
      providers: result?.providers ?? [],
      note: result?.note ?? null,
    };
  }

  public async setModelSelection(input: {
    model: string;
    provider?: string;
    scope?: 'global' | 'session';
    sessionKey?: string | null;
  }): Promise<GatewayModelSelectionWriteResult> {
    const result = await this.request<Partial<GatewayModelSelectionWriteResult>>('model.set', input);
    return {
      ok: result?.ok ?? false,
      scope: result?.scope ?? 'global',
      currentModel: result?.currentModel ?? '',
      currentProvider: result?.currentProvider ?? '',
      currentBaseUrl: result?.currentBaseUrl ?? '',
      models: result?.models ?? [],
      providers: result?.providers ?? [],
      note: result?.note ?? null,
    };
  }

  public supportsMethod(method: string): boolean {
    return this.supportedMethods.has(method);
  }

  public async getSkillsStatus(agentId = 'main'): Promise<SkillStatusReport> {
    return this.request('skills.status', { agentId });
  }

  public async updateSkill(
    skillKey: string,
    patch: { enabled?: boolean; apiKey?: string; env?: Record<string, string> },
  ): Promise<{ ok: boolean; skillKey: string; config: unknown }> {
    return this.request('skills.update', { skillKey, ...patch });
  }

  public async getSkillDetail(
    skillKey: string,
    input?: { agentId?: string; filePath?: string | null },
  ): Promise<SkillContentDetail> {
    return this.request('skills.get', {
      skillKey,
      agentId: input?.agentId ?? 'main',
      ...(input?.filePath ? { filePath: input.filePath } : {}),
    });
  }

  public async updateSkillContent(
    skillKey: string,
    content: string,
    agentId = 'main',
  ): Promise<{ ok: boolean; skillKey: string; path: string }> {
    return this.request('skills.content.update', { skillKey, content, agentId });
  }

  public async deleteSkill(
    skillKey: string,
    agentId = 'main',
  ): Promise<{ ok: boolean; skillKey: string }> {
    return this.request('skills.delete', { skillKey, agentId });
  }

  public async listCronJobs(input?: {
    includeDisabled?: boolean;
    limit?: number;
    offset?: number;
    query?: string;
    enabled?: 'all' | 'enabled' | 'disabled';
    sortBy?: 'nextRunAtMs' | 'updatedAtMs' | 'name';
    sortDir?: 'asc' | 'desc';
  }): Promise<CronListResult> {
    return this.request('cron.list', input ?? {});
  }

  public async addCronJob(job: CronJobCreate): Promise<CronJob> {
    return this.request('cron.add', job);
  }

  public async updateCronJob(id: string, patch: CronJobPatch): Promise<CronJob> {
    return this.request('cron.update', { id, patch });
  }

  public async removeCronJob(id: string): Promise<{ ok: boolean }> {
    return this.request('cron.remove', { id });
  }

  public async runCronJob(id: string, mode: 'due' | 'force' = 'force'): Promise<unknown> {
    return this.request('cron.run', { id, mode });
  }

  /** Raw Gateway `last-heartbeat` payload; callers normalize it with `parseLastHeartbeat`. */
  public async fetchLastHeartbeat(): Promise<unknown> {
    return this.request('last-heartbeat', {});
  }

  public async listCronRuns(input: {
    scope?: 'job' | 'all';
    id?: string;
    limit?: number;
    offset?: number;
    sortDir?: 'asc' | 'desc';
  }): Promise<CronRunsResult> {
    return this.request('cron.runs', input);
  }

  public async listHermesCronJobs(
    input?: { includeDisabled?: boolean },
  ): Promise<HermesCronJob[]> {
    const result = await this.request<{ jobs?: HermesCronJob[] }>(
      'hermes.cron.jobs.list',
      input ?? {},
    );
    return Array.isArray(result?.jobs) ? result.jobs : [];
  }

  public async getHermesCronJob(jobId: string): Promise<HermesCronJob | null> {
    const result = await this.request<{ job?: HermesCronJob | null }>(
      'hermes.cron.jobs.get',
      { jobId },
    );
    return result?.job ?? null;
  }

  public async createHermesCronJob(job: HermesCronJobUpsert): Promise<HermesCronJob | null> {
    const result = await this.request<{ job?: HermesCronJob | null }>(
      'hermes.cron.jobs.create',
      job,
    );
    return result?.job ?? null;
  }

  public async updateHermesCronJob(
    jobId: string,
    patch: Partial<HermesCronJobUpsert>,
  ): Promise<HermesCronJob | null> {
    const result = await this.request<{ job?: HermesCronJob | null }>(
      'hermes.cron.jobs.update',
      { jobId, ...patch },
    );
    return result?.job ?? null;
  }

  public async pauseHermesCronJob(jobId: string): Promise<HermesCronJob | null> {
    const result = await this.request<{ job?: HermesCronJob | null }>(
      'hermes.cron.jobs.pause',
      { jobId },
    );
    return result?.job ?? null;
  }

  public async resumeHermesCronJob(jobId: string): Promise<HermesCronJob | null> {
    const result = await this.request<{ job?: HermesCronJob | null }>(
      'hermes.cron.jobs.resume',
      { jobId },
    );
    return result?.job ?? null;
  }

  public async runHermesCronJob(jobId: string): Promise<HermesCronJob | null> {
    const result = await this.request<{ job?: HermesCronJob | null }>(
      'hermes.cron.jobs.run',
      { jobId },
    );
    return result?.job ?? null;
  }

  public async removeHermesCronJob(jobId: string): Promise<boolean> {
    const result = await this.request<{ ok?: boolean }>('hermes.cron.jobs.remove', { jobId });
    return Boolean(result?.ok);
  }

  public async listHermesCronOutputs(input?: {
    jobId?: string;
    limit?: number;
  }): Promise<HermesCronOutputEntry[]> {
    const result = await this.request<{ outputs?: HermesCronOutputEntry[] }>(
      'hermes.cron.outputs.list',
      input ?? {},
    );
    return Array.isArray(result?.outputs) ? result.outputs : [];
  }

  public async getHermesCronOutput(
    jobId: string,
    fileName: string,
  ): Promise<HermesCronOutputDetail | null> {
    const result = await this.request<{ output?: HermesCronOutputDetail | null }>(
      'hermes.cron.outputs.get',
      { jobId, fileName },
    );
    return result?.output ?? null;
  }

  public async listAgentFiles(agentId = 'main'): Promise<GatewayAgentFileSummary[]> {
    const result = await this.request<{ files?: GatewayAgentFileSummary[] }>(
      'agents.files.list',
      { agentId },
    );
    return result?.files ?? [];
  }

  public async getAgentFile(name: string, agentId = 'main'): Promise<GatewayAgentFileDetail> {
    const result = await this.request<{ file?: GatewayAgentFileDetail }>(
      'agents.files.get',
      { agentId, name },
    );
    if (!result?.file) throw new Error('File not found');
    return result.file;
  }

  public async setAgentFile(
    name: string,
    content: string,
    agentId = 'main',
  ): Promise<{ ok: boolean }> {
    const result = await this.request<{ ok?: boolean }>('agents.files.set', {
      agentId,
      name,
      content,
    });
    return { ok: result?.ok ?? false };
  }

  public async fetchUsage(input: {
    startDate: string;
    endDate: string;
    agentId?: string;
    mode?: 'specific';
    timeZone?: string;
    utcOffset?: string;
  }): Promise<UsageResult> {
    return this.request('sessions.usage', {
      ...input,
      limit: 500,
      includeContextWeight: false,
    });
  }

  public async fetchCostSummary(input: {
    startDate: string;
    endDate: string;
    agentId?: string;
    mode?: 'specific';
    timeZone?: string;
    utcOffset?: string;
  }): Promise<CostSummary> {
    return this.request('usage.cost', input);
  }

  public async getConfig(): Promise<{
    config: Record<string, unknown> | null;
    hash: string | null;
  }> {
    const result = await this.request<{
      config?: Record<string, unknown> | null;
      hash?: string | null;
    }>('config.get', {});
    return { config: result?.config ?? null, hash: result?.hash ?? null };
  }

  public async patchConfig(
    raw: string,
    baseHash: string,
    options?: { replacePaths?: readonly string[] },
  ): Promise<{ ok: boolean; config?: Record<string, unknown>; hash?: string }> {
    // `replacePaths` is the Gateway's consent for shrinking or deleting an
    // existing array; it is only sent when the patch needs it so older
    // Gateways keep receiving the exact legacy request shape.
    const replacePaths = options?.replacePaths?.filter((path) => path.trim().length > 0) ?? [];
    const result = await this.request<{
      ok?: boolean;
      config?: Record<string, unknown>;
      hash?: string;
    }>('config.patch', replacePaths.length > 0 ? { raw, baseHash, replacePaths } : { raw, baseHash });
    return {
      ok: result?.ok ?? false,
      config: result?.config,
      hash: result?.hash,
    };
  }

  public async setConfig(
    raw: string,
    baseHash: string,
  ): Promise<{ ok: boolean; config?: Record<string, unknown>; path?: string }> {
    const result = await this.request<{
      ok?: boolean;
      config?: Record<string, unknown>;
      path?: string;
    }>('config.set', { raw, baseHash });
    return {
      ok: result?.ok ?? false,
      config: result?.config,
      path: result?.path,
    };
  }

  public async fetchToolsCatalog(agentId = 'main'): Promise<ToolsCatalogResult> {
    const result = await this.request<ToolsCatalogResult>('tools.catalog', {
      agentId,
      includePlugins: true,
    });
    return result ?? { agentId, profiles: [], groups: [] };
  }

  public async getChannelsStatus(input?: {
    probe?: boolean;
    timeoutMs?: number;
  }): Promise<ChannelsStatusResult> {
    const result = await this.request<Partial<ChannelsStatusResult>>('channels.status', {
      probe: input?.probe ?? false,
      ...(input?.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
    });
    return {
      ts: result?.ts ?? this.now(),
      channelOrder: result?.channelOrder ?? [],
      channelLabels: result?.channelLabels ?? {},
      channelDetailLabels: result?.channelDetailLabels ?? {},
      channelSystemImages: result?.channelSystemImages ?? {},
      channelMeta: result?.channelMeta ?? [],
      channels: result?.channels ?? {},
      channelAccounts: result?.channelAccounts ?? {},
      channelDefaultAccountId: result?.channelDefaultAccountId ?? {},
    };
  }

  public async listNodes(): Promise<NodeListResult> {
    const result = await this.request<Partial<NodeListResult>>('node.list', {});
    return { ts: result?.ts ?? this.now(), nodes: result?.nodes ?? [] };
  }

  public async renameNode(
    nodeId: string,
    displayName: string,
  ): Promise<{ nodeId: string; displayName: string }> {
    const result = await this.request<{ nodeId?: string; displayName?: string }>(
      'node.rename',
      { nodeId, displayName },
    );
    return {
      nodeId: result?.nodeId ?? nodeId,
      displayName: result?.displayName ?? displayName,
    };
  }

  public async listNodePairRequests(): Promise<NodePairListResult> {
    const [result, own] = await Promise.all([
      this.request<Partial<NodePairListResult>>('node.pair.list', {}),
      this.getDeviceIdentity(),
    ]);
    // Pairing leaves a request from this phone that offers no command. Approving it changes nothing, and it
    // would greet a new user with a question about the phone in their hand.
    const pending = (result?.pending ?? []).filter((request) => (
      request.nodeId !== own.deviceId || request.commands?.length !== 0
    ));
    return { pending, nodes: result?.nodes ?? [] };
  }

  public async approveNodePair(requestId: string): Promise<unknown> {
    return this.request('node.pair.approve', { requestId });
  }

  public async rejectNodePair(requestId: string): Promise<unknown> {
    return this.request('node.pair.reject', { requestId });
  }

  public async listDevices(): Promise<DevicePairListResult> {
    const result = await this.request<Partial<DevicePairListResult>>('device.pair.list', {});
    return { pending: result?.pending ?? [], paired: result?.paired ?? [] };
  }

  public async approveDevicePair(requestId: string): Promise<unknown> {
    return this.request('device.pair.approve', { requestId });
  }

  public async rejectDevicePair(requestId: string): Promise<unknown> {
    return this.request('device.pair.reject', { requestId });
  }

  public async removeDevice(deviceId: string): Promise<unknown> {
    return this.request('device.pair.remove', { deviceId });
  }

  public async fetchLogs(input: {
    cursor?: number;
    limit?: number;
    maxBytes?: number;
  }): Promise<{
    file: string;
    cursor: number;
    size: number;
    lines: string[];
    truncated: boolean;
    reset: boolean;
  }> {
    const result = await this.request<{
      file?: string;
      cursor?: number;
      size?: number;
      lines?: string[];
      truncated?: boolean;
      reset?: boolean;
    }>('logs.tail', {
      cursor: input.cursor,
      limit: input.limit ?? 500,
      maxBytes: input.maxBytes ?? 250_000,
    });
    return {
      file: result?.file ?? '',
      cursor: result?.cursor ?? 0,
      size: result?.size ?? 0,
      lines: result?.lines ?? [],
      truncated: Boolean(result?.truncated),
      reset: Boolean(result?.reset),
    };
  }

  public async resolveExecApproval(
    id: string,
    decision: 'allow-once' | 'allow-always' | 'deny',
  ): Promise<void> {
    await this.request('exec.approval.resolve', { id, decision });
  }

  /** What waits on the whole Gateway. The rows are read by `adapters/openclaw-asks.ts`. */
  public async listPendingApprovals(kind: 'exec' | 'plugin'): Promise<unknown[]> {
    const rows = await this.request<unknown>(`${kind}.approval.list`);
    return Array.isArray(rows) ? rows : [];
  }

  public async resolvePluginApproval(
    id: string,
    decision: 'allow-once' | 'allow-always' | 'deny',
  ): Promise<void> {
    await this.request('plugin.approval.resolve', { id, decision });
  }

  public async listPendingQuestions(): Promise<unknown[]> {
    const result = await this.request<{ questions?: unknown }>('question.list');
    return Array.isArray(result?.questions) ? result.questions : [];
  }

  /** The Gateway refuses any other field, so an answer and a cancellation never travel together. */
  public async resolveQuestion(
    id: string,
    outcome: { answers: Record<string, string[]> } | 'cancel',
  ): Promise<void> {
    await this.request('question.resolve', outcome === 'cancel'
      ? { id, cancel: true }
      : { id, answers: { answers: outcome.answers } });
  }

  public async requestDoctor(): Promise<DoctorResult> {
    const control = await this.requestRelayControl(
      'doctor.request',
      'doctor.result',
      'doctor.error',
    );
    return control.payload as unknown as DoctorResult;
  }

  public async requestPermissions(): Promise<PermissionsReport> {
    const control = await this.requestRelayControl(
      'permissions.request',
      'permissions.result',
      'permissions.error',
    );
    return control.payload as unknown as PermissionsReport;
  }

  /** Phone-started Bridge update; start carries no parameters and status is read-only. */
  public async requestBridgeLink(method: string, params: Record<string, unknown>): Promise<unknown> {
    const base = method === LINK_JOIN_METHOD ? 'bridge-link-join' : 'bridge-link-offer';
    return (await this.requestRelayControl(base + '.request', base + '.result', base + '.error', params, 10_000)).payload;
  }

  public async requestBridgeUpdate(): Promise<unknown> {
    return (await this.requestRelayControl('bridge-update.request', 'bridge-update.result', 'bridge-update.error')).payload;
  }

  public async requestBridgeUpdateStatus(): Promise<unknown> {
    return (await this.requestRelayControl('bridge-update-status.request', 'bridge-update-status.result', 'bridge-update-status.error')).payload;
  }

  public async requestDoctorFix(): Promise<RepairResult> {
    const control = await this.requestRelayControl(
      'doctor-fix.request',
      'doctor-fix.result',
      'doctor-fix.error',
      undefined,
      60_000,
    );
    return control.payload as unknown as RepairResult;
  }
}

function createListenerStore(): {
  [K in keyof GatewayProtocolEvents]: Set<GatewayProtocolListener<GatewayProtocolEvents[K]>>;
} {
  return {
    connection: new Set(),
    chatDelta: new Set(),
    chatCommentary: new Set(),
    chatTool: new Set(),
    chatFinal: new Set(),
    chatAborted: new Set(),
    chatError: new Set(),
    chatRunStart: new Set(),
    heartbeatActivity: new Set(),
    heartbeatFinished: new Set(),
    chatCompaction: new Set(),
    pairingRequired: new Set(),
    pairingResolved: new Set(),
    pairApprovalRequested: new Set(),
    pairApprovalResolved: new Set(),
    execApprovalRequested: new Set(),
    execApprovalResolved: new Set(),
    pluginApprovalRequested: new Set(),
    pluginApprovalResolved: new Set(),
    questionRequested: new Set(),
    questionResolved: new Set(),
    seqGap: new Set(),
    sessionsChanged: new Set(),
    health: new Set(),
    tick: new Set(),
    error: new Set(),
  };
}

function sameGatewayConfig(left: GatewayConfig | null, right: GatewayConfig | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function resolveRoute(config: GatewayConfig | null): 'direct' | 'relay' {
  return config?.transportKind === 'relay' || config?.mode === 'relay' ? 'relay' : 'direct';
}

function buildConfiguredRelayUrl(
  config: GatewayConfig,
  clientId: string,
  relayIdQueryParam: 'gatewayId' | 'bridgeId',
): string {
  const gatewayId = readString(config.relay?.gatewayId);
  const token = readString(config.relay?.clientToken);
  if (!gatewayId || !token) throw new Error('Relay connection is not configured.');
  return buildRelayClientWsUrl({
    relayUrl: config.url,
    gatewayId,
    token,
    clientId,
    relayIdQueryParam,
    capabilities: RELAY_CLIENT_CAPABILITIES,
    presence: true,
  });
}

function normalizeStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean))];
}

function isPairingRequired(error: GatewayRequestError): boolean {
  const code = error.code.toUpperCase();
  const message = error.message.toLowerCase();
  return code === 'PAIRING_REQUIRED'
    || message.includes('not_paired')
    || message.includes('pairing required');
}

function isFatalDeviceAuthError(error: GatewayRequestError): boolean {
  const code = error.code.toUpperCase();
  const message = error.message.toLowerCase();
  return code === 'DEVICE_AUTH_NONCE_MISMATCH'
    || code === 'DEVICE_AUTH_SIGNATURE_INVALID'
    || message.includes('device nonce mismatch')
    || message.includes('device signature invalid');
}

function isBootstrapAuthSchemaRejection(error: GatewayRequestError): boolean {
  const code = error.code.toUpperCase();
  const message = error.message.toLowerCase();
  return (code === 'INVALID_REQUEST' || code === 'BAD_REQUEST')
    && message.includes('bootstraptoken')
    && (message.includes('unexpected') || message.includes('invalid connect'));
}

function closeErrorCode(code: number | undefined): string {
  if (code === 1009) return 'frame_too_large';
  if (code === 4008) return 'rate_limited';
  if (code === 4011) return 'gateway_offline';
  if (code === 4012) return 'reconnect_required';
  return 'connection_closed';
}

function readPositiveNumber(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
