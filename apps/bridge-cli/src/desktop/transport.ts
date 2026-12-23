import { randomUUID } from 'node:crypto';
import { sendRefusal, WEBSOCKET_FRAME_LIMIT_BYTES, type SendRefusal } from '@clawket/bridge-runtime';
import WebSocket from 'ws';
import type { AgentBackend } from '../agent-inventory.js';

export type Backend = AgentBackend | 'hermes' | 'openclaw';
export type Frame = { type: 'event'; event: string; payload?: unknown };
export type Issue = 'closed' | 'stopped' | 'unverified' | 'unavailable' | 'unsupported'
  | 'update_required' | 'sign_in_required' | 'project_required' | 'project_unavailable'
  | 'pairing_unavailable' | 'busy' | 'timeout' | 'disconnected' | 'frame_too_large'
  | 'in_use' | 'request_failed' | 'approval_required' | SendRefusal;

export class DesktopError extends Error {
  constructor(readonly code: Issue) { super(code); }
}

export function issue(error: unknown, fallback: Issue = 'unavailable'): Issue {
  return error instanceof DesktopError ? error.code : fallback;
}

type Payload = Record<string, unknown>;
type Pending = (error: DesktopError | null, value?: unknown) => void;
type Request = { method: string; settle: Pending };
export type Endpoint = { url: string; token: string; challenge?: (payload: Payload) => object };

/** Keep auth, liveness, and all request IDs tied to this exact socket generation. */
export class LocalBridge {
  private readonly socket: WebSocket;
  private readonly pending = new Map<string, Request>();
  private handshake?: Pending;
  private authenticated = false;
  private dead = false;
  private verifiedAt = 0;
  private signIn = false;

  constructor(private readonly backend: Backend, private readonly endpoint: Endpoint,
    private readonly onEvent: (event: Frame) => void, private readonly onDisconnect?: () => void) {
    this.socket = new WebSocket(endpoint.url, {
      maxPayload: WEBSOCKET_FRAME_LIMIT_BYTES, handshakeTimeout: 3500, followRedirects: false,
    });
    this.socket.on('error', error => this.close((error as NodeJS.ErrnoException).code === 'ECONNREFUSED'
      && !this.authenticated ? 'stopped' : 'unverified'));
    this.socket.on('close', code => this.close(code === 1009 ? 'frame_too_large'
      : this.authenticated ? 'disconnected' : 'unverified'));
    this.socket.on('message', raw => this.receive(raw));
  }

  get ready(): boolean { return this.authenticated && !this.dead && this.socket.readyState === WebSocket.OPEN; }
  get issue(): Issue | undefined { return this.signIn ? 'sign_in_required' : undefined; }

  async open(): Promise<void> {
    try {
      const first = await new Promise<Payload>((resolve, reject) => {
        const timer = setTimeout(() => this.close('timeout'), 8000);
        this.handshake = (error, value) => {
          clearTimeout(timer);
          this.handshake = undefined;
          error ? reject(error) : resolve(value as Payload);
        };
        if (this.backend !== 'openclaw' && this.backend !== 'hermes') {
          this.socket.once('open', () => this.handshake?.(null, {}));
        }
      });
      if (this.backend === 'hermes') {
        if (first.mode !== 'hermes') throw new DesktopError('unverified');
        this.verify(await this.send('health', {}, 8000));
      } else {
        const params = this.endpoint.challenge?.(first) ?? { token: this.endpoint.token };
        const payload = await this.send('connect', params, 15000);
        if (this.backend === 'openclaw') {
          if ((payload as Payload)?.type !== 'hello-ok') throw new DesktopError('unverified');
          this.verifiedAt = Date.now();
        } else this.verify(payload);
      }
      if (this.dead) throw new DesktopError('disconnected');
      this.authenticated = true;
    } catch (error) {
      this.close();
      throw new DesktopError(issue(error, 'unverified'));
    }
  }

  private verify(value: unknown): void {
    const health = value as Payload;
    if (this.backend === 'hermes') {
      if (health?.hermesApiReachable !== true || health.status !== 'ok') throw new DesktopError('unavailable');
    } else if (this.backend !== 'openclaw' && health?.backend !== this.backend) {
      throw new DesktopError('unverified');
    }
    this.signIn = health?.modelReady === false || health?.signIn === 'signed-out';
    this.verifiedAt = Date.now();
  }

  async check(): Promise<void> {
    if (!this.ready) throw new DesktopError('disconnected');
    if (Date.now() - this.verifiedAt < 20000) return;
    try { this.verify(await this.send('health', {}, 8000, true)); }
    catch (error) {
      // A probe rejected by local admission has not gone on the wire.
      // Keep the socket, but do not advance verifiedAt or authorize work.
      if (this.ready && (issue(error) === 'busy' || issue(error) === 'frame_too_large')) {
        throw new DesktopError('busy');
      }
      this.close();
      throw error;
    }
  }

  private receive(raw: WebSocket.RawData): void {
    if (this.dead) return;
    let frame;
    try { frame = JSON.parse(raw.toString()); } catch { return; }
    if (frame?.type === 'event' && typeof frame.event === 'string') {
      if (this.handshake && (this.backend === 'openclaw' && frame.event === 'connect.challenge'
        || this.backend === 'hermes' && frame.event === 'health')) {
        this.handshake(null, frame.payload ?? {});
      } else if (this.authenticated && frame.event !== 'connect.challenge') {
        if (this.backend === 'hermes' && frame.event === 'health' && frame.payload?.hermesApiReachable === false) {
          this.close('unavailable');
          return;
        }
        this.onEvent(frame);
      }
      return;
    }
    if (frame?.type !== 'res' || typeof frame.id !== 'string') return;
    const request = this.pending.get(frame.id);
    if (!request) return;
    const { method, settle } = request;
    if (frame.ok === true) settle(null, frame.payload);
    else {
      // Native errors can contain paths, credentials or prompt text. Never forward them.
      const reason = String(frame.error?.message ?? '').slice(0, 512);
      // Only a coding Agent's own fixed sentence proves its send was never
      // dispatched. The loose categories below say nothing about delivery.
      const refused = method === 'chat.send' && (this.backend === 'codex' || this.backend === 'claude-code')
        ? sendRefusal(reason) : undefined;
      const code = refused ? refused : /in_use|held by|already in use/i.test(reason) ? 'in_use'
        : /pairing required|not paired/i.test(reason) ? 'approval_required'
        : /sign in|signed out|login required/i.test(reason) ? 'sign_in_required'
        : /unsupported|unknown method/i.test(reason) ? 'unsupported' : 'request_failed';
      settle(new DesktopError(code));
    }
  }

  async call(method: string, params: object = {}, timeout = 60000): Promise<unknown> {
    if (!this.ready) throw new DesktopError('disconnected');
    if (!method || /^(connect|bridge\.|clawket\.update|sessions\.releaseHolder)/.test(method)) {
      throw new DesktopError('unsupported');
    }
    return this.send(method, params, timeout);
  }

  private async send(method: string, params: object, timeout: number, probe = false): Promise<unknown> {
    if (this.dead || this.socket.readyState !== WebSocket.OPEN) throw new DesktopError('disconnected');
    // One reserved slot for the serialized health probe, never for a user RPC.
    if (this.pending.size >= (probe ? 16 : 15)) throw new DesktopError('busy');
    const id = randomUUID();
    const text = JSON.stringify({ type: 'req', id, method, params });
    if (Buffer.byteLength(text) + this.socket.bufferedAmount > WEBSOCKET_FRAME_LIMIT_BYTES) {
      throw new DesktopError('frame_too_large');
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.pending.get(id)?.settle(new DesktopError('timeout')), timeout);
      this.pending.set(id, { method, settle: (error, value) => {
        this.pending.delete(id);
        clearTimeout(timer);
        error ? reject(error) : resolve(value);
      } });
      this.socket.send(text, error => { if (error) this.close(); });
    });
  }

  close(reason: Issue = 'disconnected'): void {
    if (this.dead) return;
    this.dead = true;
    // Only a verified connection can own a temporary conversation grant.
    if (this.authenticated) this.onDisconnect?.();
    const error = new DesktopError(reason);
    this.handshake?.(error);
    for (const { settle } of this.pending.values()) settle(error);
    this.socket.terminate();
  }
}
