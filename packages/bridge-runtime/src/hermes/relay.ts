import { RelayOwnerCadence, relayOwnerClientCount } from '../relay-owner-cadence.js';
import { relayNetworkOptions } from '../relay-network.js';
import { RelayRegistration } from '../relay-identity.js';
import { advertiseRelayOwnerPong, RelayOwnerPong } from '../relay-owner-pong.js';
import { advertiseRelayTransfer } from '../relay-transfer-lease.js';
import WebSocket, { type RawData } from 'ws';
import { RelaySessionState } from '../relay-session.js';
import type { HermesRelayConfig } from '@clawket/bridge-core';
import {
  FRAME_TOO_LARGE_CLOSE_CODE,
  FRAME_TOO_LARGE_ERROR_CODE,
  getWebSocketFrameByteLength,
  isWebSocketMaxPayloadError,
  WEBSOCKET_FRAME_LIMIT_BYTES,
  type WebSocketFrameData,
} from '../frame-limit.js';

const RELAY_CONTROL_PREFIX = '__clawket_relay_control__:';
const BRIDGE_HEALTH_METHOD = 'health';
const BRIDGE_HEALTH_PARAMS = {};
const DEFAULT_BRIDGE_HEALTH_PROBE_TIMEOUT_MS = 10_000;
const DEFAULT_BRIDGE_HEALTH_PROBE_INTERVAL_MS = 15_000;
const DEFAULT_BRIDGE_STATUS_POLL_INTERVAL_MS = 90_000;
const RELAY_STABILITY_RESET_MS = 30_000;
const TRACEABLE_RELAY_METHODS = new Set([
  'health',
  'sessions.list',
  'chat.history',
  'last-heartbeat',
  'model.current',
  'models.list',
  'agent.identity.get',
  'agents.list',
]);

export type HermesRelayRuntimeSnapshot = {
  running: boolean;
  relayConnected: boolean;
  bridgeConnected: boolean;
  bridgeId: string;
  instanceId: string;
  relayUrl: string;
  bridgeUrl: string;
  lastError: string | null;
  lastUpdatedMs: number;
};

export type HermesRelayRuntimeOptions = {
  config: HermesRelayConfig;
  bridgeUrl: string;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  bridgeStatusPollIntervalMs?: number;
  bridgeHealthProbeIntervalMs?: number;
  bridgeHealthProbeTimeoutMs?: number;
  relayPingIntervalMs?: number;
  relayPongTimeoutMs?: number;
  createWebSocket?: (url: string, options?: HermesSocketConnectOptions) => WebSocket;
  fetchImpl?: typeof fetch;
  onStatus?: (snapshot: HermesRelayRuntimeSnapshot) => void;
  onLog?: (line: string) => void;
};

type HermesSocketConnectOptions = {
  agent?: WebSocket.ClientOptions['agent'];
  handshakeTimeout?: number;
  headers?: Record<string, string>;
  maxPayload?: number;
};

export class HermesRelayRuntime {
  private readonly relayNetwork = relayNetworkOptions();
  private relaySocket: WebSocket | null = null;
  private bridgeSocket: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private bridgeReconnectTimer: NodeJS.Timeout | null = null;
  private bridgeStatusTimer: NodeJS.Timeout | null = null;
  private bridgeHealthProbeTimer: NodeJS.Timeout | null = null;
  private relayStabilityTimer: NodeJS.Timeout | null = null;
  private relayPingTimer: RelayOwnerCadence | null = null;
  private pendingRelayPing: { nonce: string; timeout: NodeJS.Timeout | null } | null = null;
  private ownerPong: RelayOwnerPong | null = null;
  private relayPingSeq = 0;
  private readonly relaySession = new RelaySessionState();
  private readonly bridgeSession = new RelaySessionState();
  private relayAttempt = 0;
  private bridgeAttempt = 0;
  private stopped = true;
  private bridgeStatusProbe: AbortController | null = null;
  private readonly pendingBridgeMessages: Array<{ text?: string; data?: Buffer; source: WebSocket; bytes: number }> = [];
  private pendingBridgeBytes = 0;
  private bridgeHealthProbeSeq = 0;
  private relayMessageSeq = 0;
  private relayActivityAfterOpen = false;
  private relayClientCount: number | null = null;
  private readonly registration = new RelayRegistration('hermes', line => this.log(line));
  private pendingBridgeHealthProbe:
    | {
      id: string;
      timeout: NodeJS.Timeout;
    }
    | null = null;
  private readonly snapshot: HermesRelayRuntimeSnapshot;

  constructor(private readonly options: HermesRelayRuntimeOptions) {
    this.snapshot = {
      running: false,
      relayConnected: false,
      bridgeConnected: false,
      bridgeId: options.config.bridgeId,
      instanceId: options.config.instanceId,
      relayUrl: options.config.relayUrl,
      bridgeUrl: options.bridgeUrl,
      lastError: null,
      lastUpdatedMs: Date.now(),
    };
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.updateSnapshot({ running: true, bridgeUrl: this.options.bridgeUrl });
    this.log(`hermes relay runtime starting bridgeId=${this.options.config.bridgeId}`);
    this.connectRelay();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearRelayPing();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.bridgeReconnectTimer) clearTimeout(this.bridgeReconnectTimer);
    if (this.bridgeStatusTimer) clearTimeout(this.bridgeStatusTimer);
    if (this.bridgeHealthProbeTimer) clearTimeout(this.bridgeHealthProbeTimer);
    if (this.relayStabilityTimer) clearTimeout(this.relayStabilityTimer);
    this.reconnectTimer = null;
    this.bridgeReconnectTimer = null;
    this.bridgeStatusTimer = null;
    this.bridgeHealthProbeTimer = null;
    this.relayStabilityTimer = null;
    this.clearBridgeStatusProbe();
    this.clearPendingBridgeHealthProbe();
    this.relaySocket?.close();
    this.bridgeSocket?.close();
    this.relaySocket = null;
    this.bridgeSocket = null;
    this.clearPendingBridgeMessages();
    this.updateSnapshot({
      running: false,
      relayConnected: false,
      bridgeConnected: false,
      lastError: null,
    });
  }

  getSnapshot(): HermesRelayRuntimeSnapshot {
    return { ...this.snapshot };
  }

  private connectRelay(): void {
    if (this.stopped || this.relaySocket?.readyState === WebSocket.OPEN || this.relaySocket?.readyState === WebSocket.CONNECTING) {
      return;
    }
    const attempt = this.relaySession.beginConnectAttempt();
    this.clearPendingBridgeMessages();
    this.relayAttempt = attempt;
    const relay = this.createWebSocket(buildHermesRelayWsUrl(this.options.config), {
      ...this.relayNetwork,
      headers: buildHermesRelayWsHeaders(this.options.config),
    });
    this.relaySocket = relay;
    this.ownerPong = new RelayOwnerPong({
      timeoutMs: this.options.relayPongTimeoutMs,
      send: frame => { if (this.relaySocket === relay && !this.stopped) this.sendFrame(relay, frame, 'relay_out'); },
      onConfirmed: () => {
        if (this.relaySocket !== relay || this.stopped) return;
        if (this.pendingRelayPing?.timeout) clearTimeout(this.pendingRelayPing.timeout);
        this.pendingRelayPing = null;
        this.scheduleRelayPing(relay);
      },
      onTimeout: () => {
        if (this.relaySocket !== relay || this.stopped) return;
        const maximumRetryDelayMs = this.ownerPong?.takeReconnectDelay(Infinity, 1006);
        this.recycleRelaySocket('relay transport pong timed out', maximumRetryDelayMs);
        relay.terminate();
      },
      log: line => this.log(line),
    });
    this.relayPingTimer = new RelayOwnerCadence({ idleIntervalMs: this.options.relayPingIntervalMs ?? 15_000,
      negotiated: () => this.ownerPong?.negotiated === true, repeat: false,
      onTick: () => this.sendRelayPing(relay),
    });
    this.log(`relay connect attempt=${attempt}`);

    relay.once('open', () => {
      if (this.stopped || this.relaySocket !== relay) {
        relay.close();
        return;
      }
      this.updateSnapshot({ relayConnected: true, lastError: null });
      this.relayActivityAfterOpen = false;
      this.relayClientCount = null;
      this.registration.recognized();
      this.log(`relay connected attempt=${attempt}`);
      this.scheduleRelayStabilityReset(relay);
      this.scheduleRelayPing(relay);
      this.connectBridge();
      this.scheduleBridgeStatusProbe();
      this.scheduleBridgeHealthProbe();
    });

    relay.on('pong', (data: Buffer) => {
      if (this.relaySocket !== relay || data.toString() !== this.pendingRelayPing?.nonce) return;
      if (this.ownerPong && !this.ownerPong.confirmTransportPong(data.toString())) return;
      if (this.pendingRelayPing.timeout) clearTimeout(this.pendingRelayPing.timeout);
      this.pendingRelayPing = null;
      this.scheduleRelayPing(relay);
    });

    relay.on('message', (data: RawData, isBinary: boolean) => {
      if (this.relaySocket !== relay || this.stopped) return;
      this.ownerPong?.noteFrameReceived(getWebSocketFrameByteLength(data));
      this.handleRelayMessage(data, isBinary);
    });

    relay.once('error', (error) => {
      if (isWebSocketMaxPayloadError(error)) {
        this.log(
          `relay_in rejected code=${FRAME_TOO_LARGE_ERROR_CODE} ` +
          `limit=${WEBSOCKET_FRAME_LIMIT_BYTES} source=ws_max_payload`,
        );
        return;
      }
      const status = /^Unexpected server response: (\d{3})$/.exec(error.message)?.[1];
      if (status) this.registration.upgradeRefused(Number(status));
      this.log(`relay error: ${String(error)}`);
    });

    relay.once('close', (code, reason) => {
      if (this.relaySocket !== relay) {
        return;
      }
      this.relaySocket = null;
      this.clearPendingBridgeMessages();
      // The Relay deliberately elected a different socket for this owner.
      // Retrying this connection would evict that winner again, allowing two
      // runtimes with the same persisted instanceId to fight indefinitely.
      // Other 4010 reasons are recoverable; never classify by code alone.
      if ((code === 4010 && reason.toString() === 'duplicate_socket')
        || (code === 4001 && reason.toString() === 'replaced_by_new_bridge')) {
        void this.stop();
        const message = 'Relay ownership moved to another Hermes relay runtime. Stop duplicate instances before restarting this runtime.';
        this.updateSnapshot({ lastError: message });
        this.log(message);
        return;
      }
      const maximumRetryDelayMs = this.ownerPong?.takeReconnectDelay(Infinity, code);
      this.clearRelayPing();
      this.clearRelayStabilityReset();
      this.updateSnapshot({
        relayConnected: false,
        bridgeConnected: false,
        lastError: code === 1000 ? null : `relay closed: ${reason.toString() || code}`,
      });
      this.log(`relay disconnected code=${code} reason=${reason.toString() || '<none>'}`);
      if (this.bridgeSocket) {
        this.bridgeSocket.close();
        this.bridgeSocket = null;
      }
      this.clearBridgeStatusProbe();
      this.clearBridgeHealthProbeSchedule();
      this.clearPendingBridgeHealthProbe();
      this.scheduleRelayReconnect(maximumRetryDelayMs);
    });
  }

  private connectBridge(): void {
    if (this.stopped || !this.isRelayOpen()) return;
    if (this.bridgeSocket?.readyState === WebSocket.OPEN || this.bridgeSocket?.readyState === WebSocket.CONNECTING) {
      return;
    }
    const attempt = this.bridgeSession.beginConnectAttempt();
    this.bridgeAttempt = attempt;
    const bridge = this.createWebSocket(this.options.bridgeUrl);
    this.bridgeSocket = bridge;
    this.log(`bridge connect attempt=${attempt}`);

    bridge.once('open', () => {
      if (this.stopped || this.bridgeSocket !== bridge) {
        bridge.close();
        return;
      }
      this.updateSnapshot({ bridgeConnected: true, lastError: null });
      this.log(`bridge connected attempt=${attempt}`);
      this.flushPendingBridgeMessages();
      this.scheduleBridgeStatusProbe();
      this.scheduleBridgeHealthProbe();
    });

    bridge.on('message', (data: RawData, isBinary: boolean) => {
      if (this.stopped || this.bridgeSocket !== bridge) return;
      this.handleBridgeMessage(data, isBinary);
    });

    bridge.once('error', (error) => {
      if (isWebSocketMaxPayloadError(error)) {
        this.log(
          `bridge_in rejected code=${FRAME_TOO_LARGE_ERROR_CODE} ` +
          `limit=${WEBSOCKET_FRAME_LIMIT_BYTES} source=ws_max_payload`,
        );
        return;
      }
      this.log(`bridge error: ${String(error)}`);
    });

    bridge.once('close', (code, reason) => {
      if (this.bridgeSocket !== bridge) {
        return;
      }
      this.bridgeSocket = null;
      this.updateSnapshot({
        bridgeConnected: false,
        lastError: code === 1000 ? this.snapshot.lastError : `bridge closed: ${reason.toString() || code}`,
      });
      this.log(`bridge disconnected code=${code} reason=${reason.toString() || '<none>'}`);
      this.clearBridgeStatusProbe();
      this.clearBridgeHealthProbeSchedule();
      this.clearPendingBridgeHealthProbe();
      if (!this.stopped && this.isRelayOpen()) {
        this.scheduleBridgeReconnect();
      }
    });
  }

  private handleRelayMessage(data: RawData, isBinary: boolean): void {
    const relay = this.relaySocket;
    if (!relay || relay.readyState !== WebSocket.OPEN) return;
    if (relay && this.rejectOversizedFrame(relay, data, 'relay_in')) return;
    this.relayActivityAfterOpen = true;
    if (this.relaySession.confirmHealth()) {
      this.relayAttempt = 0;
      this.log('relay health confirmed; reconnect backoff reset');
    }
    if (isBinary) {
      this.forwardOrQueueBridgeMessage({ data: normalizeBinary(data) }, relay);
      return;
    }
    const text = normalizeText(data);
    if (text == null) return;
    this.traceRelayFrame('relay_in', text);
    if (text.startsWith(RELAY_CONTROL_PREFIX)) {
      this.handleRelayControl(text);
      return;
    }
    this.forwardOrQueueBridgeMessage({ text }, relay);
  }

  private handleRelayControl(text: string): void {
    try {
      const parsed = JSON.parse(text.slice(RELAY_CONTROL_PREFIX.length)) as { event?: unknown; ts?: unknown; count?: unknown };
      const consumed = this.ownerPong?.handleControl(parsed);
      this.relayPingTimer?.observe(parsed);
      if (consumed) return;
      const clientCount = relayOwnerClientCount(parsed);
      if (clientCount !== null) {
        this.relayClientCount = clientCount;
        if (clientCount > 0 && this.bridgeSocket?.readyState === WebSocket.OPEN) this.scheduleBridgeStatusProbe();
        return;
      }
      if (parsed?.event !== 'gateway_ping') {
        return;
      }
      const relay = this.relaySocket;
      if (!relay || relay.readyState !== WebSocket.OPEN) {
        return;
      }
      this.sendFrame(relay, `${RELAY_CONTROL_PREFIX}${JSON.stringify({
        type: 'control',
        event: 'gateway_pong',
        ts: typeof parsed.ts === 'number' ? parsed.ts : Date.now(),
      })}`, 'relay_out');
    } catch {
      // Ignore malformed control envelopes; normal relay traffic still flows.
    }
  }

  private handleBridgeMessage(data: RawData, isBinary: boolean): void {
    const bridge = this.bridgeSocket;
    if (bridge && this.rejectOversizedFrame(bridge, data, 'bridge_in')) return;
    this.bridgeSession.observeActivity();
    const relay = this.relaySocket;
    if (isBinary) {
      if (!relay || relay.readyState !== WebSocket.OPEN) return;
      this.sendFrame(relay, normalizeBinary(data), 'relay_out');
      return;
    }
    const text = normalizeText(data);
    if (text == null) return;
    this.traceRelayFrame('bridge_in', text);
    if (this.handleBridgeHealthProbeResponse(text)) {
      return;
    }
    // Local health stays active; don't wake the cloud for periodic snapshots
    // with no consumer. Unknown/legacy client presence keeps forwarding.
    if (this.relayClientCount === 0) {
      try {
        const frame = JSON.parse(text);
        if (frame?.type === 'event' && (frame.event === 'tick' || frame.event === 'health')) return;
      } catch { /* Preserve non-JSON frames. */ }
    }
    if (!relay || relay.readyState !== WebSocket.OPEN) return;
    this.sendFrame(relay, text, 'relay_out');
  }

  private forwardOrQueueBridgeMessage(message: { text?: string; data?: Buffer }, source: WebSocket): void {
    if (this.relaySocket !== source || source.readyState !== WebSocket.OPEN || this.stopped) return;
    const bridge = this.bridgeSocket;
    if (!bridge || bridge.readyState !== WebSocket.OPEN) {
      if (message.text !== undefined) {
        this.traceRelayFrame('bridge_queue', message.text);
      }
      if (this.relaySocket !== source || source.readyState !== WebSocket.OPEN || this.stopped) return;
      // Count UTF-8 wire bytes, including binary frames. Never silently drop
      // requests or carry them into a replacement cloud client generation.
      const bytes = getWebSocketFrameByteLength(message.text ?? message.data!);
      if (this.pendingBridgeMessages.length >= 256
        || this.pendingBridgeBytes + bytes > WEBSOCKET_FRAME_LIMIT_BYTES) {
        this.recycleRelaySocket('bridge_queue_capacity');
        return;
      }
      this.pendingBridgeMessages.push({ ...message, source, bytes });
      this.pendingBridgeBytes += bytes;
      this.connectBridge();
      return;
    }
    if (message.text !== undefined) {
      this.traceRelayFrame('bridge_send', message.text);
      if (this.relaySocket !== source || this.bridgeSocket !== bridge || this.stopped) return;
      this.sendFrame(bridge, message.text, 'bridge_out');
      return;
    }
    if (message.data) {
      this.sendFrame(bridge, message.data, 'bridge_out');
    }
  }

  private flushPendingBridgeMessages(): void {
    const bridge = this.bridgeSocket;
    const relay = this.relaySocket;
    if (!bridge || bridge.readyState !== WebSocket.OPEN) return;
    while (this.pendingBridgeMessages.length > 0) {
      const next = this.pendingBridgeMessages.shift();
      if (!next) break;
      this.pendingBridgeBytes -= next.bytes;
      if (next.source !== relay || this.relaySocket !== relay || relay?.readyState !== WebSocket.OPEN
        || this.bridgeSocket !== bridge || bridge.readyState !== WebSocket.OPEN || this.stopped) {
        this.clearPendingBridgeMessages();
        return;
      }
      if (next.text !== undefined) this.traceRelayFrame('bridge_flush', next.text);
      // Diagnostic callbacks are not allowed to revive a retired batch.
      if (this.relaySocket !== relay || this.bridgeSocket !== bridge || this.stopped) {
        // Replacement/stop already clears the retired queue. A synchronous
        // observer may have queued successor work; do not clear that batch.
        return;
      }
      try { this.sendFrame(bridge, next.text ?? next.data!, 'bridge_out'); }
      catch { this.recycleRelaySocket('bridge_queue_send_failed'); return; }
    }
  }

  private clearPendingBridgeMessages(): void {
    this.pendingBridgeMessages.length = 0;
    this.pendingBridgeBytes = 0;
  }

  private traceRelayFrame(direction: 'relay_in' | 'bridge_send' | 'bridge_queue' | 'bridge_flush' | 'bridge_in', text: string): void {
    const details = this.describeRelayFrame(text);
    if (!details) return;
    this.log(`[trace] ${direction} seq=${++this.relayMessageSeq} ${details}`);
  }

  private describeRelayFrame(text: string): string | null {
    if (text.startsWith(RELAY_CONTROL_PREFIX)) {
      try {
        const parsed = JSON.parse(text.slice(RELAY_CONTROL_PREFIX.length)) as { event?: unknown; type?: unknown };
        const event = typeof parsed?.event === 'string' ? parsed.event : 'unknown';
        return `controlEvent=${event}`;
      } catch {
        return 'controlEvent=invalid';
      }
    }

    try {
      const parsed = JSON.parse(text) as { type?: unknown; id?: unknown; method?: unknown; ok?: unknown };
      if (parsed?.type === 'req' && typeof parsed.method === 'string') {
        if (!TRACEABLE_RELAY_METHODS.has(parsed.method)) return null;
        return `frame=req id=${String(parsed.id ?? '')} method=${parsed.method}`;
      }
      if (parsed?.type === 'res' && typeof parsed.id === 'string') {
        return `frame=res id=${parsed.id} ok=${parsed.ok === true ? 'true' : 'false'}`;
      }
      return null;
    } catch {
      return null;
    }
  }

  private scheduleRelayReconnect(maximumDelayMs = Infinity): void {
    if (this.stopped || this.reconnectTimer) return;
    const baseDelayMs = this.options.reconnectBaseDelayMs ?? 1_000;
    const maxDelayMs = this.options.reconnectMaxDelayMs ?? 15_000;
    const delayMs = this.registration.retryDelayMs(Math.min(maximumDelayMs, Math.max(
      this.relaySession.reconnectDelayMs(baseDelayMs, maxDelayMs),
      computeBackoff(this.relayAttempt, baseDelayMs, maxDelayMs),
    )));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectRelay();
    }, delayMs);
  }

  private scheduleBridgeReconnect(): void {
    if (this.stopped || this.bridgeReconnectTimer) return;
    const delayMs = Math.max(
      this.bridgeSession.reconnectDelayMs(500, 5_000),
      computeBackoff(this.bridgeAttempt, 500, 5_000),
    );
    this.bridgeReconnectTimer = setTimeout(() => {
      this.bridgeReconnectTimer = null;
      this.connectBridge();
    }, delayMs);
  }

  private scheduleBridgeStatusProbe(): void {
    if (this.stopped || this.bridgeStatusTimer) return;
    const intervalMs = this.options.bridgeStatusPollIntervalMs ?? DEFAULT_BRIDGE_STATUS_POLL_INTERVAL_MS;
    this.bridgeStatusTimer = setTimeout(() => {
      this.bridgeStatusTimer = null;
      void this.runBridgeStatusProbe();
    }, intervalMs);
  }

  private clearBridgeStatusProbe(): void {
    if (this.bridgeStatusTimer) {
      clearTimeout(this.bridgeStatusTimer);
      this.bridgeStatusTimer = null;
    }
    this.bridgeStatusProbe?.abort();
    this.bridgeStatusProbe = null;
  }

  private scheduleBridgeHealthProbe(): void {
    if (this.stopped || this.bridgeHealthProbeTimer) return;
    const intervalMs = this.options.bridgeHealthProbeIntervalMs
      ?? this.options.bridgeStatusPollIntervalMs
      ?? DEFAULT_BRIDGE_HEALTH_PROBE_INTERVAL_MS;
    this.bridgeHealthProbeTimer = setTimeout(() => {
      this.bridgeHealthProbeTimer = null;
      this.runBridgeHealthProbe();
    }, intervalMs);
  }

  private clearBridgeHealthProbeSchedule(): void {
    if (this.bridgeHealthProbeTimer) {
      clearTimeout(this.bridgeHealthProbeTimer);
      this.bridgeHealthProbeTimer = null;
    }
  }

  private async runBridgeStatusProbe(): Promise<void> {
    if (this.stopped) return;
    if (!this.isRelayOpen() || this.bridgeSocket?.readyState !== WebSocket.OPEN) return;
    if (this.bridgeStatusProbe) return;
    // With no phone online nobody needs this check, and owner pong already proves the Relay
    // holds this socket. The next client_count above zero starts it again.
    if (this.relayClientCount === 0 && this.ownerPong?.negotiated) return;
    const relay = this.relaySocket;
    const probe = new AbortController();
    this.bridgeStatusProbe = probe;
    const timeout = setTimeout(() => probe.abort(), 10_000);
    try {
      const response = await (this.options.fetchImpl ?? fetch)(buildHermesRelayBridgeStatusUrl(this.options.config), {
        signal: probe.signal,
        headers: {
          authorization: `Bearer ${this.options.config.relaySecret}`,
          accept: 'application/json',
        },
      });
      if (probe.signal.aborted || this.stopped || this.relaySocket !== relay) return;
      if (!response.ok) {
        this.log(`bridge status probe failed status=${response.status}`);
      } else {
        const payload = await response.json() as { hasBridge?: boolean };
        if (probe.signal.aborted || this.stopped || this.relaySocket !== relay) return;
        if (payload?.hasBridge === false) {
          this.log('bridge status probe reported hasBridge=false; recycling relay socket');
          this.recycleRelaySocket('bridge status probe reported hasBridge=false');
          return;
        }
      }
    } catch (error) {
      if (!this.stopped && this.bridgeStatusProbe === probe) {
        this.log(probe.signal.aborted ? 'bridge status probe timed out' : `bridge status probe error: ${String(error)}`);
      }
    } finally {
      clearTimeout(timeout);
      if (this.bridgeStatusProbe === probe) {
        this.bridgeStatusProbe = null;
        this.scheduleBridgeStatusProbe();
      }
    }
  }

  private runBridgeHealthProbe(): void {
    if (this.stopped) return;
    const bridge = this.bridgeSocket;
    if (!this.isRelayOpen() || !bridge || bridge.readyState !== WebSocket.OPEN) return;
    if (this.pendingBridgeHealthProbe) return;

    const probeId = `bridge_probe_${Date.now()}_${++this.bridgeHealthProbeSeq}`;
    const timeoutMs = this.options.bridgeHealthProbeTimeoutMs ?? DEFAULT_BRIDGE_HEALTH_PROBE_TIMEOUT_MS;
    const timeout = setTimeout(() => {
      if (!this.pendingBridgeHealthProbe || this.pendingBridgeHealthProbe.id !== probeId) return;
      this.pendingBridgeHealthProbe = null;
      this.log(`bridge health probe timed out; restarting bridge socket`);
      try {
        bridge.close();
      } catch {
        // Ignore close errors; reconnect path below still applies.
      }
      this.bridgeSocket = null;
      this.updateSnapshot({
        bridgeConnected: false,
        lastError: 'bridge health probe timed out',
      });
      this.clearBridgeStatusProbe();
      this.clearBridgeHealthProbeSchedule();
      if (!this.stopped && this.isRelayOpen()) {
        this.scheduleBridgeReconnect();
      }
    }, timeoutMs);

    this.pendingBridgeHealthProbe = { id: probeId, timeout };
    try {
      this.sendFrame(bridge, JSON.stringify({
        type: 'req',
        id: probeId,
        method: BRIDGE_HEALTH_METHOD,
        params: BRIDGE_HEALTH_PARAMS,
      }), 'bridge_out');
    } catch (error) {
      this.clearPendingBridgeHealthProbe();
      this.log(`bridge health probe send failed: ${String(error)}`);
      try {
        bridge.close();
      } catch {
        // Ignore close errors; reconnect path below still applies.
      }
    } finally {
      this.scheduleBridgeHealthProbe();
    }
  }

  private handleBridgeHealthProbeResponse(text: string): boolean {
    const pending = this.pendingBridgeHealthProbe;
    if (!pending) return false;
    try {
      const parsed = JSON.parse(text) as { type?: unknown; id?: unknown; ok?: unknown };
      if (parsed?.type !== 'res' || parsed?.id !== pending.id) {
        return false;
      }
      if (parsed?.ok === false) {
        this.log('bridge health probe failed with an error response; restarting bridge socket');
        this.clearPendingBridgeHealthProbe();
        try {
          this.bridgeSocket?.close();
        } catch {
          // Ignore close errors; reconnect path below still applies.
        }
        return true;
      }
      this.clearPendingBridgeHealthProbe();
      this.bridgeSession.confirmHealth();
      this.bridgeAttempt = 0;
      return true;
    } catch {
      return false;
    }
  }

  private clearPendingBridgeHealthProbe(): void {
    if (!this.pendingBridgeHealthProbe) return;
    clearTimeout(this.pendingBridgeHealthProbe.timeout);
    this.pendingBridgeHealthProbe = null;
  }

  private recycleRelaySocket(reason: string, maximumRetryDelayMs = Infinity): void {
    const relay = this.relaySocket;
    if (!relay) return;

    this.relaySocket = null;
    this.clearPendingBridgeMessages();
    this.clearRelayPing();
    this.clearRelayStabilityReset();
    this.clearBridgeStatusProbe();
    this.clearPendingBridgeHealthProbe();
    this.updateSnapshot({
      relayConnected: false,
      bridgeConnected: this.bridgeSocket?.readyState === WebSocket.OPEN,
      lastError: reason,
    });

    try {
      relay.close();
    } catch {
      // Ignore close errors; we already detached the stale relay locally.
    }

    if (!this.stopped) {
      this.scheduleRelayReconnect(maximumRetryDelayMs);
    }
  }

  // Local Bridge probes cannot detect a half-open cloud socket. A transport
  // ping/pong keeps that leg live even when Relay application heartbeats sleep.
  // Pong proves transport reachability only; it must not mark the backend ready.
  private scheduleRelayPing(relay: WebSocket): void {
    if (this.stopped || this.relaySocket !== relay || this.pendingRelayPing) return;
    this.relayPingTimer?.schedule();
  }

  private sendRelayPing(relay: WebSocket): void {
    if (this.stopped || this.relaySocket !== relay || relay.readyState !== WebSocket.OPEN) return;
    const nonce = `clawket-${++this.relayPingSeq}`;
    const negotiated = this.ownerPong?.negotiated === true;
    const timeout = negotiated ? null : setTimeout(() => {
      if (this.relaySocket !== relay || this.pendingRelayPing?.nonce !== nonce) return;
      if (this.ownerPong?.request()) return;
      this.log('relay transport pong timed out; recycling cloud socket');
      this.recycleRelaySocket('relay transport pong timed out');
      // A half-open connection cannot complete a graceful close handshake.
      relay.terminate();
    }, this.options.relayPongTimeoutMs ?? 10_000);
    // A transfer check may already own this socket. Its confirmation schedules
    // the next ping; never dispatch an untracked protocol nonce.
    if (negotiated && !this.ownerPong!.startProtocolPing(this.options.relayPongTimeoutMs ?? 10_000, nonce)) return;
    this.pendingRelayPing = { nonce, timeout };
    try {
      relay.ping(nonce);
    } catch {
      this.recycleRelaySocket('relay transport ping failed');
      relay.terminate();
    }
  }

  private clearRelayPing(): void {
    this.ownerPong?.dispose();
    this.ownerPong = null;
    this.relayPingTimer?.dispose();
    if (this.pendingRelayPing?.timeout) clearTimeout(this.pendingRelayPing.timeout);
    this.relayPingTimer = null;
    this.pendingRelayPing = null;
  }

  private scheduleRelayStabilityReset(relay: WebSocket): void {
    this.clearRelayStabilityReset();
    this.relayStabilityTimer = setTimeout(() => {
      this.relayStabilityTimer = null;
      if (this.stopped || this.relaySocket !== relay || relay.readyState !== WebSocket.OPEN) return;
      if (!this.relayActivityAfterOpen) return;
      if (this.relaySession.confirmHealth()) {
        this.relayAttempt = 0;
        this.log('relay stable window reached; reconnect backoff reset');
      }
    }, RELAY_STABILITY_RESET_MS);
  }

  private clearRelayStabilityReset(): void {
    if (!this.relayStabilityTimer) return;
    clearTimeout(this.relayStabilityTimer);
    this.relayStabilityTimer = null;
  }

  private isRelayOpen(): boolean {
    return this.relaySocket?.readyState === WebSocket.OPEN;
  }

  private createWebSocket(url: string, options?: HermesSocketConnectOptions): WebSocket {
    const mergedOptions = {
      ...options,
      maxPayload: WEBSOCKET_FRAME_LIMIT_BYTES,
    };
    return this.options.createWebSocket
      ? this.options.createWebSocket(url, mergedOptions)
      : new WebSocket(url, mergedOptions);
  }

  private rejectOversizedFrame(
    socket: WebSocket,
    data: WebSocketFrameData,
    direction: string,
  ): boolean {
    const byteLength = getWebSocketFrameByteLength(data);
    if (byteLength <= WEBSOCKET_FRAME_LIMIT_BYTES) return false;
    this.log(
      `${direction} rejected code=${FRAME_TOO_LARGE_ERROR_CODE} ` +
      `bytes=${byteLength} limit=${WEBSOCKET_FRAME_LIMIT_BYTES}`,
    );
    socket.close(FRAME_TOO_LARGE_CLOSE_CODE, FRAME_TOO_LARGE_ERROR_CODE);
    return true;
  }

  private sendFrame(socket: WebSocket, data: WebSocketFrameData, direction: string): boolean {
    if (this.rejectOversizedFrame(socket, data, direction)) return false;
    socket.send(data as WebSocket.Data);
    if (socket === this.relaySocket) this.ownerPong?.noteTransfer(getWebSocketFrameByteLength(data));
    return true;
  }

  private updateSnapshot(patch: Partial<HermesRelayRuntimeSnapshot>): void {
    Object.assign(this.snapshot, patch, { lastUpdatedMs: Date.now() });
    this.options.onStatus?.(this.getSnapshot());
  }

  private log(line: string): void {
    this.options.onLog?.(line);
  }
}

export function buildHermesRelayWsUrl(config: HermesRelayConfig): string {
  const base = new URL(config.relayUrl);
  if (!base.pathname || base.pathname === '/') {
    base.pathname = '/ws';
  }
  base.searchParams.delete('token');
  base.searchParams.set('bridgeId', config.bridgeId);
  base.searchParams.set('role', 'gateway');
  base.searchParams.set('clientId', config.instanceId);
  advertiseRelayOwnerPong(base);
  advertiseRelayTransfer(base);
  return base.toString();
}

export function buildHermesRelayWsHeaders(config: Pick<HermesRelayConfig, 'relaySecret'>): Record<string, string> {
  return {
    Authorization: `Bearer ${config.relaySecret}`,
  };
}

function computeBackoff(attempt: number, base: number, max: number): number {
  return Math.min(max, base * Math.max(1, 2 ** Math.max(0, attempt - 1)));
}

function buildHermesRelayBridgeStatusUrl(config: HermesRelayConfig): string {
  const url = new URL(config.relayUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/v1/internal/hermes/bridge-status';
  url.search = '';
  url.hash = '';
  url.searchParams.set('bridgeId', config.bridgeId);
  return url.toString();
}

function normalizeText(data: RawData): string | null {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return null;
}

function normalizeBinary(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}
