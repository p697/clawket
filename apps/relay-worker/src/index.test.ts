import { describe, expect, it, vi } from 'vitest';
import relayWorker, { __testing, RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom, DeepSeekHarnessRelayRoom } from './index';
import { resolveClientLabelFromToken } from './relay/auth';
import { authorizeRelayToken } from './relay/auth';
import { issuePairingRelayTicket } from '@clawket/shared';
import { isRelayFrameTooLarge } from './relay/frames';
import { RELAY_FRAME_MAX_BYTES, SOCKET_CLOSE_CODES, type SocketAttachment } from './relay/types';

class MemoryKV {
  private map = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }

  async put(key: string, value: string, _options?: unknown): Promise<void> {
    this.map.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.map.delete(key);
  }

  async list(options?: { prefix?: string; limit?: number }): Promise<{ keys: Array<{ name: string }> }> {
    const prefix = options?.prefix ?? '';
    const limit = options?.limit ?? Number.POSITIVE_INFINITY;
    return {
      keys: Array.from(this.map.keys())
        .filter((key) => key.startsWith(prefix))
        .sort()
        .slice(0, limit)
        .map((name) => ({ name })),
    };
  }
}

class FakeStorage {
  alarmAt: number | null = null;
  private readonly map = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }

  async put(key: string, value: unknown): Promise<void> {
    this.map.set(key, value);
  }

  async list<T>(options?: { prefix?: string; reverse?: boolean; limit?: number }): Promise<Map<string, T>> {
    const prefix = options?.prefix ?? '';
    const reverse = options?.reverse ?? false;
    const limit = options?.limit ?? Number.POSITIVE_INFINITY;
    const entries = Array.from(this.map.entries())
      .filter(([key]) => key.startsWith(prefix))
      .sort(([left], [right]) => left.localeCompare(right));
    if (reverse) entries.reverse();
    return new Map(entries.slice(0, limit) as Array<[string, T]>);
  }

  async delete(key: string | string[]): Promise<number> {
    const keys = Array.isArray(key) ? key : [key];
    let deleted = 0;
    for (const item of keys) {
      if (this.map.delete(item)) deleted += 1;
    }
    return deleted;
  }

  async getAlarm(): Promise<number | null> { return this.alarmAt; }

  async deleteAlarm(): Promise<void> {
    this.alarmAt = null;
  }

  async setAlarm(at: number): Promise<void> {
    this.alarmAt = at;
  }
}

class FakeWebSocket {
  readonly readyState: number;
  private attachment: unknown;
  readonly sent: string[] = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  shouldThrowOnSend = false;

  constructor({ readyState, attachment }: { readyState?: number; attachment?: unknown } = {}) {
    this.readyState = readyState ?? WebSocket.OPEN;
    this.attachment = attachment ?? null;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }

  serializeAttachment(attachment: unknown): void {
    this.attachment = attachment;
  }

  send(payload: string): void {
    if (this.shouldThrowOnSend) {
      throw new Error('send failed');
    }
    this.sent.push(payload);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
  }
}

function createRelayRoomWithSockets(
  sockets: FakeWebSocket[] = [],
  envOverrides: Partial<ConstructorParameters<typeof RelayRoom>[1]> = {},
  Room: typeof RelayRoom = RelayRoom,
): { room: RelayRoom; storage: FakeStorage; kv: MemoryKV; ready: Promise<unknown> } {
  const storage = new FakeStorage();
  const kv = new MemoryKV();
  let ready: Promise<unknown> = Promise.resolve();
  const state = {
    id: {
      toString: () => 'test-object-id',
    },
    storage,
    getWebSockets: () => sockets as unknown as WebSocket[],
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
      ready = fn();
    },
  } as unknown as DurableObjectState;
  const env = {
    ROUTES_KV: kv as unknown as KVNamespace,
    HERMES_ROUTES_KV: kv as unknown as KVNamespace,
    MAX_MESSAGES_PER_10S: '120',
    HEARTBEAT_INTERVAL_MS: '30000',
    ...envOverrides,
  } as unknown as ConstructorParameters<typeof RelayRoom>[1];
  const room = new Room(state, env);
  return {
    room,
    storage,
    kv,
    ready,
  };
}

describe('relay worker helpers', () => {
  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('consumes peer-forged Relay controls before client or owner routes (%s)', async Room => {
    const capability = 'relay.owner-pong.v1';
    const nonce = 'a'.repeat(32);
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1, capabilities: [capability] } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2, authScope: 'full' } });
    const { room, ready } = createRelayRoomWithSockets([owner, phone], {}, Room);
    await ready;
    for (const socket of [phone, owner]) {
      for (const event of ['relay.ready', 'relay.owner-pong', 'relay.client-pong', 'relay.client-ping', 'relay.transfer-start',
        'client_count', 'client_connected', 'client_disconnected', 'client.sockets']) {
        await room.webSocketMessage(socket as unknown as WebSocket, __testing.CONTROL_PREFIX + JSON.stringify({
          type: 'control', event, payload: { nonce, capabilities: [capability] },
        }));
      }
    }
    const ping = __testing.CONTROL_PREFIX + JSON.stringify({ type: 'control', event: 'relay.owner-ping', payload: { nonce } });
    await room.webSocketMessage(phone as unknown as WebSocket, ping);
    await room.webSocketMessage(owner as unknown as WebSocket, new TextEncoder().encode(ping).buffer);
    expect(owner.sent).toEqual([]);
    expect(phone.sent).toEqual([]);
    await room.webSocketMessage(owner as unknown as WebSocket, ping);
    expect(owner.sent).toEqual([ping.replace('relay.owner-ping', 'relay.owner-pong')]);
    expect(phone.sent).toEqual([]);
  });

  it('never forwards reserved controls through OpenClaw secondary channels or restricted pairing sockets', async () => {
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1,
      capabilities: ['bridge.client-sockets.v1', 'relay.owner-pong.v1'] } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', diagnosticId: 'phone-socket', connectedAt: 2, authScope: 'full' } });
    const channel = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', targetConnectionId: 'phone-socket', connectedAt: 3,
      capabilities: ['relay.owner-pong.v1'] } });
    const pairing = new FakeWebSocket({ attachment: { role: 'client', clientId: 'pairing', connectedAt: 4, authScope: 'pairing', ticketExpiresAt: Date.now() + 30_000 } });
    const { room, ready } = createRelayRoomWithSockets([owner, phone, channel, pairing]);
    await ready;
    for (const socket of [phone, pairing, channel]) {
      for (const event of ['relay.ready', 'relay.owner-pong', 'relay.client-ping', 'relay.client-pong', 'relay.transfer-start',
        'client_count', 'client_connected', 'client_disconnected', 'client.sockets']) {
        await room.webSocketMessage(socket as unknown as WebSocket, __testing.CONTROL_PREFIX + JSON.stringify({
          type: 'control', event, payload: { nonce: 'b'.repeat(32), capabilities: ['relay.owner-pong.v1'] },
        }));
      }
    }
    expect([owner.sent, phone.sent, channel.sent, pairing.sent]).toEqual([[], [], [], []]);
    const command = { type: 'control', event: 'doctor.request', payload: { requestId: 'test-request' } };
    await room.webSocketMessage(phone as unknown as WebSocket, __testing.CONTROL_PREFIX + JSON.stringify(command));
    expect(channel.sent).toEqual([__testing.CONTROL_PREFIX + JSON.stringify({ ...command, sourceClientId: 'phone' })]);
    expect(owner.sent).toEqual([]);
  });

  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('preserves client commands and Relay-authored presence (%s)', async Room => {
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1 } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2, authScope: 'full' } });
    const { room, ready } = createRelayRoomWithSockets([owner, phone], {}, Room);
    await ready;
    const command = { type: 'control', event: 'bootstrap.request', payload: { requestId: 'test-request' } };
    await room.webSocketMessage(phone as unknown as WebSocket, __testing.CONTROL_PREFIX + JSON.stringify(command));
    expect(owner.sent).toEqual([__testing.CONTROL_PREFIX + JSON.stringify({ ...command, sourceClientId: 'phone' })]);
    await room.webSocketClose(phone as unknown as WebSocket, 1000, 'closed');
    expect(owner.sent).toContain(__testing.CONTROL_PREFIX + JSON.stringify({ type: 'control', event: 'client_disconnected', count: 0 }));
  });

  it('reserves presence names independently of claimed control shape or routing identities', async () => {
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1 } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2, authScope: 'full' } });
    const { room, ready } = createRelayRoomWithSockets([owner, phone]); await ready;
    for (const event of ['client_count', 'client_connected', 'client_disconnected', 'client.sockets']) {
      const frame = __testing.CONTROL_PREFIX + JSON.stringify({ type: 'req', event, count: 0,
        sourceClientId: 'owner', targetClientId: 'phone', payload: { clients: [] } });
      await room.webSocketMessage(phone as unknown as WebSocket, new TextEncoder().encode(frame).buffer);
      await room.webSocketMessage(owner as unknown as WebSocket, frame);
    }
    expect([owner.sent, phone.sent]).toEqual([[], []]);
  });

  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('handles negotiated client echo before backend routing (%s)', async Room => {
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1 } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2,
      authScope: 'full', capabilities: ['relay.client-ping.v1'], lastPongAt: 100 } });
    const { room, ready } = createRelayRoomWithSockets([owner, phone], {}, Room);
    await ready;
    const nonce = 'a'.repeat(32);
    const frame = __testing.CONTROL_PREFIX + JSON.stringify({ type: 'control', event: 'relay.client-ping', payload: { nonce } });
    await room.webSocketMessage(phone as unknown as WebSocket, frame);
    expect(phone.sent).toEqual([frame.replace('relay.client-ping', 'relay.client-pong')]);
    expect(owner.sent).toEqual([]);
    expect((phone.deserializeAttachment() as SocketAttachment).lastPongAt).toBe(100);
  });

  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('persists the advertised full-client capabilities through real upgrade admission (%s)', async Room => {
    const token = 'full-client-test-token';
    const { room, ready, kv } = createRelayRoomWithSockets([], {}, Room); await ready;
    const hermes = Room === HermesRelayRoom;
    const field = hermes ? 'bridgeId' : 'gatewayId';
    await kv.put(`${hermes ? 'hermes-pair-bridge:' : 'pair-gateway:'}paired-room`, JSON.stringify({
      [field]: 'paired-room', relaySecretHash: 'owner-hash', clientTokens: [{ hash: await __testing.sha256Hex(token) }],
    }));
    const server = new FakeWebSocket();
    (room as unknown as { runtime: { state: { acceptWebSocket: unknown } } }).runtime.state.acceptWebSocket = vi.fn();
    vi.stubGlobal('WebSocketPair', class { 0 = new FakeWebSocket(); 1 = server; });
    vi.stubGlobal('Response', class { status: number; constructor(_body: unknown, init: { status: number }) { this.status = init.status; } });
    try {
      const response = await room.fetch(new Request(`https://relay.example/ws?${field}=paired-room&role=client&clientId=phone&capabilities=relay.client-pong.v1,relay.client-ping.v1,relay.transfer-hint.v1`, {
        headers: { upgrade: 'websocket', authorization: `Bearer ${token}` },
      }));
      expect(response.status).toBe(101);
      expect(server.deserializeAttachment()).toMatchObject({ role: 'client', authScope: 'full',
        capabilities: ['relay.client-pong.v1', 'relay.client-ping.v1', 'relay.transfer-hint.v1'], lastPongAt: expect.any(Number) });
      expect(JSON.parse(server.sent[0].slice(__testing.CONTROL_PREFIX.length))).toMatchObject({
        event: 'relay.ready', payload: { capabilities: ['relay.frame-limit.v2', 'relay.client-ping.v1', 'relay.transfer-hint.v1'] },
      });
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('negotiates transfer hints with a real full owner upgrade (%s)', async Room => {
    const token = 'owner-transfer-test-token';
    const { room, ready, kv } = createRelayRoomWithSockets([], {}, Room); await ready;
    const hermes = Room === HermesRelayRoom;
    const field = hermes ? 'bridgeId' : 'gatewayId';
    await kv.put(`${hermes ? 'hermes-pair-bridge:' : 'pair-gateway:'}paired-owner`, JSON.stringify({
      [field]: 'paired-owner', relaySecretHash: await __testing.sha256Hex(token),
    }));
    const server = new FakeWebSocket();
    (room as unknown as { runtime: { state: { acceptWebSocket: unknown } } }).runtime.state.acceptWebSocket = vi.fn();
    vi.stubGlobal('WebSocketPair', class { 0 = new FakeWebSocket(); 1 = server; });
    vi.stubGlobal('Response', class { status: number; constructor(_body: unknown, init: { status: number }) { this.status = init.status; } });
    try {
      const response = await room.fetch(new Request(`https://relay.example/ws?${field}=paired-owner&role=gateway&clientId=owner&capabilities=relay.owner-pong.v1,relay.transfer-hint.v1`, {
        headers: { upgrade: 'websocket', authorization: `Bearer ${token}` },
      }));
      expect(response.status).toBe(101);
      expect(server.deserializeAttachment()).toMatchObject({ role: 'gateway', authScope: 'full',
        capabilities: ['relay.owner-pong.v1', 'relay.transfer-hint.v1'] });
      expect(JSON.parse(server.sent[0].slice(__testing.CONTROL_PREFIX.length))).toMatchObject({
        event: 'relay.ready', payload: { capabilities: ['relay.frame-limit.v2', 'relay.owner-pong.v1', 'relay.transfer-hint.v1'] },
      });
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('adds adjacent hints on the actual large request/response path (%s)', async Room => {
    const capabilities = ['relay.transfer-hint.v1'];
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1, authScope: 'full', capabilities } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2, authScope: 'full', activeClient: true, capabilities } });
    const { room, ready } = createRelayRoomWithSockets([owner, phone], {}, Room); await ready;
    const request = JSON.stringify({ type: 'req', id: 'large-request', method: 'chat.send', params: { text: '😀'.repeat(33_000) } });
    const response = JSON.stringify({ type: 'res', id: 'large-request', ok: true, payload: '😀'.repeat(33_000) });
    await room.webSocketMessage(phone as unknown as WebSocket, request);
    expect(owner.sent.slice(-2)).toEqual([__testing.CONTROL_PREFIX + JSON.stringify({ type: 'control', event: 'relay.transfer-start', payload: { bytes: new TextEncoder().encode(request).byteLength } }), request]);
    await room.webSocketMessage(owner as unknown as WebSocket, response);
    expect(phone.sent.slice(-2)).toEqual([__testing.CONTROL_PREFIX + JSON.stringify({ type: 'control', event: 'relay.transfer-start', payload: { bytes: new TextEncoder().encode(response).byteLength } }), response]);
  });

  it('adds adjacent hints on both raw OpenClaw secondary directions', async () => {
    const capabilities = ['relay.transfer-hint.v1'];
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1,
      capabilities: ['bridge.client-sockets.v1'] } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', diagnosticId: 'phone-socket', connectedAt: 2, authScope: 'full', capabilities } });
    const channel = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', targetConnectionId: 'phone-socket', connectedAt: 3, authScope: 'full', capabilities } });
    const { room, ready } = createRelayRoomWithSockets([owner, phone, channel]); await ready;
    const frame = JSON.stringify({ type: 'req', id: 'large', method: 'chat.send', params: { text: 'x'.repeat(128 * 1024) } });
    const expected = [__testing.CONTROL_PREFIX + JSON.stringify({ type: 'control', event: 'relay.transfer-start', payload: { bytes: new TextEncoder().encode(frame).byteLength } }), frame];
    await room.webSocketMessage(phone as unknown as WebSocket, frame);
    expect(channel.sent).toEqual(expected);
    await room.webSocketMessage(channel as unknown as WebSocket, frame);
    expect(phone.sent).toEqual(expected);
  });

  it.each(['relay.owner-pong', 'relay.client-pong', 'relay.transfer-start',
    'client_count', 'client_connected', 'client_disconnected', 'client.sockets'])('keeps client flood budgets and pairing expiry on reserved %s controls', async event => {
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1 } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2, authScope: 'full' } });
    const pairing = new FakeWebSocket({ attachment: { role: 'client', clientId: 'pairing', connectedAt: 3, authScope: 'pairing', ticketExpiresAt: 1 } });
    const { room, ready } = createRelayRoomWithSockets([owner, phone, pairing]);
    await ready;
    const pong = __testing.CONTROL_PREFIX + JSON.stringify({ type: 'control', event, payload: { nonce: 'a'.repeat(32) } });
    for (let i = 0; i < 301; i++) await room.webSocketMessage(phone as unknown as WebSocket, pong);
    expect(phone.closeCalls).toContainEqual({ code: SOCKET_CLOSE_CODES.RATE_LIMITED, reason: 'rate_limited' });
    await room.webSocketMessage(pairing as unknown as WebSocket, pong.replace('-pong', '-ping'));
    expect(pairing.closeCalls).toContainEqual({ code: SOCKET_CLOSE_CODES.RATE_LIMITED, reason: 'invalid_pairing_message' });
    expect(owner.sent).toEqual([]);
  });

  it('rejects a restricted pairing ticket reusing a full client identity', async () => {
    const secret = 'test-pairing-ticket-secret-that-is-long-enough';
    const token = await issuePairingRelayTicket({ version: 2, scope: 'pairing', gatewayId: 'gw_scope',
      sessionId: `ps_${'a'.repeat(64)}`, tokenId: '00000000-0000-4000-8000-000000000000',
      expiresAt: Date.now() + 60_000 }, secret);
    const peer = new FakeWebSocket({ attachment: { role: 'client', clientId: 'full-phone', connectedAt: 1, authScope: 'full' } });
    const { room, ready } = createRelayRoomWithSockets([peer], { PAIRING_TICKET_SECRET: secret });
    await ready;
    const response = await room.fetch(new Request('https://relay.example/ws?gatewayId=gw_scope&role=client&clientId=full-phone', {
      headers: { upgrade: 'websocket', authorization: `Bearer ${token}` },
    }));
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('CLIENT_ID_CONFLICT');
    expect(peer.closeCalls).toEqual([]);
  });
  it('does not promote a real restricted ticket requesting every liveness/transfer capability', async () => {
    const secret = 'test-pairing-ticket-secret-that-is-long-enough';
    const token = await issuePairingRelayTicket({ version: 2, scope: 'pairing', gatewayId: 'gw_scope',
      sessionId: `ps_${'a'.repeat(64)}`, tokenId: '00000000-0000-4000-8000-000000000000',
      expiresAt: Date.now() + 60_000 }, secret);
    const { room, ready } = createRelayRoomWithSockets([], { PAIRING_TICKET_SECRET: secret }); await ready;
    const server = new FakeWebSocket();
    (room as unknown as { runtime: { state: { acceptWebSocket: unknown } } }).runtime.state.acceptWebSocket = vi.fn();
    vi.stubGlobal('WebSocketPair', class { 0 = new FakeWebSocket(); 1 = server; });
    vi.stubGlobal('Response', class { status: number; constructor(_body: unknown, init: { status: number }) { this.status = init.status; } });
    try {
      const response = await room.fetch(new Request('https://relay.example/ws?gatewayId=gw_scope&role=client&clientId=pairing-phone&capabilities=relay.client-pong.v1,relay.client-ping.v1,relay.owner-pong.v1,relay.transfer-hint.v1', {
        headers: { upgrade: 'websocket', authorization: `Bearer ${token}` },
      }));
      expect(response.status).toBe(101);
      expect(server.deserializeAttachment()).toMatchObject({ authScope: 'pairing', capabilities: ['relay.client-pong.v1'] });
      expect(JSON.parse(server.sent[0].slice(__testing.CONTROL_PREFIX.length))).toMatchObject({
        event: 'relay.ready', payload: { capabilities: ['relay.frame-limit.v2'] },
      });
    } finally { vi.unstubAllGlobals(); }
  });
  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('rejects owner recovery before accepting or advertising ready if retirement cannot persist (%s)', async Room => {
    const token = 'owner-test-token';
    const old = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'same-owner', connectedAt: 1 } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 1, authScope: 'full' } });
    const { room, ready, kv } = createRelayRoomWithSockets([old, phone], {}, Room); await ready;
    const hermes = Room === HermesRelayRoom; const field = hermes ? 'bridgeId' : 'gatewayId';
    await kv.put(`${hermes ? 'hermes-pair-bridge:' : 'pair-gateway:'}paired-room`, JSON.stringify({ [field]: 'paired-room', relaySecretHash: await __testing.sha256Hex(token) }));
    vi.spyOn(phone, 'serializeAttachment').mockImplementation(() => { throw new Error('test storage failure'); });
    const server = new FakeWebSocket(); const accept = vi.fn();
    const runtime = (room as unknown as { runtime: { state: { acceptWebSocket: unknown }; gatewaySocket: unknown } }).runtime;
    runtime.state.acceptWebSocket = accept;
    vi.stubGlobal('WebSocketPair', class { 0 = new FakeWebSocket(); 1 = server; });
    try {
      const response = await room.fetch(new Request(`https://relay.example/ws?${field}=paired-room&role=gateway&clientId=same-owner`, {
        headers: { upgrade: 'websocket', authorization: `Bearer ${token}` },
      }));
      expect(response.status).toBe(503); expect(await response.text()).toContain('OWNER_RECOVERY_FAILED');
      expect(accept).not.toHaveBeenCalled(); expect(server.sent).toEqual([]); expect(runtime.gatewaySocket).toBe(old);
      expect(old.closeCalls).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('rejects replacement using another paired credential before closing the owner (%s)', async Room => {
    const token = 'different-valid-client-token';
    const credentialHash = await __testing.sha256Hex(token);
    const peer = new FakeWebSocket({ attachment: { role: 'client', clientId: 'existing-phone',
      connectedAt: 1, credentialHash: await __testing.sha256Hex('original-valid-client-token') } });
    const { room, ready, kv } = createRelayRoomWithSockets([peer], {}, Room);
    await ready;
    const hermes = Room === HermesRelayRoom;
    const field = hermes ? 'bridgeId' : 'gatewayId';
    const prefix = hermes ? 'hermes-pair-bridge:' : 'pair-gateway:';
    await kv.put(`${prefix}paired-room`, JSON.stringify({ [field]: 'paired-room', relaySecretHash: 'owner-hash', clientTokens: [{ hash: credentialHash }] }));
    const response = await room.fetch(new Request(`https://relay.example/ws?${field}=paired-room&role=client&clientId=existing-phone`, {
      headers: { upgrade: 'websocket', authorization: `Bearer ${token}` },
    }));
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('CLIENT_ID_CONFLICT');
    expect(peer.closeCalls).toEqual([]);
  });
  it.each([RelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('rejects authenticated fan-out before socket allocation (%s)', async Room => {
    const token = 'capacity-test-client-token';
    const credentialHash = await __testing.sha256Hex(token);
    const peers = Array.from({ length: 8 }, (_, i) => new FakeWebSocket({ attachment: {
      role: 'client', clientId: `device-${i}`, connectedAt: 1, credentialHash,
    } }));
    const { room, ready, kv } = createRelayRoomWithSockets(peers, {}, Room);
    await ready;
    await kv.put('pair-gateway:gw_capacity', JSON.stringify({ gatewayId: 'gw_capacity', relaySecretHash: 'owner-hash', clientTokens: [{ hash: credentialHash }] }));
    const response = await room.fetch(new Request('https://relay.example/ws?gatewayId=gw_capacity&role=client&clientId=new-device', {
      headers: { upgrade: 'websocket', authorization: `Bearer ${token}` },
    }));
    expect(response.status).toBe(429);
    expect(await response.text()).toContain('CLIENT_LIMIT_REACHED');
    expect(peers.every(peer => peer.closeCalls.length === 0)).toBe(true);
  });
  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('ignores late owner close events for the current heartbeat (%s)', async (Room) => {
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 2 } });
    const client = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2 } });
    const stale = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1 } });
    const { room, ready } = createRelayRoomWithSockets([owner, client], {}, Room);
    await ready;
    const runtime = (room as unknown as { runtime: { pendingGatewayPingAt: number; gatewayPingCapability: string; gatewaySocket: unknown } }).runtime;
    runtime.pendingGatewayPingAt = 1234;
    runtime.gatewayPingCapability = 'supported';
    await room.webSocketClose(stale as never, 4001, 'replaced_by_new_gateway');
    expect(runtime.gatewaySocket).toBe(owner);
    expect(runtime.pendingGatewayPingAt).toBe(1234);
    expect(runtime.gatewayPingCapability).toBe('supported');
    expect(client.closeCalls).toEqual([]);
  });

  it.each([
    [RelayRoom, 'openclaw'], [HermesRelayRoom, 'hermes'], [CodexRelayRoom, 'codex'],
    [ClaudeCodeRelayRoom, 'claude-code'], [PiRelayRoom, 'pi'], [DeepSeekHarnessRelayRoom, 'deepseek-harness'],
  ] as const)('fences old broadcasts/challenges if owner changes across yielded persistence (%s)', async (Room, backend) => {
    const old = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'same-owner', connectedAt: 1 } });
    const { room, storage, ready } = createRelayRoomWithSockets([old], {}, Room); await ready;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    // This deliberately permits reentry: real DO storage currently has input
    // gates, but future non-storage work must not weaken socket fencing.
    vi.spyOn(storage, 'put').mockImplementationOnce(() => wait);
    const frame = backend === 'hermes' || backend === 'openclaw'
      ? JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'old-test-challenge' } })
      : JSON.stringify({ type: 'event', event: `${backend}.update`, payload: {} });
    const handling = room.webSocketMessage(old as never, frame);
    const current = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'same-owner', connectedAt: 2 } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2, authScope: 'full' } });
    const runtime = (room as unknown as { runtime: { gatewaySocket: unknown; clients: Map<string, unknown>; activeClientId: string | null; pendingChallenge: unknown; gatewayLastActivityAt: number } }).runtime;
    runtime.gatewaySocket = current; runtime.clients.set('phone', phone); runtime.activeClientId = 'phone';
    runtime.pendingChallenge = null; runtime.gatewayLastActivityAt = 777;
    release(); await handling;
    expect(phone.sent).toEqual([]); expect(phone.closeCalls).toEqual([]);
    expect(runtime.pendingChallenge).toBeNull(); expect(runtime.gatewayLastActivityAt).toBe(777);
  });

  it.each([RelayRoom, HermesRelayRoom, CodexRelayRoom, ClaudeCodeRelayRoom, PiRelayRoom])('does not close a new-generation client while the old owner lease write awaits (%s)', async Room => {
    const old = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1 } });
    const oldPhone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 1, authScope: 'full' } });
    const { room, storage, ready } = createRelayRoomWithSockets([old, oldPhone], {}, Room);
    await ready;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(storage, 'put').mockImplementationOnce(() => wait);
    const closing = room.webSocketClose(old as never, 1006, 'network_closed');
    const current = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 2 } });
    const phone = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2, authScope: 'full' } });
    const runtime = (room as unknown as { runtime: { gatewaySocket: unknown; clients: Map<string, unknown> } }).runtime;
    runtime.gatewaySocket = current; runtime.clients.set('phone', phone);
    release(); await closing;
    expect(runtime.gatewaySocket).toBe(current); expect(runtime.clients.get('phone')).toBe(phone);
    expect(phone.closeCalls).toEqual([]); expect(oldPhone.closeCalls.some(call => call.code === 4011)).toBe(true);
    await room.webSocketClose(oldPhone as never, 4011, 'gateway_unavailable');
    expect(runtime.clients.get('phone')).toBe(phone);
  });

  it.each([RelayRoom, HermesRelayRoom])('keeps the replacement client on a late close after rehydration (%s)', async (Room) => {
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 2 } });
    const replacement = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 3 } });
    const stale = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 1 } });
    const { room, ready } = createRelayRoomWithSockets([owner, replacement], {}, Room);
    await ready;
    const runtime = (room as unknown as { runtime: { clients: Map<string, unknown> } }).runtime;
    await room.webSocketClose(stale as never, 4002, 'replaced_by_new_client_socket');
    expect(runtime.clients.get('phone')).toBe(replacement);
    expect(replacement.closeCalls).toEqual([]);
    expect(owner.sent).toEqual([]);
  });

  it.each([RelayRoom, HermesRelayRoom])('drops buffered messages from superseded sockets before routing (%s)', async (Room) => {
    const owner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 2 } });
    const client = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 2 } });
    const staleOwner = new FakeWebSocket({ attachment: { role: 'gateway', clientId: 'owner', connectedAt: 1 } });
    const staleClient = new FakeWebSocket({ attachment: { role: 'client', clientId: 'phone', connectedAt: 1 } });
    const { room, ready } = createRelayRoomWithSockets([owner, client], {}, Room);
    await ready;
    await room.webSocketMessage(staleClient as never, '{"type":"req","id":"stale","method":"chat.send","params":{}}');
    await room.webSocketMessage(staleOwner as never, '{"type":"res","id":"stale","ok":true,"payload":{}}');
    expect(owner.sent).toEqual([]);
    expect(client.sent).toEqual([]);
  });

  it('advertises secure pairing only when the ticket secret is strong enough', async () => {
    const fetchHandler = relayWorker.fetch as (request: Request, env: unknown) => Promise<Response>;
    const withoutSecret = await fetchHandler(new Request('https://relay.example/v1/health'), {});
    await expect(withoutSecret.json()).resolves.toMatchObject({
      capabilities: ['relay.frame-limit.v2'],
    });
    const withSecret = await fetchHandler(new Request('https://relay.example/v1/health'), {
      PAIRING_TICKET_SECRET: 'test-pairing-ticket-secret-that-is-long-enough',
    });
    await expect(withSecret.json()).resolves.toMatchObject({
      capabilities: ['pairing.secure-short-code.v2', 'relay.frame-limit.v2'],
    });
  });

  it('serializes relay.ready as the additive capability control envelope', () => {
    const socket = new FakeWebSocket();
    __testing.sendRelayReady(socket as never);

    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0].slice(__testing.CONTROL_PREFIX.length))).toEqual({
      type: 'control',
      event: 'relay.ready',
      payload: { capabilities: ['relay.frame-limit.v2'] },
    });
  });

  it('accepts a short-lived pairing ticket only with pairing scope', async () => {
    const secret = 'test-pairing-ticket-secret-that-is-long-enough';
    const token = await issuePairingRelayTicket({
      version: 2,
      scope: 'pairing',
      gatewayId: 'gw_pair_ticket',
      sessionId: `ps_${'a'.repeat(64)}`,
      tokenId: '00000000-0000-4000-8000-000000000000',
      expiresAt: Date.now() + 60_000,
    }, secret);
    const authorization = await authorizeRelayToken({
      routesKv: new MemoryKV() as unknown as KVNamespace,
      gatewayId: 'gw_pair_ticket',
      role: 'client',
      token,
      pairingTicketSecret: secret,
    });
    expect(authorization).toMatchObject({
      authorized: true,
      path: 'ticket',
      authScope: 'pairing',
      pairingSessionId: `ps_${'a'.repeat(64)}`,
    });
  });

  it('parsePositiveInt returns fallback for invalid values', () => {
    expect(__testing.parsePositiveInt(undefined, 10)).toBe(10);
    expect(__testing.parsePositiveInt('0', 10)).toBe(10);
    expect(__testing.parsePositiveInt('abc', 10)).toBe(10);
  });

  it('parsePositiveInt parses valid numbers', () => {
    expect(__testing.parsePositiveInt('120', 10)).toBe(120);
  });

  it('normalizeMessage handles string and arraybuffer', () => {
    expect(__testing.normalizeMessage('hello')).toBe('hello');
    const bytes = new TextEncoder().encode('world').buffer;
    expect(__testing.normalizeMessage(bytes)).toBe('world');
  });

  it('accepts UTF-8 text and binary frames at the strict 8 MiB boundary', async () => {
    expect(__testing.relayFrameByteLength('Aé😀\ud800')).toBe(10);
    const utf8Boundary = 'é'.repeat(RELAY_FRAME_MAX_BYTES / 2);
    expect(__testing.relayFrameByteLength(utf8Boundary)).toBe(RELAY_FRAME_MAX_BYTES);
    expect(isRelayFrameTooLarge(utf8Boundary)).toBe(false);
    expect(isRelayFrameTooLarge(`${utf8Boundary}é`)).toBe(true);

    const binaryBoundary = new ArrayBuffer(RELAY_FRAME_MAX_BYTES);
    expect(isRelayFrameTooLarge(binaryBoundary)).toBe(false);
    expect(isRelayFrameTooLarge(new ArrayBuffer(RELAY_FRAME_MAX_BYTES + 1))).toBe(true);

    const { room } = createRelayRoomWithSockets();
    const socket = new FakeWebSocket();
    await room.webSocketMessage(socket as never, utf8Boundary);
    await room.webSocketMessage(socket as never, binaryBoundary);
    expect(socket.closeCalls).toEqual([]);
  });

  it.each(['text', 'binary'] as const)(
    'closes oversized %s frames with 1009 and structured telemetry',
    async (frameType) => {
      const { room } = createRelayRoomWithSockets();
      const socket = new FakeWebSocket({
        attachment: { role: 'gateway', clientId: 'gw-frame-limit', connectedAt: 1 },
      });
      const message = frameType === 'text'
        ? `${'é'.repeat(RELAY_FRAME_MAX_BYTES / 2)}é`
        : new ArrayBuffer(RELAY_FRAME_MAX_BYTES + 1);
      const expectedBytes = frameType === 'text' ? RELAY_FRAME_MAX_BYTES + 2 : RELAY_FRAME_MAX_BYTES + 1;
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      try {
        await room.webSocketMessage(socket as never, message);
        expect(socket.closeCalls).toEqual([
          { code: __testing.SocketCloseCode.FRAME_TOO_LARGE, reason: 'frame_too_large' },
        ]);
        const telemetry = consoleSpy.mock.calls
          .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
          .find((entry) => entry.event === 'frame_too_large');
        expect(telemetry).toMatchObject({
          scope: 'relay_worker',
          event: 'frame_too_large',
          role: 'gateway',
          frameBytes: expectedBytes,
          frameLimitBytes: RELAY_FRAME_MAX_BYTES,
          frameType,
        });
      } finally {
        consoleSpy.mockRestore();
      }
    },
  );

  it('detects connect.start and connect.challenge frames', () => {
    expect(
      __testing.isConnectStartReqFrame(
        JSON.stringify({ type: 'req', method: 'connect.start', params: { hello: 'world' } }),
      ),
    ).toBe(true);
    expect(
      __testing.isConnectStartReqFrame(
        JSON.stringify({ type: 'req', method: 'connect', params: { hello: 'world' } }),
      ),
    ).toBe(true);
    expect(
      __testing.isConnectStartReqFrame(
        JSON.stringify({ type: 'req', method: 'chat.send' }),
      ),
    ).toBe(false);

    expect(
      __testing.isConnectChallengeFrame(
        JSON.stringify({ type: 'event', event: 'connect.challenge' }),
      ),
    ).toBe(true);
    expect(
      __testing.isConnectChallengeFrame(
        JSON.stringify({ type: 'event', event: 'chat.delta' }),
      ),
    ).toBe(false);
  });

  it('expires buffered challenges after the short retry window', () => {
    const now = 10_000;
    expect(__testing.isPendingChallengeExpired(now - 5_000, now)).toBe(false);
    expect(__testing.isPendingChallengeExpired(now - 5_001, now)).toBe(true);
  });

  it('expires awaiting challenge entries using configurable TTL', () => {
    const now = 50_000;
    expect(__testing.isAwaitingChallengeExpired(now - 25_000, now, 25_000)).toBe(false);
    expect(__testing.isAwaitingChallengeExpired(now - 25_001, now, 25_000)).toBe(true);
  });

  it('marks handshake stale only after both challenge wait and client activity exceed TTL', () => {
    const now = 80_000;
    const ttlMs = 25_000;
    expect(__testing.isClientStaleForHandshake(now - 10_000, now - 30_000, now, ttlMs)).toBe(false);
    expect(__testing.isClientStaleForHandshake(now - 30_000, now - 10_000, now, ttlMs)).toBe(false);
    expect(__testing.isClientStaleForHandshake(now - 30_001, now - 30_001, now, ttlMs)).toBe(true);
  });

  it('expires clients that stay fully idle beyond the absolute idle timeout', () => {
    const now = 120_000;
    expect(__testing.isClientIdleExpired(now - 600_000, now, 600_000)).toBe(false);
    expect(__testing.isClientIdleExpired(now - 600_001, now, 600_000)).toBe(true);
  });

  it('emits client control only when close/error belongs to current client mapping', () => {
    expect(__testing.shouldEmitClientControlAfterSocketEvent(true)).toBe(true);
    expect(__testing.shouldEmitClientControlAfterSocketEvent(false)).toBe(false);
  });

  it('routes a challenge to the oldest client still awaiting connect handshake', () => {
    expect(__testing.resolveAwaitingChallengeClientId({
      awaitingChallenge: [
        { clientId: 'ios-old', queuedAt: 100 },
        { clientId: 'ios-new', queuedAt: 200 },
      ],
      openClientIds: ['ios-old', 'ios-new'],
      preferredClientId: 'ios-new',
      activeClientId: 'ios-new',
    })).toBe('ios-old');
  });

  it('falls back to the preferred active client when no handshake is pending', () => {
    expect(__testing.resolveAwaitingChallengeClientId({
      awaitingChallenge: [],
      openClientIds: ['ios-a', 'ios-b'],
      preferredClientId: 'ios-b',
      activeClientId: 'ios-a',
    })).toBe('ios-b');
  });

  it('skips closed awaiting clients when resolving a pending challenge target', () => {
    expect(__testing.resolveAwaitingChallengeClientId({
      awaitingChallenge: [
        { clientId: 'ios-closed', queuedAt: 100 },
        { clientId: 'ios-open', queuedAt: 200 },
      ],
      openClientIds: ['ios-open'],
      preferredClientId: 'ios-closed',
      activeClientId: 'ios-closed',
    })).toBe('ios-open');
  });

  it('authorizes paired gateway and paired client tokens from KV', async () => {
    const kv = new MemoryKV() as unknown as KVNamespace;
    const gatewaySecretHash = await __testing.sha256Hex('relay-secret-1');
    const clientTokenHash = await __testing.sha256Hex('client-token-1');
    await kv.put(
      'pair-gateway:gw_simple_1',
      JSON.stringify({
        gatewayId: 'gw_simple_1',
        relaySecretHash: gatewaySecretHash,
        clientTokens: [{ hash: clientTokenHash }],
      }),
    );

    await expect(
      __testing.isRelayTokenAuthorized({
        routesKv: kv,
        gatewayId: 'gw_simple_1',
        role: 'gateway',
        token: 'relay-secret-1',
      }),
    ).resolves.toBe(true);

    await expect(
      __testing.isRelayTokenAuthorized({
        routesKv: kv,
        gatewayId: 'gw_simple_1',
        role: 'client',
        token: 'client-token-1',
      }),
    ).resolves.toBe(true);
  });

  it('logs query authSource when websocket auth rejects an invalid query token', async () => {
    const { room, kv } = createRelayRoomWithSockets();
    const relaySecretHash = await __testing.sha256Hex('valid-relay-secret');
    await kv.put('pair-gateway:gw_query_auth_1', JSON.stringify({
      gatewayId: 'gw_query_auth_1',
      relaySecretHash,
      clientTokens: [],
    }));
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const response = await room.fetch(new Request(
      'https://relay.internal/ws?gatewayId=gw_query_auth_1&role=gateway&token=bad-relay-secret',
      { headers: { upgrade: 'websocket' } },
    ));

    expect(response.status).toBe(401);
    const telemetry = consoleSpy.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .find((entry) => entry.event === 'ws_auth_rejected');
    expect(telemetry).toMatchObject({
      scope: 'relay_worker',
      event: 'ws_auth_rejected',
      role: 'gateway',
      authSource: 'query',
      reason: 'invalid_token',
    });
  });

  it('logs bearer authSource when websocket auth rejects an invalid bearer token', async () => {
    const { room, kv } = createRelayRoomWithSockets();
    const relaySecretHash = await __testing.sha256Hex('valid-relay-secret');
    await kv.put('pair-gateway:gw_bearer_auth_1', JSON.stringify({
      gatewayId: 'gw_bearer_auth_1',
      relaySecretHash,
      clientTokens: [],
    }));
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const response = await room.fetch(new Request(
      'https://relay.internal/ws?gatewayId=gw_bearer_auth_1&role=gateway',
      {
        headers: {
          upgrade: 'websocket',
          authorization: 'Bearer bad-relay-secret',
        },
      },
    ));

    expect(response.status).toBe(401);
    const telemetry = consoleSpy.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .find((entry) => entry.event === 'ws_auth_rejected');
    expect(telemetry).toMatchObject({
      scope: 'relay_worker',
      event: 'ws_auth_rejected',
      role: 'gateway',
      authSource: 'bearer',
      reason: 'invalid_token',
    });
  });

  it('logs authSource none when websocket auth is missing entirely', async () => {
    const { room } = createRelayRoomWithSockets();
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const response = await room.fetch(new Request(
      'https://relay.internal/ws?gatewayId=gw_missing_auth_1&role=client',
      { headers: { upgrade: 'websocket' } },
    ));

    expect(response.status).toBe(401);
    const telemetry = consoleSpy.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .find((entry) => entry.event === 'ws_auth_rejected');
    expect(telemetry).toMatchObject({
      scope: 'relay_worker',
      event: 'ws_auth_rejected',
      role: 'client',
      authSource: 'none',
      reason: 'missing_token',
    });
  });

  it('falls back to registry verification when the pair record is not in local KV', async () => {
    const fetchMock = globalThis.fetch = vi.fn(async () => Response.json({ ok: true, role: 'client' })) as unknown as typeof fetch;

    await expect(
      __testing.isRelayTokenAuthorized({
        routesKv: new MemoryKV() as unknown as KVNamespace,
        registryVerifyUrl: 'https://registry.example.com',
        gatewayId: 'gw_missing',
        role: 'client',
        token: 'client-token-1',
      }),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://registry.example.com/v1/verify/gw_missing',
      expect.objectContaining({
        method: 'GET',
      }),
    );
  });

  it('falls back to registry verification when the local pair record is stale', async () => {
    const kv = new MemoryKV() as unknown as KVNamespace;
    const gatewaySecretHash = await __testing.sha256Hex('relay-secret-1');
    await kv.put(
      'pair-gateway:gw_stale_1',
      JSON.stringify({
        gatewayId: 'gw_stale_1',
        relaySecretHash: gatewaySecretHash,
        clientTokens: [],
      }),
    );
    const fetchMock = globalThis.fetch = vi.fn(async () => Response.json({ ok: true, role: 'client' })) as unknown as typeof fetch;

    await expect(
      __testing.isRelayTokenAuthorized({
        routesKv: kv,
        registryVerifyUrl: 'https://registry.example.com',
        gatewayId: 'gw_stale_1',
        role: 'client',
        token: 'fresh-client-token',
      }),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://registry.example.com/v1/verify/gw_stale_1',
      expect.objectContaining({
        method: 'GET',
      }),
    );
  });

  it('authorizes freshly mirrored client tokens before KV propagation catches up', async () => {
    const { room } = createRelayRoomWithSockets();
    const relay = room as unknown as {
      fetch: (request: Request) => Promise<Response>;
      runtime: {
        mirroredClientTokenHashes: Set<string>;
      };
    };
    const freshTokenHash = await __testing.sha256Hex('fresh-client-token');

    const syncRes = await relay.fetch(new Request('https://relay.example.com/v1/internal/pairing/client-tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        gatewayId: 'gw_fresh_1',
        clientTokenHashes: [freshTokenHash],
        updatedAt: 123,
      }),
    }));
    expect(syncRes.status).toBe(200);
    expect(relay.runtime.mirroredClientTokenHashes.has(freshTokenHash)).toBe(true);

    await expect(
      __testing.isRelayTokenAuthorized({
        routesKv: new MemoryKV() as unknown as KVNamespace,
        gatewayId: 'gw_fresh_1',
        role: 'client',
        token: 'fresh-client-token',
        mirroredClientTokenHashes: relay.runtime.mirroredClientTokenHashes,
      }),
    ).resolves.toBe(true);
  });

  it('resolves the stored client label for an authenticated client token', async () => {
    const kv = new MemoryKV() as unknown as KVNamespace;
    const clientTokenHash = await __testing.sha256Hex('client-token-1');
    await kv.put(
      'pair-gateway:gw_label_1',
      JSON.stringify({
        gatewayId: 'gw_label_1',
        displayName: 'Studio Mac',
        relaySecretHash: 'relay-secret-hash',
        clientTokens: [{ hash: clientTokenHash, label: 'Lucy iPhone' }],
      }),
    );

    await expect(resolveClientLabelFromToken(kv, 'gw_label_1', 'client-token-1')).resolves.toBe('Lucy iPhone');
  });

  it('rehydrates only open sockets and best-effort closes orphan sockets', async () => {
    const orphanSocket = new FakeWebSocket();
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-1', connectedAt: 1 },
    });
    const openClientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-open', connectedAt: 2 },
    });
    const closedClientSocket = new FakeWebSocket({
      readyState: WebSocket.CLOSED,
      attachment: { role: 'client', clientId: 'client-closed', connectedAt: 3 },
    });

    const { room } = createRelayRoomWithSockets([
      orphanSocket,
      gatewaySocket,
      openClientSocket,
      closedClientSocket,
    ]);

    const relay = room as unknown as {
      runtime: {
        gatewaySocket: FakeWebSocket | null;
        clients: Map<string, FakeWebSocket>;
        clientLastActivityAtById: Map<string, number>;
      };
    };
    const summary = __testing.rehydrateSockets(relay.runtime as never);
    expect(orphanSocket.closeCalls).toEqual([{ code: __testing.SocketCloseCode.DEAD_SOCKET, reason: 'orphan_socket' }]);
    expect(closedClientSocket.closeCalls).toEqual([{ code: __testing.SocketCloseCode.DEAD_SOCKET, reason: 'dead_socket' }]);
    expect(relay.runtime.gatewaySocket).toBe(gatewaySocket);
    expect(Array.from(relay.runtime.clients.keys())).toEqual(['client-open']);
    expect(relay.runtime.clientLastActivityAtById.has('client-open')).toBe(true);
    expect(relay.runtime.clientLastActivityAtById.has('client-closed')).toBe(false);
    expect(summary).toMatchObject({
      totalSocketCount: 4,
      openClientCount: 1,
      orphanSocketsClosed: 1,
      nonOpenSocketsClosed: 1,
      duplicateSocketsClosed: 0,
      hasGateway: true,
    });
  });

  it('rehydrates duplicate client sockets by keeping only the newest attachment per clientId', () => {
    const olderClientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-dup', connectedAt: 1 },
    });
    const newerClientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-dup', connectedAt: 2 },
    });
    const otherClientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-other', connectedAt: 3 },
    });

    const { room } = createRelayRoomWithSockets([
      olderClientSocket,
      newerClientSocket,
      otherClientSocket,
    ]);

    const relay = room as unknown as {
      runtime: {
        gatewaySocket: FakeWebSocket | null;
        clients: Map<string, FakeWebSocket>;
        clientLastActivityAtById: Map<string, number>;
      };
    };
    const summary = __testing.rehydrateSockets(relay.runtime as never);

    expect(olderClientSocket.closeCalls).toEqual([{ code: __testing.SocketCloseCode.DEAD_SOCKET, reason: 'duplicate_socket' }]);
    expect(newerClientSocket.closeCalls).toEqual([]);
    expect(otherClientSocket.closeCalls).toEqual([]);
    expect(relay.runtime.gatewaySocket).toBeNull();
    expect(relay.runtime.clients.get('client-dup')).toBe(newerClientSocket);
    expect(relay.runtime.clients.get('client-other')).toBe(otherClientSocket);
    expect(summary).toMatchObject({
      totalSocketCount: 3,
      openClientCount: 2,
      duplicateSocketsClosed: 1,
      hasGateway: false,
    });
  });

  it('reconciles duplicate gateway sockets by keeping the preferred attachment', () => {
    const olderGatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-old', connectedAt: 1 },
    });
    const newerGatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-new', connectedAt: 2 },
    });

    const { room } = createRelayRoomWithSockets([
      olderGatewaySocket,
      newerGatewaySocket,
    ]);

    const relay = room as unknown as {
      runtime: {
        gatewaySocket: FakeWebSocket | null;
        clients: Map<string, FakeWebSocket>;
      };
    };
    const summary = __testing.reconcileSockets(relay.runtime as never, { preferredSocket: olderGatewaySocket as never });

    expect(olderGatewaySocket.closeCalls).toEqual([]);
    expect(newerGatewaySocket.closeCalls).toEqual([{ code: __testing.SocketCloseCode.DEAD_SOCKET, reason: 'duplicate_socket' }]);
    expect(relay.runtime.gatewaySocket).toBe(olderGatewaySocket);
    expect(relay.runtime.clients.size).toBe(0);
    expect(summary).toMatchObject({
      totalSocketCount: 2,
      openClientCount: 0,
      duplicateSocketsClosed: 1,
      hasGateway: true,
    });
  });

  it('drops any buffered challenge when a fresh gateway socket replaces the previous gateway', () => {
    const oldGatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-old', connectedAt: 1 },
    });
    const newGatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-new', connectedAt: 2 },
    });

    const { room } = createRelayRoomWithSockets();
    const relay = room as unknown as {
      runtime: {
        gatewaySocket: FakeWebSocket | null;
        pendingChallenge: {
          data: string;
          queuedAt: number;
          gatewayClientId: string;
          traceId?: string;
        } | null;
      };
    };

    relay.runtime.gatewaySocket = oldGatewaySocket;
    relay.runtime.pendingChallenge = {
      data: JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'old-nonce' } }),
      queuedAt: 1_000,
      gatewayClientId: 'gw-old',
    };

    __testing.replaceGateway(relay.runtime as never, newGatewaySocket as never);

    expect(relay.runtime.gatewaySocket).toBe(newGatewaySocket);
    expect(relay.runtime.pendingChallenge).toBeNull();
    expect(oldGatewaySocket.closeCalls).toEqual([{ code: 4001, reason: 'replaced_by_new_gateway' }]);
  });

  it('drops a buffered challenge if it no longer belongs to the current gateway socket', () => {
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-current', connectedAt: 2 },
    });

    const { room } = createRelayRoomWithSockets();
    const relay = room as unknown as {
      runtime: {
        gatewaySocket: FakeWebSocket | null;
        pendingChallenge: {
          data: string;
          queuedAt: number;
          gatewayClientId: string;
          traceId?: string;
        } | null;
        roomGatewayId: string | null;
      };
    };

    relay.runtime.gatewaySocket = gatewaySocket;
    relay.runtime.roomGatewayId = 'gw_room_1';
    relay.runtime.pendingChallenge = {
      data: JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'stale-nonce' } }),
      queuedAt: 1_000,
      gatewayClientId: 'gw-stale',
    };

    const flushed = __testing.flushPendingChallenge(relay.runtime as never, 2_000);

    expect(flushed).toBe(false);
    expect(relay.runtime.pendingChallenge).toBeNull();
  });

  it('drops a buffered challenge when no client is awaiting a connect challenge', () => {
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-current', connectedAt: 2 },
    });

    const { room } = createRelayRoomWithSockets();
    const relay = room as unknown as {
      runtime: {
        gatewaySocket: FakeWebSocket | null;
        pendingChallenge: {
          data: string;
          queuedAt: number;
          gatewayClientId: string;
          traceId?: string;
        } | null;
        awaitingChallenge: Map<string, { clientId: string; queuedAt: number }>;
        roomGatewayId: string | null;
      };
    };

    relay.runtime.gatewaySocket = gatewaySocket;
    relay.runtime.roomGatewayId = 'gw_room_2';
    relay.runtime.pendingChallenge = {
      data: JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'orphaned-nonce' } }),
      queuedAt: 1_000,
      gatewayClientId: 'gw-current',
    };

    const flushed = __testing.flushPendingChallenge(relay.runtime as never, 2_000);

    expect(flushed).toBe(false);
    expect(relay.runtime.pendingChallenge).toBeNull();
  });

  it('does not flush a buffered challenge just because a client socket connected', () => {
    const clientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-1', connectedAt: 3 },
    });

    const { room } = createRelayRoomWithSockets();
    const relay = room as unknown as {
      runtime: {
        clients: Map<string, FakeWebSocket>;
        clientLastActivityAtById: Map<string, number>;
        activeClientId: string | null;
        challengeClientId: string | null;
        pendingChallenge: {
          data: string;
          queuedAt: number;
          gatewayClientId: string;
          traceId?: string;
        } | null;
      };
    };

    relay.runtime.pendingChallenge = {
      data: JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'stale-before-connect' } }),
      queuedAt: 1_000,
      gatewayClientId: 'gw-current',
    };

    __testing.handleClientConnected(relay.runtime as never, 'client-1', clientSocket as never);

    expect(clientSocket.sent).toEqual([]);
    expect(relay.runtime.pendingChallenge).not.toBeNull();
  });

  it('preserves existing activity timestamps for other clients during fetch-path reconciliation', () => {
    const existingClientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-existing', connectedAt: 1_000 },
    });
    const incomingClientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-new', connectedAt: 2_000 },
    });

    const { room } = createRelayRoomWithSockets([
      existingClientSocket,
      incomingClientSocket,
    ]);

    const relay = room as unknown as {
      runtime: {
        clients: Map<string, FakeWebSocket>;
        clientLastActivityAtById: Map<string, number>;
      };
    };

    relay.runtime.clients.set('client-existing', existingClientSocket);
    relay.runtime.clientLastActivityAtById.set('client-existing', 50_000);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(99_000);
    try {
      __testing.reconcileSockets(relay.runtime as never, { preferredSocket: incomingClientSocket as never });
    } finally {
      nowSpy.mockRestore();
    }

    expect(relay.runtime.clientLastActivityAtById.get('client-existing')).toBe(50_000);
    expect(relay.runtime.clientLastActivityAtById.get('client-new')).toBe(2_000);
  });

  it('alarm prunes dead sockets without interrupting tick delivery to healthy clients', async () => {
    const { room } = createRelayRoomWithSockets();
    const deadClient = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-dead', connectedAt: 1 },
    });
    deadClient.shouldThrowOnSend = true;
    const healthyClient = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-healthy', connectedAt: 2 },
    });

    const relay = room as unknown as {
      runtime: {
        clients: Map<string, FakeWebSocket>;
        clientLastActivityAtById: Map<string, number>;
      };
      alarm: () => Promise<void>;
    };
    await new Promise((resolve) => setTimeout(resolve, 0));
    relay.runtime.clients.set('client-dead', deadClient);
    relay.runtime.clients.set('client-healthy', healthyClient);
    relay.runtime.clientLastActivityAtById.set('client-dead', Date.now());
    relay.runtime.clientLastActivityAtById.set('client-healthy', Date.now());

    await relay.alarm();

    expect(deadClient.closeCalls).toEqual([{ code: __testing.SocketCloseCode.DEAD_SOCKET, reason: 'dead_socket' }]);
    expect(relay.runtime.clients.has('client-dead')).toBe(false);
    expect(relay.runtime.clientLastActivityAtById.has('client-dead')).toBe(false);
    expect(relay.runtime.clients.has('client-healthy')).toBe(true);
    expect(healthyClient.sent).toHaveLength(1);
    expect(JSON.parse(healthyClient.sent[0])).toMatchObject({ type: 'tick' });
  });

  it('keeps pairing sockets out of the normal client set and closes them when their ticket expires', async () => {
    const { room, storage } = createRelayRoomWithSockets();
    const pairingClient = new FakeWebSocket({
      attachment: {
        role: 'client',
        clientId: 'pairing-client',
        connectedAt: 1,
        authScope: 'pairing',
        ticketExpiresAt: 10_000,
      },
    });
    const relay = room as unknown as {
      runtime: {
        clients: Map<string, FakeWebSocket>;
        pairingClients: Map<string, FakeWebSocket>;
      };
      alarm: () => Promise<void>;
    };
    await new Promise((resolve) => setTimeout(resolve, 0));
    relay.runtime.pairingClients.set('pairing-client', pairingClient);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    try {
      await relay.alarm();
    } finally {
      nowSpy.mockRestore();
    }

    expect(relay.runtime.clients.size).toBe(0);
    expect(relay.runtime.pairingClients.size).toBe(0);
    expect(pairingClient.sent).toEqual([]);
    expect(pairingClient.closeCalls).toEqual([{ code: 4009, reason: 'pairing_ticket_expired' }]);
    expect(storage.alarmAt).toBeNull();
  });

  it('keeps legacy idle clients connected while requiring pong from capable clients', async () => {
    const { room } = createRelayRoomWithSockets();
    const legacyClient = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-legacy', connectedAt: 1 },
    });
    const capableClient = new FakeWebSocket({
      attachment: {
        role: 'client',
        clientId: 'client-capable',
        connectedAt: 1,
        capabilities: ['relay.client-pong.v1'],
        lastPongAt: 1,
      },
    });
    const relay = room as unknown as {
      runtime: {
        clients: Map<string, FakeWebSocket>;
        clientLastActivityAtById: Map<string, number>;
      };
      alarm: () => Promise<void>;
    };
    await new Promise((resolve) => setTimeout(resolve, 0));
    relay.runtime.clients.set('client-legacy', legacyClient);
    relay.runtime.clients.set('client-capable', capableClient);
    relay.runtime.clientLastActivityAtById.set('client-legacy', 1);
    relay.runtime.clientLastActivityAtById.set('client-capable', 1);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(200_000);
    try {
      await relay.alarm();
    } finally {
      nowSpy.mockRestore();
    }

    expect(relay.runtime.clients.has('client-legacy')).toBe(true);
    expect(legacyClient.closeCalls).toEqual([]);
    expect(relay.runtime.clients.has('client-capable')).toBe(false);
    expect(capableClient.closeCalls).toEqual([{ code: 4009, reason: 'client_pong_timeout' }]);
  });

  it('acknowledges capable client pongs locally without forwarding them to the gateway', async () => {
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-main', connectedAt: 1 },
    });
    const clientSocket = new FakeWebSocket({
      attachment: {
        role: 'client',
        clientId: 'client-pong',
        connectedAt: 2,
        capabilities: ['relay.client-pong.v1'],
        lastPongAt: 2,
      },
    });
    const { room, ready } = createRelayRoomWithSockets([gatewaySocket, clientSocket]);
    await ready;
    const relay = room as unknown as {
      runtime: { gatewaySocket: FakeWebSocket | null };
      webSocketMessage: (ws: WebSocket, message: string | ArrayBuffer) => Promise<void>;
    };
    relay.runtime.gatewaySocket = gatewaySocket;

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(50_000);
    try {
      await relay.webSocketMessage(clientSocket as never, JSON.stringify({ type: 'pong', ts: 49_000 }));
    } finally {
      nowSpy.mockRestore();
    }

    expect(gatewaySocket.sent).toEqual([]);
    expect(clientSocket.deserializeAttachment()).toMatchObject({ lastPongAt: 50_000 });
  });

  it('forces existing clients to reconnect when the local gateway session is lost', async () => {
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-main', connectedAt: 1 },
    });
    const clientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'client-active', connectedAt: 2 },
    });
    const { room } = createRelayRoomWithSockets();
    const relay = room as unknown as {
      runtime: {
        gatewaySocket: FakeWebSocket | null;
        clients: Map<string, FakeWebSocket>;
      };
      webSocketMessage: (ws: WebSocket, message: string | ArrayBuffer) => Promise<void>;
    };
    relay.runtime.gatewaySocket = gatewaySocket;
    relay.runtime.clients.set('client-active', clientSocket);

    await relay.webSocketMessage(
      gatewaySocket as never,
      `${__testing.CONTROL_PREFIX}${JSON.stringify({
        type: 'control',
        event: 'client.reconnect-required',
      })}`,
    );

    expect(clientSocket.closeCalls).toEqual([{ code: 4012, reason: 'gateway_reconnect_required' }]);
    expect(relay.runtime.clients.size).toBe(0);
    expect(gatewaySocket.sent.some((frame) => frame.includes('client_disconnected'))).toBe(true);
  });

  it('forwards client control frames to gateway with relay-injected sourceClientId', async () => {
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-main', connectedAt: 1 },
    });
    const clientSocket = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'ios-control', connectedAt: 2, traceId: 'trace-ios' },
    });
    const { room, ready } = createRelayRoomWithSockets([gatewaySocket, clientSocket]);
    await ready;
    const relay = room as unknown as {
      runtime: {
        gatewaySocket: FakeWebSocket | null;
        roomGatewayId: string | null;
      };
      webSocketMessage: (ws: WebSocket, message: string | ArrayBuffer) => Promise<void>;
    };

    relay.runtime.gatewaySocket = gatewaySocket;
    relay.runtime.roomGatewayId = 'gw_control_1';

    await relay.webSocketMessage(
      clientSocket as never,
      `${__testing.CONTROL_PREFIX}${JSON.stringify({
        type: 'control',
        event: 'bootstrap.hello',
        sourceClientId: 'spoofed-client',
      })}`,
    );

    expect(gatewaySocket.sent).toHaveLength(1);
    expect(JSON.parse(gatewaySocket.sent[0].slice(__testing.CONTROL_PREFIX.length))).toMatchObject({
      type: 'control',
      event: 'bootstrap.hello',
      sourceClientId: 'ios-control',
    });
  });

  it('routes gateway control frames only to the targeted client', async () => {
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-main', connectedAt: 1 },
    });
    const targetClient = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'ios-target', connectedAt: 2 },
    });
    const otherClient = new FakeWebSocket({
      attachment: { role: 'client', clientId: 'ios-other', connectedAt: 3 },
    });
    const { room, ready } = createRelayRoomWithSockets([gatewaySocket, targetClient, otherClient]);
    await ready;
    const relay = room as unknown as {
      runtime: {
        clients: Map<string, FakeWebSocket>;
        clientLastActivityAtById: Map<string, number>;
      };
      webSocketMessage: (ws: WebSocket, message: string | ArrayBuffer) => Promise<void>;
    };

    relay.runtime.clients.set('ios-target', targetClient);
    relay.runtime.clients.set('ios-other', otherClient);

    await relay.webSocketMessage(
      gatewaySocket as never,
      `${__testing.CONTROL_PREFIX}${JSON.stringify({
        type: 'control',
        event: 'bootstrap.challenge',
        targetClientId: 'ios-target',
      })}`,
    );

    expect(targetClient.sent).toHaveLength(1);
    expect(otherClient.sent).toEqual([]);
    expect(JSON.parse(targetClient.sent[0].slice(__testing.CONTROL_PREFIX.length))).toMatchObject({
      type: 'control',
      event: 'bootstrap.challenge',
      targetClientId: 'ios-target',
    });
  });

  it('does not cache targeted gateway control frames when the target client is missing', async () => {
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-main', connectedAt: 1 },
    });
    const { room, ready } = createRelayRoomWithSockets([gatewaySocket]);
    await ready;
    const relay = room as unknown as {
      runtime: {
        clients: Map<string, FakeWebSocket>;
      };
      webSocketMessage: (ws: WebSocket, message: string | ArrayBuffer) => Promise<void>;
    };

    await relay.webSocketMessage(
      gatewaySocket as never,
      `${__testing.CONTROL_PREFIX}${JSON.stringify({
        type: 'control',
        event: 'bootstrap.challenge',
        targetClientId: 'ios-missing',
      })}`,
    );

    expect(relay.runtime.clients.size).toBe(0);
  });

  it('drops gateway messages when no active client is connected', async () => {
    const gatewaySocket = new FakeWebSocket({
      attachment: { role: 'gateway', clientId: 'gw-drop', connectedAt: 1 },
    });
    const { room, ready } = createRelayRoomWithSockets([gatewaySocket]);
    await ready;
    const relay = room as unknown as {
      webSocketMessage: (ws: WebSocket, message: string | ArrayBuffer) => Promise<void>;
    };

    await relay.webSocketMessage(gatewaySocket as never, 'gateway-message-without-client');
  });

});
