import { describe, expect, it } from 'vitest';
import { standOf, type RowFacts } from './row';
import type { Ask } from './types';

const QUESTION: Ask = {
  id: 'q', type: 'question', fields: [{ id: 'a', title: 'Which one?\nThere are two', kind: 'choice', options: [], custom: true }],
};
const APPROVAL: Ask = { id: 'p', type: 'approval', kind: 'command', title: { say: 'ask.command' }, picks: ['once', 'deny'] };

const facts = (more: Partial<RowFacts>): RowFacts => ({ at: 100, since: 10, read: 0, put: 0, preview: 'preview', ...more });
const EVERYTHING = {
  ask: QUESTION,
  asking: { state: 'allow', line: 'there' },
  failed: { line: 'failed' },
  running: { line: 'working' },
  verdict: { state: 'done', line: 'ready' },
} satisfies Partial<RowFacts>;

describe('how a row stands', () => {
  it('goes by the first fact that holds, in the order of the contract', () => {
    const order = ['ask', 'asking', 'failed', 'running', 'verdict'] as const;
    const left: Partial<RowFacts> = { ...EVERYTHING };
    const seen = order.map((name) => {
      const { state, line } = standOf(facts(left));
      delete left[name];
      return `${name}: ${state}, ${line}`;
    });
    expect(seen).toEqual(['ask: ask, Which one?', 'asking: allow, there', 'failed: stuck, failed', 'running: run, working', 'verdict: done, ready']);
    expect(standOf(facts({}))).toEqual({ state: 'done', line: 'preview', unread: true, mine: false });
    expect(standOf(facts({ read: 100 }))).toEqual({ state: 'idle', line: 'preview', unread: false, mine: false });
    console.log(`Checked ${order.length + 2} ways a row can stand`);
  });

  it.each<[string, Partial<RowFacts>, boolean]>([
    ['a question', { verdict: { state: 'ask', line: 'Shall I?' } }, true],
    ['one that was put aside', { verdict: { state: 'ask', line: 'Shall I?' }, put: 100 }, false],
    ['a newer one than the one put aside', { verdict: { state: 'ask', line: 'Shall I?' }, put: 99 }, true],
    ['one from before Clawket', { verdict: { state: 'ask', line: 'Shall I?' }, since: 100 }, false],
    ['one in a channel', { verdict: { state: 'ask', line: 'Shall I?' }, quiet: true }, false],
    ['a failure', { failed: { line: 'broke' } }, true],
    ['a live request, however old, in a channel and put aside', { ask: APPROVAL, since: 100, quiet: true, put: 100 }, true],
    ['a request in the program of the Agent', { asking: { state: 'ask', line: 'there' }, since: 100 }, true],
    ['a finished reply', { verdict: { state: 'done', line: 'ready' } }, false],
    ['work', { running: { line: 'working' } }, false],
  ])('knows whose turn it is after %s', (_, more, mine) => {
    expect(standOf(facts(more)).mine).toBe(mine);
  });

  it('calls nothing new that the user has seen, wrote or watches', () => {
    const states = [{ read: 100 }, { since: 100 }, { running: { line: '' } }, { verdict: { state: 'idle' as const, line: 'my words' } }];
    expect(states.map((more) => standOf(facts(more)).unread)).toEqual([false, false, false, false]);
    expect(standOf(facts({ verdict: { state: 'ask', line: 'Shall I?' } })).unread).toBe(true);
  });

  it('goes by a receipt where a source has one, however old the message is', () => {
    const old = { since: 200, verdict: { state: 'ask' as const, line: 'Shall I?' } };
    expect(standOf(facts({ ...old, read: false }))).toMatchObject({ unread: true, mine: false });
    expect(standOf(facts({ ...old, read: true }))).toMatchObject({ unread: false, mine: false });
    expect(standOf(facts({ since: 200, read: false })).state).toBe('done');
  });

  it('says what the user has to do only where the line does not', () => {
    const verdict = { state: 'ask' as const, line: 'Two ways', need: 'Choose one' };
    expect(standOf(facts({ verdict })).need).toBe('Choose one');
    expect(standOf(facts({ verdict: { ...verdict, line: 'Choose one' } }))).not.toHaveProperty('need');
    expect(standOf(facts({ ask: APPROVAL }))).toMatchObject({ ask: 'p', line: { say: 'ask.command' } });
  });
});
