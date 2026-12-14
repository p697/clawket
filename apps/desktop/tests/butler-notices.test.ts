import { describe, expect, it } from 'vitest';
import type { ButlerRow } from '../src/butler';
import { Notices, outcome } from '../src/butler-notices';

const row = (key: string, state: ButlerRow['state'], extra: Partial<ButlerRow> = {}): ButlerRow => ({
  scope: JSON.stringify(['codex', key]),
  address: JSON.stringify(['codex', key]),
  connection: 'codex',
  remote: false,
  state,
  ...(state === 'waiting' && { need: 'approval' as const }),
  title: 'Chat ' + key,
  agent: 'Codex',
  ...extra,
});
const live = ['codex'];

describe('butler notices', () => {
  it('stays silent for the first inventory and speaks on later transitions only', () => {
    const notices = new Notices();
    // Startup: one conversation already waits and one already runs.
    expect(notices.observe([row('a', 'waiting'), row('b', 'working')], live, 0)).toEqual([]);
    expect(notices.observe([row('a', 'waiting'), row('b', 'working')], live, 1000)).toEqual([]);
    expect(notices.observe([row('a', 'waiting'), row('b', 'idle')], live, 2000)).toEqual([
      { title: 'Codex · Chat b', body: '干完了', scope: row('b', 'idle').scope },
    ]);
    // The same item in the same state never repeats.
    expect(notices.observe([row('a', 'waiting'), row('b', 'idle')], live, 3000)).toEqual([]);
    expect(notices.observe([row('a', 'working'), row('b', 'idle')], live, 4000)).toEqual([]);
    expect(notices.observe([row('a', 'waiting', { need: 'input' }), row('b', 'idle')], live, 5000)).toEqual([
      { title: 'Codex · Chat a', body: '在等你回答', scope: row('a', 'idle').scope },
    ]);
    expect(notices.observe([row('a', 'trouble'), row('b', 'idle')], live, 6000)).toEqual([
      { title: 'Codex · Chat a', body: '出了问题', scope: row('a', 'idle').scope },
    ]);
  });

  it('announces a new conversation that asks at once, but not one that is merely listed', () => {
    const notices = new Notices();
    notices.observe([row('a', 'idle')], live, 0);
    const next = [row('a', 'idle'), row('new', 'waiting'), row('old', 'idle'), row('bad', 'trouble')];
    expect(notices.observe(next, live, 1000).map((n) => n.body)).toEqual(['在等你点头']);
    // A direct contact is named once.
    const main = row('main', 'waiting', { title: 'OpenClaw', agent: 'OpenClaw' });
    expect(notices.observe([...next, main], live, 2000)).toEqual([
      { title: 'OpenClaw', body: '在等你点头', scope: main.scope },
    ]);
  });

  it('treats a connection that appears or returns after a loss as a baseline', () => {
    const notices = new Notices();
    notices.observe([row('a', 'working')], live, 0);
    const pi = row('p', 'waiting', { connection: 'pi', scope: 'pi-p', address: 'pi-p' });
    expect(notices.observe([row('a', 'working'), pi], ['codex', 'pi'], 1000)).toEqual([]);
    // A slow catalog hides the Agent briefly. Its finished run is still news.
    expect(notices.observe([pi], ['pi'], 2000)).toEqual([]);
    expect(notices.observe([row('a', 'idle'), pi], ['codex', 'pi'], 9000).map((n) => n.body)).toEqual(['干完了']);
    // A lost socket ended its runs without a result.
    notices.observe([row('a', 'working'), pi], ['codex', 'pi'], 10000);
    notices.forget('codex');
    expect(notices.observe([row('a', 'idle'), row('n', 'waiting'), pi], ['codex', 'pi'], 11000)).toEqual([]);
    // Away for longer than the memory: nothing is replayed either.
    notices.observe([row('a', 'working'), pi], ['codex', 'pi'], 12000);
    expect(notices.observe([row('a', 'idle')], live, 12000 + 121_000)).toEqual([]);
    notices.forget();
    expect(notices.observe([row('a', 'waiting')], live, 12000 + 122_000)).toEqual([]);
  });

  it('never notifies about another computer and stays quiet while the person is looking', () => {
    const notices = new Notices();
    const far = (state: ButlerRow['state']) => row('far', state, { remote: true, connection: 'peer-1' });
    notices.observe([row('a', 'working'), far('working')], ['codex', 'peer-1'], 0);
    expect(notices.observe([row('a', 'working'), far('idle')], ['codex', 'peer-1'], 1000)).toEqual([]);
    // Focused window or notifications turned off: record, do not replay later.
    expect(notices.observe([row('a', 'waiting')], live, 2000, true)).toEqual([]);
    expect(notices.observe([row('a', 'waiting')], live, 3000)).toEqual([]);
    expect(notices.observe([row('a', 'idle')], live, 4000, true)).toEqual([]);
    expect(notices.observe([row('a', 'idle')], live, 5000)).toEqual([]);
  });

  it('coalesces a burst into one summary that opens the most urgent item', () => {
    const notices = new Notices();
    const keys = ['a', 'b', 'c', 'd'];
    notices.observe(
      keys.map((k) => row(k, 'working')),
      live,
      0,
    );
    const burst = [row('a', 'idle'), row('b', 'waiting'), row('c', 'waiting', { need: 'input' }), row('d', 'trouble')];
    expect(notices.observe(burst, live, 1000)).toEqual([
      { title: 'Clawket', body: '2 个在等你 · 1 个出了问题', scope: row('b', 'idle').scope },
    ]);
    const three = new Notices();
    three.observe(
      keys.map((k) => row(k, 'idle')),
      live,
      0,
    );
    expect(
      three.observe(
        keys.slice(0, 3).map((k) => row(k, 'waiting')),
        live,
        1000,
      ),
    ).toEqual([{ title: 'Clawket', body: '3 个在等你', scope: row('a', 'idle').scope }]);
  });

  it('limits notices per minute, holds the rest and drops requests answered meanwhile', () => {
    const notices = new Notices();
    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    const all = (state: ButlerRow['state'], changed: Record<string, ButlerRow['state']> = {}) =>
      keys.map((k) => row(k, changed[k] ?? state));
    notices.observe(all('working'), live, 0);
    expect(notices.observe(all('working', { a: 'idle' }), live, 1000)).toHaveLength(1);
    expect(notices.observe(all('working', { a: 'idle', b: 'idle' }), live, 2000)).toHaveLength(1);
    expect(notices.observe(all('working', { a: 'idle', b: 'idle', c: 'idle' }), live, 3000)).toHaveLength(1);
    // Three were shown within the minute. Later changes wait.
    const held = { a: 'idle', b: 'idle', c: 'idle', d: 'waiting', e: 'idle' } as const;
    expect(notices.observe(all('working', held), live, 4000)).toEqual([]);
    // The request was answered before the window reopened.
    const answered = { ...held, d: 'working', f: 'trouble' } as const;
    expect(notices.observe(all('working', answered), live, 30000)).toEqual([]);
    // One slot is free again: the two held changes share it.
    expect(notices.observe(all('working', answered), live, 61500)).toEqual([
      { title: 'Clawket', body: '1 个出了问题 · 1 个干完了', scope: row('f', 'idle').scope },
    ]);
    expect(notices.observe(all('working', answered), live, 63000)).toEqual([]);
  });

  it('uses how a run ended: failures are named, stops by a person stay silent', () => {
    const notices = new Notices();
    notices.observe([row('a', 'working'), row('b', 'working'), row('c', 'waiting'), row('d', 'working')], live, 0);
    notices.settle(row('a', 'idle').address, 'failed', 500);
    notices.settle(row('b', 'idle').address, 'stopped', 500);
    notices.settle(row('c', 'idle').address, 'failed', 500);
    // A later normal run retires the earlier failure of the same conversation.
    notices.settle(row('d', 'idle').address, 'failed', 500);
    notices.settle(row('d', 'idle').address, 'clear', 600);
    const quiet = new Notices();
    quiet.observe([row('d', 'working')], live, 0);
    quiet.settle(row('d', 'idle').address, 'failed', 500);
    quiet.settle(row('d', 'idle').address, 'clear', 600);
    expect(quiet.observe([row('d', 'idle')], live, 1000).map((n) => n.body)).toEqual(['干完了']);
    const next = [row('a', 'idle'), row('b', 'idle'), row('c', 'idle'), row('d', 'working')];
    expect(notices.observe(next, live, 1000).map((n) => [n.title, n.body])).toEqual([
      ['Codex · Chat a', '出了问题'],
      ['Codex · Chat c', '出了问题'],
    ]);
    // An answered request that ends normally is not announced as finished.
    const plain = new Notices();
    plain.observe([row('c', 'waiting')], live, 0);
    expect(plain.observe([row('c', 'idle')], live, 1000)).toEqual([]);
  });

  it('reads only fixed fields of a host event', () => {
    const address = JSON.stringify(['pi', 'a']);
    const finished = (stopReason: string) => ({
      event: 'session.update',
      payload: { type: 'run_finished', sessionKey: 'a', runId: 'r', stopReason, message: { content: 'secret' } },
    });
    expect(outcome('pi', finished('error'))).toEqual({ address, result: 'failed' });
    expect(outcome('pi', finished('cancelled'))).toEqual({ address, result: 'stopped' });
    expect(outcome('pi', finished('end_turn'))).toEqual({ address, result: 'clear' });
    expect(outcome('pi', finished('max_tokens'))).toEqual({ address, result: 'clear' });
    expect(outcome('pi', { payload: { type: 'run_started', sessionKey: 'a' } })).toEqual({ address, result: 'clear' });
    for (const [state, result] of [
      ['error', 'failed'],
      ['aborted', 'stopped'],
      ['final', 'clear'],
    ])
      expect(outcome('pi', { event: 'chat', payload: { state, sessionKey: 'a' } })).toEqual({ address, result });
    expect(outcome('pi', { event: 'chat', payload: { state: 'delta', sessionKey: 'a' } })).toBeUndefined();
    expect(outcome('pi', { event: 'heartbeat', payload: { state: 'error', sessionKey: 'a' } })).toBeUndefined();
    for (const malformed of [null, 'x', [], {}, { payload: 3 }, { payload: { type: 'run_finished' } }, finished('?')])
      expect(outcome('pi', malformed)).toBeUndefined();
    expect(outcome('', finished('error'))).toBeUndefined();
  });

  it('tolerates an empty snapshot', () => {
    const notices = new Notices();
    expect(notices.observe([], [], 0)).toEqual([]);
    expect(notices.observe([], [], 1000)).toEqual([]);
  });
});
