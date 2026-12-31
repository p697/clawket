import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ClaudeCodeRelayRoom, CodexRelayRoom, DeepSeekHarnessRelayRoom, HermesRelayRoom, LocalModelRelayRoom, PiRelayRoom, RelayRoom,
} from '../index';
import { isReservedPresenceControl } from './control';
import { reconcileGatewayLiveness } from './heartbeat';
import { handleClientConnected, handleGatewayConnected } from './routing';
import type { RelayRuntime } from './runtime';
import { GATEWAY_OWNER_KEY, SOCKET_CLOSE_CODES, type Env, type SocketAttachment } from './types';

const NOW = 1_767_139_200_000;
const PREFIX = '__clawket_relay_control__:';
const OFFLINE = `${PREFIX}{"type":"control","event":"owner_presence","online":false`;
const ONLINE = `${PREFIX}{"type":"control","event":"owner_presence","online":true}`;
const presenceFrames = (socket: Socket) => socket.log.filter(line => line.includes('owner_presence'));

class Socket {
  readyState: number = WebSocket.OPEN;
  /** Sends and closes in the order the client would see them. */
  readonly log: string[] = [];
  constructor(private attachment: SocketAttachment) {}
  deserializeAttachment() { return this.attachment; }
  serializeAttachment(value: SocketAttachment) { this.attachment = structuredClone(value); }
  send(value: string) { this.log.push(value); }
  close(code: number) { this.log.push(`close ${code}`); }
  ws() { return this as unknown as WebSocket; }
}
const client = (clientId: string, extra: Partial<SocketAttachment> = {}) =>
  new Socket({ role: 'client', clientId, connectedAt: 1, authScope: 'full', ...extra });
const owner = () => new Socket({ role: 'gateway', clientId: 'computer', connectedAt: 1 });

async function open(Room: typeof RelayRoom, sockets: Socket[], record?: Record<string, unknown>) {
  const stored = new Map<string, unknown>(record ? [[GATEWAY_OWNER_KEY, record]] : []);
  const puts: unknown[] = [];
  let ready: Promise<unknown> = Promise.resolve();
  const storage = {
    get: async (key: string) => stored.get(key),
    put: async (key: string, value: unknown) => { stored.set(key, value); puts.push(value); },
    list: async () => new Map(), delete: async () => 0,
    getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {},
  };
  const room = new Room({
    storage, id: { toString: () => 'room' }, getWebSockets: () => sockets.map(socket => socket.ws()),
    blockConcurrencyWhile: (work: () => Promise<unknown>) => { ready = work(); return ready; },
  } as unknown as DurableObjectState, {} as Env);
  await ready;
  return { room, puts, stored, runtime: (room as unknown as { runtime: RelayRuntime }).runtime };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const ROOMS = [
  ['openclaw', RelayRoom, 'gatewayId'], ['hermes', HermesRelayRoom, 'bridgeId'], ['codex', CodexRelayRoom, 'gatewayId'],
  ['claude-code', ClaudeCodeRelayRoom, 'gatewayId'], ['pi', PiRelayRoom, 'gatewayId'],
  ['deepseek-harness', DeepSeekHarnessRelayRoom, 'gatewayId'], ['local-model', LocalModelRelayRoom, 'gatewayId'],
] as const;

describe.each(ROOMS)('%s owner presence', (_backend, Room, principal) => {
  it('tells only a client that asked, on connecting, and leaves an unknown time out', async () => {
    const known = await open(Room, [], { [principal]: 'computer', seenAt: NOW });
    const asked = client('asked', { presence: true }); const legacy = client('legacy');
    handleClientConnected(known.runtime, 'asked', asked.ws());
    handleClientConnected(known.runtime, 'legacy', legacy.ws());
    expect(asked.log).toEqual([`${OFFLINE},"lastSeenAt":${NOW}}`]);
    expect(legacy.log).toEqual([]);

    const fresh = await open(Room, []);
    const first = client('first', { presence: true });
    handleClientConnected(fresh.runtime, 'first', first.ws());
    expect(first.log).toEqual([`${OFFLINE}}`]);

    const there = await open(Room, [owner()]);
    const joined = client('joined', { presence: true });
    handleClientConnected(there.runtime, 'joined', joined.ws());
    expect(joined.log).toEqual([ONLINE]);
  });

  it('says the computer left, or came back, before the close both share', async () => {
    vi.useFakeTimers({ now: NOW });
    const computer = owner(); const asked = client('asked', { presence: true }); const legacy = client('legacy');
    const { room } = await open(Room, [computer, asked, legacy], { [principal]: 'computer', seenAt: 1 });
    await room.webSocketClose(computer.ws(), 1006, '');
    expect(asked.log).toEqual([`${OFFLINE},"lastSeenAt":${NOW}}`, 'close 4011']);
    expect(legacy.log).toEqual(['close 4011']);
  });

  it('announces a first computer to clients that already wait, without closing them', async () => {
    const asked = client('asked', { presence: true }); const legacy = client('legacy');
    const { runtime } = await open(Room, [asked, legacy]);
    runtime.gatewaySocket = owner().ws();
    handleGatewayConnected(runtime);
    expect(presenceFrames(asked)).toEqual([ONLINE]);
    expect(legacy.log).toEqual([]);
  });

  it('still notices a computer whose close woke a hibernated room, and leaves the owner lease alone', async () => {
    vi.useFakeTimers({ now: NOW });
    const computer = owner(); computer.readyState = WebSocket.CLOSED;
    const asked = client('asked', { presence: true }); const legacy = client('legacy');
    const { room, stored, puts } = await open(Room, [computer, asked, legacy], { [principal]: 'computer', seenAt: 5 });
    asked.log.length = 0; legacy.log.length = 0;
    await room.webSocketClose(computer.ws(), 1006, '');
    expect(asked.log).toEqual([`${OFFLINE},"lastSeenAt":${NOW}}`]);
    expect(legacy.log).toEqual([]);
    expect(puts).toHaveLength(1);
    expect(stored.get(GATEWAY_OWNER_KEY)).toEqual({ [principal]: 'computer', seenAt: 5, closedAt: NOW });

    const woken = await open(Room, [], stored.get(GATEWAY_OWNER_KEY) as Record<string, unknown>);
    const later = client('later', { presence: true });
    handleClientConnected(woken.runtime, 'later', later.ws());
    expect(later.log).toEqual([`${OFFLINE},"lastSeenAt":${NOW}}`]);
  });

  it('never tells a restricted pairing socket and never writes the time to a log', async () => {
    vi.useFakeTimers({ now: NOW });
    const lines: string[] = [];
    const capture = (line?: unknown) => { lines.push(String(line)); };
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);
    const computer = owner(); const asked = client('asked', { presence: true });
    const pairing = client('ticket', { authScope: 'pairing', presence: true });
    const { room, runtime } = await open(Room, [computer, asked]);
    runtime.pairingClients.set('ticket', pairing.ws());
    await room.webSocketClose(computer.ws(), 1006, '');
    expect(presenceFrames(pairing)).toEqual([]);
    expect(presenceFrames(asked)).toHaveLength(1);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toMatch(/lastSeenAt|closedAt/);
  });
});

it('tells clients at once when the Hermes watchdog gives up on a computer that fell silent, and never repeats it', async () => {
  // A sleeping computer sends no close, so its socket can linger long after the Relay stops trusting it.
  const computer = owner(); const asked = client('asked', { presence: true }); const legacy = client('legacy');
  const { runtime } = await open(HermesRelayRoom, [computer, asked, legacy], { bridgeId: 'computer', seenAt: NOW });
  const close = computer.close.bind(computer);
  computer.close = code => { close(code); computer.readyState = WebSocket.CLOSING; };
  runtime.gatewayPingCapability = 'supported';
  reconcileGatewayLiveness(runtime, NOW + 60_000);
  expect(asked.log).toEqual([]);
  for (const at of [NOW + 200_000, NOW + 230_000]) reconcileGatewayLiveness(runtime, at);
  expect(computer.log).toContain(`close ${SOCKET_CLOSE_CODES.IDLE_OR_STALE_TIMEOUT}`);
  expect(asked.log).toEqual([`${OFFLINE},"lastSeenAt":${NOW}}`]);
  expect(legacy.log).toEqual([]);
});

it('reserves the frame for the Relay', () => {
  expect(isReservedPresenceControl(ONLINE)).toBe(true);
});
