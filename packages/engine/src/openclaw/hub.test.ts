import { describe, expect, it, vi } from 'vitest';
import { KEY, makeClaw, type FakeGateway } from '../../test/fake-gateway';
import { startHub } from '../../test/fake-hub';

const ITEM = `openclaw:${KEY}`;
const setUp = async (before?: (gateway: FakeGateway) => void) => {
  const { claw, gateway } = await makeClaw((fake) => {
    fake.row(KEY, { label: 'The roof' });
    fake.write(KEY, 'user', 'Good morning');
    fake.write(KEY, 'assistant', 'Good morning!');
    before?.(fake);
  });
  const hub = await startHub([claw]);
  return { ...hub, gateway, window: hub.page() };
};
const soon = (check: () => void) => vi.waitFor(check, 4_000);

describe('OpenClaw in the hub', () => {
  it('is listed, opened, asked and answers, and every reader sees the same', async () => {
    const { gateway, send, window } = await setUp();
    await soon(() => expect(window.item(ITEM)).toMatchObject({ title: 'The roof' }));
    window.attached.view(ITEM);
    await soon(() => expect(JSON.stringify(window.conv(ITEM))).toContain('Good morning!'));
    await send(ITEM, 'Is it dry?');
    const [{ idempotencyKey }] = gateway.of('chat.send') as [{ idempotencyKey: string }];
    gateway.says(idempotencyKey, 'It is');
    await soon(() => expect(window.of('live').at(-1)).toMatchObject({ live: { text: 'It is' } }));
    expect(window.item(ITEM)?.state).toBe('run');
    gateway.write(KEY, 'user', 'Is it dry?', { idempotencyKey: `${idempotencyKey}:user` });
    gateway.write(KEY, 'assistant', 'It is dry.');
    gateway.row(KEY, { label: 'The roof', lastMessagePreview: 'It is dry.' });
    gateway.ends(idempotencyKey, 'It is dry.');
    await soon(() => expect(window.item(ITEM)?.state).not.toBe('run'));
    await soon(() => {
      const { turns } = window.conv(ITEM)!;
      expect(turns.map(({ me, reply }) => [me?.text, reply.map(({ text }) => text)])).toEqual([['Good morning', ['Good morning!']], ['Is it dry?', ['It is dry.']]]);
    });
    expect(gateway.of('chat.send')).toHaveLength(1);
  });

  it('holds what cannot be sent while the Gateway is away, and sends it once', async () => {
    const { gateway, send, window } = await setUp();
    await soon(() => expect(window.item(ITEM)).toBeDefined());
    window.attached.view(ITEM);
    let answer = () => {};
    gateway.on['chat.send'] = ({ idempotencyKey }) => {
      // It arrives, and the connection ends before anybody hears that.
      gateway.write(KEY, 'user', 'Is it dry?', { idempotencyKey: `${String(idempotencyKey)}:user` });
      gateway.write(KEY, 'assistant', 'It is dry.');
      gateway.drop();
      return new Promise((resolve) => (answer = () => resolve({})));
    };
    await send(ITEM, 'Is it dry?').catch(() => {});
    await soon(() => expect(gateway.of('sessions.subscribe').length).toBe(2));
    await soon(() => expect(JSON.stringify(window.conv(ITEM))).toContain('It is dry.'));
    answer();
    expect(gateway.of('chat.send')).toHaveLength(1);
  });

  it('lets the user allow a command after the Agent has ended its turn, and tells it once', async () => {
    const { ask, gateway, send, window } = await setUp();
    await soon(() => expect(window.item(ITEM)).toBeDefined());
    const elsewhere = () => window.of('asks').filter(({ key }) => key === ITEM);
    await send(ITEM, 'Tidy up');
    const [{ idempotencyKey }] = gateway.of('chat.send') as [{ idempotencyKey: string }];
    gateway.event('exec.approval.requested', { id: 'one', expiresAtMs: Date.now() + 60_000, request: { command: 'rm notes.txt', host: 'gateway', sessionKey: KEY } });
    await soon(() => expect(window.item(ITEM)?.state).toBe('allow'));
    gateway.write(KEY, 'user', 'Tidy up', { idempotencyKey: `${idempotencyKey}:user` });
    gateway.write(KEY, 'assistant', 'It waits for you.');
    gateway.ends(idempotencyKey, 'It waits for you.');
    await soon(() => expect(window.of('done')).toHaveLength(1));
    const lists = gateway.of('sessions.list').length;
    // It is told again after connecting, which is no news.
    gateway.on['exec.approval.list'] = () => [{ id: 'one', expiresAtMs: elsewhere()[0]!.asks[0]!.until, request: { command: 'rm notes.txt', host: 'gateway', sessionKey: KEY } }];
    gateway.drop();
    await soon(() => expect(gateway.of('exec.approval.list')).toHaveLength(2));
    await soon(() => expect(gateway.of('sessions.list').length).toBeGreaterThan(lists));
    expect(window.item(ITEM)?.state).toBe('allow');
    expect(elsewhere().map(({ asks }) => asks.map(({ id }) => id))).toEqual([['one']]);
    expect(await ask('conv', { key: ITEM })).toMatchObject({ asks: [{ id: 'one' }], route: { how: 'wait' } });
    await ask('answer', { key: ITEM, id: 'one', pick: 'once', nonce: 'a-nonce-of-a-test-3' });
    expect(gateway.of('exec.approval.resolve')).toEqual([{ id: 'one', decision: 'allow-once' }]);
    await soon(() => expect(window.item(ITEM)?.state).not.toBe('allow'));
    expect((await ask('conv', { key: ITEM })).asks).toEqual([]);
  });
});
