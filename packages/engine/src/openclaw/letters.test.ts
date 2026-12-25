import { describe, expect, it } from 'vitest';
import { KEY, No, startClaw, type FakeGateway } from '../../test/fake-gateway';

const NONCE = 'a-nonce-of-a-test-1';
const OTHER = 'a-nonce-of-a-test-2';
const words = (nonce = NONCE) => ({ text: 'Is the roof dry?', files: [], nonce });
const keyed = (nonce: string) => ({ idempotencyKey: `${nonce}:user` });
const failing = (more?: (fake: FakeGateway) => void) => startClaw((fake) => {
  fake.row(KEY);
  fake.on['chat.send'] = () => {
    throw new No('UNAVAILABLE');
  };
  more?.(fake);
});

describe('a message', () => {
  it('goes with its files, and its answer never leaves the conversation', async () => {
    const { claw, gateway } = await startClaw((fake) => void fake.row(KEY));
    const file = { name: 'roof.png', mime: 'image/png', data: new Uint8Array([1, 2, 3]) };
    expect(await claw.send(KEY, { ...words(), files: [file, { ...file, name: 'a.pdf', mime: 'application/pdf' }] })).toEqual({ runId: NONCE });
    expect(gateway.of('chat.send')).toEqual([{
      sessionKey: KEY, message: 'Is the roof dry?', deliver: false, idempotencyKey: NONCE,
      attachments: [
        { type: 'image', mimeType: 'image/png', fileName: 'roof.png', content: 'AQID' },
        { type: 'file', mimeType: 'application/pdf', fileName: 'a.pdf', content: 'AQID' },
      ],
    }]);
  });

  it('that was refused was not sent', async () => {
    const { claw, gateway, of } = await startClaw((fake) => {
      fake.on['chat.send'] = () => {
        throw new No('INVALID_REQUEST');
      };
    });
    await expect(claw.send(KEY, words())).rejects.toMatchObject({ why: { say: 'error.other' } });
    // A run of somebody else, which said nothing, has nothing to do with it.
    gateway.ends(NONCE);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(of('run_finished')).toEqual([]);
  });

  it('that failed on its way is looked for before anybody says so', async () => {
    const lost = await failing((fake) => void fake.write(KEY, 'user', 'Before', keyed(OTHER)));
    await expect(lost.claw.send(KEY, words())).rejects.toMatchObject({ why: { say: 'error.other' } });
    const found = await failing((fake) => void fake.write(KEY, 'user', 'Is the roof dry?', keyed(NONCE)));
    expect(await found.claw.send(KEY, words())).toEqual({});
    // An older Gateway writes no nonces, so nobody knows.
    const silent = await failing((fake) => void fake.write(KEY, 'user', 'Is the roof dry?'));
    await expect(silent.claw.send(KEY, words())).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('that was answered long ago begins no run', async () => {
    const { claw, gateway, of } = await startClaw((fake) => void fake.row(KEY));
    gateway.on['chat.send'] = () => ({ runId: NONCE, status: 'ok' });
    expect(await claw.send(KEY, words())).toEqual({});
    expect(of('run_started')).toEqual([]);
  });
});

/** As the Gateway of 2026.10 answers. */
const history = (more: object = {}, info: object = { hasActiveRun: false, activeRunIds: [] }) => () => ({
  messages: [{ role: 'user', content: 'Before', ...keyed('a-nonce-of-a-test-9') }], sessionInfo: { key: KEY, ...info }, pendingInputs: { items: [], total: 0 }, ...more,
});

describe('the evidence of a message', () => {
  it('that waits for the run before it is there, and sent only once', async () => {
    const { claw, gateway } = await failing();
    const waiting = (runId: string, more: object = {}) => history({ pendingInputs: { items: [{ id: 'x', runId, state: 'queued' }], total: 1, ...more } }, { hasActiveRun: true });
    gateway.on['chat.history'] = waiting(NONCE);
    expect(await claw.evidence(NONCE, KEY)).toEqual({ session: KEY, to: 'sent' });
    expect(await claw.send(KEY, words())).toEqual({});
    gateway.on['chat.history'] = history({}, { hasActiveRun: true, activeRunIds: [NONCE] });
    expect(await claw.evidence(NONCE, KEY)).toEqual({ session: KEY, to: 'sent' });
    // The Gateway tells of only some that wait.
    gateway.on['chat.history'] = history({ pendingInputs: { items: [{ id: 'x', runId: OTHER }], total: 30, nextBefore: 'x' } });
    await expect(claw.evidence(NONCE, KEY)).rejects.toThrow('a run goes on');
  });

  it.each([
    ['somebody else began it', { hasActiveRun: true, activeRunIds: ['theirs'] }],
    ['nobody knows which', { hasActiveRun: true }],
    ['an older Gateway does not say', {}],
  ])('is not denied while a run may go on: %s', async (_, info) => {
    const { claw, gateway } = await failing((fake) => void (fake.on['chat.history'] = history({}, info)));
    await expect(claw.evidence(NONCE, KEY)).rejects.toThrow('a run goes on');
    await expect(claw.send(KEY, words())).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    gateway.on['chat.history'] = history();
    expect(await claw.evidence(NONCE, KEY)).toBeUndefined();
  });

  it('is found far back, and a missing one is only missing when all was seen', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      fake.row(KEY);
      fake.write(KEY, 'user', 'First', keyed(NONCE));
      for (let index = 0; index < 500; index += 1) fake.write(KEY, 'assistant', `Message ${index}`);
    });
    expect(await claw.evidence(NONCE, KEY)).toEqual({ session: KEY, to: 'sent' });
    expect(gateway.of('chat.history')).toHaveLength(3);
    expect(await claw.evidence(OTHER, KEY)).toBeUndefined();
    for (let index = 0; index < 1_000; index += 1) gateway.write(KEY, 'assistant', `Later ${index}`);
    await expect(claw.evidence(OTHER, KEY)).rejects.toThrow('too far back');
  });

  it('is not denied while a run goes on, after a reset, or by an older Gateway', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      fake.row(KEY);
      fake.on['chat.history'] = () => ({ messages: [], inFlightRun: { runId: 'theirs', text: '' } });
    });
    await expect(claw.evidence(NONCE, KEY)).rejects.toThrow('a run goes on');
    gateway.on['chat.history'] = () => ({ messages: [], inFlightRun: { runId: NONCE, text: '' } });
    expect(await claw.evidence(NONCE, KEY)).toEqual({ session: KEY, to: 'sent' });
    gateway.on['chat.history'] = () => ({ messages: [{ role: 'system', content: '', timestamp: 5, __openclaw: { id: 'r', kind: 'reset' } }] });
    await expect(claw.evidence(NONCE, KEY)).rejects.toThrow('a reset');
    gateway.on['chat.history'] = history({ messages: [{ role: 'user', content: 'Hello', __openclaw: { id: '1' } }] });
    await expect(claw.evidence(NONCE, KEY)).rejects.toThrow('no nonces');
  });

  it('knows a guidance from a message', async () => {
    const { claw, gateway } = await startClaw((fake) => void fake.row(KEY));
    await claw.send(KEY, words());
    await claw.steer(KEY, NONCE, words(OTHER));
    gateway.write(KEY, 'user', 'And the wall', keyed(OTHER));
    expect(await claw.evidence(OTHER, KEY)).toEqual({ session: KEY, to: 'steered' });
  });
});
