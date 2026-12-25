import type { Item, SourceEvent } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { SCENES, sceneOf } from './scenes';
import { scriptedSource } from './source';
import { WORDS } from './words';

const KEY = 'claude-code:home';

function open(pace = 0) {
  const source = scriptedSource(sceneOf('day', 'en'), { pace });
  const events: SourceEvent[] = [];
  source.on((event) => events.push(event));
  const until = async (kind: SourceEvent['t']) => {
    for (let turn = 0; turn < 200; turn += 1) {
      const found = events.find(({ t }) => t === kind);
      if (found) return found;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw new Error(`No ${kind}`);
  };
  return { source, events, until };
}
const itemIn = (events: SourceEvent[]): Item | undefined =>
  events.flatMap((event) => (event.t === 'item' && event.item.key === KEY ? [event.item] : [])).at(-1);

describe('the scripted source', () => {
  it('says hello with every scene in every language', async () => {
    for (const language of Object.keys(WORDS) as (keyof typeof WORDS)[]) {
      for (const name of SCENES) {
        const { items, convs } = sceneOf(name, language);
        expect(Object.keys(convs).sort()).toEqual(items.map(({ key }) => key).sort());
        expect(items.length > 4).toBe(name !== 'empty');
      }
    }
    const { source, events, until } = open();
    source.start();
    expect(events).toEqual([]);
    await until('hello');
    expect(events.map(({ t }) => t)).toEqual(['up', 'hello']);
  });

  it('reads a conversation, and older turns behind its cursor', async () => {
    const { source } = open();
    const conv = await source.ask('conv', { key: KEY });
    expect([conv.turns.length, conv.cursor]).toEqual([3, 'older']);
    const older = await source.ask('conv', { key: KEY, cursor: conv.cursor });
    expect([older.turns.length, older.cursor]).toEqual([3, undefined]);
    expect(older.turns[0]!.me!.at).toBeLessThan(conv.turns[0]!.me!.at!);
  });

  it('answers a message: a step, a growing text, and a finished turn', async () => {
    const { source, events, until } = open();
    expect(await source.ask('send', { key: KEY, text: 'Add it', nonce: 'n1' })).toEqual({ to: 'sent' });
    expect(itemIn(events)).toMatchObject({ state: 'run', mine: false });
    await expect(source.ask('send', { key: KEY, text: 'Again', nonce: 'n2' })).rejects.toMatchObject({ why: { say: 'error.busy' } });
    await until('done');
    const texts = events.flatMap((event) => (event.t === 'live' ? [event.live!.text] : []));
    expect(texts.length).toBeGreaterThan(2);
    expect(texts.at(-1)).toBe(WORDS.en.answer);
    const { turns, live } = await source.ask('conv', { key: KEY });
    expect(live).toBeUndefined();
    expect(turns.length).toBe(4);
    expect(turns.at(-1)).toMatchObject({ me: { text: 'Add it', nonce: 'n1' }, reply: [{ text: WORDS.en.answer }] });
  });

  it('stops where it is told to', async () => {
    const { source, events } = open(20);
    await source.ask('send', { key: KEY, text: 'Add it', nonce: 'n1' });
    await source.ask('stop', { key: KEY });
    const heard = events.length;
    await new Promise((done) => setTimeout(done, 80));
    expect(events.length).toBe(heard);
    expect((await source.ask('conv', { key: KEY })).turns.at(-1)).toMatchObject({ reply: [], note: { say: 'note.stopped' } });
  });

  it('marks rows', async () => {
    const { source, events } = open();
    await source.ask('mark', { key: KEY, what: 'put', at: 0 });
    expect(itemIn(events)).toMatchObject({ mine: false, put: true, unread: false });
    await source.ask('mark', { key: KEY, what: 'back', at: 0 });
    expect(itemIn(events)).toMatchObject({ mine: true, put: undefined });
  });

  it('refuses with a phrase what it cannot do', async () => {
    const { source } = open();
    await expect(source.ask('update', {})).rejects.toMatchObject({ why: { say: 'error.unsupported' } });
    await expect(source.ask('conv', { key: 'codex:none' })).rejects.toMatchObject({ why: { say: 'error.other' } });
    await expect(source.bytes('pic/none')).rejects.toMatchObject({ why: { say: 'file.gone' } });
    expect((await source.bytes('pic/cafe')).mime).toBe('image/svg+xml');
  });
});
