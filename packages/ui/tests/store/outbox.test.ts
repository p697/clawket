import { type Command, type Conv, type Echo, type Params, type Pic, Refused, type Result } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import type { Store } from '../../src/store/store';
import type { ScriptedSource } from '../scripted/source';
import { computer, convOf, item, keptBy, NOON, page, pass, shell, turn, useClock } from './bench';

useClock();
const KEY = 'desk/codex:a';
const desk = (more: Partial<Conv> = {}) => computer('desk', [item('codex:a')], { more: { 'codex:a': more } });
const open = async (source: ScriptedSource, host = shell()) => {
  const made = await page([source], host);
  made.store.open(KEY);
  await pass();
  return made;
};
const states = (store: Store) => (store.now().echoes[KEY] ?? []).map(({ state }) => state);
/** Texts of the user, in the conversation and beside it. What stands there twice was shown twice. */
const texts = (store: Store): string[] => {
  const conv = store.now().convs[KEY]!;
  return [...conv.turns.map(({ me }) => me!.text), ...conv.queued.map(({ text }) => text), ...conv.unsure.map(({ text }) => text), ...(store.now().echoes[KEY] ?? []).map(({ text }) => text)];
};
const sends = (source: ScriptedSource) => source.asked.filter((one) => one.startsWith('send'));
const echo = (nonce: string, more: Partial<Echo> = {}): Echo => ({ nonce, key: KEY, text: `Text ${nonce}`, pics: [], at: NOON - 1_000, state: 'sending', ...more });
/** Answers one command by hand, and everything else as before. */
function answers<C extends Command>(source: ScriptedSource, name: C, answer: (params: Params<C>) => Result<C> | Promise<Result<C>>): void {
  const { ask } = source;
  source.ask = (async (asked: Command, params: never) => {
    if (asked !== name) return ask(asked, params);
    source.asked.push(name);
    return answer(params);
  }) as typeof ask;
}

describe('a message', () => {
  it('is kept before it goes out, shows at once, and gives way to the conversation in one step', async () => {
    const source = desk();
    const { host, store } = await open(source);
    store.draft(KEY, { text: 'Hello ' });
    const seen: string[][] = [];
    store.watch(() => seen.push(texts(store).filter((text) => text === 'Hello')));
    const answer = source.hold();
    const sent = store.send(KEY, { text: 'Hello' });
    expect([states(store), store.now().drafts[KEY]]).toEqual([['sending'], undefined]);
    expect(host.of('keep/outbox')[0]!.outbox.map(({ state, text }) => [text, state])).toEqual([['Hello', 'sending']]);
    answer();
    expect(await sent).toEqual({ key: KEY });
    await pass(1_000);
    expect(texts(store)).toEqual(['Question codex:a/1', 'Hello']);
    expect(seen.every((one) => one.length === 1)).toBe(true);
    expect([seen.length > 3, host.of('keep/outbox').at(-1)!.outbox, source.read('codex:a').turns.length]).toEqual([true, [], 2]);
  });

  it('that was cut off is sent once more under the same nonce, and appears once', async () => {
    for (const hasArrived of [true, false]) {
      const source = desk();
      const { store } = await open(source);
      source.lose(hasArrived ? 'answers' : 'commands');
      const sent = store.send(KEY, { text: 'Only once' });
      await pass();
      source.fall();
      await pass(10_000);
      expect(states(store), 'it is not known yet').toEqual(['sending']);
      source.rise();
      expect(await sent).toEqual({ key: KEY });
      await pass(1_000);
      expect([texts(store), sends(source).length]).toEqual([['Question codex:a/1', 'Only once'], 2]);
      expect(source.read('codex:a').turns.map(({ me }) => me!.text)).toEqual(['Question codex:a/1', 'Only once']);
      store.stop();
    }
  });

  it('is repeated once only, and after 20 s without its source nobody knows', async () => {
    const source = desk();
    const { store } = await open(source);
    source.lose('commands');
    const sent = store.send(KEY, { text: 'Lost twice' });
    await pass();
    source.fall();
    source.rise();
    source.lose('commands');
    await pass();
    source.fall();
    await pass(20_000);
    expect(await sent).toEqual({ key: KEY });
    expect([states(store), sends(source).length]).toEqual([['unsure'], 2]);
    source.rise();
    await pass(1_000);
    expect([states(store), sends(source).length, source.asked.filter((one) => one === 'fate').length]).toEqual([['unsure'], 2, 1]);
  });

  it('is not known to have arrived when its source cannot tell, also before that says it is down', async () => {
    const source = desk();
    const { store } = await open(source);
    answers(source, 'send', () => ({ to: 'unsure' }));
    await store.send(KEY, { text: 'Slow' });
    expect(states(store)).toEqual(['unsure']);
    await pass(1_000);
    source.fall();
    expect(states(store), 'the connection was gone').toEqual(['sending']);
    await pass(20_000);
    expect(states(store)).toEqual(['unsure']);
  });

  it('that may have arrived is never called failed, whatever a second try says', async () => {
    const source = desk();
    const { store } = await open(source);
    source.lose('answers');
    void store.send(KEY, { text: 'Arrived' });
    await pass();
    source.fall();
    // It is back for so short that the repetition does not even leave.
    const { ask } = source;
    source.ask = (() => Promise.reject(new Refused({ say: 'error.offline' }))) as typeof ask;
    source.rise();
    await pass();
    source.ask = ask;
    source.fall();
    await pass(20_000);
    expect(states(store)).toEqual(['unsure']);
    source.tell({ t: 'sent', key: 'codex:a', nonce: store.now().echoes[KEY]![0]!.nonce, to: 'sent' });
    await pass(30_000);
    expect(states(store)).toEqual(['sent']);
  });

  it('loses no time while the page is off the screen', async () => {
    const source = desk();
    const { host, store } = await open(source);
    source.fall();
    void store.send(KEY, { text: 'Later' });
    host.tell({ t: 'active', on: false });
    await pass(600_000);
    host.tell({ t: 'active', on: true });
    await pass(10_000);
    expect(states(store)).toEqual(['sending']);
    source.rise();
    await pass(1_000);
    expect(texts(store)).toEqual(['Question codex:a/1', 'Later']);
  });

  it('is nowhere for no moment, also in what the shell keeps', async () => {
    const source = desk();
    const { host, store } = await open(source);
    await store.send(KEY, { text: 'Safe' });
    await pass(1_000);
    const at = host.sent.findIndex((one) => one.t === 'keep/outbox' && !one.outbox.length);
    const before = host.sent.slice(0, at).filter((one) => one.t === 'keep/conv').at(-1);
    expect(JSON.stringify(before)).toContain('Safe');
    void store.send(KEY, { text: 'Back' });
    answers(source, 'fate', () => ({}));
    source.tell({ t: 'conv', conv: { ...source.read('codex:a'), queued: [{ nonce: 'q', text: 'Waits', at: NOON, state: 'waiting' }], asOf: NOON + 60_000 } });
    answers(source, 'unqueue', () => ({ text: 'Waits' }));
    await store.edit(KEY, 'q');
    expect(host.of('keep/draft').at(-1)).toEqual({ t: 'keep/draft', key: KEY, draft: { text: 'Waits' } });
  });

  it('waits 20 s for a source that is down, and then takes the same nonce again', async () => {
    const source = desk();
    const { store } = await open(source);
    source.fall();
    void store.send(KEY, { text: 'Early' });
    await pass(19_000);
    expect([states(store), sends(source)]).toEqual([['sending'], []]);
    source.rise();
    await pass(1_000);
    expect(texts(store)).toEqual(['Question codex:a/1', 'Early']);

    source.fall();
    const late = store.send(KEY, { text: 'Late' });
    await pass(20_000);
    expect(await late).toEqual({ key: KEY, refused: { say: 'error.offline' } });
    expect(store.now().echoes[KEY]).toMatchObject([{ state: 'failed', why: { say: 'error.offline' } }]);
    source.rise();
    await pass(1_000);
    expect([states(store), sends(source).length], 'only the user sends it now').toEqual([['failed'], 1]);
    const { nonce } = store.now().echoes[KEY]![0]!;
    void store.retry(nonce);
    void store.retry(nonce);
    await pass(1_000);
    expect(texts(store)).toEqual(['Question codex:a/1', 'Early', 'Late']);
    expect(source.read('codex:a').turns.at(-1)!.me!.nonce).toBe(nonce);
  });

  it('that was refused can go again, and where the user has to decide its text comes back', async () => {
    const source = desk();
    const { store } = await open(source);
    const pics: Pic[] = [{ id: 'p', name: 'a.png', mime: 'image/png', size: 5 }];
    answers(source, 'send', () => Promise.reject(new Refused({ say: 'error.busy', with: { agent: 'codex' } })));
    expect(await store.send(KEY, { text: 'One' })).toEqual({ key: KEY, refused: { say: 'error.busy', with: { agent: 'codex' } } });
    expect(states(store)).toEqual(['failed']);
    await store.discard(KEY, store.now().echoes[KEY]![0]!.nonce);
    expect(store.now().echoes[KEY]).toBeUndefined();

    answers(source, 'send', () => Promise.reject(new Refused({ say: 'error.textOnly', with: { app: 'ChatGPT' } })));
    const two = store.send(KEY, { text: 'Two', pics });
    store.draft(KEY, { text: 'Written meanwhile' });
    await two;
    expect(store.now().drafts[KEY]).toEqual({ text: 'Two\n\nWritten meanwhile', pics });
    expect([store.now().echoes[KEY], store.now().toast]).toEqual([undefined, { say: 'error.textOnly', with: { app: 'ChatGPT' } }]);
  });

  it('guides a run where there is one, unless the user wants to wait', async () => {
    const source = desk({ route: { how: 'steer' } });
    const { store } = await open(source);
    const got: Params<'send'>[] = [];
    answers(source, 'send', (params) => {
      got.push(params);
      return { to: 'steered' };
    });
    await store.send(KEY, { text: 'Left' });
    await store.send(KEY, { text: 'Right', as: 'wait', skill: 'review' });
    expect(got.map(({ as, key, skill }) => [key, as, skill])).toEqual([['codex:a', 'steer', undefined], ['codex:a', 'wait', 'review']]);
    expect(got[0]!.nonce).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('after a restart of the page', () => {
  it('asks what became of every message, and repeats none', async () => {
    const source = desk();
    const first = await open(source);
    source.lose('answers');
    void first.store.send(KEY, { text: 'Arrived' });
    await pass();
    source.lose('commands');
    void first.store.send(KEY, { text: 'Lost' });
    await pass(1_000);
    const last = keptBy(first.host);
    first.store.stop();
    source.fall();
    const before = sends(source).length;
    source.rise();
    const { store } = await page([source], shell({ last }));
    // Before its source has answered, everything the user wrote is there.
    expect([before, sends(source).length]).toEqual([2, 2]);
    await pass(1_000);
    expect(texts(store)).toEqual(['Question codex:a/1', 'Arrived', 'Lost']);
    expect(states(store)).toEqual(['unsure']);
    expect(sends(source).length).toBe(2);
  });

  it('follows what its source says of each', async () => {
    const outbox = ['queued', 'steered', 'closed', 'unknown', 'odd', 'started'].map((nonce) => echo(nonce)).concat(echo('safe', { state: 'sent', to: 'sent' }), echo('ancient', { state: 'sent', to: 'sent', at: 0 }));
    const source = desk({ live: { runId: 'r', text: '', startedAt: 0, steps: 0, said: [] } });
    let isOver = false;
    answers(source, 'fate', () => ({
      queued: { state: 'queued' }, steered: { state: 'done', to: 'steered' }, closed: { state: 'closed' }, odd: { state: 'done', to: 'unsure' },
      started: isOver ? { state: 'done', to: 'sent' } : { state: 'started' },
    }));
    const { store } = await open(source, shell({ last: { outbox } }));
    const now = () => Object.fromEntries((store.now().echoes[KEY] ?? []).map(({ nonce, state, to }) => [nonce, to ?? state]));
    expect(now()).toEqual({ queued: 'waiting', steered: 'steered', unknown: 'unsure', odd: 'unsure', started: 'sending', safe: 'sent' });
    expect(store.now().drafts[KEY]).toEqual({ text: 'Text closed' });
    isOver = true;
    await pass(5_000);
    expect(now().started).toBe('sent');
    expect(source.asked.filter((one) => one === 'fate').length).toBe(2);
    // An engine that restarted cannot name the messages of a finished run any more. They are in its history.
    source.tell({ t: 'conv', conv: convOf(item('codex:a'), [turn('1')], { asOf: NOON + 60_000 }) });
    expect(Object.keys(now())).toEqual(['queued', 'unknown', 'odd']);
  });

  it('says after 20 s without its source that nobody can tell, and asks when that is back', async () => {
    const source = desk();
    const host = shell({ last: { outbox: [echo('n1'), echo('n2', { state: 'failed', why: { say: 'error.busy' } })] } });
    const { store } = await page([{ ...source, start: () => undefined }], host);
    expect(states(store)).toEqual(['sending', 'failed']);
    await pass(20_000);
    expect(states(store)).toEqual(['unsure', 'failed']);
    answers(source, 'fate', () => ({ n1: { state: 'done', to: 'sent' } }));
    store.use([source]);
    await pass();
    expect(states(store)).toEqual(['sent', 'failed']);
  });

  it('says that nobody can tell where a source does not know the question', async () => {
    const source = desk();
    answers(source, 'fate', () => Promise.reject(new Refused({ say: 'error.unsupported' })));
    const { store } = await open(source, shell({ last: { outbox: [echo('n1')] } }));
    expect(states(store)).toEqual(['unsure']);
  });
});

describe('a message that may not have arrived', () => {
  const unsure = async (more: Partial<Conv> = {}) => {
    const source = desk(more);
    const made = await open(source, shell({ last: { outbox: [echo('n1')] } }));
    expect(states(made.store)).toEqual(['unsure']);
    return { ...made, source };
  };

  it('goes out under a new nonce only after the old one was given up', async () => {
    const { source, store } = await unsure();
    const answer = source.hold();
    void store.again(KEY, 'n1');
    void store.again(KEY, 'n1');
    await pass();
    expect(sends(source).length).toBe(0);
    answer();
    await pass(1_000);
    expect([texts(store), sends(source).length]).toEqual([['Question codex:a/1', 'Text n1'], 1]);
    await expect(source.ask('send', { key: 'codex:a', text: 'Text n1', nonce: 'n1' })).rejects.toMatchObject({ why: { say: 'error.handled' } });
  });

  it('stays where it is while its source cannot give it up', async () => {
    const { source, store } = await unsure();
    source.fall();
    await store.again(KEY, 'n1');
    await store.edit(KEY, 'n1');
    await store.discard(KEY, 'n1');
    expect([states(store), store.now().drafts[KEY], store.now().toast]).toEqual([['unsure'], undefined, { say: 'error.offline' }]);
  });

  it('comes back to the composer, together with what is written there', async () => {
    const { store } = await unsure();
    store.draft(KEY, { text: 'More' });
    await store.edit(KEY, 'n1');
    expect([states(store), store.now().drafts[KEY]]).toEqual([[], { text: 'Text n1\n\nMore' }]);
  });

  it('or that waits can be taken back from its source, with files only that one has', async () => {
    const files = [{ ref: 'f1', name: 'a.png', image: true }];
    const source = desk({ queued: [{ nonce: 'q1', text: 'Waits', at: NOON, state: 'waiting' }], unsure: [{ nonce: 'u1', text: 'Unclear', at: NOON, files }] });
    answers(source, 'unqueue', () => ({ text: 'Waits', files }));
    const { store } = await open(source);
    expect(await store.edit(KEY, 'q1')).toEqual(files);
    expect([texts(store), store.now().drafts[KEY]]).toEqual([['Question codex:a/1', 'Unclear'], { text: 'Waits' }]);
    // Its files cannot go out again from here, so it goes back to the user.
    expect(await store.again(KEY, 'u1')).toEqual(files);
    expect(store.now().drafts[KEY]).toEqual({ text: 'Unclear\n\nWaits' });
    expect(sends(source)).toEqual([]);
  });

  it('has the text of one that is being taken back in the outbox, also when the page ends right then', async () => {
    const source = desk({ queued: [{ nonce: 'q1', text: 'Waits', at: NOON, state: 'waiting' }] });
    const { host, store } = await open(source);
    source.hold();
    void store.edit(KEY, 'q1');
    expect(texts(store)).toEqual(['Question codex:a/1', 'Waits']);
    // It is read again before the source has let go.
    source.tell({ t: 'conv', conv: { ...convOf(item('codex:a')), queued: [{ nonce: 'q1', text: 'Waits', at: NOON, state: 'waiting' }], asOf: NOON + 60_000 } });
    expect(texts(store)).toEqual(['Question codex:a/1', 'Waits']);
    store.stop();
    const next = desk();
    answers(next, 'fate', () => ({ q1: { state: 'closed' } }));
    const after = await page([next], shell({ last: keptBy(host) }));
    await pass(100);
    expect([after.store.now().drafts[KEY], texts(after.store)]).toEqual([{ text: 'Waits' }, ['Question codex:a/1']]);
  });

  it('that is no longer there takes back nothing', async () => {
    const source = desk();
    const { store } = await open(source);
    expect(await Promise.all([store.edit(KEY, 'n1'), store.again(KEY, 'n1'), store.discard(KEY, 'n1')])).toEqual([undefined, undefined, undefined]);
    expect([source.asked.filter((one) => /^(forget|unqueue)/.test(one)), store.now().drafts, store.now().toast]).toEqual([[], {}, undefined]);
  });

  it('keeps the text of one that was taken back when nobody heard the answer', async () => {
    for (const isTaken of [true, false]) {
      const source = desk({ queued: [{ nonce: 'q1', text: 'Waits', at: NOON, state: 'waiting' }] });
      answers(source, 'unqueue', () => Promise.reject(new Refused({ say: 'error.uncertain' })));
      const { store } = await open(source);
      const ends = source.hold();
      const edit = store.edit(KEY, 'q1');
      await pass();
      await edit;
      expect(texts(store)).toEqual(['Question codex:a/1', 'Waits']);
      answers(source, 'fate', () => ({ q1: { state: isTaken ? 'closed' : 'queued' } }));
      ends();
      source.fall();
      source.rise();
      await pass();
      expect([texts(store), store.now().drafts[KEY]]).toEqual(isTaken
        ? [['Question codex:a/1', 'Waits'], { text: 'Waits' }]
        : [['Question codex:a/1', 'Waits'], undefined]);
      store.stop();
    }
  });
});

describe('a new conversation', () => {
  it('is begun once, and its message follows it to its key', async () => {
    const source = desk();
    const { host, store } = await page([source]);
    store.draft('new', { text: 'Plan' });
    source.lose('commands');
    const begun = store.create({ agent: 'desk/codex', text: 'Plan' });
    expect([store.now().echoes.new?.length, store.now().drafts.new]).toEqual([1, undefined]);
    await pass();
    source.fall();
    source.rise();
    const { key } = await begun;
    expect(key).toMatch(/^desk\/codex:[0-9a-f]{32}$/);
    expect(store.now().echoes.new).toBeUndefined();
    store.open(key!);
    await pass(1_000);
    expect(store.now().convs[key!]!.turns.map(({ me }) => me!.text)).toEqual(['Plan']);
    expect([store.now().echoes[key!], host.of('keep/outbox').at(-1)!.outbox]).toEqual([undefined, []]);
    expect(store.now().rows.filter(({ item: { title } }) => title === 'Plan').length).toBe(1);
  });
});

describe('a source that is removed', () => {
  it('takes its conversations with it, and nothing the user wrote or another one has', async () => {
    const [one, two] = [desk(), computer('attic', [item('codex:a'), item('codex:b')])];
    const { host, store } = await page([one, two]);
    for (const key of ['attic/codex:a', KEY]) {
      store.open(key);
      await pass();
      store.draft(key, { text: `Draft of ${key}` });
    }
    store.close();
    one.lose('answers');
    const sent = store.send(KEY, { text: 'Under way' });
    store.open('desk/codex:a');
    store.close();
    await pass();
    store.use([two]);
    expect(await sent).toEqual({ key: KEY });
    one.fall();
    one.rise();
    await pass(1_000);
    expect(store.now().rows.map(({ key }) => key)).toEqual(['attic/codex:a', 'attic/codex:b']);
    expect(Object.keys(store.now().convs)).toEqual(['attic/codex:a']);
    expect(Object.keys(store.now().drafts)).toEqual(['attic/codex:a', KEY]);
    expect(states(store)).toEqual(['unsure']);
    expect([host.of('keep/list').at(-1), host.of('keep/conv').filter(({ key }) => key === KEY).at(-1)]).toEqual([{ t: 'keep/list', source: 'desk' }, { t: 'keep/conv', key: KEY }]);

    // Paired again: what was written is there, and what was under way is asked for.
    const back = desk();
    store.use([two, back]);
    await pass();
    expect([sends(back), states(store), store.now().rows.length]).toEqual([[], ['unsure'], 3]);
  });

  it('or replaced keeps its rows, and a message under way goes on', async () => {
    const source = desk();
    const { store } = await open(source);
    source.lose('commands');
    const sent = store.send(KEY, { text: 'Goes on' });
    await pass();
    const next = desk();
    store.use([next]);
    expect(store.now().rows.map(({ asOf, key }) => [key, asOf])).toEqual([[KEY, NOON]]);
    await pass(1_000);
    expect(await sent).toEqual({ key: KEY });
    expect([texts(store), sends(next).length]).toEqual([['Question codex:a/1', 'Goes on'], 1]);
  });
});

describe('files', () => {
  const pic = (id: string, size: number): Pic => ({ id, name: `${id}.png`, mime: 'image/png', size });
  const sentBy = async (kind: 'link' | 'connection', pics: Pic[]) => {
    const source = computer('desk', [item('codex:a')], { kind });
    const got: unknown[] = [];
    answers(source, 'upload', (params) => {
      got.push([params.at, params.data, params.size]);
      return { have: params.at };
    });
    answers(source, 'send', ({ files }) => {
      got.push(files);
      return { to: 'sent' };
    });
    const { store } = await page([source]);
    await store.send(KEY, { text: '', pics });
    return got;
  };

  it('travel as handles, inside the message, or in parts before it', async () => {
    expect(await sentBy('connection', [pic('large', 9e6)])).toEqual([[{ name: 'large.png', mime: 'image/png', pic: 'large' }]]);
    expect(await sentBy('link', [pic('small', 10)])).toEqual([[{ name: 'small.png', mime: 'image/png', data: 'part0' }]]);
    const [first, second, files] = await sentBy('link', [pic('large', 2e6)]);
    expect([first, second]).toEqual([[0, 'part0', 2e6], [255 * 1024, `part${255 * 1024}`, 2e6]]);
    expect(files).toEqual([{ name: 'large.png', mime: 'image/png', upload: expect.stringMatching(/^[0-9a-f]{32}$/) as string }]);
  });

  it('that a computer has let go are sent to it once more', async () => {
    const source = desk();
    const nonces: string[] = [];
    answers(source, 'upload', () => ({ have: 0 }));
    answers(source, 'send', ({ nonce }) => {
      nonces.push(nonce);
      if (nonces.length === 1) throw new Refused({ say: 'error.uploadGone' });
      return { to: 'sent' };
    });
    const { store } = await page([source]);
    expect(await store.send(KEY, { text: 'With it', pics: [pic('large', 2e6)] })).toEqual({ key: KEY });
    expect([nonces.length, nonces[0] === nonces[1]]).toEqual([2, true]);
  });
});
