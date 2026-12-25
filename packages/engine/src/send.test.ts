import { cpSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { FakeBackend, FakeRecords } from '../test/fake-backend';
import { broken, nonce, pass, PHONE, SHELF, startHub } from '../test/fake-hub';
import { temporaryHome } from '../test/home';

const KEY = 'codex:a';
const start = async (options?: ConstructorParameters<typeof FakeBackend>[0]) => {
  const codex = new FakeBackend(options);
  codex.row('a');
  return { codex, ...(await startHub([codex])) };
};
const failing = () => Promise.reject(new Error('The connection broke off'));

describe('a message', () => {
  it('reaches the Agent once, however often it is repeated', async () => {
    const { codex, receipts, send } = await start();
    const answers = await Promise.all([send(KEY, 'one'), send(KEY, 'one'), send(KEY, 'one')]);
    answers.push(await send(KEY, 'one'));
    expect(answers).toEqual(Array(4).fill({ to: 'sent' }));
    expect(codex.got.map(({ text }) => text)).toEqual(['one']);
    expect(receipts.fate({ device: 'here', nonce: nonce('one') })).toMatchObject({ state: 'done', to: 'sent', key: KEY });
  });

  it.each([
    ['it arrived, and the Agent can prove it', true, 'sent'],
    ['it never arrived, and the Agent can prove that', false, 'unsure'],
  ])('repeated after a crash is not sent again: %s', async (_, hasArrived, to) => {
    const codex = new FakeBackend();
    codex.row('a');
    const first = await startHub([codex]);
    const never = () => new Promise(() => {});
    if (hasArrived) codex.after.send = never;
    else codex.before.send = never;
    void first.send(KEY, 'one').catch(() => {});
    await vi.waitFor(() => expect(codex.contacts).toContain('send'));
    first.crash();

    const again = new FakeBackend({}, codex.records);
    const second = await startHub([again], { home: first.home });
    expect((await second.ask('fate', { nonces: [nonce('one')] }))[nonce('one')]).toMatchObject({ state: 'done', to });
    expect(await second.send(KEY, 'one')).toMatchObject({ to });
    expect(again.got).toEqual([]);
    expect(second.queue.unsure(KEY).map(({ text }) => text)).toEqual(hasArrived ? [] : ['one']);
  });

  it('that nobody can tell about is kept as unsure and holds what waits', async () => {
    const { ask, codex, page, queue, send } = await start();
    const window = page();
    codex.begin('a');
    await send(KEY, 'two');
    codex.after.steer = failing;
    expect(await send(KEY, 'one', { as: 'steer' })).toEqual({ to: 'unsure', received: true });
    expect(await send(KEY, 'one', { as: 'steer' })).toEqual({ to: 'unsure', received: true });
    expect(codex.got.map(({ text }) => text)).toEqual(['one']);
    expect(queue.of(KEY)).toMatchObject([{ text: 'two', state: 'held' }]);
    codex.finish('a');
    expect((await ask('conv', { key: KEY })).unsure).toMatchObject([{ text: 'one', received: true }]);
    expect(window.item(KEY)).toMatchObject({ queued: 1 });
    await ask('forget', { key: KEY, nonce: nonce('one') });
    expect((await ask('conv', { key: KEY })).unsure).toEqual([]);
    expect(codex.got).toHaveLength(1);
  });

  it('that nobody could tell about is settled once the history shows it', async () => {
    const { ask, codex, send } = await start();
    codex.after.send = failing;
    expect(await send(KEY, 'one')).toMatchObject({ to: 'unsure' });
    codex.finish('a');
    expect((await ask('conv', { key: KEY })).unsure).toHaveLength(1);
    codex.records.history.set('a', codex.records.history.get('a')!.map((row) => (row.role === 'user' ? { ...row, idempotencyKey: nonce('one') } : row)));
    codex.write('a', 'user', 'typed elsewhere');
    expect((await ask('conv', { key: KEY })).unsure).toEqual([]);
  });

  it('that was refused leaves nothing behind and can be sent again', async () => {
    const { codex, receipts, refusal, send } = await start();
    codex.hold('a', { holder: 'terminal' });
    expect(await refusal('send', { key: KEY, text: 'one', nonce: nonce('one') })).toBe('route.inTerminal');
    expect(receipts.fate({ device: 'here', nonce: nonce('one') })).toEqual({ state: 'unknown' });
    codex.hold('a', {});
    expect(await send(KEY, 'one')).toEqual({ to: 'sent' });
  });

  it('is checked before anything is written down', async () => {
    const { codex, refusal } = await start();
    const file = { name: 'a.png', mime: 'image/png', upload: 'gone' };
    expect(await refusal('send', { key: KEY, text: '  ', nonce: nonce('one') })).toBe('error.empty');
    expect(await refusal('send', { key: KEY, text: 'one', nonce: 'short' })).toBe('error.unsupported');
    expect(await refusal('send', { key: KEY, text: 'one', nonce: nonce('one'), files: [file] })).toBe('error.uploadGone');
    expect(await refusal('send', { key: 'codex:b', text: 'one', nonce: nonce('one') })).toBe('route.gone');
    expect(await refusal('send', { key: 'unknown:b', text: 'one', nonce: nonce('one') })).toBe('route.gone');
    expect(codex.got).toEqual([]);
  });

  it('goes by who holds the conversation now, not by the last list', async () => {
    const { ask, codex, refusal } = await start();
    expect((await ask('conv', { key: KEY })).route).toEqual({ how: 'send' });
    codex.before.stand = () => codex.hold('a', { holder: { app: 'ChatGPT' } });
    expect(await refusal('send', { key: KEY, text: 'one', nonce: nonce('one') })).toBe('route.openIn');
    codex.before.stand = failing;
    expect(await refusal('send', { key: KEY, text: 'one', nonce: nonce('one') })).toBe('route.readOnly');
    expect(codex.got).toEqual([]);
  });

  it('is not overtaken by the next one, although that is ready first', async () => {
    const { codex, send } = await start();
    let isFirst = true;
    codex.before.stand = () => (isFirst ? new Promise((resolve) => { isFirst = false; setTimeout(resolve, 60); }) : undefined);
    const answers = await Promise.all([send(KEY, 'one'), send(KEY, 'two'), send(KEY, 'three')]);
    expect(answers.map(({ to }) => to)).toEqual(['sent', 'waiting', 'waiting']);
    codex.finish('a');
    await vi.waitFor(() => expect(codex.got.map(({ text }) => text)).toEqual(['one', 'two']));
    codex.finish('a');
    await vi.waitFor(() => expect(codex.got.map(({ text }) => text)).toEqual(['one', 'two', 'three']));
  });

  it('is not overtaken either while the one before it still waits for an app to quit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
    try {
      const { codex, send } = await start();
      codex.hold('a', { holder: { app: 'ChatGPT', quit: 'idle' } });
      codex.before.quit = async () => {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        codex.hold('a', {});
        await new Promise((resolve) => setTimeout(resolve, 8_000));
      };
      const first = send(KEY, 'one', { agree: 'quit' });
      await pass(500);
      const second = send(KEY, 'two');
      await pass(20_000);
      expect([await first, await second]).toEqual([{ to: 'sent' }, { to: 'waiting' }]);
      expect(codex.got.map(({ text }) => text)).toEqual(['one']);
      codex.finish('a');
      await pass(100);
      expect(codex.got.map(({ text }) => text)).toEqual(['one', 'two']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('whose file cannot be read is refused, and the page keeps it', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    const { ask, logged, queue, refusal } = await startHub([codex], { shelf: { ...SHELF, load: broken } });
    const files = [{ name: 'a.txt', mime: 'text/plain', data: '' }];
    expect(await refusal('send', { key: KEY, text: 'one', nonce: nonce('one'), files })).toBe('error.other');
    expect(queue.unsure(KEY)).toEqual([]);
    expect(await ask('fate', { nonces: [nonce('one')] })).toEqual({ [nonce('one')]: { state: 'unknown' } });
    expect(logged).toEqual([{ command: 'send', error: 'error.other (EIO)' }]);
    // The new conversation exists, so the text stays there.
    expect(await ask('create', { agent: 'codex', text: 'two', nonce: nonce('two'), files })).toEqual({ key: 'codex:new-1', to: 'waiting' });
    expect(queue.of('codex:new-1')).toMatchObject([{ text: 'two', state: 'held', held: { say: 'error.other' } }]);
    expect(codex.got).toEqual([]);
  });

  it('is never written to a full disk without anybody noticing', async () => {
    const { codex, receipts, refusal } = await start();
    receipts.end();
    expect(await refusal('send', { key: KEY, text: 'one', nonce: nonce('one') })).toBe('error.other');
    expect(codex.got).toEqual([]);
  });
});

describe('during a run', () => {
  it('goes into it only when the page says so', async () => {
    const { codex, refusal, send } = await start();
    codex.begin('a');
    expect(await send(KEY, 'one', { as: 'steer' })).toEqual({ to: 'steered' });
    expect(await send(KEY, 'two')).toEqual({ to: 'waiting' });
    expect(await send(KEY, 'three', { as: 'steer', files: [{ name: 'a.txt', mime: 'text/plain', data: '' }] })).toEqual({ to: 'waiting' });
    expect(codex.got).toEqual([{ session: 'a', text: 'one', to: 'steered', files: 0 }]);
    codex.finish('a');
    await vi.waitFor(() => expect(codex.got).toHaveLength(2));
    codex.finish('a');
    await vi.waitFor(() => expect(codex.got).toHaveLength(3));
    codex.finish('a');
    expect(codex.got.at(-1)).toMatchObject({ text: 'three', files: 1 });
    expect(await refusal('send', { key: KEY, text: 'four', nonce: nonce('four'), as: 'steer' })).toBe('error.justFinished');
  });

  it('never becomes a message of its own when the run has ended meanwhile', async () => {
    const { codex, refusal } = await start();
    codex.begin('a');
    codex.before.steer = () => codex.finish('a');
    expect(await refusal('send', { key: KEY, text: 'one', nonce: nonce('one'), as: 'steer' })).toBe('error.justFinished');
    expect(codex.got).toEqual([]);
  });

  it('is refused when ten wait already', async () => {
    const { codex, queue, refusal, send } = await start();
    codex.begin('a');
    for (let at = 0; at < 10; at += 1) await send(KEY, `wait ${at}`);
    expect(await refusal('send', { key: KEY, text: 'one more', nonce: nonce('one more') })).toBe('error.queueFull');
    expect(queue.of(KEY)).toHaveLength(10);
  });

  it('ends on a stop, which holds what waits', async () => {
    const { ask, codex, queue, refusal, send } = await start();
    codex.begin('a');
    await send(KEY, 'one');
    await ask('stop', { key: KEY });
    expect(codex.contacts).toContain('interrupt');
    expect(queue.of(KEY)).toMatchObject([{ text: 'one', state: 'held' }]);
    expect(codex.got).toEqual([]);
    expect(await refusal('stop', { key: KEY })).toBe('error.justFinished');
    codex.begin('a', true);
    expect(await refusal('stop', { key: KEY })).toBe('error.runsIn');
  });
});

describe('while an app holds the conversation', () => {
  const holder = { app: 'ChatGPT', quit: 'idle' as const };

  it('goes into its queue as text, and shows up as waiting there until the history has it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
    try {
      const { ask, codex, page, queue, refusal, send } = await start();
      codex.hold('a', { holder, queue: true });
      const files = [{ name: 'a.txt', mime: 'text/plain', data: '' }];
      expect(await refusal('send', { key: KEY, text: 'one', nonce: nonce('one'), files })).toBe('error.textOnly');
      expect(await send(KEY, 'one')).toEqual({ to: 'official' });
      expect(await send(KEY, 'two')).toEqual({ to: 'official' });
      expect((await ask('conv', { key: KEY })).turns.map(({ me }) => [me?.text, me?.wait])).toEqual([['one', 'official'], ['two', 'official']]);

      codex.write('a', 'user', 'one, as the app writes it');
      const { turns } = await ask('conv', { key: KEY });
      expect(turns.map(({ me }) => [me?.text, me?.nonce, me?.wait])).toEqual([
        ['one, as the app writes it', nonce('one'), undefined], ['two', nonce('two'), 'official'],
      ]);

      // The user takes the second one back in the app.
      const window = page();
      window.gate.view(KEY);
      await pass(20_000);
      window.gate.view(KEY);
      await pass(5_000);
      // Nothing of the hub's own notes gets into the file.
      expect(queue.unsure(KEY)).toEqual([{ device: 'here', nonce: nonce('two'), text: 'two', at: expect.any(Number) }]);
      expect(window.of('sent')).toContainEqual({ t: 'sent', key: KEY, nonce: nonce('two'), to: 'unsure' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('that waited is not taken for what somebody typed there meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
    try {
      const { ask, codex, send } = await start();
      codex.hold('a', { holder: { app: 'ChatGPT', quit: 'busy' } });
      expect(await send(KEY, 'mine')).toEqual({ to: 'waiting' });
      await pass(5_000);
      codex.write('a', 'user', 'typed in the app');
      await pass(5_000);
      codex.hold('a', {});
      codex.say({ type: 'changed' });
      await pass(1_000);
      const { turns } = await ask('conv', { key: KEY });
      expect(turns.map(({ me }) => [me?.text, me?.nonce])).toEqual([['typed in the app', undefined], ['mine', nonce('mine')]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lines up behind one that waits already, although that queue would take it', async () => {
    const { codex, send } = await start();
    codex.hold('a', { holder: 'clawket' });
    expect(await send(KEY, 'one')).toEqual({ to: 'waiting' });
    codex.hold('a', { holder, queue: true });
    expect(await send(KEY, 'two')).toEqual({ to: 'waiting' });
    expect(codex.got).toEqual([]);
    codex.hold('a', {});
    codex.say({ type: 'changed' });
    await vi.waitFor(() => expect(codex.got).toHaveLength(1), { timeout: 2_000 });
    codex.finish('a');
    await vi.waitFor(() => expect(codex.got.map(({ text }) => text)).toEqual(['one', 'two']));
  });

  it('asks before the app has to quit, and then sends under the same nonce', async () => {
    const { codex, refusal, send } = await start();
    codex.hold('a', { holder });
    const message = { key: KEY, text: 'one', nonce: nonce('one') };
    expect(await refusal('send', message)).toBe('route.askFirst');
    expect(codex.contacts).not.toContain('quit');
    codex.quits = 'busy';
    expect(await refusal('send', { ...message, agree: 'quit' })).toBe('error.appBusy');
    codex.quits = 'stayed';
    expect(await refusal('send', { ...message, agree: 'quit' })).toBe('error.appStayed');
    expect(codex.got).toEqual([]);
    codex.quits = 'gone';
    expect(await send(KEY, 'one', { agree: 'quit' })).toEqual({ to: 'sent' });
    expect(codex.got).toHaveLength(1);
  });
});

describe('a new conversation', () => {
  it('starts in a project and answers a repeat with the same key', async () => {
    const { ask, codex, page } = await start();
    codex.row('a', { folder: '/work/site' });
    codex.say({ type: 'changed' });
    await vi.waitFor(async () => expect(await ask('projects', { agent: 'codex' })).toMatchObject([{ id: 'project-site', path: '/work/site' }]));
    const window = page();
    const params = { agent: 'codex', place: 'project-site', text: 'one', nonce: nonce('one') };
    const [first, second] = await Promise.all([ask('create', params), ask('create', params)]);
    expect(first).toEqual({ key: 'codex:new-1', to: 'sent' });
    expect(second).toEqual(first);
    expect(codex.contacts.filter((what) => what === 'create')).toHaveLength(1);
    expect(window.item('codex:new-1')).toMatchObject({ title: { say: 'name.untitled' }, place: { id: 'project-site' }, state: 'run' });
  });

  it('stays, with the text held in it, when its first message is refused', async () => {
    const { ask, codex, queue } = await start();
    codex.after.create = () => codex.hold('new-1', { holder: 'terminal' });
    expect(await ask('create', { agent: 'codex', text: 'one', nonce: nonce('one') })).toEqual({ key: 'codex:new-1', to: 'waiting' });
    expect(queue.of('codex:new-1')).toMatchObject([{ text: 'one', state: 'held', held: { say: 'route.inTerminal' } }]);
    expect(codex.got).toEqual([]);
  });

  it('that may or may not exist is unsure, without a key', async () => {
    const { ask, codex, refusal } = await start();
    codex.after.create = failing;
    expect(await ask('create', { agent: 'codex', text: 'one', nonce: nonce('one') })).toEqual({ to: 'unsure', received: true });
    codex.after.create = undefined;
    expect(await refusal('create', { agent: 'codex', place: 'gone', text: 'two', nonce: nonce('two') })).toBe('error.projectGone');
    codex.seated({ state: 'signed-out', note: { say: 'seat.signIn' } });
    expect(await refusal('create', { agent: 'codex', text: 'two', nonce: nonce('two') })).toBe('route.offline');
    expect(codex.got).toEqual([]);
  });

  it('whose first message may not have arrived is known by its key', async () => {
    const { ask, codex, queue, receipts } = await start();
    codex.after.send = failing;
    const params = { agent: 'codex', text: 'one', nonce: nonce('one') };
    const unsure = { key: 'codex:new-1', to: 'unsure', received: true };
    expect([await ask('create', params), await ask('create', params)]).toEqual([unsure, unsure]);
    expect(await ask('fate', { nonces: [nonce('one')] })).toEqual({ [nonce('one')]: { state: 'done', key: 'codex:new-1', to: 'unsure' } });
    expect(receipts.get({ device: 'here', nonce: nonce('one') })).toMatchObject({ key: 'codex:new-1' });
    expect(queue.unsure('codex:new-1')).toHaveLength(1);
  });

  it('is found again after a crash', async () => {
    const codex = new FakeBackend();
    const first = await startHub([codex]);
    codex.after.send = () => new Promise(() => {});
    void first.ask('create', { agent: 'codex', text: 'one', nonce: nonce('one') }).catch(() => {});
    await vi.waitFor(() => expect(codex.got).toHaveLength(1));
    first.crash();
    const second = await startHub([new FakeBackend({}, codex.records)], { home: first.home });
    expect((await second.ask('fate', { nonces: [nonce('one')] }))[nonce('one')]).toMatchObject({ key: 'codex:new-0', to: 'sent' });
  });
});

describe('a message that nobody has seen in the history yet', () => {
  it.each([['the Agent had answered', false], ['nobody had heard of its answer', true]])('has its row after a crash when %s', async (_, isLost) => {
    const { codex, crash, home, ask } = await start();
    if (isLost) codex.after.send = () => new Promise(() => {});
    void ask('send', { key: KEY, text: 'one', nonce: nonce('one') }).catch(() => {});
    await vi.waitFor(() => expect(codex.got).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    crash();
    const second = await startHub([new FakeBackend({}, codex.records)], { home });
    await vi.waitFor(async () => {
      const { turns } = await second.ask('conv', { key: KEY });
      expect(turns.at(-1)!.me).toMatchObject({ text: 'one', nonce: nonce('one') });
    });
    // The next one gets its own.
    await second.send(KEY, 'two');
    expect((await second.ask('conv', { key: KEY })).turns.slice(-2).map(({ me }) => me!.nonce)).toEqual([nonce('one'), nonce('two')]);
  });
});

describe('an answer', () => {
  const question = { id: 'q', type: 'question' as const, fields: [] };
  const approval = { id: 'p', type: 'approval' as const, kind: 'command' as const, title: 'Run it?', picks: ['once' as const, 'deny' as const] };

  it('arrives once and only with what the request offers', async () => {
    const { ask, codex, page, refusal } = await start();
    codex.begin('a');
    codex.asks('a', approval);
    const window = page();
    expect(window.item(KEY)).toMatchObject({ state: 'allow', mine: true, ask: 'p', line: 'Run it?' });
    const params = { key: KEY, id: 'p', nonce: nonce('one') };
    expect(await refusal('answer', { ...params, pick: 'always' })).toBe('error.unsupported');
    await Promise.all([ask('answer', { ...params, pick: 'once' }), ask('answer', { ...params, pick: 'once' })]);
    expect(codex.contacts.filter((what) => what === 'answer')).toHaveLength(1);
    expect(window.item(KEY)).toMatchObject({ state: 'run', mine: false });
    expect(await refusal('answer', { ...params, nonce: nonce('two'), pick: 'once' })).toBe('error.handled');
  });

  it('that nobody can tell about says so, and stays open', async () => {
    const { ask, codex, refusal } = await start();
    codex.asks('a', question);
    codex.before.answer = failing;
    expect(await refusal('answer', { key: KEY, id: 'q', nonce: nonce('one'), answers: {} })).toBe('error.uncertain');
    expect((await ask('conv', { key: KEY })).asks).toHaveLength(1);
  });

  it('is not possible after its time', async () => {
    const { codex, refusal } = await start();
    codex.asks('a', { ...question, until: Date.now() - 1 });
    expect(await refusal('answer', { key: KEY, id: 'q', nonce: nonce('one'), dismiss: true })).toBe('error.handled');
  });
});

describe('a crash', () => {
  // A copy of the folder for each moment at which the Agent was called, as the disk had it then.
  it('at any step neither loses nor doubles what the user wrote', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    const { home, ...first } = await startHub([codex]);
    const answered: string[] = [];
    const moments: { at: string; home: string; records: FakeRecords; answered: string[] }[] = [];
    const keep = (at: string) => {
      const copy = temporaryHome();
      cpSync(home, copy, { recursive: true });
      const records = new FakeRecords();
      for (const [name, map] of Object.entries(codex.records)) {
        for (const [key, value] of map) (records[name as keyof FakeRecords] as Map<string, unknown>).set(key, structuredClone(value));
      }
      moments.push({ at: `${moments.length} ${at}`, home: copy, records, answered: [...answered] });
    };
    codex.before = { stand: () => keep('before the check'), send: () => keep('before the Agent') };
    codex.after.send = () => keep('after the Agent');

    const texts = ['one', 'two', 'three'];
    for (const text of texts) {
      await first.send(KEY, text);
      answered.push(text);
      keep('after the answer');
    }
    for (const count of [2, 3]) {
      codex.finish('a');
      await vi.waitFor(() => expect(codex.got).toHaveLength(count));
      keep('between two turns');
    }
    first.crash();

    for (const moment of moments) {
      const { at } = moment;
      const again = new FakeBackend({}, moment.records);
      const { ask, crash, queue } = await startHub([again], { home: moment.home });
      await vi.waitFor(() => expect(queue.open(), at).toEqual([]));
      expect(queue.of(KEY).every(({ state }) => state === 'held'), at).toBe(true);
      expect(again.got, `${at}: nothing goes out by itself`).toEqual([]);
      const before = texts.filter((text) => moment.records.arrived.has(nonce(text)));
      for (const { nonce: one } of queue.of(KEY)) {
        await ask('release', { key: KEY, nonce: one });
        await vi.waitFor(() => expect(queue.of(KEY).some((entry) => entry.nonce === one), at).toBe(false));
        again.finish('a');
      }
      const got = [...before, ...again.got.map(({ text }) => text)];
      expect(new Set(got).size, `${at}: ${got.join()} are not twice`).toBe(got.length);
      const unsure = queue.unsure(KEY).map(({ text }) => text);
      expect(moment.answered.filter((text) => !got.includes(text) && !unsure.includes(text)), `${at}: lost`).toEqual([]);
      expect(got.filter((text) => unsure.includes(text)), `${at}: arrived and unsure`).toEqual([]);
      // Whatever has got no answer yet is still in the page that sent it, and `fate` promises nothing about it.
      const fates = await ask('fate', { nonces: texts.map(nonce) });
      for (const text of texts.filter((one) => !got.includes(one))) {
        expect(fates[nonce(text)], `${at}: ${text}`).not.toMatchObject({ to: 'sent' });
      }
      crash();
    }
    expect(moments.length).toBeGreaterThan(10);
    console.log(`Went on from ${moments.length} moments of a crash`);
  });

  it('keeps the messages of a phone for the phone', async () => {
    const { codex, queue, send } = await start();
    codex.begin('a');
    await send(KEY, 'one', {}, PHONE);
    expect(queue.of(KEY)).toMatchObject([{ device: 'phone', by: 'Phone' }]);
  });
});
