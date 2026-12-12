import { it, expect } from 'vitest';
import { Live } from '../src/live';
import { identity, type History } from '../src/model';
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

import { recentReply, withEcho } from '../src/transcript';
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
  expect(recentReply({ ...t, attention: 'input' }, h)).toBeUndefined();
  h.messages[0].timestampMs = 122;
  expect(recentReply(t, h)).toBeUndefined();
});
