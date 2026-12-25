import { type Conv, Refused } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { answers, convOf, desk, echo, item, KEY, keptBy, NOON, open, page, pass, sends, shell, states, texts, useClock } from './bench';

useClock();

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

  it('goes nowhere a second time once its source says that it did arrive', async () => {
    for (const to of ['sent', 'steered', 'official'] as const) {
      for (const what of ['again', 'edit', 'discard'] as const) {
        const { source, store } = await unsure();
        const answer = source.hold();
        const done = store[what](KEY, 'n1');
        await pass();
        source.tell({ t: 'sent', key: 'codex:a', nonce: 'n1', to });
        answer();
        await done;
        await pass(1_000);
        expect([sends(source), states(store), store.now().drafts]).toEqual([[], ['sent'], {}]);
        store.stop();
      }
    }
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

describe('a message whose source was removed', () => {
  it('goes back to the user or away, and out to nobody', async () => {
    const source = desk({ queued: [{ nonce: 'q1', text: 'Waits', at: NOON, state: 'waiting' }] });
    const { host, store } = await open(source);
    source.lose('commands');
    void store.send(KEY, { text: 'Under way' });
    void store.send(KEY, { text: 'Not wanted' });
    await pass();
    store.use([]);
    expect(states(store)).toEqual(['unsure', 'unsure']);
    const [first, second] = store.now().echoes[KEY]!.map(({ nonce }) => nonce);
    await store.again(KEY, first!);
    expect([states(store), store.now().toast]).toEqual([['unsure', 'unsure'], { say: 'error.offline' }]);
    await store.discard(KEY, second!);
    await store.edit(KEY, first!);
    expect([states(store), store.now().drafts[KEY]]).toEqual([[], { text: 'Under way' }]);
    // The conversation is still on screen, with what waited there.
    await store.edit(KEY, 'q1');
    expect([texts(store), store.now().drafts[KEY]]).toEqual([['Question codex:a/1'], { text: 'Waits\n\nUnder way' }]);
    store.draft(KEY);
    expect([store.hasUnsent(), host.of('keep/outbox').at(-1)!.outbox, sends(source).length]).toEqual([false, [], 2]);
    await pass(5_000);
    expect(host.of('keep/conv').at(-1)).toEqual({ t: 'keep/conv', key: KEY });
  });

  it('is not said to be under way for ever', async () => {
    const source = desk();
    answers(source, 'fate', () => ({ n1: { state: 'started' } }));
    const { store } = await open(source, shell({ last: { outbox: [echo('n1')] } }));
    expect(states(store)).toEqual(['sending']);
    store.use([]);
    expect(states(store)).toEqual(['unsure']);
    // Removed while the page did not run.
    const later = await page([], shell({ last: { outbox: [echo('n1')] } }));
    expect(states(later.store)).toEqual(['unsure']);
  });

  it('waits for a source that is only late', async () => {
    const { store } = await page([], shell({ sources: [{ id: 'desk', kind: 'local' }], last: { outbox: [echo('n1', { state: 'unsure', to: 'unsure' }), echo('n2')] } }));
    expect(states(store)).toEqual(['unsure', 'sending']);
    await store.edit(KEY, 'n1');
    await store.discard(KEY, 'n1');
    expect([states(store), store.now().drafts]).toEqual([['unsure', 'sending'], {}]);
  });
});
