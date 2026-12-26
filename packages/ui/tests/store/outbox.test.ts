import { type Params, type Pic, Refused } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import {
  answers, computer, convOf, desk, echo, item, KEY, keptBy, NOON, open, page, pass, sends, shell, states, texts, turn, useClock,
} from './bench';

useClock();

describe('a message', () => {
  it.each(['phone', 'desktop'] as const)('keeps the draft and sends nothing when the %s cannot keep a creation', async (kind) => {
    const source = desk();
    const { store, host } = await open(source, shell({ kind }));
    const text = '原文'.repeat(45_000);
    const draft = { text };
    store.draft('new', draft);
    expect(await store.create({ agent: 'desk/codex', text })).toEqual({ refused: { say: 'error.tooLarge' } });
    await pass(400);
    expect(store.now().drafts.new).toEqual(draft);
    expect(host.of('keep/draft').at(-1)?.draft).toEqual(draft);
    expect(host.of('keep/outbox')).toEqual([]);
    expect(source.asked.some((one) => one.startsWith('create'))).toBe(false);
  });

  it('checks the whole queue before a reply without clearing earlier sends or the new draft', async () => {
    const source = desk();
    const { store, host } = await open(source);
    source.fall();
    const text = '字'.repeat(90_000);
    const first = store.send(KEY, { text });
    const draft = { text: text + '二' };
    store.draft(KEY, draft);
    expect(await store.send(KEY, draft)).toMatchObject({ refused: { say: 'error.tooLarge' } });
    expect(store.now().drafts[KEY]).toEqual(draft);
    expect(host.of('keep/outbox').at(-1)?.outbox.map(e => e.text)).toEqual([text]);
    expect(sends(source)).toHaveLength(0);
    source.rise();
    await pass();
    await first;
    expect(sends(source)).toHaveLength(1);
  });

  it('starting a copy uses its own composer only and returns the message there on refusal or edit', async () => {
    const source = desk();
    const { store } = await open(source);
    const draft = { text: 'Plan' };
    store.draft('new', draft);
    for (const say of ['error.queueFull', 'error.other'] as const) {
      answers(source, 'create', () => Promise.reject(new Refused({ say })));
      store.draft(KEY, draft);
      const copy = store.create({ agent: 'desk/codex', from: KEY, text: draft.text });
      expect(store.now().drafts).toEqual({ new: draft });
      expect(await copy).toMatchObject({ refused: { say } });
      if (say === 'error.other') await store.edit(KEY, store.now().echoes.new![0]!.nonce);
      expect(store.now().drafts).toEqual({ new: draft, [KEY]: draft });
    }
  });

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

  it('goes on asking about each one that is under way, whatever it is asked about in between', async () => {
    const source = desk();
    let isOver = false;
    answers(source, 'fate', ({ nonces }) => Object.fromEntries(nonces.flatMap((nonce) =>
      (nonce === 'unclear' ? [] : [[nonce, isOver ? { state: 'done', to: 'sent', key: 'codex:made' } : { state: 'started' }]]))));
    answers(source, 'forget', () => Promise.reject(new Refused({ say: 'error.other' })));
    const beginning = { agent: 'desk/codex', text: 'Plan', nonce: 'begun' };
    const { store } = await open(source, shell({ last: { outbox: [echo('begun', { key: undefined, create: beginning }), echo('unclear')] } }));
    expect([store.now().echoes.new?.map(({ state }) => state), states(store)]).toEqual([['sending'], ['unsure']]);
    await store.edit(KEY, 'unclear');
    isOver = true;
    await pass(5_000);
    expect([store.now().echoes.new, store.now().echoes['desk/codex:made']?.map(({ state }) => state)]).toEqual([undefined, ['sent']]);
    // Everything is settled, and nothing is asked any more.
    const { length } = source.asked;
    await pass(60_000);
    expect(source.asked.length).toBe(length);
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
    const sent = host.of('keep/outbox').flatMap(write => write.outbox).find(e => e.key === key && e.state === 'sent');
    expect(sent?.create).toMatchObject({ agent: 'desk/codex', nonce: sent?.nonce });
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

describe('incoming shares', () => {
  const shared = { text: 'Menu', shares: [{ id: 'menu', text: 'Menu', pics: [] }] };

  it('acknowledges only the nonce which delivered the shared content, once, even after queueing', async () => {
    const source = desk();
    const { store, host } = await open(source);
    let sent = '';
    answers(source, 'send', ({ nonce }) => {
      sent = nonce;
      return { to: 'waiting' };
    });
    store.draft(KEY, shared);
    store.draft(KEY, { text: 'Review Menu' });
    await store.send(KEY, { text: 'Review Menu' });
    expect(host.of('share/sent')).toEqual([]);
    source.tell({ t: 'conv', conv: convOf(item('codex:a'), [], { queued: [
      { nonce: sent, text: 'Review Menu', state: 'waiting', at: NOON },
    ] }) });
    expect(host.of('share/sent')).toEqual([]);
    for (const nonce of ['wrong', sent, sent]) source.tell({ t: 'sent', key: 'codex:a', nonce, to: 'sent' });
    expect(host.of('share/sent')).toEqual([{ t: 'share/sent', id: 'menu' }]);
  });

  it('keeps an original on refusal and never clears a share removed from the draft', async () => {
    const source = desk();
    const { store, host } = await open(source);
    store.draft(KEY, shared);
    answers(source, 'send', async () => { throw new Refused({ say: 'error.queueFull' }); });
    await store.send(KEY, shared);
    expect(store.now().drafts[KEY]?.shares).toEqual(shared.shares);
    expect(host.of('share/sent')).toEqual([]);
    store.draft(KEY, { text: 'Something else' });
    answers(source, 'send', () => ({ to: 'sent' }));
    await store.send(KEY, { text: 'Something else' });
    expect(host.of('share/sent')).toEqual([]);
  });

  it('waits for actual delivery, including first messages and a late acknowledgement after restart', async () => {
    const source = desk();
    const { store, host } = await open(source);
    store.draft('new', shared);
    answers(source, 'create', () => ({ key: 'codex:a', to: 'unsure' }));
    await store.create({ agent: 'desk/codex', text: 'Menu' });
    expect(host.of('share/sent')).toEqual([]);
    const next = desk();
    const kept = keptBy(host);
    const nonce = kept.outbox![0]!.nonce;
    answers(next, 'fate', () => ({ [nonce]: { state: 'done', key: 'codex:a', to: 'sent' } }));
    const reopened = await open(next, shell({ last: kept }));
    expect(reopened.host.of('share/sent')).toEqual([{ t: 'share/sent', id: 'menu' }]);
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
