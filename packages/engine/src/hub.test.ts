import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeBackend } from '../test/fake-backend';
import { nonce, pass, PHONE, startHub } from '../test/fake-hub';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const never = () => new Promise(() => {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('one Agent among others', () => {
  it('that is slow, hangs or breaks holds nobody back', async () => {
    const [good, slow, hanging, broken] = ['codex', 'pi', 'hermes', 'openclaw'].map((agent) => new FakeBackend({ agent }));
    for (const backend of [good!, slow!, hanging!, broken!]) backend.row('a');
    slow!.before.list = () => new Promise((resolve) => setTimeout(resolve, 9_000));
    hanging!.before.list = never;
    broken!.before.list = () => Promise.reject(new Error('Something private'));
    const { hub, logged, page } = await startHub([good!, slow!, hanging!, broken!], { waits: false });
    const window = page();
    await pass(100);
    expect(window.item('codex:a')).toBeDefined();
    expect(window.of('host').at(-1)?.host.ready).not.toBe(true);
    await pass(4_100);
    expect(window.of('host').at(-1)?.host.ready).toBe(true);
    expect(window.item('pi:a')).toBeUndefined();
    // It comes in when it is there.
    await pass(6_000);
    expect(window.item('pi:a')).toBeDefined();
    expect(good!.lists).toBeGreaterThan(1);
    // One that hangs is asked again after a while.
    expect(hanging!.lists).toBe(1);
    hanging!.before.list = undefined;
    await pass(70_000);
    expect(window.item('hermes:a')).toBeDefined();
    expect(JSON.stringify(logged)).toContain('"agent":"openclaw"');
    expect(JSON.stringify(logged)).not.toContain('private');
    await hub.stop();
  });

  it('refuses an ambiguous match, a different project, and a collision with the old key', async () => {
    const codex = new FakeBackend();
    codex.row('one', { nativeId: 'duplicate', folder: '/work' });
    codex.row('two', { nativeId: 'duplicate', folder: '/other' });
    codex.row('three', { nativeId: 'unique', folder: '/work' });
    const { hub, ask } = await startHub([codex]);
    const match = (key: string, nativeId: string, project = '/work') => hub.match('codex', project, [{ key, nativeId }]);
    expect(match('old', 'duplicate')).toBeUndefined();
    expect(match('one', 'unique')).toBeUndefined();
    expect(match('old', 'unique', '/other')).toBeUndefined();
    expect(match('old', 'unique')).toEqual(['codex:three']);
    await ask('remove', { key: 'codex:three' });
    expect(match('old', 'unique')).toBeUndefined();
  });

  it('keeps its rows when its list fails later', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    const { page } = await startHub([codex]);
    const window = page();
    codex.before.list = () => Promise.reject(new Error('Broken'));
    await pass(30_000);
    expect(codex.lists).toBeGreaterThan(2);
    expect(window.of('gone')).toEqual([]);
    expect(window.item('codex:a')).toBeDefined();
  });

  it('that cannot be opened in time says so, and the page gets the conversation later', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    codex.write('a', 'user', 'Hello');
    codex.before.page = () => new Promise((resolve) => setTimeout(resolve, 8_000));
    const { page, refusal } = await startHub([codex]);
    const window = page();
    window.gate.view('codex:a');
    const refused = refusal('conv', { key: 'codex:a' });
    await pass(6_000);
    expect(await refused).toBe('error.noAnswer');
    await pass(4_000);
    expect(window.conv('codex:a')?.turns).toMatchObject([{ me: { text: 'Hello' } }]);
  });

  it('that never answers for one history neither ends reading ahead nor closes that conversation for good', async () => {
    const [codex, pi] = [new FakeBackend(), new FakeBackend({ agent: 'pi' })];
    for (const backend of [codex, pi]) {
      for (const session of ['a', 'b']) {
        backend.row(session);
        backend.write(session, 'user', 'Hello');
      }
    }
    const { ask, page, refusal } = await startHub([codex, pi]);
    const window = page();
    codex.before.page = never;
    await pass(30_000);
    expect(pi.pages.length).toBe(2);
    expect(codex.pages.length).toBeGreaterThan(0);
    // What was read ahead and hangs does not count for whoever opens it.
    window.gate.view('codex:a');
    const refused = refusal('conv', { key: 'codex:a' });
    await pass(6_000);
    expect(await refused).toBe('error.noAnswer');
    codex.before.page = undefined;
    for (let at = 0; at < 3; at += 1) {
      window.gate.view('codex:a');
      await pass(15_000);
    }
    expect(window.conv('codex:a')?.turns).toMatchObject([{ me: { text: 'Hello' } }]);
    expect((await ask('conv', { key: 'codex:a' })).turns).toHaveLength(1);
    expect((await ask('conv', { key: 'codex:b' })).turns).toHaveLength(1);
  });

  it('that lists for another one which comes back does not end the engine', async () => {
    const [codex, openclaw] = [new FakeBackend(), new FakeBackend({ agent: 'openclaw' })];
    openclaw.row('a', { of: 'codex' });
    openclaw.write('a', 'assistant', 'Hello');
    codex.seat = { ...codex.seat, state: 'absent' };
    const { logged } = await startHub([codex, openclaw]);
    openclaw.before.list = () => Promise.reject(new Error('Broken'));
    codex.seated({ state: 'connecting' });
    await pass(60_000);
    expect(JSON.stringify(logged)).not.toContain('judge');
    expect(logged.length).toBeGreaterThan(0);
  });

  it('is not asked about a conversation nobody has heard of before its first list', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    codex.before.list = () => new Promise((resolve) => setTimeout(resolve, 2_000));
    const { ask } = await startHub([codex], { waits: false });
    const conv = ask('conv', { key: 'codex:a' });
    await pass(2_100);
    expect((await conv).key).toBe('codex:a');
  });
});

describe('an engine that nobody uses', () => {
  const claude = () => {
    const backend = new FakeBackend({ agent: 'claude-code', sendsWhenFree: false, without: ['steer', 'enqueue', 'quit', 'quota'] });
    for (const session of ['a', 'b', 'c']) {
      backend.row(session, { folder: '/work/site' });
      backend.write(session, 'user', 'Hello');
      backend.write(session, 'assistant', 'Shall I go on?');
    }
    return backend;
  };

  it('contacts no Agent: not for lists, reading ahead, opening, following or reconnecting', async () => {
    const backend = claude();
    const { ask, page } = await startHub([backend]);
    for (let round = 0; round < 60; round += 1) {
      const window = page();
      window.gate.view('claude-code:a');
      await ask('conv', { key: 'claude-code:a' });
      await ask('models', { agent: 'claude-code' });
      await ask('skills', { agent: 'claude-code', key: 'claude-code:a' });
      await ask('projects', { agent: 'claude-code' });
      await ask('list', { of: 'archived' });
      await ask('quota', {});
      await ask('fate', { nonces: [nonce('one')] });
      await ask('mark', { key: 'claude-code:a', what: 'read', at: Date.now() });
      backend.say({ type: 'changed' });
      await pass(HOUR / 60);
      window.gate.front(false);
      window.gate.close();
    }
    expect(backend.contacts).toEqual([]);
    // Reading ahead never counts as opened.
    const ahead = backend.pages.filter(({ session }) => session !== 'a');
    expect(ahead.length).toBeGreaterThan(0);
    expect(ahead.every(({ quiet }) => quiet)).toBe(true);
    console.log(`No contact in an hour with ${backend.lists} lists and ${backend.pages.length} pages`);
  });

  it('reads at the pace of a page in front only for one that says it is, also when it starts over', async () => {
    const codex = new FakeBackend();
    for (let at = 0; at < 20; at += 1) codex.row(`a${at}`);
    const { gate } = await startHub([codex]);
    const phone = gate(PHONE);
    phone.open();
    const counted = async (): Promise<number> => {
      const { lists } = codex;
      await pass(18_000);
      return codex.lists - lists;
    };
    const quiet = [await counted()];
    phone.open();
    quiet.push(await counted());
    expect(quiet).toEqual([0, 0]);
    expect(codex.pages).toEqual([]);
    phone.front(true);
    expect(await counted()).toBeGreaterThanOrEqual(2);
    phone.open();
    expect(await counted()).toBeGreaterThanOrEqual(2);
    phone.front(false);
    expect(await counted()).toBeLessThan(2);
  });

  it('goes to sleep after ten minutes and wakes on the next request, but never during a turn', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    const { ask, page } = await startHub([codex]);
    const window = page();
    codex.begin('a');
    window.gate.close();
    await pass(20 * 60_000);
    expect(codex.rests).toBe(0);
    codex.finish('a');
    await pass(11 * 60_000);
    expect(codex.rests).toBe(1);
    const { lists } = codex;
    await pass(HOUR);
    expect(codex.lists).toBe(lists);
    await ask('list', { of: 'archived' });
    await pass(100);
    expect(codex.lists).toBe(lists + 1);
  });

  it('starts one contact for each tap that needs one', async () => {
    const backend = claude();
    const { ask, send } = await startHub([backend]);
    await ask('check', { agent: 'claude-code' });
    await ask('models', { agent: 'claude-code', open: true });
    await ask('send', { key: 'claude-code:a', text: 'one', nonce: nonce('one') });
    expect(backend.contacts).toEqual(['check', 'models', 'stand', 'send']);

    // What is typed during that turn has to wait, which nobody has to ask the Agent for.
    backend.contacts.length = 0;
    for (const text of ['two', 'three']) expect(await send('claude-code:a', text)).toEqual({ to: 'waiting' });
    expect(backend.contacts).toEqual([]);
    backend.finish('a');
    await pass(100);
    expect(backend.contacts).toEqual(['stand', 'send']);
    backend.asks('a', { id: 'q', type: 'question', fields: [] });
    await send('claude-code:a', 'four');
    expect(backend.contacts).toEqual(['stand', 'send']);
  });

  it('checks an Agent at most once in five minutes, and not for ever when it hangs', async () => {
    const backend = claude();
    const { ask, refusal } = await startHub([backend]);
    for (let at = 0; at < 4; at += 1) expect(await ask('check', { agent: 'claude-code' })).toEqual({});
    await pass(4 * 60_000);
    await ask('check', { agent: 'claude-code' });
    expect(backend.contacts).toEqual(['check']);
    await pass(60_000);
    backend.before.check = never;
    const checked = refusal('check', { agent: 'claude-code' });
    await pass(30_000);
    expect(await checked).toBe('error.uncertain');
    expect(backend.contacts).toEqual(['check', 'check']);
  });
});

describe('the list', () => {
  it('sends a row only when it has changed, and all of them when many have', async () => {
    const codex = new FakeBackend();
    for (let at = 0; at < 80; at += 1) codex.row(`s${at}`, { at: Date.now() - DAY });
    const { page } = await startHub([codex]);
    const window = page();
    expect(window.of('hello')[0]!.items).toHaveLength(80);
    window.events.length = 0;
    await pass(30_000);
    expect(window.events).toEqual([]);
    codex.row('s1', { title: 'Another title' });
    await pass(8_000);
    expect(window.events).toMatchObject([{ t: 'item', item: { key: 'codex:s1', title: 'Another title' } }]);
    window.events.length = 0;
    for (let at = 0; at < 80; at += 1) codex.row(`s${at}`, { title: `Title ${at}` });
    codex.records.rows.delete('s5');
    await pass(8_000);
    expect(window.events.map(({ t }) => t)).toEqual(['items', 'gone']);
  });

  it('is a window, and the rest comes in pages', async () => {
    const codex = new FakeBackend();
    const now = Date.now();
    for (let at = 0; at < 720; at += 1) codex.row(`s${at}`, { at: now - at * DAY });
    codex.row('old', { at: 1, archived: true });
    codex.row('child', { at: 1, parent: 's0' });
    const { ask, page } = await startHub([codex]);
    await ask('mark', { key: 'codex:s700', what: 'pin', at: now });
    const { items, more } = page().of('hello')[0]!;
    expect(more).toBe(true);
    expect(items).toHaveLength(501);
    const seen = new Set(items.map(({ key }) => key));
    let cursor: string | undefined;
    do {
      const next = await ask('list', { of: 'older', ...(cursor ? { cursor } : {}) });
      for (const { key } of next.items) expect(seen.has(key)).toBe(false);
      for (const { key } of next.items) seen.add(key);
      cursor = next.cursor;
    } while (cursor);
    expect(seen.size).toBe(720);
    expect((await ask('list', { of: 'archived' })).items.map(({ key }) => key)).toEqual(['codex:old']);
    expect((await ask('list', { of: 'children', key: 'codex:s0' })).items.map(({ key }) => key)).toEqual(['codex:child']);
  });

  it('knows whose turn it is from the last complete reply, never for what was there before Clawket', async () => {
    const codex = new FakeBackend();
    codex.row('old', { at: Date.now() - DAY });
    codex.write('old', 'assistant', 'Shall I delete the old files?');
    const { ask, page } = await startHub([codex]);
    const window = page();
    await pass(1_000);
    expect(window.item('codex:old')).toMatchObject({ state: 'ask', mine: false, unread: false });
    codex.row('new', { at: Date.now() });
    codex.write('new', 'assistant', 'Shall I delete the old files?');
    await pass(9_000);
    const item = window.item('codex:new')!;
    expect(item).toMatchObject({ state: 'ask', mine: true, unread: true, line: 'Shall I delete the old files?' });

    await ask('mark', { key: 'codex:new', what: 'put', at: item.at });
    expect(window.item('codex:new')).toMatchObject({ mine: false, put: true, unread: false });
    await ask('mark', { key: 'codex:new', what: 'back', at: item.at });
    expect(window.item('codex:new')).toMatchObject({ mine: true });
    // A page that has not seen the newer reply cannot put it aside.
    codex.row('new', { at: Date.now() });
    await pass(8_000);
    await ask('mark', { key: 'codex:new', what: 'put', at: item.at });
    expect(window.item('codex:new')).toMatchObject({ mine: true });
  });

  it('says how a run ended before any list does', async () => {
    const codex = new FakeBackend();
    codex.row('a', { at: Date.now() - 1 });
    const { page } = await startHub([codex]);
    const window = page();
    await pass(10);
    const at = Date.now();
    codex.begin('a');
    expect(window.item('codex:a')).toMatchObject({ state: 'run', line: { say: 'doing.thinking' } });
    codex.finish('a', 'Which color do you want, red or blue?');
    expect(window.of('done')).toEqual([{ t: 'done', key: 'codex:a', state: 'ask', line: 'Which color do you want, red or blue?' }]);
    expect(window.item('codex:a')).toMatchObject({ mine: true });
    codex.begin('a');
    codex.finish('a', '', { stopReason: 'error', failed: { say: 'stop.usage' } });
    expect(window.item('codex:a')).toMatchObject({ state: 'stuck', line: { say: 'stop.usage' } });
    codex.begin('a');
    codex.finish('a', '', { stopReason: 'cancelled' });
    expect(window.item('codex:a')!.at).toBeGreaterThanOrEqual(at);
  });

  it('does not take back what it heard because the history is late, and reads how others ended only once', async () => {
    const codex = new FakeBackend();
    codex.row('a', { at: Date.now() - DAY });
    codex.write('a', 'user', 'Do it');
    codex.row('b', { at: Date.now() - DAY });
    codex.write('b', 'assistant', 'All done.');
    let reads = 0;
    codex.before.last = () => void (reads += 1);
    const { page } = await startHub([codex]);
    const window = page();
    await pass(20_000);
    expect(reads).toBe(2);
    codex.begin('a');
    // The reply is heard, but the history does not get it for a while.
    codex.finish('a', '', { message: { content: 'Which color do you want, red or blue?' } });
    await pass(30_000);
    expect(window.item('codex:a')).toMatchObject({ state: 'ask', mine: true });
    expect(reads).toBe(2);
    // Somebody answered in a terminal.
    codex.write('a', 'user', 'Red');
    codex.row('a', { at: Date.now() });
    await pass(10_000);
    expect(window.item('codex:a')).toMatchObject({ state: 'idle', mine: false, line: 'Red' });
    expect(reads).toBe(3);
  });

  it('shows a conversation once when two Agents have it', async () => {
    const openclaw = new FakeBackend({ agent: 'openclaw' });
    const codex = new FakeBackend();
    codex.row('a', { of: 'openclaw' });
    const { page } = await startHub([codex, openclaw]);
    const window = page();
    expect(window.item('codex:a')).toBeUndefined();
    openclaw.seated({ state: 'absent' });
    await pass(9_000);
    expect(window.item('codex:a')).toBeDefined();
  });
});

describe('an open conversation', () => {
  const start = async () => {
    const codex = new FakeBackend();
    codex.row('a');
    codex.row('b');
    codex.write('a', 'user', 'Hello');
    codex.write('a', 'assistant', 'Hello to you.');
    return { codex, ...(await startHub([codex])) };
  };

  it('is told to the window that shows it, once for each change', async () => {
    const { ask, codex, page } = await start();
    const [first, second] = [page(), page()];
    first.gate.view('codex:a');
    second.gate.view('codex:b');
    await ask('conv', { key: 'codex:a' });
    await ask('conv', { key: 'codex:b' });
    await pass(5_000);
    expect(first.of('conv')).toEqual([]);
    codex.write('a', 'user', 'typed in a terminal');
    await pass(1_600);
    expect(first.of('conv')).toHaveLength(1);
    expect(first.conv('codex:a')?.turns).toHaveLength(2);
    await pass(5_000);
    expect(first.of('conv')).toHaveLength(1);
    expect(second.of('conv')).toEqual([]);

    // Without a sign of life from the page nobody looks any more.
    await pass(20_000);
    codex.write('a', 'user', 'again');
    await pass(5_000);
    expect(first.of('conv')).toHaveLength(1);
    first.gate.view('codex:a');
    await pass(1_600);
    expect(first.of('conv').length).toBeGreaterThan(1);
  });

  it('shows the words of a run once, also where the history already has their beginning', async () => {
    const { ask, codex } = await start();
    codex.begin('a');
    codex.write('a', 'user', 'Go on');
    codex.update('a', { type: 'agent_message_chunk', text: 'The roof of the shed' });
    codex.write('a', 'assistant', 'The roof');
    const conv = await ask('conv', { key: 'codex:a' });
    expect(conv.live?.text).toBe('The roof of the shed');
    expect(conv.turns.at(-1)).toMatchObject({ me: { text: 'Go on' }, reply: [] });
  });

  it('streams at most every 60 ms, and keeps the text until the history has it', async () => {
    const { ask, codex, page } = await start();
    const window = page();
    window.gate.view('codex:a');
    await ask('conv', { key: 'codex:a' });
    codex.begin('a');
    window.events.length = 0;
    for (let at = 1; at <= 100; at += 1) {
      codex.update('a', { type: 'agent_message_chunk', text: 'word '.repeat(at) });
      await pass(6);
    }
    const live = window.of('live');
    expect(live.length).toBeGreaterThan(5);
    expect(live.length).toBeLessThanOrEqual(11);
    expect(live.at(-1)!.live!.text.length).toBeGreaterThan(400);
    expect(window.of('item').length).toBeLessThanOrEqual(2);

    // The history gets the reply half a second after the run has ended.
    window.events.length = 0;
    codex.write('a', 'user', 'Go on');
    codex.finish('a', '');
    await pass(400);
    expect(window.of('live')).toEqual([]);
    codex.write('a', 'assistant', 'word word');
    await pass(2_500);
    const last = window.events.filter(({ t }) => t === 'conv' || t === 'live').map(({ t }) => t);
    expect(last).toEqual(['conv', 'live']);
    expect(window.conv('codex:a')?.turns.at(-1)?.reply).toMatchObject([{ text: 'word word' }]);
    expect(window.of('live')).toEqual([{ t: 'live', key: 'codex:a' }]);
  });

  it('tells its requests to everybody and its route to who looks at it', async () => {
    const { codex, page } = await start();
    const [first, second] = [page(), page()];
    first.gate.view('codex:a');
    await pass(100);
    for (const window of [first, second]) window.events.length = 0;
    codex.hold('a', { holder: 'terminal' });
    await pass(10_000);
    expect(first.of('asks')).toMatchObject([{ asks: [], route: { how: 'no', why: { say: 'route.inTerminal' } } }]);
    expect(second.of('asks')).toEqual([]);
    codex.asks('a', { id: 'q', type: 'question', fields: [], until: Date.now() + 5_000 });
    expect(second.of('asks')).toMatchObject([{ asks: [{ id: 'q' }] }]);
    await pass(7_000);
    expect(second.of('asks').at(-1)).toMatchObject({ asks: [] });
  });
});

describe('what a page is told about the computer', () => {
  it('is everything once, and later only what has changed', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    const { ask, hub, page } = await startHub([codex]);
    const window = page(PHONE);
    expect(window.events).toHaveLength(1);
    expect(window.of('hello')[0]).toMatchObject({
      host: { ready: true, agents: [{ id: 'codex' }], can: { conv: true, models: true } }, me: { id: 'phone', owner: false, write: true },
    });
    expect(window.of('hello')[0]!.host).not.toHaveProperty('counts');
    expect(page().of('hello')[0]!.host.counts).toMatchObject({ all: 1 });
    hub.hostChanged();
    await pass(100);
    expect(window.of('host')).toEqual([]);
    await ask('quota', {});
    await ask('quota', {});
    await pass(100);
    expect(codex.contacts).toEqual(['quota']);
    expect(window.of('host')).toMatchObject([{ host: { agents: [{ quota: [{ id: 'week', left: 40 }] }] } }]);
  });

  it('leaves out an Agent the user has hidden', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    const { ask, page } = await startHub([codex, new FakeBackend({ agent: 'pi' })]);
    const window = page();
    const host = await ask('setup', { hide: ['codex'], onboarded: true });
    expect(host).toMatchObject({ onboarded: true, agents: [{ id: 'pi' }] });
    expect(window.of('gone')).toEqual([{ t: 'gone', key: 'codex:a', why: 'removed' }]);
    await ask('setup', { hide: [] });
    expect(window.item('codex:a')).toBeDefined();
  });
});

describe('leaving', () => {
  it('waits for a message from the queue that is on its way, so that it is not unsure afterwards', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    const { ask, hub, queue, send } = await startHub([codex]);
    codex.begin('a');
    expect(await send('codex:a', 'one')).toEqual({ to: 'waiting' });
    codex.before.send = () => new Promise((resolve) => setTimeout(resolve, 3_000));
    codex.finish('a');
    await pass(100);
    let isClosed = false;
    const closed = hub.close().then(() => (isClosed = true));
    await pass(2_000);
    expect(isClosed).toBe(false);
    await pass(1_500);
    await closed;
    expect(codex.got).toHaveLength(1);
    expect(queue.of('codex:a')).toEqual([]);
    expect(queue.unsure('codex:a')).toEqual([]);
    await expect(ask('fate', { nonces: [nonce('one')] })).rejects.toMatchObject({ why: { say: 'error.offline' } });
  });

  it('counts what runs, refuses what is new and lets the answers out', async () => {
    const codex = new FakeBackend();
    codex.row('a');
    codex.row('b');
    const { hub, queue, refusal, send } = await startHub([codex]);
    codex.before.send = () => new Promise((resolve) => setTimeout(resolve, 1_000));
    const answer = send('codex:a', 'one');
    codex.begin('b');
    await pass(10);
    expect(hub.turns()).toBe(2);
    await send('codex:b', 'two');
    const closed = hub.close();
    expect(await refusal('send', { key: 'codex:b', text: 'x', nonce: nonce('x') })).toBe('error.offline');
    codex.finish('b');
    await pass(1_000);
    await closed;
    expect(await answer).toEqual({ to: 'sent' });
    expect(queue.of('codex:b')).toMatchObject([{ text: 'two', state: 'waiting' }]);
    await hub.interrupt();
    expect(hub.turns()).toBe(0);
  });
});
