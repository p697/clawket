import { describe, expect, it, vi } from 'vitest';
import { KEY, startClaw, type Started } from '../../test/fake-gateway';

const NONCE = 'a-nonce-of-a-test-1';
const WORDS = { text: 'Is the roof dry?', files: [], nonce: NONCE };
const JOB = 'agent:main:cron:weather';

const tool = (phase: string, more: object = {}, runId = NONCE) => ({
  runId, sessionKey: KEY, stream: 'tool', ts: 5, data: { phase, toolCallId: 'step', name: 'read_file', ...more },
});
/** Everything about runs, in short. */
const told = ({ events }: Started): string[] => events.flatMap((event) => {
  switch (event.type) {
    case 'run_started': return [`${event.runId} starts in ${event.sessionKey}`];
    case 'agent_message_chunk': return [`${event.runId} says ${event.text}`];
    case 'agent_commentary_chunk': return [`${event.runId} remarks ${event.text}`];
    case 'tool_call': return [`${event.runId} calls ${event.title}`];
    case 'tool_call_update': return [`${event.runId} has ${event.status}`];
    case 'run_finished': return [`${event.runId} ends with ${event.stopReason}${event.message ? ` and ${String(event.message.content)}` : ''}${event.failed ? ` for ${typeof event.failed === 'string' ? event.failed : event.failed.say}` : ''}`];
    default: return [];
  }
});
const until = (started: Started, last: string) => vi.waitFor(() => expect(told(started).at(-1)).toBe(last), 4_000);

describe('the runs of a Gateway', () => {
  it('are told from the first word to the last, with their steps and remarks', async () => {
    const started = await startClaw((fake) => void fake.row(KEY));
    const { claw, gateway } = started;
    expect(await claw.send(KEY, WORDS)).toEqual({ runId: NONCE });
    gateway.event('agent', { runId: NONCE, sessionKey: KEY, stream: 'item', data: { kind: 'preamble', itemId: 'one', phase: 'update', progressText: 'I look at the forecast.' } });
    gateway.event('agent', tool('start', { args: { path: 'forecast.txt' } }));
    gateway.event('agent', tool('result', { result: 'No rain' }));
    // The same step again, as everybody else hears it.
    gateway.event('session.tool', tool('result', { result: 'No rain' }));
    gateway.event('chat', { runId: NONCE, sessionKey: KEY, seq: 1, state: 'delta', deltaText: 'The ', message: { role: 'assistant', content: [{ type: 'text', text: 'The ' }] } });
    gateway.event('chat', { runId: NONCE, sessionKey: KEY, seq: 2, state: 'delta', deltaText: 'roof' });
    gateway.ends(NONCE, 'The roof is dry.');
    await until(started, `${NONCE} ends with end_turn and The roof is dry.`);
    expect(told(started)).toEqual([
      `${NONCE} starts in ${KEY}`,
      `${NONCE} remarks I look at the forecast.`,
      `${NONCE} calls read_file`,
      `${NONCE} has success`,
      `${NONCE} says The `,
      `${NONCE} says The roof`,
      `${NONCE} ends with end_turn and The roof is dry.`,
    ]);
    // Nothing that comes late begins it again.
    gateway.says(NONCE, 'The roof is dry.');
    gateway.says('another', 'Hello');
    await until(started, 'another says Hello');
    expect(told(started).filter((line) => line.startsWith(NONCE))).toHaveLength(7);
  });

  it('that others began are heard too, also the steps', async () => {
    const started = await startClaw((fake) => void fake.row(KEY));
    started.gateway.event('session.tool', tool('start', {}, 'theirs'));
    started.gateway.says('theirs', 'From the web page');
    await until(started, 'theirs says From the web page');
    expect(told(started).slice(0, 2)).toEqual([`theirs starts in ${KEY}`, 'theirs calls read_file']);
  });

  it('that are joined in the middle are read from the history', async () => {
    const started = await startClaw((fake) => {
      fake.row(KEY);
      fake.on['chat.history'] = () => ({ sessionId: 'x', messages: [], inFlightRun: { runId: 'theirs', text: 'It is dry and warm' } });
    });
    started.gateway.event('chat', { runId: 'theirs', sessionKey: KEY, seq: 7, state: 'delta', deltaText: ' and warm' });
    await until(started, 'theirs says It is dry and warm');
  });

  it('end without words, in an error, or because somebody stopped them', async () => {
    const started = await startClaw((fake) => void fake.row(KEY));
    const { claw, gateway } = started;
    await claw.send(KEY, WORDS);
    gateway.ends(NONCE);
    await until(started, `${NONCE} ends with end_turn`);
    gateway.says('two', 'A');
    gateway.event('chat', { runId: 'two', sessionKey: KEY, state: 'aborted' });
    await until(started, 'two ends with cancelled');
    gateway.says('three', 'A');
    gateway.event('chat', { runId: 'three', sessionKey: KEY, state: 'error', errorMessage: 'Something private 401' });
    await vi.waitFor(() => expect(told(started).at(-1)).toMatch(/^three ends with error for stop\./));
    expect(JSON.stringify(started.events)).not.toContain('private');
  });

  it('can be over before the Gateway has answered', async () => {
    const started = await startClaw((fake) => {
      fake.row(KEY);
      fake.on['chat.send'] = async () => {
        fake.ends(NONCE);
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { runId: NONCE, status: 'started' };
      };
    });
    expect(await started.claw.send(KEY, WORDS)).toEqual({ runId: NONCE });
    // The hub knows that this one is over, and does not wait for it.
    expect(told(started)).toEqual([`${NONCE} ends with end_turn`]);
  });

  it('stay silent where the Agent said that it has nothing to say', async () => {
    const started = await startClaw((fake) => void fake.row(KEY));
    await started.claw.send(KEY, WORDS);
    started.gateway.ends(NONCE, 'NO_REPLY');
    await until(started, `${NONCE} ends with end_turn`);
  });

  it('do not begin with the empty end of a message that another run took in', async () => {
    const started = await startClaw((fake) => void fake.row(KEY));
    const { claw, gateway } = started;
    await claw.send(KEY, WORDS);
    await claw.steer(KEY, NONCE, { ...WORDS, nonce: 'a-nonce-of-a-test-2' });
    expect(gateway.of('chat.send').at(-1)).toMatchObject({ queueMode: 'steer', deliver: false });
    gateway.ends('a-nonce-of-a-test-2');
    gateway.ends(NONCE, 'Done');
    await until(started, `${NONCE} ends with end_turn and Done`);
    expect(told(started)).toHaveLength(2);
    // Now there is nothing left to guide, and nothing is sent.
    await expect(claw.steer(KEY, NONCE, WORDS)).rejects.toMatchObject({ why: { say: 'error.justFinished' } });
    expect(gateway.of('chat.send')).toHaveLength(2);
  });

  it('are no runs when OpenClaw only looks after itself', async () => {
    const started = await startClaw((fake) => void fake.row(KEY, { hasActiveRun: true }));
    const { claw, gateway } = started;
    gateway.event('agent', { runId: 'check', sessionKey: KEY, stream: 'lifecycle', isHeartbeat: true, data: { phase: 'start' } });
    gateway.event('chat', { runId: 'check', sessionKey: KEY, state: 'delta', deltaText: 'HEARTBEAT_OK' });
    await vi.waitFor(async () => expect((await claw.list()).find(({ session }) => session === KEY)?.running).toBeUndefined());
    expect(told(started)).toEqual([]);
  });

  it('of a schedule belong to one conversation, and stop by the name of the run', async () => {
    const started = await startClaw((fake) => void fake.row(JOB));
    started.gateway.says('job', 'Rain', `${JOB}:run:one`);
    await until(started, 'job says Rain');
    expect(told(started)[0]).toBe(`job starts in ${JOB}`);
    await started.claw.interrupt(JOB, 'job');
    expect(started.gateway.of('chat.abort')).toEqual([{ sessionKey: `${JOB}:run:one`, runId: 'job' }]);
    started.gateway.on['chat.abort'] = () => ({ ok: true, aborted: false, runIds: [] });
    await expect(started.claw.interrupt(JOB, 'job')).rejects.toMatchObject({ why: { say: 'error.justFinished' } });
  });

  it('go on over a lost connection', async () => {
    const started = await startClaw((fake) => void fake.row(KEY, { hasActiveRun: true }));
    const { claw, gateway } = started;
    await claw.send(KEY, WORDS);
    gateway.says(NONCE, 'The roof');
    await until(started, `${NONCE} says The roof`);
    gateway.drop();
    await vi.waitFor(() => expect(gateway.of('sessions.subscribe')).toHaveLength(2), 5_000);
    await claw.list();
    gateway.ends(NONCE, 'The roof is dry.');
    await until(started, `${NONCE} ends with end_turn and The roof is dry.`);
    expect(told(started).filter((line) => line.includes('starts'))).toHaveLength(1);
  });

  it.each([
    ['it had answered', [['assistant', 'The roof is dry.']], `${NONCE} ends with end_turn and The roof is dry.`],
    ['somebody stopped it', [['assistant', 'The roof', { stopReason: 'aborted' }]], `${NONCE} ends with cancelled`],
    ['nothing was said', [], `${NONCE} ends with error for stop.noReply`],
  ] as [string, [string, string, object?][], string][])('whose end was missed are told as the history has them: %s', async (_, rows, last) => {
    const started = await startClaw((fake) => void fake.row(KEY));
    const { claw, gateway } = started;
    const now = Date.now();
    await claw.send(KEY, WORDS);
    gateway.write(KEY, 'user', WORDS.text);
    for (const [role, content, more] of rows) gateway.write(KEY, role, content, more as never);
    // A list made at the same time may not know the run yet.
    await claw.list();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(told(started)).toHaveLength(1);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    try {
      await claw.list();
      await until(started, last);
    } finally {
      clock.mockRestore();
    }
  });

  it('are not over only because an older Gateway says nothing about them', async () => {
    const started = await startClaw((fake) => void fake.row(KEY, { hasActiveRun: undefined }));
    const { claw, gateway } = started;
    const messages: object[] = [
      { role: 'user', content: 'Before', idempotencyKey: 'a-nonce-of-a-test-0:user', __openclaw: { id: '1' } }, { role: 'assistant', content: 'Yes.', stopReason: 'stop', __openclaw: { id: '2' } },
    ];
    gateway.on['chat.history'] = () => ({ sessionId: 'x', messages });
    await claw.send(KEY, WORDS);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const look = async (count: number) => {
      await claw.list();
      await vi.waitFor(() => expect(gateway.of('chat.history')).toHaveLength(count));
      await new Promise((resolve) => setTimeout(resolve, 30));
    };
    try {
      await look(1);
      messages.push({ role: 'user', content: WORDS.text, idempotencyKey: `${NONCE}:user`, __openclaw: { id: '3' } });
      messages.push({ role: 'assistant', content: [{ type: 'text', text: 'Let me look.' }, { type: 'toolCall', id: 'step', name: 'read_file', arguments: {} }], stopReason: 'toolUse', __openclaw: { id: '4' } });
      await look(2);
      expect(told(started)).toEqual([`${NONCE} starts in ${KEY}`]);
      messages.push({ role: 'assistant', content: 'The roof is dry.', stopReason: 'stop', __openclaw: { id: '5' } });
      await look(3);
      expect(told(started).at(-1)).toBe(`${NONCE} ends with end_turn and The roof is dry.`);
    } finally {
      clock.mockRestore();
    }
  });
});
