import type { ConnectionRecord, SessionUpdate } from '@clawket/agent-protocol';
import openClawFixture from '../../../../../../tests/compat/fixtures/v1/relay-openclaw/openclaw-v1.json';
import { GatewayClient } from '../../protocol';
import { WEB_SOCKET_CONNECTING, WEB_SOCKET_OPEN, type WebSocketLike } from '../../transports';
import { OPENCLAW_GATEWAY_PROTOCOL_PROFILE } from '../gateway-profiles';
import { OpenClawAdapter } from '../openclaw';

/*
 * The real adapter and client over a socket that plays an OpenClaw Gateway.
 */
type Request = { method: string; params: unknown };

/** An error reply with the Gateway's own reason. */
export class Refusal {
  public readonly error: object;
  constructor(reason: string) {
    this.error = { code: 'INVALID_REQUEST', message: reason.toLowerCase().replace(/_/g, ' '), details: { reason } };
  }
}

class GatewaySocket implements WebSocketLike {
  public readyState = WEB_SOCKET_CONNECTING;
  public onopen: WebSocketLike['onopen'] = null;
  public onmessage: WebSocketLike['onmessage'] = null;
  public onerror: WebSocketLike['onerror'] = null;
  public onclose: WebSocketLike['onclose'] = null;

  constructor(private readonly answer: (request: Request) => unknown) {}

  public open(): void {
    this.readyState = WEB_SOCKET_OPEN;
    this.onopen?.();
    this.receive(openClawFixture.frames.find(({ label }) => label === 'connect-start.challenge')!.payload);
  }

  public receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  public send(data: unknown): void {
    if (typeof data !== 'string' || !data.startsWith('{')) return;
    const { id, method, params } = JSON.parse(data) as Request & { id: string };
    void Promise.resolve(this.answer({ method, params })).then((reply) => this.receive({
      type: 'res', id, ...(reply instanceof Refusal ? { ok: false, error: reply.error } : { ok: true, payload: reply }),
    }));
  }

  public close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

export const openClawRecord: ConnectionRecord = {
  id: 'openclaw-fixture', backendKind: 'openclaw', transportKind: 'local', label: 'OpenClaw', createdAt: 1, url: 'ws://127.0.0.1:18789/ws',
};
const connected: OpenClawAdapter[] = [];

/** `replies` may be changed at any time; a function answers each request anew, and may answer late. */
export async function connectOpenClaw(methods: string[], replies: Record<string, unknown> = {}) {
  let supported = methods;
  let socket!: GatewaySocket;
  const requests: Request[] = [];
  const gateway = new GatewayClient({
    profile: OPENCLAW_GATEWAY_PROTOCOL_PROFILE,
    identityProvider: async () => ({ deviceId: 'device', publicKeyHex: '00'.repeat(32), secretKeyHex: '11'.repeat(64), createdAt: '2026-12-25T00:00:00.000Z' }),
    credentialStore: { getDeviceTokenRecord: async () => null, setDeviceTokenRecord: async () => undefined, deleteDeviceToken: async () => undefined },
    webSocketFactory: () => {
      socket = new GatewaySocket(({ method, params }) => {
        if (method === 'connect') return { server: { version: '2026.10.2' }, features: { methods: supported } };
        requests.push({ method, params });
        const reply = replies[method];
        return (typeof reply === 'function' ? reply(params) : reply) ?? {};
      });
      setTimeout(() => socket.open(), 0);
      return socket;
    },
  });
  const adapter = new OpenClawAdapter(openClawRecord, { gateway, historyCache: null });
  connected.push(adapter);
  await adapter.connect();
  const updates: SessionUpdate[] = [];
  adapter.on('update', (update) => updates.push(update));
  return {
    adapter,
    updates,
    requests,
    replies,
    event: (event: string, payload: unknown) => socket.receive({ type: 'event', event, payload }),
    drop: () => socket.close(1006, 'lost'),
    reconnectWith: async (next: string[]) => { supported = next; await adapter.connect(); },
  };
}

export function disconnectOpenClaw(): void {
  for (const adapter of connected.splice(0)) adapter.disconnect();
}
