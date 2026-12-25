import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeGateway, KEY, No, startClaw, TOKEN } from '../../test/fake-gateway';
import { temporaryHome } from '../../test/home';
import { deviceIn } from './device';
import { OpenClaw } from './backend';
import type { Local } from './local';

const made: OpenClaw[] = [];
afterEach(async () => {
  for (const claw of made.splice(0)) await claw.stop();
});
const alone = async (gateway: Local['gateway']) => {
  const claw = new OpenClaw({ folder: temporaryHome(), version: '4.0.0', local: { gateway, media: '', state: '' } });
  made.push(claw);
  await claw.start(() => {});
  return claw;
};

describe('the connection to a Gateway', () => {
  it('introduces the engine as a device of its own and keeps its key', async () => {
    const { claw, folder, gateway } = await startClaw();
    expect(claw.seat).toMatchObject({ state: 'ready', note: { say: 'seat.connected', with: { version: '2026.10.2' } } });
    expect(claw.seat.members).toEqual([{ id: 'main', name: 'Molly' }, { id: 'work', name: 'Otto' }]);
    const [connect] = gateway.of('connect');
    expect(connect).toMatchObject({ role: 'operator', minProtocol: 3, maxProtocol: 4, auth: { token: TOKEN }, client: { id: 'gateway-client', displayName: 'Clawket' } });
    const kept = readFileSync(join(folder, 'openclaw', 'device.json'), 'utf8');
    expect(kept).not.toContain(TOKEN);
    const again = deviceIn(join(folder, 'openclaw'));
    expect(again.id).toBe((connect!.device as { id: string }).id);
    // Reading what changes everywhere must not count as opening a conversation.
    expect(gateway.asked.map(({ method }) => method)).not.toContain('sessions.messages.subscribe');
  });

  it.each([
    ['NOT_PAIRED', { details: { code: 'PAIRING_REQUIRED', requestId: 'one' } }, 'denied', 'tip.openclaw.allowDevice'],
    ['INVALID_REQUEST', { details: { code: 'AUTH_TOKEN_MISMATCH' } }, 'denied', undefined],
    ['INVALID_REQUEST', { details: { code: 'PROTOCOL_MISMATCH' } }, 'outdated', undefined],
    ['UNAVAILABLE', { details: { reason: 'startup-sidecars' }, retryable: true, retryAfterMs: 50_000 }, 'connecting', undefined],
    ['INVALID_REQUEST', {}, 'failed', undefined],
  ])('says why it is refused: %s %j', async (code, more, state, tip) => {
    const { claw, events } = await startClaw((gateway) => {
      gateway.on.connect = () => {
        throw new No(code, more);
      };
    });
    expect(claw.seat.state).toBe(state);
    expect((claw.seat.tip as { say: string } | undefined)?.say).toBe(tip);
    expect(JSON.stringify([claw.seat, events])).not.toContain('private');
    await expect(claw.list()).rejects.toThrow('offline');
    await expect(claw.stand()).rejects.toThrow();
  });

  it('tells one that is not installed from one that is not open', async () => {
    expect((await alone(() => undefined)).seat).toMatchObject({ state: 'absent', tip: { say: 'tip.whenInstalled' } });
    const port = await new Promise<number>((resolve) => {
      const gateway = new FakeGateway();
      void gateway.listen().then(() => gateway.close()).then(() => resolve(gateway.port));
    });
    const closed = await alone(() => ({ url: `ws://127.0.0.1:${port}`, auth: {} }));
    expect(closed.seat).toMatchObject({ state: 'offline', tip: { say: 'tip.openclaw.open' } });
    // Its settings cannot be read, or it has a certificate that nobody can compare.
    expect((await alone(() => {
      throw new Error(TOKEN);
    })).seat.state).toBe('failed');
    expect((await alone(() => ({ url: 'wss://127.0.0.1:1', auth: {}, certificate: null }))).seat.state).toBe('failed');
  });

  it('counts the devices that wait for the user, apart from its own', async () => {
    const { claw, gateway, of } = await startClaw((fake) => {
      fake.on['device.pair.list'] = () => ({ pending: [{ requestId: 'a', deviceId: 'a phone' }] });
    });
    expect(claw.seat.tip).toEqual({ say: 'tip.pairRequests', with: { count: 1 } });
    const own = (gateway.of('connect')[0]!.device as { id: string }).id;
    gateway.on['device.pair.list'] = () => ({ pending: [{ requestId: 'b', deviceId: own }] });
    const before = of('seat').length;
    gateway.event('device.pair.resolved', { requestId: 'a', decision: 'approved' });
    await vi.waitFor(() => expect(of('seat').length).toBe(before + 1));
    expect(claw.seat.tip).toBeUndefined();
  });

  it('comes back after a restart, and is only connecting meanwhile', async () => {
    const { claw, gateway, of } = await startClaw((fake) => void fake.row(KEY));
    const before = of('seat').length;
    gateway.drop();
    await vi.waitFor(() => expect(of('seat').length).toBeGreaterThan(before));
    expect(claw.seat.state).toBe('connecting');
    await vi.waitFor(() => expect(claw.seat.state).toBe('ready'), 5_000);
    expect(gateway.of('sessions.subscribe')).toHaveLength(2);
    expect((await claw.list()).map(({ session }) => session)).toContain(KEY);
  });

  it('survives what nobody understands, and stays closed once it is stopped', async () => {
    const { claw, gateway, of } = await startClaw((fake) => void fake.row(KEY));
    for (const payload of [null, 5, 'x', [], {}, { runId: 5, state: {} }, { runId: 'a', sessionKey: KEY, state: 'final', message: { content: [null, 5] } }, { request: 5, id: {} }]) {
      for (const event of ['chat', 'agent', 'session.tool', 'exec.approval.requested', 'question.requested', 'sessions.changed', 'device.pair.resolved', 'unheard-of']) {
        gateway.event(event, payload as never);
      }
    }
    gateway.says('theirs', 'Hello');
    await vi.waitFor(() => expect(of('agent_message_chunk').at(-1)).toMatchObject({ text: 'Hello' }));
    await claw.stop();
    const { length } = gateway.of('connect');
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(gateway.of('connect')).toHaveLength(length);
  });

  it('says that nothing was sent, or that nobody knows', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      fake.policy = { maxPayload: 2_000 };
    });
    const message = { text: 'Hello', files: [], nonce: 'a-nonce-of-a-test-1' };
    const file = { name: 'a.png', mime: 'image/png', data: new Uint8Array(3_000) };
    await expect(claw.send(KEY, { ...message, files: [file] })).rejects.toMatchObject({ why: { say: 'error.tooLarge' } });
    gateway.on['chat.send'] = () => {
      gateway.drop();
      return new Promise(() => {});
    };
    await expect(claw.send(KEY, message)).rejects.toMatchObject({ name: 'Lost' });
    await expect(claw.send(KEY, message)).rejects.toMatchObject({ why: { say: 'error.offline' } });
    expect(gateway.of('chat.send')).toHaveLength(1);
  });
});
