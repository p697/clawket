import type { SessionUpdate } from '@clawket/agent-protocol';

import { LiveRuns, type Activity } from './live';

const KEY = 'agent:main:main';
const T0 = 1_800_000_000_000;

function hearing(backend: ConstructorParameters<typeof LiveRuns>[0] = 'openclaw') {
  let at = T0;
  const activities: Activity[] = [];
  const live = new LiveRuns(backend, () => at, () => activities);
  const hear = (...updates: Array<{ type: SessionUpdate['type']; [field: string]: unknown }>) => updates.map((update) => {
    at += 100;
    return live.observe(KEY, { sessionKey: KEY, runId: 'r1', ...update } as unknown as SessionUpdate);
  });
  return { activities, hear, live };
}
const chunk = (text: string) => ({ type: 'agent_message_chunk' as const, text, mode: 'append' });
const tool = (toolCallId: string, title: string, rawInput: unknown) => ({ type: 'tool_call' as const, toolCallId, title, rawInput, status: 'running' });

describe('a run as this phone hears it', () => {
  it('moves what was said before a step out of the reply, and says what it does', () => {
    const { hear, live } = hearing();
    hear({ type: 'run_started' });
    expect(live.read(KEY)).toEqual({ runId: 'r1', text: '', startedAt: T0 + 100, doing: { say: 'doing.thinking' }, steps: 0, said: [] });
    expect(hear({ type: 'agent_thought_chunk', text: 'hm' })).toEqual([false]);
    hear(chunk('I look.'), tool('t1', 'bash', { command: 'ls -la' }));
    expect(live.read(KEY)).toMatchObject({ text: '', steps: 1, said: ['I look.'] });
    expect(live.doing(KEY)).toEqual(live.read(KEY)!.doing);
    hear({ type: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: 'a b' }, chunk('Two files.'));
    expect(live.read(KEY)).toEqual({ runId: 'r1', text: 'Two files.', startedAt: T0 + 100, steps: 1, said: ['I look.'] });
  });

  it('is over for good: nothing that comes late brings it back', () => {
    const { hear, live } = hearing();
    hear({ type: 'run_started' }, chunk('done'), { type: 'run_finished', stopReason: 'end_turn' });
    expect(live.read(KEY)).toBeUndefined();
    expect(hear(chunk('late'))).toEqual([false]);
    live.adopt(KEY, { activeRun: { runId: 'r1', text: 'done' }, messages: [] });
    expect([...live.sessions()]).toEqual([]);
    expect(hear({ ...chunk('next'), runId: 'r2' })).toEqual([true]);
    expect(live.read(KEY)).toMatchObject({ runId: 'r2', text: 'next' });
  });

  it('is not kept alive by the list of the connection when the backend does not know it, until it gives a sign', () => {
    const { activities, hear, live } = hearing();
    activities.push({ session: KEY, runId: 'r1' }, { session: 'other', runId: 'r3' });
    expect([...live.sessions()]).toEqual([KEY, 'other']);
    hear({ type: 'run_started' });
    live.idle(KEY);
    expect([...live.sessions()]).toEqual(['other']);
    hear(chunk('still'));
    expect([...live.sessions()]).toEqual([KEY, 'other']);
    activities.push({ session: KEY, runId: 'r2' });
    hear({ ...chunk('and'), runId: 'r2' });
    live.end(KEY, 'r1');
    // Another run of the conversation is not over because that one is.
    expect([...live.sessions()]).toEqual([KEY, 'other']);
    live.end(KEY, 'r2');
    expect([...live.sessions()]).toEqual(['other']);
  });

  it('takes from the history what it has missed, and nothing it knows better', () => {
    const { hear, live } = hearing();
    hear(chunk('end'));
    live.adopt(KEY, { activeRun: { runId: 'r1', text: 'beginning and end', startedAtMs: T0 - 5_000 }, messages: [] });
    expect(live.read(KEY)).toMatchObject({ text: 'beginning and end', startedAt: T0 - 5_000 });
    hear(chunk(', and more'));
    live.adopt(KEY, { activeRun: { runId: 'r1', text: 'beginning' }, messages: [] });
    expect(live.read(KEY)!.text).toBe('beginning and end, and more');
  });

  it('hides the beginning of a reply that nobody is to see', () => {
    const { hear, live } = hearing();
    hear({ type: 'run_started' }, chunk('NO_RE'));
    expect(live.read(KEY)!.text).toBe('');
    hear(chunk('ASON to worry'));
    expect(live.read(KEY)!.text).toBe('NO_REASON to worry');
  });

  it('knows nothing after a gap', () => {
    const { hear, live } = hearing();
    hear({ type: 'run_started' }, chunk('half'));
    live.clear();
    expect(live.read(KEY)).toBeUndefined();
    expect(live.textOf(KEY)).toBeUndefined();
    expect(live.heardAt(KEY)).toBe(0);
  });
});
