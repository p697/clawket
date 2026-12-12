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
