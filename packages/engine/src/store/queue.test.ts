import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refused, type Sent } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { temporaryHome } from '../../test/home';
import { MOST_QUEUED, Queue, type Entry, type Message, type Settled } from './queue';
import { NotNow, Receipts, type Call } from './receipts';

const KEY = 'claude-code:a';
const message = (text: string, more: Partial<Message> = {}): Message => ({ device: 'phone', nonce: nonceOf(text), text, ...more });
const nonceOf = (text: string) => `nonce-of-${text}`.padEnd(16, '-');
const say = (code: string) => new Refused({ say: code });
const why = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return error instanceof Refused ? error.why.say : `${error}`;
  }
  return 'fine';
};

/** A home whose receipts are older than every message, and a clock that never stands still. */
function engine() {
  const home = temporaryHome();
  let at = 1_800_000_000_000;
  const now = () => (at += 1);
  const start = () => {
    const receipts = new Receipts(home, now);
    return { receipts, queue: new Queue(home, receipts, now) };
  };
  return { home, start, ...start() };
}
const states = (queue: Queue, key = KEY) => queue.of(key).map(({ text, state }) => `${text} ${state}`);
const unsure = (queue: Queue, key = KEY) => queue.unsure(key).map(({ text }) => text);
const sent: string[] = [];
const agent = (to: Settled | Error = 'sent') => async (entry: Entry, mark: () => void): Promise<Settled> => {
  mark();
  sent.push(entry.text);
  if (to instanceof Error) throw to;
  return to;
};

describe('the queue', () => {
  it('delivers in order, one at a time, and keeps a message until its receipt is settled', async () => {
    const { queue, receipts } = engine();
    for (const text of ['one', 'two']) queue.add(KEY, message(text, { files: [{ name: 'a', mime: 'text/plain', data: 'YQ==' }] }));
    expect(states(queue)).toEqual(['one waiting', 'two waiting']);
    expect(receipts.fate(message('one'))).toEqual({ state: 'queued', key: KEY, to: 'waiting' });
    let answer = (_: Settled): void => {};
    const first = queue.deliver(KEY, message('one'), (entry, mark) => {
      expect(entry.files).toHaveLength(1);
      expect([queue.next(KEY), states(queue)[0]]).toEqual([undefined, 'one sending']);
      mark();
      return new Promise((resolve) => { answer = resolve; });
    });
    expect(receipts.fate(message('one')).state).toBe('started');
    await expect(queue.deliver(KEY, message('two'), agent())).rejects.toThrow('error.handled');
    expect([why(() => queue.unqueue(KEY, nonceOf('one'))), why(() => queue.release(KEY, nonceOf('one')))]).toEqual(['error.uncertain', 'error.uncertain']);
    answer('official');
    expect(await first).toBe('official');
    expect(receipts.fate(message('one'))).toEqual({ state: 'done', key: KEY, to: 'official' });
    expect([states(queue), queue.next(KEY)?.text]).toEqual([['two waiting'], 'two']);
  });

  it(`takes ${MOST_QUEUED} per conversation, held ones included, and a repeat only once`, () => {
    const { queue } = engine();
    for (let n = 0; n < MOST_QUEUED; n += 1) queue.add(KEY, message(`m${n}`));
    queue.hold(KEY);
    queue.add(KEY, message('m3'));
    expect(why(() => queue.add(KEY, message('more')))).toBe('error.queueFull');
    queue.add('codex:b', message('elsewhere'));
    // What an Agent gives back is never refused: nobody else has the text.
    queue.giveBack(KEY, 'given back', ['s1']);
    expect([queue.of(KEY).length, queue.of('codex:b').length]).toEqual([MOST_QUEUED + 1, 1]);
  });

  it('holds a refused message and those after it, and sends it again under the same nonce once released', async () => {
    const { queue, receipts } = engine();
    for (const text of ['one', 'two']) queue.add(KEY, message(text));
    await expect(queue.deliver(KEY, message('one'), agent(say('error.appBusy')))).rejects.toThrow('error.appBusy');
    expect(queue.of(KEY).map(({ state, held }) => [state, held])).toEqual([['held', { say: 'error.appBusy' }], ['held', { say: 'error.appBusy' }]]);
    expect([receipts.fate(message('one')).state, queue.next(KEY)]).toEqual(['queued', undefined]);
    queue.release(KEY, nonceOf('one'));
    expect(await queue.deliver(KEY, message('one'), agent('steered'))).toBe('steered');
    expect(states(queue)).toEqual(['two held']);
  });

  it('holds instead of trying forever when the checks themselves fail', async () => {
    const { queue } = engine();
    queue.add(KEY, message('one'));
    await expect(queue.deliver(KEY, message('one'), async () => { throw new TypeError('a mistake of ours'); })).rejects.toThrow('error.other');
    expect(queue.of(KEY).map(({ held }) => held)).toEqual([{ say: 'error.other' }]);
  });

  it('lets a message wait on, and the others with it, when its last check says not now', async () => {
    const { queue, receipts } = engine();
    for (const text of ['one', 'two']) queue.add(KEY, message(text));
    expect(queue.waiting()).toEqual([KEY]);
    await expect(queue.deliver(KEY, message('one'), () => Promise.reject(new NotNow()))).rejects.toThrow(NotNow);
    expect(states(queue)).toEqual(['one waiting', 'two waiting']);
    expect(receipts.fate(message('one'))).toMatchObject({ state: 'queued' });
    queue.hold(KEY);
    expect(queue.waiting()).toEqual([]);
  });

  it('moves a message nobody can tell the outcome of to unsure and holds the others', async () => {
    const { queue, start } = engine();
    for (const text of ['one', 'two']) queue.add(KEY, message(text));
    expect(await queue.deliver(KEY, message('one'), agent(new Error('socket hang up')))).toBe('unsure');
    expect([states(queue), unsure(queue)]).toEqual([['two held'], ['one']]);
    const after = start();
    expect([states(after.queue), unsure(after.queue), after.receipts.fate(message('one'))]).toEqual([['two held'], ['one'], { state: 'done', key: KEY, to: 'unsure' }]);
    after.queue.arrived(KEY, new Set([nonceOf('one')]));
    expect(unsure(start().queue)).toEqual([]);
  });

  it('settles a delivery whose sender never said that it began', async () => {
    const { queue, start } = engine();
    queue.add(KEY, message('one'));
    await queue.deliver(KEY, message('one'), async () => 'sent');
    const after = start();
    expect([states(after.queue), unsure(after.queue), after.receipts.fate(message('one')).to]).toEqual([[], [], 'sent']);
  });

  it('puts a released message before the others that wait, but not before the held ones', () => {
    const { queue } = engine();
    for (const text of ['a', 'b']) queue.add(KEY, message(text));
    queue.hold(KEY, { say: 'state.stopped' });
    queue.add(KEY, message('c'));
    queue.release(KEY, nonceOf('b'));
    queue.release(KEY, nonceOf('b'));
    expect(states(queue)).toEqual(['a held', 'b waiting', 'c waiting']);
    expect(why(() => queue.release(KEY, nonceOf('gone')))).toBe('error.handled');
  });

  it('hands a message back for editing once, and never sends it afterwards', async () => {
    const { queue, start } = engine();
    queue.add(KEY, message('one'));
    expect(queue.unqueue(KEY, nonceOf('one'))).toMatchObject({ text: 'one' });
    expect(why(() => queue.unqueue(KEY, nonceOf('one')))).toBe('error.handled');
    const { receipts } = start();
    await expect(receipts.once(message('one'), { work: async () => ({ to: 'sent' }) })).rejects.toThrow('error.handled');
  });

  it('forgets a message wherever it is, from any device, and one it never had', async () => {
    const { queue, receipts } = engine();
    queue.add(KEY, message('queued'));
    queue.addUnsure('codex:b', message('unsure'));
    queue.forget({ device: 'desktop', nonce: nonceOf('queued') });
    queue.forget({ device: 'desktop', nonce: nonceOf('unsure') }, 'codex:b');
    queue.forget({ device: 'desktop', nonce: nonceOf('never') });
    expect([states(queue), unsure(queue, 'codex:b')]).toEqual([[], []]);
    expect([message('queued'), message('unsure'), { device: 'desktop', nonce: nonceOf('never') }].map((id) => receipts.fate(id).state)).toEqual(['closed', 'closed', 'closed']);
  });

  it('drops a forgotten message in its checks without holding the others, and lets a started one end first', async () => {
    const { queue } = engine();
    for (const text of ['one', 'two', 'three']) queue.add(KEY, message(text));
    const before = sent.length;
    await expect(queue.deliver(KEY, message('one'), async (entry, mark) => {
      queue.forget(entry);
      return agent()(entry, mark);
    })).rejects.toThrow('error.handled');
    expect([states(queue), sent.length]).toEqual([['two waiting', 'three waiting'], before]);
    await queue.deliver(KEY, message('two'), async (entry, mark) => {
      mark();
      queue.forget(entry);
      expect([states(queue), queue.next(KEY)]).toEqual([['two sending', 'three waiting'], undefined]);
      throw new Error('socket hang up');
    });
    expect([states(queue), unsure(queue)]).toEqual([['three held'], []]);
  });

  it('keeps what an Agent gave back in front, held, with the steers it replaces', () => {
    const { queue, start } = engine();
    queue.add(KEY, message('waiting'));
    queue.giveBack(KEY, 'steered text', ['s1', 's2'], { say: 'note.givenBack', with: { agent: 'Codex' } });
    const [first] = start().queue.of(KEY);
    expect(first).toMatchObject({ text: 'steered text', state: 'held', replaces: ['s1', 's2'], held: { say: 'note.givenBack', with: { agent: 'Codex' } } });
    expect(first!.nonce).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });

  it('refuses a message the disk does not take, and has not promised it', () => {
    const { home, queue, receipts } = engine();
    rmSync(home, { recursive: true });
    expect(why(() => queue.add(KEY, message('one')))).toBe('error.other');
    expect([states(queue), receipts.fate(message('one')).state]).toEqual([[], 'unknown']);
    mkdirSync(home);
    queue.add(KEY, message('one'));
    expect(states(queue)).toEqual(['one waiting']);
  });
});

describe('the queue after a restart', () => {
  it('holds everything that waited, with the reason it had', () => {
    const { queue, start } = engine();
    for (const text of ['one', 'two']) queue.add(KEY, message(text));
    queue.hold(KEY, { say: 'state.stopped' });
    queue.add(KEY, message('three'));
    expect(start().queue.of(KEY).map(({ text, state, held }) => [text, state, held])).toEqual([
      ['one', 'held', { say: 'state.stopped' }], ['two', 'held', { say: 'state.stopped' }], ['three', 'held', true],
    ]);
  });

  it('settles a delivery that was cut off only by what its Agent can prove', () => {
    const { queue, start } = engine();
    for (const text of ['one', 'two']) {
      queue.add(text, message(text));
      void queue.deliver(text, message(text), (_, mark) => { mark(); return new Promise(() => {}); });
    }
    queue.add('one', message('later'));
    const after = start();
    expect(after.queue.open().map(({ key }) => key)).toEqual(['one', 'two']);
    expect([states(after.queue, 'one'), after.queue.next('one')]).toEqual([['one sending', 'later held'], undefined]);
    after.queue.settle('one', message('one'), 'sent');
    after.queue.settle('two', message('two'), 'unsure');
    // Not an open delivery, so nothing may take it out of the queue.
    after.queue.settle('one', message('later'), 'sent');
    expect([states(after.queue, 'one'), states(after.queue, 'two'), unsure(after.queue, 'two')]).toEqual([['later held'], [], ['two']]);
    expect(after.receipts.fate(message('two'))).toMatchObject({ state: 'done', to: 'unsure' });
  });

  it('does not show a message again that was forgotten on its way, but one that was not handed back', () => {
    const { queue, receipts, start } = engine();
    for (const text of ['one', 'two', 'three']) queue.add(KEY, message(text));
    void queue.deliver(KEY, message('one'), (_, mark) => { mark(); return new Promise(() => {}); });
    queue.forget(message('one'));
    expect(states(queue)).toEqual(['one sending', 'two waiting', 'three waiting']);
    // An `unqueue` that was cut off before the page got the text.
    receipts.close(message('two'));
    for (const after of [start(), start()]) {
      expect([states(after.queue), unsure(after.queue), after.receipts.fate(message('one')).state]).toEqual([['three held'], ['two'], 'closed']);
    }
  });

  it('lets go of a message when the page asked about it first', async () => {
    const { queue, start } = engine();
    queue.add(KEY, message('one'));
    void queue.deliver(KEY, message('one'), (_, mark) => { mark(); return new Promise(() => {}); });
    const after = start();
    const repeat: Call<Sent> = { key: KEY, work: async () => ({ to: 'sent' }), answer: (to) => ({ to }) };
    expect(await after.receipts.once(message('one'), repeat)).toEqual({ to: 'unsure' });
    expect([states(after.queue), unsure(after.queue), after.queue.open()]).toEqual([[], ['one'], []]);
  });

  const both = (home: string, name: string, content: string) => {
    for (const file of [name, `${name}.bak`]) writeFileSync(join(home, file), content);
  };

  it('trusts no message whose receipt is lost: it shows it as unsure and never runs its nonce again', async () => {
    const { home, queue, start } = engine();
    queue.add(KEY, message('one'));
    both(home, 'receipts.json', 'damaged');
    const { queue: after, receipts } = start();
    expect([states(after), unsure(after)]).toEqual([[], ['one']]);
    const again = await receipts.once(message('one'), { work: async () => ({ to: 'sent' as const }), answer: (to) => ({ to: to as 'sent' }) });
    expect(again).toEqual({ to: 'unsure', key: KEY });
    // The next start knows it from the file.
    expect(unsure(start().queue)).toEqual(['one']);
    after.add(KEY, message('new'));
    expect(states(start().queue)).toEqual(['new held']);
  });

  it('says unsure about a promised message when the queue itself is lost, because the page has the text', () => {
    const { home, queue, start } = engine();
    queue.add(KEY, message('one'));
    both(home, 'queue.json', '');
    const { queue: after, receipts } = start();
    expect([states(after), receipts.fate(message('one')), after.troubles.map(({ what }) => what)]).toEqual([[], { state: 'done', key: KEY, to: 'unsure' }, ['broken', 'broken']]);
  });

  it('does not show a message again that an older copy of the queue still has', async () => {
    const { home, queue, start } = engine();
    queue.add(KEY, message('one'));
    const old = readFileSync(join(home, 'queue.json'), 'utf8');
    await queue.deliver(KEY, message('one'), agent());
    both(home, 'queue.json', old);
    expect(states(start().queue)).toEqual([]);
  });

  it('is read by an older engine, which keeps the fields it does not know', () => {
    const { home, queue, start } = engine();
    queue.add(KEY, message('one'));
    const data = JSON.parse(readFileSync(join(home, 'queue.json'), 'utf8'));
    Object.assign(data, { v: 2, later: 1 });
    Object.assign(data.conversations[KEY].queue[0], { urgent: true });
    data.conversations[KEY].queue.push({ text: 'without a nonce' });
    writeFileSync(join(home, 'queue.json'), JSON.stringify(data));
    const after = start().queue;
    after.add(KEY, message('two'));
    expect(JSON.parse(readFileSync(join(home, 'queue.json'), 'utf8'))).toMatchObject({
      v: 2, later: 1, conversations: { [KEY]: { queue: [{ text: 'one', urgent: true }, { text: 'two' }] } },
    });
  });
});
