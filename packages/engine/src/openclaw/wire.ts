import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { TLSSocket } from 'node:tls';
import WebSocket from 'ws';
import { NoAnswer } from '../patience';
import type { Json } from '../store/files';
import type { Device } from './device';
import type { Gateway } from './local';
import { count, json, list, text } from './read';

/**
 * What the engine does there: read, write and answer; `pairing` counts the devices that wait for the user, and
 * `admin` is what a reset and stopping the run of somebody else take.
 */
const SCOPES = ['operator.read', 'operator.write', 'operator.approvals', 'operator.questions', 'operator.pairing', 'operator.admin'];
/** Older Gateways speak 3, current ones only 4. */
const PROTOCOL = { minProtocol: 3, maxProtocol: 4 };
const LARGEST_FRAME = 64 * 1024 * 1024;
const OPEN_LIMIT = 8_000;
const HANDSHAKE_LIMIT = 12_000;
const ANSWER_LIMIT = 30_000;
/** The Gateway says that it is there this often, unless it names another time. */
const TICK = 30_000;
/** Until the next try: twice as long each time, up to the last. Where only the user can help there is no hurry. */
const AGAIN = { first: 500, last: 30_000, denied: 10_000, auth: 30_000 };

export const LABEL_IN_USE = 'LABEL_IN_USE';

/** The Gateway answered with an error. Its sentence may name a path or an account, so only the code is kept. */
export class GatewayError extends Error {
  override readonly name = 'GatewayError';
  constructor(readonly code: string, readonly details: Json = {}, readonly retryAfter?: number) {
    super(code);
  }
}
/** Nothing was sent: there is no connection, or the Gateway would end it over a frame of this size. */
export class NotSent extends Error {
  override readonly name = 'NotSent';
  constructor(readonly why: 'offline' | 'size') {
    super(why);
  }
}
/** The connection ended before the answer came. Nobody knows what became of the request. */
export class Lost extends Error {
  override readonly name = 'Lost';
}

/**
 * Why there is no connection. `closed`: nothing listens. `starting`: it said that it is not ready yet. `denied`:
 * the user has to allow this device. `auth`: it does not take what its own settings say. `old`: no common protocol.
 */
export type Trouble = 'absent' | 'closed' | 'starting' | 'denied' | 'auth' | 'old' | 'failed';

export interface Hello {
  version?: string;
  has(method: string): boolean;
}
export interface Frame {
  event: string;
  payload?: unknown;
  /** Counts up by one on each connection. */
  seq?: unknown;
}

interface WireParts {
  gateway(): Gateway | undefined;
  device(): Device;
  version: string;
  platform?: NodeJS.Platform;
  opened(hello: Hello): void;
  heard(frame: Frame): void;
  /** Told once for each time that `opened` was told. */
  lost(): void;
  failed(trouble: Trouble): void;
}

interface Waiting {
  resolve(answer: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

function errorOf(value: unknown): GatewayError {
  const { code, details, message, retryAfterMs } = json(value);
  const more = json(details);
  // The one refusal that only its sentence tells from others.
  const known = /label already in use/i.test(text(message) ?? '') ? LABEL_IN_USE : undefined;
  return new GatewayError(known ?? text(more.code) ?? text(code) ?? 'unknown', more, count(retryAfterMs));
}

function troubleOf(error: unknown): Trouble {
  if (!(error instanceof GatewayError)) return 'closed';
  if (error.details.reason === 'startup-sidecars' || error.code === 'UNAVAILABLE') return 'starting';
  if (error.code === 'PAIRING_REQUIRED' || error.code === 'NOT_PAIRED') return 'denied';
  if (error.code === 'PROTOCOL_MISMATCH' || error.code === 'CLIENT_VERSION_MISMATCH') return 'old';
  return /^(?:AUTH|DEVICE_|OPERATOR_ACCESS|UNAUTHORIZED|FORBIDDEN)/.test(error.code) ? 'auth' : 'failed';
}

const PLATFORMS: Partial<Record<NodeJS.Platform, [platform: string, family: string]>> = {
  darwin: ['macos', 'Mac'], win32: ['windows', 'Windows'], linux: ['linux', 'Linux'],
};

/** The Gateway signs its certificate itself, so it is compared with the one that is known. */
export const hasCertificate = (socket: TLSSocket, certificate: string): boolean =>
  socket.getPeerCertificate().fingerprint256?.replace(/:/g, '').toLowerCase() === certificate.toLowerCase();

/** The connection to the Gateway of this computer. It comes back by itself until `close`. */
export class Wire {
  private socket?: WebSocket;
  private hello?: Hello;
  private readonly waiting = new Map<string, Waiting>();
  private again?: NodeJS.Timeout;
  private tries = 0;
  private triedAt = 0;
  private isClosed = false;
  private largest = Infinity;

  constructor(private readonly parts: WireParts) {}

  get endpoint(): string | undefined {
    return this.isOpen ? this.socket?.url : undefined;
  }

  get isOpen(): boolean {
    return this.hello !== undefined;
  }

  has(method: string): boolean {
    return this.hello?.has(method) === true;
  }

  /** Someone wants to know. A try that waits for its time begins now, unless there has just been one. */
  look(): void {
    if (this.isClosed || this.socket || Date.now() - this.triedAt < AGAIN.denied) return;
    this.open();
  }

  /** Rejects with `NotSent`, `GatewayError`, `Lost` or `NoAnswer`. */
  async request(method: string, params: object = {}, limit = ANSWER_LIMIT): Promise<Json> {
    if (!this.hello) throw new NotSent('offline');
    return json(await this.ask(method, params, limit));
  }

  /** For the few methods that answer with a bare list. */
  async rows(method: string): Promise<unknown[]> {
    if (!this.hello) throw new NotSent('offline');
    return list(await this.ask(method, {}, ANSWER_LIMIT));
  }

  open(): void {
    clearTimeout(this.again);
    if (this.isClosed || this.socket) return;
    this.triedAt = Date.now();
    let gateway: Gateway | undefined;
    let device: Device;
    try {
      gateway = this.parts.gateway();
      if (!gateway) return this.fail('absent');
      device = this.parts.device();
      if (gateway.certificate === null) return this.fail('failed');
    } catch {
      return this.fail('failed');
    }
    this.connect(gateway, device);
  }

  private connect(gateway: Gateway, device: Device): void {
    const { certificate, url } = gateway;
    const socket = new WebSocket(url, {
      maxPayload: LARGEST_FRAME,
      handshakeTimeout: OPEN_LIMIT,
      perMessageDeflate: false,
      // It is compared below.
      ...(certificate ? { rejectUnauthorized: false } : {}),
    });
    this.socket = socket;
    let trouble: Trouble = 'closed';
    let pause: number | undefined;
    let seen = Date.now();
    let pulse: NodeJS.Timeout | undefined;
    const limit = setTimeout(() => socket.terminate(), HANDSHAKE_LIMIT);
    socket.on('upgrade', (response: IncomingMessage) => {
      if (!certificate || hasCertificate(response.socket as TLSSocket, certificate)) return;
      trouble = 'failed';
      socket.terminate();
    });
    // `close` follows every error.
    socket.on('error', () => {});
    socket.on('message', (data) => {
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
      seen = Date.now();
      let frame: Json;
      try {
        frame = json(JSON.parse(String(data)));
      } catch {
        return;
      }
      if (frame.type === 'res') return this.answered(frame);
      if (frame.type !== 'event' || typeof frame.event !== 'string') return;
      if (frame.event !== 'connect.challenge') {
        try {
          if (this.hello) this.parts.heard({ event: frame.event, payload: frame.payload, seq: frame.seq });
        } catch {
          // Another program wrote it, and one that nobody understands must not end the runs of every Agent.
        }
        return;
      }
      if (this.hello) return;
      this.introduce(gateway, device, json(frame.payload)).then((hello) => {
        clearTimeout(limit);
        const every = count(json(hello.policy).tickIntervalMs) ?? TICK;
        pulse = setInterval(() => {
          if (Date.now() - seen > every * 3) socket.terminate();
        }, every);
        this.tries = 0;
        this.largest = count(json(hello.policy).maxPayload) ?? Infinity;
        const methods = new Set(list(json(hello.features).methods));
        this.hello = { version: text(json(hello.server).version), has: (method) => methods.has(method) };
        this.parts.opened(this.hello);
      }).catch((error: unknown) => {
        trouble = troubleOf(error);
        pause = error instanceof GatewayError ? error.retryAfter : undefined;
        socket.terminate();
      });
    });
    socket.on('close', () => {
      clearTimeout(limit);
      clearInterval(pulse);
      if (this.socket === socket) this.ended(trouble, pause);
    });
  }

  /** The Gateway proves nothing here, so only the one on this computer is ever asked. */
  private introduce({ auth }: Gateway, device: Device, { nonce, ts }: Json): Promise<Json> {
    if (typeof nonce !== 'string' || !Number.isSafeInteger(ts)) return Promise.reject(new GatewayError('challenge'));
    const [platform, deviceFamily] = PLATFORMS[this.parts.platform ?? process.platform] ?? ['linux', 'Linux'];
    const client = { id: 'gateway-client', displayName: 'Clawket', version: this.parts.version, platform, mode: 'ui', deviceFamily };
    const proof = [
      'v3', device.id, client.id, client.mode, 'operator', SCOPES.join(','), String(ts),
      auth.token ?? '', nonce, platform, deviceFamily.toLowerCase(),
    ].join('|');
    return this.ask('connect', {
      ...PROTOCOL,
      client,
      caps: ['tool-events', 'approvals', 'exec-approvals', 'plugin-approvals'],
      commands: [],
      role: 'operator',
      scopes: SCOPES,
      auth,
      device: { id: device.id, publicKey: device.publicKey, signature: device.sign(proof), signedAt: ts, nonce },
    }, HANDSHAKE_LIMIT).then(json);
  }

  private ask(method: string, params: object, limit: number): Promise<unknown> {
    const { socket } = this;
    if (socket?.readyState !== WebSocket.OPEN) return Promise.reject(new NotSent('offline'));
    const id = randomUUID();
    const frame = JSON.stringify({ type: 'req', id, method, params });
    if (Buffer.byteLength(frame) > this.largest) return Promise.reject(new NotSent('size'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new NoAnswer());
      }, limit);
      this.waiting.set(id, { resolve, reject, timer });
      socket.send(frame);
    });
  }

  private answered({ error, id, ok, payload }: Json): void {
    const waiting = this.waiting.get(String(id));
    if (!waiting) return;
    this.waiting.delete(String(id));
    clearTimeout(waiting.timer);
    if (ok === true) waiting.resolve(payload);
    else waiting.reject(errorOf(error));
  }

  private ended(trouble: Trouble, pause?: number): void {
    const wasOpen = this.hello !== undefined;
    this.socket = undefined;
    this.hello = undefined;
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const { reject, timer } of waiting) {
      clearTimeout(timer);
      reject(new Lost());
    }
    if (this.isClosed) return;
    if (wasOpen) this.parts.lost();
    this.fail(wasOpen ? 'starting' : trouble, pause);
  }

  private fail(trouble: Trouble, pause?: number): void {
    const wait = trouble === 'denied' || trouble === 'auth' ? AGAIN[trouble] : Math.min(AGAIN.last, AGAIN.first * 2 ** this.tries);
    this.tries += 1;
    this.again = setTimeout(() => this.open(), Math.min(AGAIN.last, Math.max(wait, pause ?? 0)));
    this.parts.failed(trouble);
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.again);
    this.socket?.terminate();
  }
}
