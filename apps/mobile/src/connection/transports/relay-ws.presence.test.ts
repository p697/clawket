import type { ReachabilityEvidence } from '../reachability';
import { RELAY_CONTROL_PREFIX } from '../protocol/relay-control';
import { RELAY_HANDSHAKE_TIMEOUT_MS, RELAY_OWNER_ABSENT_RECHECK_MS, RelayWsTransport } from './relay-ws';
import type { WebSocketLike } from './types';

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror = null;
  onclose = null;
  send(): void {}
  close(): void { this.readyState = 3; }
  open(): void { this.readyState = 1; this.onopen?.(); }
  presence(online: boolean, lastSeenAt?: number): void {
    this.onmessage?.({ data: `${RELAY_CONTROL_PREFIX}${JSON.stringify({ type: 'control', event: 'owner_presence', online, lastSeenAt })}` });
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const evidence: ReachabilityEvidence[] = [];
  const transport = new RelayWsTransport({
    url: 'wss://relay.example/ws', reconnectJitter: false, onReachability: item => evidence.push(item),
    webSocketFactory: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
  });
  const retired = jest.fn(); const messages = jest.fn();
  transport.onSocketRetired(retired); transport.onMessage(messages);
  transport.connect();
  sockets[0]!.open();
  return { evidence, messages, retired, sockets, transport };
}

describe('Relay owner presence', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('waits on the open socket while the computer is away and starts over the moment it returns', () => {
    const { evidence, messages, sockets, transport } = setup();
    sockets[0]!.presence(false, 1_767_139_200_000);
    expect(evidence).toEqual([{ kind: 'computer', online: false, lastSeenAt: 1_767_139_200_000 }]);
    expect(transport.state).toBe('reconnecting');
    // Neither the adapter's refusal backoff nor the handshake deadline replaces the socket.
    transport.retryHandshake(30_000);
    transport.reconnectAfterRefusal('refused');
    jest.advanceTimersByTime(RELAY_HANDSHAKE_TIMEOUT_MS + 1_000);
    expect(sockets).toHaveLength(1);
    sockets[0]!.presence(true);
    expect(sockets).toHaveLength(2);
    expect(transport.state).toBe('connecting');
    expect(messages).not.toHaveBeenCalled();
  });

  it('ends requests in flight when the computer leaves a working connection', () => {
    const { retired, sockets, transport } = setup();
    sockets[0]!.presence(true);
    expect(retired).not.toHaveBeenCalled();
    transport.markReady();
    sockets[0]!.presence(false);
    expect(retired).toHaveBeenCalledTimes(1);
    expect(transport.state).toBe('reconnecting');
    transport.markReady();
    expect(transport.state).toBe('reconnecting');
    expect(sockets).toHaveLength(1);
  });

  it('asks again on an explicit attempt and after a long silence', () => {
    const { sockets, transport } = setup();
    sockets[0]!.presence(false);
    transport.connect();
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    sockets[1]!.presence(false);
    jest.advanceTimersByTime(RELAY_OWNER_ABSENT_RECHECK_MS);
    expect(sockets).toHaveLength(3);
  });

  it('reads an older Relay refusing a request, and keeps passing it on', () => {
    const { evidence, messages, sockets, transport } = setup();
    const refusal = JSON.stringify({ type: 'res', id: '1', ok: false, error: { code: 'BRIDGE_UNAVAILABLE', message: 'offline' } });
    sockets[0]!.onmessage?.({ data: refusal });
    expect(evidence).toEqual([{ kind: 'computer', online: false }]);
    expect(messages).toHaveBeenCalledWith(refusal);
    // No frame will announce the return, so the ordinary retry stays.
    transport.retryHandshake(2_000);
    jest.advanceTimersByTime(2_000);
    expect(sockets).toHaveLength(2);
  });
});
