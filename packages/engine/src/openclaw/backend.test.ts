import { describe, expect, it, vi } from 'vitest';
import { KEY, No, NOW, startClaw, type FakeGateway } from '../../test/fake-gateway';
import type { Row } from '../backend';

const MAIN = 'agent:main:main';
const JOB = 'agent:main:cron:weather';
const NONCE = 'a-nonce-of-a-test-1';

const by = (rows: Row[]) => new Map(rows.map((row) => [row.session, row]));

describe('the list', () => {
  it('has every conversation once, with the place it came from', async () => {
    const { claw } = await startClaw((fake) => {
      fake.row(MAIN, { lastMessagePreview: 'Good morning' });
      // As a Gateway of 2026.10 writes every new conversation: started by nobody, though it names the main one.
      fake.row(KEY, { parentSessionKey: MAIN, derivedTitle: 'A trip to the sea', hasActiveRun: true });
      fake.row('agent:main:subagent:one', { spawnedBy: KEY, label: 'Look for trains' });
      fake.row('agent:main:telegram:group:42', { kind: 'group', channel: 'telegram', displayName: 'telegram:g-family' });
      fake.row('agent:work:slack:direct:u1', { channel: 'slack', label: 'Ada' });
      fake.row('agent:main:dashboard:old', { archived: true, displayName: 'transcri (2026-10-01)' });
      fake.row('global', { kind: 'global' });
      fake.row(`${MAIN}:heartbeat`);
    });
    const rows = by(await claw.list());
    expect([...rows.keys()].sort()).toEqual([
      'agent:main:dashboard:old', KEY, MAIN, 'agent:main:subagent:one', 'agent:main:telegram:group:42', 'agent:work:main', 'agent:work:slack:direct:u1',
    ].sort());
    expect(rows.get(MAIN)).toMatchObject({ main: true, title: 'Molly', preview: 'Good morning', person: 'main', may: ['model', 'reset'] });
    expect(rows.get('agent:work:main')).toMatchObject({ main: true, title: 'Otto', at: 0 });
    expect(rows.get(KEY)).toMatchObject({ title: 'A trip to the sea', running: true, holding: {} });
    expect(rows.get(KEY)).not.toHaveProperty('parent');
    expect(rows.get('agent:main:subagent:one')).toMatchObject({ parent: KEY, title: 'Look for trains' });
    expect(rows.get('agent:main:telegram:group:42')).toMatchObject({ shared: true, title: 'family', via: { room: 'family' } });
    expect(rows.get('agent:work:slack:direct:u1')).toMatchObject({ person: 'work', title: 'Ada' });
    expect(rows.get('agent:main:dashboard:old')).toMatchObject({ archived: true, title: { say: 'name.untitled' } });
  });

  it('has a schedule once, however often it ran', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      fake.row(JOB, { label: 'Automation: Weather', updatedAt: NOW });
      fake.row(`${JOB}:run:one`, { label: 'Automation: Weather', updatedAt: NOW + 5_000, lastInteractionAt: NOW + 5_000, hasActiveRun: true });
      fake.write(JOB, 'user', 'Tell me the weather');
      fake.on['cron.list'] = () => ({ jobs: [{ id: 'weather', agentId: 'main', state: { lastRunStatus: 'error' } }] });
    });
    const rows = (await claw.list()).filter(({ job }) => job);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ session: JOB, title: 'Weather', running: true, may: [] });
    expect(await claw.last(JOB)).toEqual({ is: 'failed', line: { say: 'stop.jobFailed' } });
    expect(claw.endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/?$/);
    expect(gateway.of('cron.list')).toEqual([{ includeDisabled: true, lastRunStatus: 'error', limit: 200 }]);
  });

  it('says that a schedule failed, also where the Gateway cannot filter, and never guesses', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      fake.on['cron.list'] = () => {
        throw new No('UNAVAILABLE');
      };
    });
    await expect(claw.last(JOB)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    gateway.on['cron.list'] = ({ lastRunStatus }) => {
      if (lastRunStatus) throw new No('INVALID_REQUEST');
      return { jobs: [{ id: 'weather', state: { lastStatus: 'error' } }, { id: 'news', state: { lastStatus: 'ok' } }] };
    };
    expect(await claw.last(JOB)).toMatchObject({ is: 'failed' });
    expect(await claw.last('agent:main:cron:news')).toBeUndefined();
  });

  it('is read to its end, or not at all', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      for (let index = 0; index < 1_203; index += 1) fake.row(`agent:main:dashboard:${index}`, index % 7 ? {} : { archived: true });
    });
    expect(await claw.list()).toHaveLength(1_203 + 2);
    expect(gateway.of('sessions.list').map(({ offset }) => offset ?? 0)).toEqual([0, 500, 1_000]);
    // One that forgets a part of it.
    gateway.on['sessions.list'] = () => ({ sessions: [{ key: KEY }], totalCount: 1_203, hasMore: false });
    await expect(claw.list()).rejects.toThrow('not whole');
    gateway.on['sessions.list'] = () => ({ sessions: [{ key: KEY }], totalCount: 1_203, hasMore: true, nextOffset: 0 });
    await expect(claw.list()).rejects.toThrow();
    gateway.on['sessions.list'] = () => {
      throw new No('UNAVAILABLE');
    };
    await expect(claw.list()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it.each([
    ['knows no "all"', ({ archived }) => archived === 'all'],
    ['knows no archive', ({ archived }) => archived !== undefined],
    ['knows no parameters', (params) => Object.keys(params).length > 0],
  ] as [string, (params: Record<string, unknown>) => boolean][])('is read from an older Gateway that %s', async (_, refuses) => {
    const { claw } = await startClaw((fake) => {
      fake.row(KEY);
      fake.on['sessions.list'] = (params) => {
        if (refuses(params)) throw new No('INVALID_REQUEST');
        return { count: 1, sessions: [fake.rows.get(KEY)] };
      };
    });
    expect((await claw.list()).map(({ session }) => session)).toContain(KEY);
  });

  it('shows new assistants', async () => {
    const { claw, gateway, of } = await startClaw();
    const before = of('seat').length;
    gateway.agents = { defaultId: 'main', mainKey: 'main', agents: [{ id: 'main', name: 'Molly' }, { id: 'garden', name: 'Rosa' }] };
    expect((await claw.list()).map(({ session }) => session)).toEqual([MAIN, 'agent:garden:main']);
    expect(claw.seat.members).toEqual([{ id: 'main', name: 'Molly', main: true }, { id: 'garden', name: 'Rosa' }]);
    expect(of('seat').length).toBe(before + 1);
  });
});

describe('what a conversation holds', () => {
  it('has the same stamp until something happens there', async () => {
    const { claw, gateway } = await startClaw((fake) => void fake.row(KEY));
    expect(claw.stamp(KEY)).toBeUndefined();
    await claw.list();
    const stamp = claw.stamp(KEY);
    expect(stamp).toEqual({ mark: expect.any(String) });
    await claw.list();
    expect(claw.stamp(KEY)).toEqual(stamp);
    gateway.says('theirs', 'Hello');
    await vi.waitFor(() => expect(claw.stamp(KEY)).toBeUndefined());
    gateway.ends('theirs', 'Hello');
    gateway.row(KEY, { lastMessagePreview: 'Hello' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The list is older than the reply.
    expect(claw.stamp(KEY)).toBeUndefined();
    await claw.list();
    expect(claw.stamp(KEY)).not.toEqual(stamp);
  });

  it('counts as seen only when somebody opens it', async () => {
    const { claw, gateway, of } = await startClaw((fake) => {
      fake.row(KEY);
      fake.on['chat.history'] = () => ({
        sessionId: 'x', messages: [{ role: 'user', content: 'Hello', __openclaw: { id: '1' } }], inFlightRun: { runId: 'theirs', text: 'Good' }, hasActiveRun: true,
      });
    });
    expect((await claw.page(KEY, { quiet: true })).messages).toHaveLength(1);
    expect(of('run_started')).toEqual([]);
    await claw.page(KEY, {});
    expect(of('run_started')).toEqual([{ type: 'run_started', sessionKey: KEY, runId: 'theirs' }]);
    expect(of('agent_message_chunk').at(-1)).toMatchObject({ runId: 'theirs', text: 'Good' });
    expect(gateway.of('chat.history')).toHaveLength(2);
    expect(gateway.asked.filter(({ method }) => /patch|messages\.subscribe/.test(method))).toEqual([]);
  });

  it('shows a run that another program began, and no error while the Gateway still tries', async () => {
    const messages = [{ role: 'user', content: 'Hello', __openclaw: { id: '1' } }, { role: 'assistant', content: '', stopReason: 'error', errorMessage: 'HTTP 529', __openclaw: { id: '2' } }];
    const { claw, gateway, of } = await startClaw((fake) => {
      fake.row(KEY);
      fake.on['chat.history'] = () => ({ sessionId: 'x', messages, sessionInfo: { hasActiveRun: true, activeRunIds: ['theirs'] } });
    });
    expect((await claw.page(KEY, { quiet: true })).messages.map(({ role }) => role)).toEqual(['user']);
    expect(of('run_started')).toEqual([]);
    await claw.page(KEY, {});
    await claw.page(KEY, {});
    expect(of('run_started')).toEqual([{ type: 'run_started', sessionKey: KEY, runId: 'theirs' }]);
    gateway.ends('theirs');
    await vi.waitFor(() => expect(of('run_finished')).toHaveLength(1));
    gateway.on['chat.history'] = () => ({ sessionId: 'x', messages, sessionInfo: { hasActiveRun: false, activeRunIds: [] } });
    expect((await claw.page(KEY, {})).messages.map(({ role }) => role)).toEqual(['user', 'system']);
  });

  it('is asked for again while the Gateway sorts its files', async () => {
    let left = 2;
    const { claw, gateway } = await startClaw((fake) => {
      fake.row(KEY);
      fake.on['chat.history'] = () => {
        left -= 1;
        if (left >= 0) throw new No('UNAVAILABLE', { retryable: true });
        return { sessionId: 'x', messages: [] };
      };
    });
    expect(await claw.page(KEY, { quiet: true })).toEqual({ messages: [] });
    expect(gateway.of('chat.history')).toHaveLength(3);
  });

  it('ends the way its last turn did', async () => {
    const { claw, gateway } = await startClaw((fake) => void fake.row(KEY));
    const { history } = gateway;
    expect(await claw.last(KEY)).toBeUndefined();
    gateway.write(KEY, 'user', 'Is it dry?');
    expect(await claw.last(KEY)).toEqual({ is: 'prompt', text: 'Is it dry?' });
    gateway.write(KEY, 'assistant', [{ type: 'text', text: 'It is.' }]);
    expect(await claw.last(KEY)).toEqual({ is: 'reply', text: 'It is.' });
    gateway.write(KEY, 'user', 'And tomorrow?');
    gateway.write(KEY, 'assistant', 'I am', { stopReason: 'aborted' });
    expect(await claw.last(KEY)).toEqual({ is: 'stopped' });
    gateway.write(KEY, 'user', 'And now?');
    gateway.write(KEY, 'assistant', '', { stopReason: 'error', errorMessage: 'HTTP 401 for account ada@example.com' });
    const last = await claw.last(KEY);
    expect(last?.is).toBe('failed');
    expect(JSON.stringify([last, (await claw.page(KEY, {})).messages])).not.toContain('ada@');
    expect(history.get(KEY)).toHaveLength(6);
  });
});

describe('what an assistant says by itself', () => {
  const at = NOW + 60_000;
  const start = () => startClaw((fake) => {
    fake.row(MAIN, { channel: 'telegram' });
    fake.write(MAIN, 'user', 'Good night', { timestamp: NOW - 1_000 });
    fake.write(MAIN, 'assistant', 'Sleep well', { timestamp: NOW });
  });
  const main = async (claw: { list(): Promise<Row[]> }) => by(await claw.list()).get(MAIN)!;

  it('moves the time of its conversation, though the Gateway moves only `updatedAt`', async () => {
    const { claw, gateway } = await start();
    expect(await main(claw)).toMatchObject({ at: NOW, channels: true });
    expect(gateway.of('chat.history')).toHaveLength(0);
    // A heartbeat that found nothing to say, and a change of settings.
    gateway.write(MAIN, 'assistant', 'HEARTBEAT_OK', { timestamp: at - 1_000, __openclaw: { turnBoundary: true } });
    gateway.rows.get(MAIN)!.updatedAt = at - 500;
    expect((await main(claw)).at).toBe(NOW);
    gateway.write(MAIN, 'assistant', 'Your train is late', { timestamp: at, __openclaw: { turnBoundary: true } });
    gateway.rows.get(MAIN)!.updatedAt = at;
    expect((await main(claw)).at).toBe(at);
    expect((await main(claw)).at).toBe(at);
    // Once for each time the row changed.
    expect(gateway.of('chat.history')).toHaveLength(2);
    expect(await claw.last(MAIN)).toEqual({ is: 'reply', text: 'Your train is late' });
  });

  it('counts as told when a channel has it already', async () => {
    const { claw, gateway } = await start();
    const mirror = { provider: 'openclaw', model: 'delivery-mirror' };
    gateway.write(MAIN, 'assistant', 'Your train is late', { timestamp: at, __openclaw: { turnBoundary: true } });
    expect(await claw.last(MAIN)).not.toHaveProperty('elsewhere');
    gateway.write(MAIN, 'assistant', 'Your train is late', { timestamp: at + 1, ...mirror });
    expect(await claw.last(MAIN)).toEqual({ is: 'reply', text: 'Your train is late', elsewhere: true });
    // What the user asked in Clawket is not, whatever was delivered before.
    gateway.write(MAIN, 'user', 'How late?', { timestamp: at + 2 });
    gateway.write(MAIN, 'assistant', 'Ten minutes', { timestamp: at + 3 });
    expect(await claw.last(MAIN)).toEqual({ is: 'reply', text: 'Ten minutes' });
  });
});

describe('what the user does', () => {
  it('makes a conversation under a name that tells later that it was made', async () => {
    const { claw, gateway } = await startClaw();
    const row = await claw.create({ choice: {}, nonce: NONCE, person: 'work' });
    expect(row).toMatchObject({ person: 'work', title: { say: 'name.untitled' }, holding: {} });
    expect(row.session).toMatch(/^agent:work:dashboard:[0-9a-f-]{36}$/);
    expect(gateway.of('sessions.patch')).toEqual([]);
    expect(by(await claw.list()).get(row.session)).not.toHaveProperty('parent');
    // Made, and nothing was said in it yet.
    expect(await claw.evidence(NONCE)).toBeUndefined();
    gateway.write(row.session, 'user', 'Hello', { idempotencyKey: `${NONCE}:user` });
    expect(await claw.evidence(NONCE)).toEqual({ session: row.session, to: 'sent' });
    expect(await claw.evidence('a-nonce-of-a-test-2')).toBeUndefined();
    await expect(claw.create({ choice: {}, nonce: NONCE, person: 'nobody' })).rejects.toMatchObject({ why: { say: 'error.unsupported' } });
    await expect(claw.create({ choice: {}, nonce: NONCE, from: KEY })).rejects.toMatchObject({ why: { say: 'error.unsupported' } });
    expect(gateway.of('sessions.create')).toHaveLength(1);
  });

  const catalog = (fake: FakeGateway) => {
    fake.agents = { defaultId: 'main', mainKey: 'main', agents: [{ id: 'main', name: 'Molly', model: { primary: 'acme/small' } }] };
    fake.on['models.list'] = () => ({
      models: [
        { id: 'small', name: 'Small', provider: 'acme', thinkingLevels: [{ id: 'off', label: 'off' }, { id: 'high', label: 'High' }] },
        { id: 'large', name: 'Large', provider: 'acme', supportsFastMode: true },
        { id: 'gone', name: 'Gone', provider: 'acme', available: false },
      ],
    });
  };

  it('leaves nothing behind when the model of a new conversation is refused', async () => {
    const { claw, gateway } = await startClaw(catalog);
    await claw.create({ choice: { model: 'acme/large', speed: 'fast' }, nonce: NONCE });
    expect(gateway.of('sessions.patch')).toEqual([{ key: expect.any(String), model: 'acme/large', fastMode: true }]);
    gateway.on['sessions.patch'] = () => {
      throw new No('INVALID_REQUEST');
    };
    await expect(claw.create({ choice: { model: 'acme/gone' }, nonce: 'a-nonce-of-a-test-2' })).rejects.toMatchObject({ why: { say: 'error.modelGone' } });
    expect(gateway.of('sessions.delete')).toHaveLength(1);
    expect(gateway.rows.size).toBe(1);
  });

  it('chooses a model, and asks the Gateway for them only when the list is opened', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      catalog(fake);
      fake.row(KEY, { model: 'small', modelProvider: 'acme', thinkingLevel: 'high', thinkingLevels: [{ id: 'off' }, { id: 'high' }] });
    });
    await claw.list();
    expect(await claw.models({ session: KEY }, false)).toEqual({ models: [], now: { speed: 'standard' } });
    expect(gateway.of('models.list')).toEqual([]);
    const picker = await claw.models({ session: KEY }, true);
    expect(picker.models.map(({ id }) => id)).toEqual(['acme/small', 'acme/large']);
    expect(picker).toMatchObject({ usual: 'acme/small', now: { model: 'acme/small', level: 'high', speed: 'standard' } });
    await claw.choose(KEY, { model: 'acme/large' });
    // The level was that of the other model.
    expect(gateway.of('sessions.patch')).toEqual([{ key: KEY, model: 'acme/large', thinkingLevel: null }]);
    await claw.choose(KEY, { level: 'off' });
    expect(gateway.of('sessions.patch').at(-1)).toEqual({ key: KEY, thinkingLevel: 'off' });
    gateway.on['sessions.patch'] = () => {
      throw new No('INVALID_REQUEST');
    };
    await expect(claw.choose(KEY, { level: 'huge' })).rejects.toMatchObject({ why: { say: 'error.level' } });
  });

  it('names a conversation and begins it anew', async () => {
    const { claw, gateway } = await startClaw((fake) => void fake.row(KEY));
    await claw.rename(KEY, 'The sea');
    await claw.reset(KEY);
    expect(gateway.of('sessions.patch')).toEqual([{ key: KEY, label: 'The sea' }]);
    expect(gateway.of('sessions.reset')).toEqual([{ key: KEY, reason: 'reset' }]);
    gateway.on['sessions.patch'] = () => {
      throw new No('INVALID_REQUEST', { message: 'label already in use: The sea' });
    };
    await expect(claw.rename(KEY, 'The sea')).rejects.toMatchObject({ why: { say: 'error.nameTaken' } });
  });

  it('refuses resets without sending an unsupported request to an older Gateway', async () => {
    const { claw, gateway } = await startClaw(fake => {
      fake.row(KEY);
      fake.methods = fake.methods.filter(method => method !== 'sessions.reset');
    });
    expect(claw.seat.may).not.toContain('reset');
    await expect(claw.reset(KEY)).rejects.toMatchObject({ why: { say: 'error.unsupported' } });
    expect(gateway.of('sessions.reset')).toEqual([]);
  });

  it('searches where the Gateway can, and says when it did not see everything', async () => {
    const hit = { sessionKey: KEY, messageId: 'one', role: 'user', timestamp: NOW, snippet: 'to the sea' };
    const { claw, gateway } = await startClaw((fake) => {
      fake.on['sessions.search'] = () => ({ results: [hit, { ...hit, sessionKey: 'agent:main:other' }, { ...hit, role: 'tool' }] });
    });
    expect(await claw.find(' sea ', [KEY])).toEqual({ hits: [{ session: KEY, id: 'one', text: 'to the sea', at: NOW, mine: true }] });
    expect(gateway.of('sessions.search')).toEqual([{ sessionKeys: [KEY], query: 'sea', limit: 25 }]);
    gateway.on['sessions.search'] = () => ({ results: [], indexing: true });
    expect(await claw.find('sea', [KEY])).toEqual({ hits: [], partial: true });
    expect(await claw.find('  ', [KEY])).toEqual({ hits: [] });
  });

  it('gets no search from an older Gateway, and says so', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      fake.methods = fake.methods.filter((method) => method !== 'sessions.search');
    });
    expect(await claw.find('sea', [KEY])).toEqual({ hits: [], partial: true });
    expect(gateway.of('sessions.search')).toEqual([]);
  });
});
