import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ urls: [] as URL[], sockets: [] as any[] }));
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  class Socket extends EventEmitter {
    static OPEN = 1; static CONNECTING = 0; readyState = 1; bufferedAmount = 0;
    send = vi.fn(); ping = vi.fn(); close = vi.fn(); terminate = vi.fn(() => this.emit('close', 1006, Buffer.alloc(0)));
    constructor(url: string | URL) { super(); state.urls.push(new URL(url)); state.sockets.push(this); }
  }
  return { default: Socket };
});
import { ClaudeRelay } from './claude-code/relay.js';
import { CodexRelay } from './codex/relay.js';
import { DshRelay } from './deepseek-harness/relay.js';
import { HermesRelayRuntime } from './hermes/relay.js';
import { LocalModelRelay } from './local-model/relay.js';
import { BridgeRuntime } from './openclaw/runtime.js';
import { PiRelay } from './pi/relay.js';
import { RelayRegistration, relayOwnerInstanceId } from './relay-identity.js';

const MINUTE = 60_000;
afterEach(() => { vi.useRealTimers(); state.sockets.length = 0; state.urls.length = 0; });

describe('RelayRegistration', () => {
  function fixture() {
    let now = 0; const lines: string[] = [];
    const registration = new RelayRegistration('pi', line => lines.push(line), () => now);
    return { registration, lines, advance: (ms: number) => { now += ms; } };
  }
  it('needs refusals that repeat across time, not a burst', () => {
    const { registration, lines, advance } = fixture();
    for (let i = 0; i < 20; i++) registration.upgradeRefused(404);
    expect(registration.retryDelayMs(30_000)).toBe(30_000);
    advance(10 * MINUTE); registration.upgradeRefused(404);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('clawket pair --backend pi');
    expect([1, 2, 3, 4, 5].map(() => registration.retryDelayMs(30_000) / MINUTE)).toEqual([10, 20, 40, 60, 60]);
    advance(MINUTE); registration.upgradeRefused(404);
    expect(lines, 'the finding is written once').toHaveLength(1);
  });
  it.each([401, 409, 'open'] as const)('starts over after the Relay recognizes the registration: %s', outcome => {
    const { registration, lines, advance } = fixture();
    for (let i = 0; i < 6; i++) { registration.upgradeRefused(404); advance(MINUTE); }
    if (outcome === 'open') registration.recognized(); else registration.upgradeRefused(outcome);
    advance(5 * MINUTE); registration.upgradeRefused(404);
    expect(lines).toEqual([]);
    expect(registration.retryDelayMs(1_000)).toBe(1_000);
  });
  it('does not take an outage as proof either way', () => {
    const { registration, lines, advance } = fixture();
    for (let i = 0; i < 6; i++) { registration.upgradeRefused(i % 2 ? 503 : 404); advance(2 * MINUTE); }
    expect(lines).toEqual([]);
    registration.upgradeRefused(404); registration.upgradeRefused(404);
    expect(lines).toHaveLength(1);
  });
});

it('keeps one instance id per pairing and computer', () => {
  expect(relayOwnerInstanceId('gw_a', 'mac')).toBe(relayOwnerInstanceId('gw_a', 'mac'));
  expect(new Set([relayOwnerInstanceId('gw_a', 'mac'), relayOwnerInstanceId('gw_b', 'mac'), relayOwnerInstanceId('gw_a', 'other')]).size).toBe(3);
});

const config = { relayUrl: 'wss://example.test/ws', gatewayId: 'gw_test', relaySecret: 'grs_test' };
const service = () => ({ conversation: new EventEmitter() }) as never;
const agents = [
  ['codex', (log: (line: string) => void) => new CodexRelay(service(), config, () => {}, log)],
  ['claude-code', (log: (line: string) => void) => new ClaudeRelay(service(), config, () => {}, log)],
  ['pi', (log: (line: string) => void) => new PiRelay(service(), config, () => {}, log)],
  ['deepseek-harness', (log: (line: string) => void) => new DshRelay(service(), config, () => {}, log)],
  ['local-model', (log: (line: string) => void) => new LocalModelRelay(service(), config, () => {}, log)],
  ['openclaw', (onLog: (line: string) => void) => new BridgeRuntime({ onLog, gatewayUrl: 'ws://127.0.0.1:1',
    config: { ...config, serverUrl: 'https://example.test', instanceId: 'inst', displayName: null, createdAt: '', updatedAt: '' } })],
  ['hermes', (onLog: (line: string) => void) => new HermesRelayRuntime({ onLog, bridgeUrl: 'ws://127.0.0.1:1',
    config: { ...config, bridgeId: 'hbg_test', serverUrl: 'https://example.test', instanceId: 'inst', displayName: null, createdAt: '', updatedAt: '' } })],
] as const;

it.each(agents)('%s stops asking every few seconds for a registration that is gone', async (backend, create) => {
  vi.useFakeTimers();
  const lines: string[] = [];
  const relay = create(line => lines.push(line));
  void relay.start();
  await vi.advanceTimersByTimeAsync(0);
  let answered = 0;
  const refuse = () => {
    while (answered < state.sockets.length) {
      const socket = state.sockets[answered++];
      if (socket.listenerCount('unexpected-response')) socket.emit('unexpected-response', {}, { statusCode: 404, destroy() {} });
      else { socket.emit('error', new Error('Unexpected server response: 404')); socket.emit('close', 1006, Buffer.alloc(0)); }
    }
  };
  refuse();
  for (let second = 0; second < 11 * 60; second++) { await vi.advanceTimersByTimeAsync(1_000); refuse(); }
  expect(lines.filter(line => line.includes(`clawket pair --backend ${backend}`))).toHaveLength(1);
  const attempts = state.sockets.length;
  for (let minute = 0; minute < 24 * 60; minute++) { await vi.advanceTimersByTimeAsync(MINUTE); refuse(); }
  expect(state.sockets.length - attempts, 'attempts in the next day').toBeLessThanOrEqual(27);
  expect(state.sockets.length - attempts).toBeGreaterThanOrEqual(23);
  await relay.stop();
  expect(vi.getTimerCount()).toBe(0);
});
