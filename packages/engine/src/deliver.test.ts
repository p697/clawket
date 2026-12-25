import { describe, expect, it, vi } from 'vitest';
import { FakeBackend, type FakeOptions } from '../test/fake-backend';
import { broken, nonce, PHONE, SHELF, startHub } from '../test/fake-hub';

const start = async (options: FakeOptions = {}) => {
  const backend = new FakeBackend(options);
  backend.row('a');
  const key = `${backend.agent}:a`;
  const fake = await startHub([backend]);
  const texts = () => backend.got.map(({ text }) => text);
  const states = () => fake.queue.of(key).map(({ state, text }) => `${text} ${state}`);
  /** The Agent says that something has changed, and the hub has read it. */
  const reread = async () => {
    const { lists } = backend;
    backend.say({ type: 'changed' });
    await vi.waitFor(() => expect(backend.lists).toBeGreaterThan(lists), { timeout: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  return { ...fake, backend, key, texts, states, reread };
};
/** Its account must not be used unless the user has just acted. */
const CAREFUL: FakeOptions = { agent: 'claude-code', sendsWhenFree: false, without: ['steer', 'enqueue', 'quit', 'quota'] };

describe('what waits', () => {
  it('goes out one for each turn, in order', async () => {
    const { ask, backend, key, page, send, states, texts } = await start();
    const window = page();
    backend.begin('a');
    for (const text of ['one', 'two', 'three']) await send(key, text);
    expect(states()).toEqual(['one waiting', 'two waiting', 'three waiting']);
    expect(window.item(key)).toMatchObject({ queued: 3 });
    for (const count of [1, 2, 3]) {
      backend.finish('a');
      await vi.waitFor(() => expect(texts()).toHaveLength(count));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(texts()).toHaveLength(count);
    }
    expect(texts()).toEqual(['one', 'two', 'three']);
    expect(window.of('sent').map(({ to }) => to)).toEqual(['sent', 'sent', 'sent']);
    expect((await ask('conv', { key })).queued).toEqual([]);
  });

  it.each(['cancelled', 'error', 'max_tokens'])('is held after a turn that ended with %s', async (stopReason) => {
    const { backend, key, send, states, reread, texts } = await start();
    backend.begin('a');
    await send(key, 'one');
    backend.finish('a', '', { stopReason });
    await reread();
    expect(states()).toEqual(['one held']);
    expect(texts()).toEqual([]);
  });

  it('is held when its Agent goes away in the middle of a turn', async () => {
    const { backend, key, page, send, states, reread } = await start();
    const window = page();
    window.attached.view(key);
    backend.begin('a');
    await send(key, 'one');
    backend.seated({ state: 'offline', note: { say: 'seat.offline' } });
    expect(states()).toEqual(['one held']);
    expect(window.of('live').at(-1)).toEqual({ t: 'live', key });
    backend.seated({ state: 'ready' });
    await reread();
    expect(states()).toEqual(['one held']);
  });

  it('goes out when the app that worked there is done, and is held when it is now the one to quit', async () => {
    const { backend, key, send, states, reread, texts } = await start();
    const busy = { holder: { app: 'ChatGPT', quit: 'busy' as const } };
    backend.hold('a', busy);
    await send(key, 'one');
    backend.hold('a', {});
    await reread();
    expect(texts()).toEqual(['one']);
    backend.finish('a');
    backend.hold('a', busy);
    await reread();
    await send(key, 'two');
    backend.hold('a', { holder: { app: 'ChatGPT', quit: 'idle' } });
    await reread();
    expect(states()).toEqual(['two held']);
    expect(backend.contacts).not.toContain('quit');
  });

  it('goes out after the turn of a message for which the app had to quit, whatever the last list says', async () => {
    const { ask, backend, key, page, reread, send, states, texts } = await start();
    backend.hold('a', { holder: { app: 'ChatGPT', quit: 'idle' } });
    await reread();
    const window = page();
    window.attached.view(key);
    expect((await ask('conv', { key })).route).toMatchObject({ how: 'handover' });
    await send(key, 'one', { agree: 'quit' });
    expect(window.of('asks').at(-1)?.route).toEqual({ how: 'steer' });
    expect(await send(key, 'two')).toEqual({ to: 'waiting' });
    expect(states()).toEqual(['two waiting']);
    backend.finish('a');
    await vi.waitFor(() => expect(texts()).toEqual(['one', 'two']));
  });

  it('goes by what the Agent has just said, not by a list that was begun before', async () => {
    const { ask, backend, key, send, texts } = await start();
    const holding = { holder: { app: 'ChatGPT', quit: 'busy' as const } };
    let answer = () => {};
    backend.before.list = () => {
      backend.records.rows.set('a', { ...backend.records.rows.get('a')! });
      return new Promise<void>((resolve) => (answer = resolve));
    };
    const { lists } = backend;
    backend.say({ type: 'changed' });
    await vi.waitFor(() => expect(backend.lists).toBeGreaterThan(lists), { timeout: 2_000 });
    backend.hold('a', holding);
    expect(await send(key, 'one')).toEqual({ to: 'waiting' });
    // The list has it as it was at its beginning.
    backend.hold('a', {});
    answer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await ask('conv', { key })).route).toMatchObject({ how: 'wait' });
    expect(texts()).toEqual([]);
  });

  it('is held, and the engine goes on, when its file cannot be read', async () => {
    const backend = new FakeBackend();
    backend.row('a');
    const { logged, page, queue, send } = await startHub([backend], { shelf: { ...SHELF, load: broken } });
    const window = page();
    const uncaught: unknown[] = [];
    const caught = (error: unknown) => void uncaught.push(error);
    process.on('unhandledRejection', caught);
    try {
      queue.add('codex:a', { device: 'owner', nonce: nonce('one'), text: 'one', files: [{ name: 'a.txt', mime: 'text/plain', data: '' }] });
      backend.say({ type: 'changed' });
      await vi.waitFor(() => expect(queue.of('codex:a')).toMatchObject([{ state: 'held', held: { say: 'error.other' } }]), { timeout: 2_000 });
      await vi.waitFor(() => expect(window.item('codex:a')).toMatchObject({ state: 'stuck', line: { say: 'stop.queueFailed' } }));
      expect(logged).toEqual([{ command: 'deliver', error: 'error.other (EIO)' }]);
      expect(uncaught).toEqual([]);
      await send('codex:a', 'two');
      expect(backend.got.map(({ text }) => text)).toEqual(['two']);
    } finally {
      process.off('unhandledRejection', caught);
    }
  });

  it('waits on when something comes up at the last moment', async () => {
    const { backend, key, send, states, reread, texts } = await start();
    backend.begin('a');
    await send(key, 'one');
    await send(key, 'two');
    backend.before.stand = () => backend.hold('a', { holder: 'clawket' });
    backend.finish('a');
    await vi.waitFor(() => expect(backend.contacts.filter((what) => what === 'stand').length).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(states()).toEqual(['one waiting', 'two waiting']);
    backend.before.stand = undefined;
    backend.hold('a', {});
    await reread();
    expect(texts()).toEqual(['one']);
  });

  it('is held with the reason when the last check refuses it, and the list says so', async () => {
    const { backend, key, page, send, states } = await start();
    const window = page();
    backend.begin('a');
    await send(key, 'one');
    await send(key, 'two');
    backend.before.stand = () => backend.hold('a', { folderGone: true });
    backend.finish('a');
    await vi.waitFor(() => expect(states()).toEqual(['one held', 'two held']));
    await vi.waitFor(() => expect(window.item(key)).toMatchObject({
      state: 'stuck', mine: true, line: { say: 'stop.queueFailed', with: { why: { say: 'route.folderGone' } } },
    }));
    expect(backend.got).toEqual([]);
  });
});

describe('for an account that is only used when the user has just acted', () => {
  it('a message goes out after a turn of ours that has ended well', async () => {
    const { backend, key, send, texts } = await start(CAREFUL);
    await send(key, 'one');
    expect(await send(key, 'two')).toEqual({ to: 'waiting' });
    backend.finish('a');
    await vi.waitFor(() => expect(texts()).toEqual(['one', 'two']));
  });

  it.each([
    ['another Clawket process held it', { holder: 'clawket' as const }],
  ])('a message is held after any other wait: %s', async (_, holding) => {
    const { ask, backend, key, send, states, reread, texts } = await start(CAREFUL);
    backend.hold('a', holding);
    await reread();
    expect(await send(key, 'one')).toEqual({ to: 'waiting' });
    const { length } = backend.contacts;
    backend.hold('a', {});
    await reread();
    expect(states()).toEqual(['one held']);
    expect(backend.contacts).toHaveLength(length);
    await ask('release', { key, nonce: nonce('one') });
    await vi.waitFor(() => expect(texts()).toEqual(['one']));
  });

  it('a message is held after a turn that somebody else ran', async () => {
    const { backend, key, send, states, reread } = await start(CAREFUL);
    backend.begin('a', true);
    await send(key, 'one');
    backend.finish('a');
    await reread();
    expect(states()).toEqual(['one held']);
    expect(backend.got).toEqual([]);
  });

  it('a message is held after a restart, and nothing goes out', async () => {
    const { backend, crash, home, key, send } = await start(CAREFUL);
    backend.begin('a');
    await send(key, 'one');
    crash();
    const again = new FakeBackend(CAREFUL, backend.records);
    const second = await startHub([again], { home });
    second.page().attached.view(key);
    again.say({ type: 'changed' });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(second.queue.of(key)).toMatchObject([{ text: 'one', state: 'held' }]);
    expect(again.contacts).toEqual([]);
  });
});

describe('what the Agent gives back', () => {
  it('waits in front for the user, and takes the place of the steers it was made of', async () => {
    const { ask, backend, key, send, texts } = await start();
    backend.begin('a');
    await send(key, 'later');
    await send(key, 'left', { as: 'steer' });
    await send(key, 'right', { as: 'steer' });
    backend.records.history.set('a', []);
    backend.finish('a', 'Done.', { unappliedInput: 'left\nright' });
    const { queued } = await ask('conv', { key });
    expect(queued[0]).toMatchObject({
      text: 'left\nright', state: 'held', replaces: [nonce('left'), nonce('right')], held: { say: 'note.givenBack', with: { agent: 'Codex' } },
    });
    expect(queued[0]).not.toHaveProperty('by');
    await vi.waitFor(() => expect(texts()).toEqual(['left', 'right', 'later']));
    // The next row of the user is not taken for one of the steers.
    const { turns } = await ask('conv', { key });
    expect(turns.filter(({ me }) => me).map(({ me }) => me!.nonce)).toEqual([nonce('later')]);
  });
});

describe('the message of a device', () => {
  const waiting = async () => {
    const fake = await start();
    fake.backend.begin('a');
    await fake.send(fake.key, 'one', {}, PHONE);
    return fake;
  };

  it('names its sender to everybody else', async () => {
    const { ask, key } = await waiting();
    expect((await ask('conv', { key })).queued[0]).toMatchObject({ by: 'Phone' });
    expect((await ask('conv', { key }, PHONE)).queued[0]).not.toHaveProperty('by');
  });

  it.each([
    ['may only look now', { ...PHONE, write: false }, 'error.viewOnly'],
    ['was removed', undefined, 'error.notPaired'],
    ['may no longer see this Agent', { ...PHONE, scope: [{ agent: 'pi' }] }, 'error.viewOnly'],
  ])('is not sent when the device %s, and only the owner sees it', async (_, now, why) => {
    const { ask, backend, devices, key, queue, refusal, states, texts } = await waiting();
    if (now) devices.set('phone', now);
    else devices.delete('phone');
    backend.finish('a');
    await vi.waitFor(() => expect(states()).toEqual(['one held']));
    expect(texts()).toEqual([]);
    expect(queue.of(key)[0]!.held).toEqual({ say: why });
    const tablet = { ...PHONE, id: 'tablet' };
    expect((await ask('conv', { key }, tablet)).queued).toEqual([]);
    for (const name of ['release', 'unqueue'] as const) {
      expect(await refusal(name, { key, nonce: nonce('one') }, tablet)).toBe('error.handled');
    }
    expect((await ask('conv', { key })).queued).toMatchObject([{ text: 'one', by: 'Phone' }]);
    // The owner decides for it.
    await ask('release', { key, nonce: nonce('one') });
    await vi.waitFor(() => expect(texts()).toEqual(['one']));
  });
});

describe('the user', () => {
  it('takes a waiting message back to edit it', async () => {
    const { ask, backend, key, refusal, send, texts } = await start();
    backend.begin('a');
    await send(key, 'one', { files: [{ name: 'a.png', mime: 'image/png', data: '' }] });
    expect(await ask('unqueue', { key, nonce: nonce('one') })).toEqual({ text: 'one', files: [{ name: 'a.png', image: true }] });
    expect(await refusal('send', { key, text: 'one', nonce: nonce('one') })).toBe('error.handled');
    backend.finish('a');
    expect(texts()).toEqual([]);
  });

  it('lets one held message go before the others', async () => {
    const { ask, backend, key, queue, refusal, send, states, texts } = await start();
    backend.begin('a');
    for (const text of ['one', 'two', 'three']) await send(key, text);
    await ask('stop', { key });
    backend.hold('a', { holder: 'terminal' });
    expect(await refusal('send', { key, text: 'x', nonce: nonce('x') })).toBe('route.inTerminal');
    backend.hold('a', {});
    // Still in the terminal, although the list has not seen it: held again, with the reason.
    backend.before.stand = () => backend.hold('a', { holder: 'terminal' });
    await ask('release', { key, nonce: nonce('two') });
    await vi.waitFor(() => expect(queue.of(key).find(({ text }) => text === 'two')?.held).toEqual({ say: 'route.inTerminal' }));
    backend.before.stand = undefined;
    backend.hold('a', {});
    await ask('release', { key, nonce: nonce('two') });
    await vi.waitFor(() => expect(texts()).toEqual(['two']));
    expect(states()).toEqual(['one held', 'three held']);
    backend.finish('a');
    expect(await ask('fate', { nonces: [nonce('one'), nonce('two'), nonce('nothing')] })).toEqual({
      [nonce('one')]: { state: 'queued', key, to: 'waiting' },
      [nonce('two')]: { state: 'done', key, to: 'sent' },
      [nonce('nothing')]: { state: 'unknown' },
    });
  });
});
