import { it, expect } from 'vitest';
import { changesCatalog, Live } from '../src/live';
import { identity, type History } from '../src/model';
it('refreshes the catalog at the end of Gateway and Bridge turns without resetting it for each chunk', () => {
  for (const state of ['final', 'error', 'aborted']) {
    expect(changesCatalog({ event: 'chat', payload: { state } })).toBe(true);
    expect(changesCatalog({ event: 'heartbeat', payload: { state } })).toBe(false);
  }
  expect(changesCatalog({ event: 'chat', payload: { state: 'delta' } })).toBe(false);
  expect(changesCatalog({ event: 'session.update', payload: { type: 'agent_message_chunk' } })).toBe(false);
  for (const type of ['session_info_update', 'run_finished', 'question_requested', 'question_resolved'])
    expect(changesCatalog({ event: 'session.update', payload: { type } })).toBe(true);
  expect(changesCatalog(null)).toBe(false);
});

const scope = identity({ id: 'pi', key: 'a' });
const page = (): History => ({
  questions: [],
  approvals: [],
  messages: [],
  partial: false,
  run: { runId: 'r', text: 'a', stoppable: false },
});
function fixture() {
  const live = new Live();
  const push = (type: string, extra: object = {}) =>
    live.observe('pi', { payload: { sessionKey: 'a', runId: 'r', type, ...extra } });
  push('run_started');
  push('agent_message_chunk', { text: 'ab' });
  push('agent_message_chunk', { text: 'c' });
  push('tool_call', { title: 'read', toolCallId: 'tool', rawInput: 'input' });
  push('tool_call_update', { toolCallId: 'tool', status: 'success', rawOutput: 'output' });
  return { live, push };
}
it('shows same-run tools and fills a short snapshot only when it is a prefix', () => {
  const { live } = fixture();
  const h = page();
  live.merge(scope, h);
  expect(h.run?.text).toBe('abc');
  expect(h.messages[0].tool).toMatchObject({ status: 'success', name: 'read', output: 'output' });
  h.run!.text = 'different';
  live.merge(scope, h);
  expect(h.run?.text).toBe('different');
  expect(h.messages).toHaveLength(1);
});
it('drops in-flight projections when the owning socket closes', () => {
  const { live } = fixture();
  live.forget('pi:other');
  const before = page();
  live.merge(scope, before);
  expect(before.messages).toHaveLength(1);
  live.forget('pi');
  const after = page();
  live.merge(scope, after);
  expect(after).toEqual(page());
});
it('never attaches an event to a different owner, session or run', () => {
  const { live } = fixture();
  for (const key of [identity({ id: 'other', key: 'a' }), identity({ id: 'pi', key: 'b' })]) {
    const h = page();
    live.merge(key, h);
    expect(h).toEqual(page());
  }
  const h = page();
  h.run!.runId = 'new';
  live.merge(scope, h);
  expect(h.messages).toHaveLength(0);
});
it('keeps a newer stream while an older read completes and never doubles the stored answer', () => {
  const { live, push } = fixture();
  const generation = live.generation(scope);
  push('agent_message_chunk', { text: 'd' });
  expect(live.generation(scope)).toBe(generation);
  const late = page();
  late.run!.runId = 'earlier';
  live.merge(scope, late);
  const current = page();
  live.merge(scope, current);
  expect(current.run?.text).toBe('abcd');
  push('run_finished', { stopReason: 'end_turn' });
  expect(live.generation(scope)).not.toBe(generation);
  const final = page();
  final.messages = [{ id: 'stored', text: 'abcd', role: 'assistant' }];
  live.merge(scope, final);
  expect(final.messages).toHaveLength(1);
  expect(final.run).toBeUndefined();
});
it('retains persisted turns without multiplying projected tools across empty snapshots or leaking them after a reset', () => {
  const { live, push } = fixture();
  const prior = { ...page(), transcript: 'a', cursor: 'more' };
  prior.messages.push({ id: 'stored', text: 'old', role: 'assistant' });
  live.merge(scope, prior);
  expect(prior.persistedCount).toBe(1);
  const current = { ...page(), transcript: 'a' };
  live.merge(scope, current);
  retainDuringRun(prior, current);
  expect(current.messages.map((m) => m.id)).toEqual(['stored', 'activity-tool']);
  expect(current.cursor).toBe('more');
  push('run_finished', { stopReason: 'end_turn' });
  const reset = page();
  delete reset.run;
  reset.transcript = 'b';
  live.merge(scope, reset);
  expect(reset.messages).toEqual([]);
});

it('supplements an empty terminal history without republishing failed or duplicated output', () => {
  const { live, push } = fixture();
  push('run_finished', { stopReason: 'end_turn' });
  const h = page();
  delete h.run;
  live.merge(scope, h);
  live.merge(scope, h);
  expect(h.messages.map((m) => m.text)).toEqual(['', 'abc']);
  const other = fixture();
  other.push('run_finished', { stopReason: 'error' });
  h.messages = [];
  other.live.merge(scope, h);
  expect(h.messages).toHaveLength(1);
});

import { recentReply, withEcho, retainDuringRun } from '../src/transcript';
it('anchors a local send before streamed tools and final output even for a repeated prompt', () => {
  const rows: History['messages'] = [
    { id: 'u', role: 'user', text: 'again' },
    { id: 'r', role: 'assistant', text: 'first' },
    { id: 't', role: 'tool', text: 'read' },
    { id: 'end', role: 'assistant', text: 'done' },
  ];
  const echo = { text: 'again', after: 'r', nonce: 'key' };
  expect(withEcho(rows, echo).map((m) => m.text)).toEqual(['again', 'first', 'again', 'read', 'done']);
  expect(withEcho(rows.slice(2), { ...echo, after: undefined }).map((m) => m.text)).toEqual([
    'again',
    'read',
    'done',
  ]);
  expect(withEcho(rows.slice(2), echo)).toHaveLength(2);
  rows.splice(2, 0, { id: 'real', role: 'user', text: 'again' });
  expect(withEcho(rows, echo)).toBe(rows);
  rows[2].idempotencyKey = 'key';
  rows[2].text = 'normalized';
  expect(withEcho(rows, echo)).toBe(rows);
});

it('refreshes a lagging list after completion without hiding a newer request', () => {
  const h = page();
  const t = { active: false, updated: 123 };
  h.messages = [{ id: 'answer', role: 'assistant', text: '12 checks passed' }];
  expect(recentReply(t, h)).toBeUndefined();
  delete h.run;
  expect(recentReply(t, h)).toBe('12 checks passed');
  h.messages[0].text = '::ui{secret}\n## 周六的安排\n\n**9:00** 取货\n- [ ] 带好凭证';
  expect(recentReply(t, h)).toBe('周六的安排 9:00 取货 带好凭证');
  h.messages[0].text = 'NO_REPLY';
  expect(recentReply(t, h)).toBeUndefined();
  h.messages[0].text = '12 checks passed';
  expect(recentReply({ ...t, attention: 'input' }, h)).toBeUndefined();
  h.messages[0].timestampMs = 122;
  expect(recentReply(t, h)).toBeUndefined();
});
