import { describe, expect, it, vi } from 'vitest';
import { KEY, No, startClaw } from '../../test/fake-gateway';

const MAIN = 'agent:main:main';
const soon = () => Date.now() + 60_000;
const command = (id: string, sessionKey?: string) => ({ id, expiresAtMs: soon(), request: { command: 'rm notes.txt', host: 'gateway', ...(sessionKey ? { sessionKey } : {}) } });
const question = (id: string, sessionKey: string) => ({
  id, sessionKey, status: 'pending', expiresAtMs: soon(),
  questions: [{ questionId: 'when', question: 'When?', options: [{ label: 'Morning', value: 'am' }, { label: 'Evening', value: 'pm' }] }],
});

describe('what waits for the user', () => {
  it('is there after connecting, and goes when somebody else answers', async () => {
    const { claw, gateway, of } = await startClaw((fake) => {
      fake.row(KEY);
      fake.on['exec.approval.list'] = () => [command('one', KEY)];
      fake.on['question.list'] = () => ({ questions: [question('two', KEY)] });
    });
    await vi.waitFor(() => expect(of('asked').map(({ ask, sessionKey }) => [ask.id, sessionKey]).sort()).toEqual([['one', KEY], ['two', KEY]]));
    // Told twice, it is still one.
    gateway.event('exec.approval.resolved', { id: 'one', decision: 'allow-once' });
    await vi.waitFor(() => expect(of('settled').map(({ askId }) => askId)).toEqual(['one']));
    await expect(claw.answer(KEY, 'one', { pick: 'once' })).rejects.toMatchObject({ why: { say: 'error.handled' } });
    // While nobody listened, somebody answered the other one.
    gateway.on['question.list'] = () => ({ questions: [] });
    gateway.on['exec.approval.list'] = () => [];
    gateway.drop();
    await vi.waitFor(() => expect(of('settled').map(({ askId }) => askId)).toEqual(['one', 'two']), 5_000);
  });

  it('is shown where the user sees it', async () => {
    const child = 'agent:main:subagent:one';
    const { claw, gateway, of } = await startClaw((fake) => {
      fake.row(KEY);
      fake.row(child, { spawnedBy: KEY });
    });
    await claw.list();
    gateway.event('exec.approval.requested', command('a', child));
    gateway.event('exec.approval.requested', command('b', 'agent:main:cron:weather:run:one'));
    gateway.event('exec.approval.requested', command('c', 'agent:work:subagent:unknown'));
    gateway.event('exec.approval.requested', command('d', `${MAIN}:heartbeat`));
    gateway.event('exec.approval.requested', command('e'));
    gateway.event('exec.approval.requested', command('f', 'global'));
    await vi.waitFor(() => expect(of('asked')).toHaveLength(6));
    expect(of('asked').map(({ sessionKey }) => sessionKey)).toEqual([KEY, 'agent:main:cron:weather', 'agent:work:main', MAIN, MAIN, MAIN]);
  });

  it('of a sub-agent goes to whoever started it, as soon as a list says so', async () => {
    const child = 'agent:main:subagent:one';
    const { claw, gateway, of } = await startClaw((fake) => void fake.row(KEY));
    await claw.list();
    gateway.row(child, { spawnedBy: KEY });
    gateway.event('exec.approval.requested', command('a', child));
    await vi.waitFor(() => expect(of('asked').map(({ sessionKey }) => sessionKey)).toEqual([MAIN]));
    await claw.list();
    expect(of('settled')).toHaveLength(1);
    expect(of('asked').map(({ sessionKey }) => sessionKey)).toEqual([MAIN, KEY]);
    // The turn that started it may be over by now, and with it what the hub kept.
    await claw.list();
    expect(of('asked')).toHaveLength(3);
    expect(of('settled')).toHaveLength(1);
  });

  it('is answered once', async () => {
    const { claw, gateway, of } = await startClaw((fake) => void fake.row(KEY));
    gateway.event('exec.approval.requested', command('one', KEY));
    gateway.event('question.requested', question('two', KEY));
    gateway.event('question.requested', question('three', KEY));
    gateway.event('exec.approval.requested', command('four', KEY));
    await vi.waitFor(() => expect(of('asked')).toHaveLength(4));
    await claw.answer(KEY, 'one', { pick: 'once' });
    expect(gateway.of('exec.approval.resolve')).toEqual([{ id: 'one', decision: 'allow-once' }]);
    await claw.answer(KEY, 'two', { answers: { when: ['Evening'] } });
    expect(gateway.of('question.resolve')).toEqual([{ id: 'two', answers: { answers: { when: ['pm'] } } }]);
    // Without an answer the task stops, as the button says.
    await claw.answer(KEY, 'three', { dismiss: true });
    expect(gateway.of('question.resolve').at(-1)).toEqual({ id: 'three', cancel: true });
    expect(gateway.of('chat.abort')).toEqual([{ sessionKey: KEY }]);
    expect(of('settled').map(({ askId }) => askId)).toEqual(['one', 'two', 'three']);
    gateway.on['exec.approval.resolve'] = () => {
      throw new No('INVALID_REQUEST', { details: { reason: 'APPROVAL_NOT_FOUND' } });
    };
    await expect(claw.answer(KEY, 'four', { pick: 'once' })).rejects.toMatchObject({ why: { say: 'error.handled' } });
    expect(of('settled').at(-1)!.askId).toBe('four');
  });
});
