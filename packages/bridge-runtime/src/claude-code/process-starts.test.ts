import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Every way this Bridge can start Claude Code ends in one of these two calls; both are counted, neither starts anything. */
const claude = vi.hoisted(() => ({
  executable: '/fake/claude', starts: [] as string[], prompts: [] as string[],
  roster: (): unknown => [], signedIn: true, models: (): unknown => [{ value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-sonnet' }],
  initialize: (): unknown => ({}), usage: (): unknown => ({ model: 'claude-sonnet' }),
  /** Ends the running turn of the process started last. */
  finish: () => {},
}));
const answered = async (value: unknown) => { if (value instanceof Error) throw value; return value; };
const native = vi.hoisted(() => ({ rows: [] as Array<{ sessionId: string; cwd: string; summary: string; lastModified: number }> }));
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, execFile: ((command: string, args: string[], options: unknown, done: (error: Error | null, stdout: string, stderr: string) => void) => {
    if (command !== claude.executable) return (actual.execFile as any)(command, args, options, done);
    claude.starts.push(args[0]);
    const answer = args[0] === 'agents' ? claude.roster() : args[0] === 'auth' ? { loggedIn: claude.signedIn } : undefined;
    queueMicrotask(() => answer instanceof Error ? done(answer, '', '') : done(null, JSON.stringify(answer), ''));
    return {};
  }) };
});
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  listSessions: async () => native.rows,
  getSessionMessages: async (id: string) => [{ uuid: `reply-${id}`, type: 'assistant', session_id: id, parent_tool_use_id: null,
    message: { role: 'assistant', model: 'claude-sonnet', content: [{ type: 'text', text: 'Reply' }] } }],
  getSessionInfo: async (id: string) => native.rows.find(row => row.sessionId === id) ?? { sessionId: id, lastModified: 1, fileSize: 1 },
  forkSession: async () => ({ sessionId: randomUUID() }),
  query: ({ prompt }: { prompt: AsyncIterable<{ message: { content: unknown } }> }) => {
    claude.starts.push('session');
    const messages: unknown[] = []; let stopped = false, wake = () => {};
    claude.finish = () => { messages.push({ type: 'result', subtype: 'success', is_error: false, result: 'Reply' }); wake(); };
    void (async () => { for await (const message of prompt) claude.prompts.push(JSON.stringify(message.message.content)); })();
    return { async *[Symbol.asyncIterator]() {
      while (!stopped) { if (messages.length) yield messages.shift(); else await new Promise<void>(resolve => { wake = resolve; }); }
    }, initializationResult: () => answered(claude.initialize()), interrupt: async () => {}, setModel: async () => {},
    getContextUsage: () => answered(claude.usage()), supportedModels: () => answered(claude.models()), close: () => { stopped = true; wake(); } };
  },
}));
import { claudeDesk, claudeHolders } from './desktop-holder.js';
import { ClaudeService, type ClaudeOptions } from './service.js';

const START = Date.parse('2026-01-01T00:00:00Z');
const directories: string[] = [], services: ClaudeService[] = [];
const seconds = (value: number) => vi.setSystemTime(Date.now() + value * 1_000);
const count = (kind: string) => claude.starts.filter(start => start === kind).length;
const tally = () => ({ total: claude.starts.length, agents: count('agents'), session: count('session'), auth: count('auth') });
const call = (service: ClaudeService, method: string, params?: Record<string, unknown>): Promise<any> =>
  service.request({ type: 'req', id: randomUUID(), method, params });

/** One computer with ten conversations from Claude itself, in two folders. */
function computer(options: Partial<ClaudeOptions> = {}): { service: ClaudeService; folders: string[] } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-claude-starts-'))); directories.push(root);
  const folders = ['one', 'two'].map(name => { const path = join(root, name); mkdirSync(path); return path; });
  native.rows = Array.from({ length: 10 }, (_, index) => ({ sessionId: randomUUID(), cwd: folders[index % 2], summary: `Conversation ${index}`, lastModified: 100 + index }));
  const service = new ClaudeService({ project: folders[0], directory: join(root, 'state'), ownershipDirectory: join(root, 'writers'), executable: claude.executable, device: true, ...options });
  services.push(service);
  return { service, folders };
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(START);
  claude.starts.length = 0; claude.prompts.length = 0; claude.roster = () => []; claude.signedIn = true;
  claude.models = () => [{ value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-sonnet' }];
  claude.initialize = () => ({}); claude.usage = () => ({ model: 'claude-sonnet' });
});
afterEach(async () => {
  for (const service of services.splice(0)) await service.stop();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  vi.useRealTimers(); vi.unstubAllEnvs();
});

describe('Claude Code starts caused by a phone that only looks', () => {
  it('serves an hour of list, activity and health polling from three phones with few starts', async () => {
    const { service } = computer();
    const keys = (await call(service, 'sessions.list') as Array<{ key: string }>).map(row => row.key);
    expect(keys).toHaveLength(10);
    claude.starts.length = 0; seconds(600);
    let polls = 0;
    for (let second = 0; second < 3_600; second++) {
      for (const offset of [0, 7, 13]) {
        if (second % 30 === offset) { await call(service, 'sessions.sync'); await call(service, 'health'); polls += 2; }
        if (second % 15 === offset) { await call(service, 'sessions.activity', { keys }); polls++; }
      }
      seconds(1);
    }
    console.log(`[process starts] three phones, one hour, ${polls} polls:`, tally());
    expect(polls).toBe(3 * (120 * 2 + 240));
    expect(count('session')).toBe(0);
    expect(count('agents')).toBeLessThanOrEqual(180);
    expect(count('auth')).toBeLessThanOrEqual(6);
  });

  it('opens and leaves ten conversations without starting a session process for each', async () => {
    const { service, folders } = computer();
    const listed = await call(service, 'sessions.list') as Array<{ key: string }>;
    const projects = await call(service, 'projects.list') as Array<{ id: string; path: string }>;
    const owned = [];
    for (let index = 0; index < 5; index++) owned.push(await call(service, 'sessions.create', { projectId: projects.find(project => project.path === folders[index % 2])!.id }));
    const keys = [...listed.slice(0, 5), ...owned].map(row => row.key);
    claude.starts.length = 0; seconds(600);
    for (const key of keys) {
      await call(service, 'chat.history', { sessionKey: key });
      expect((await call(service, 'models.list', { sessionKey: key })).models).toHaveLength(1);
      await call(service, 'sessions.activity', { keys: [key] });
      seconds(40);
      await call(service, 'sessions.sync');
      seconds(20);
    }
    console.log(`[process starts] ${keys.length} conversations opened and left:`, tally());
    expect(keys).toHaveLength(10);
    // One model catalogue for each of the two folders.
    expect(count('session')).toBeLessThanOrEqual(2);
    expect(count('agents')).toBeLessThanOrEqual(20);
  });

  it('reconnects ten times without starting a session process again', async () => {
    const { service } = computer();
    const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
    claude.starts.length = 0; seconds(600);
    for (let index = 0; index < 10; index++) {
      await call(service, 'health'); await call(service, 'sessions.sync'); await call(service, 'sessions.activity', { keys: [key] });
      await call(service, 'chat.history', { sessionKey: key }); await call(service, 'models.list', { sessionKey: key });
      seconds(12);
    }
    console.log('[process starts] ten reconnects in two minutes:', tally());
    expect(count('session')).toBeLessThanOrEqual(1);
    expect(count('agents')).toBeLessThanOrEqual(6);
    expect(count('auth')).toBeLessThanOrEqual(1);
  });

  it('follows a conversation running on the computer for a minute without a start for every read', async () => {
    const { service } = computer();
    const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
    claude.roster = () => [{ sessionId: native.rows[0].sessionId, cwd: native.rows[0].cwd, pid: process.pid, status: 'busy' }];
    claude.starts.length = 0; seconds(600);
    let reads = 0;
    // The desktop client reads an open running conversation every 1.4 seconds.
    for (; reads < 43; reads++) { await call(service, 'chat.history', { sessionKey: key }); seconds(1.4); }
    console.log(`[process starts] one minute beside a running conversation, ${reads} reads:`, tally());
    expect(tally()).toMatchObject({ session: 0, auth: 0 });
    expect(count('agents')).toBeLessThanOrEqual(7);
  });
});

describe('Reading ahead with `quiet`', () => {
  it('starts nothing and announces nothing for a listed, an adopted, an own and a not yet listed conversation', async () => {
    const { service, folders } = computer();
    const listed = await call(service, 'sessions.list') as Array<{ key: string }>;
    await call(service, 'chat.send', { sessionKey: listed[1].key, text: 'Hello', idempotencyKey: 'one' });
    const own = await call(service, 'sessions.create');
    const cold = new ClaudeService({ project: folders[0], directory: join(folders[0], '..', 'second'), ownershipDirectory: join(folders[0], '..', 'writers'), executable: claude.executable, device: true });
    services.push(cold);
    const reads: Array<[ClaudeService, string]> = [[service, listed[0].key], [service, listed[1].key], [service, own.key], [cold, listed[2].key]];
    const updates: unknown[] = [];
    for (const each of [service, cold]) each.on('update', update => updates.push(update));
    // Were Claude Code asked anyway, this answer would also be announced.
    claude.roster = () => new Error('agents failed'); seconds(600); claude.starts.length = 0;
    const quiet = [];
    for (const [from, key] of reads) quiet.push(await call(from, 'chat.history', { sessionKey: key, quiet: true }));
    console.log(`[process starts] ${reads.length} conversations read ahead:`, tally(), `${updates.length} updates`);
    expect(claude.starts).toEqual([]); expect(updates).toEqual([]);
    expect(quiet.map(page => page.messages.length)).toEqual([1, 1, 0, 1]);
    // Opened for real they show the same, and the owner question follows.
    for (const [index, [from, key]] of reads.entries()) expect(await call(from, 'chat.history', { sessionKey: key })).toEqual(quiet[index]);
    expect(count('agents')).toBeGreaterThan(0); expect(updates).not.toEqual([]);
  });

  it('counts only a real true, and refuses an unknown conversation without a word', async () => {
    const { service } = computer();
    const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
    const updates: unknown[] = []; service.on('update', update => updates.push(update));
    seconds(600); claude.starts.length = 0;
    await expect(call(service, 'chat.history', { sessionKey: 'native:unknown', quiet: true })).rejects.toThrow('Unknown Claude session');
    expect(claude.starts).toEqual([]); expect(updates).toEqual([]);
    await call(service, 'chat.history', { sessionKey: key, quiet: 'true' });
    expect(count('agents')).toBe(1); expect(updates).toHaveLength(1);
  });
});

describe('Claude Code starts of the 4.0 engine, which reads who holds a conversation from files', () => {
  const keysOf = async (service: ClaudeService) => (await call(service, 'sessions.list') as Array<{ key: string }>).map(row => row.key);

  it('lists, reads ahead and opens conversations for an hour without a start, except for the model list the user opened', async () => {
    const config = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-claude-config-'))); directories.push(config);
    vi.stubEnv('CLAUDE_CONFIG_DIR', config); mkdirSync(join(config, 'sessions'));
    const { service } = computer({ listOwners: claudeHolders, maxSessions: 6, maxRecords: 5_000 });
    // One conversation is open in Claude on this computer, in a process that really exists: this one.
    const held = native.rows[0]; let status = 'busy';
    const write = () => writeFileSync(join(config, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: held.sessionId, cwd: held.cwd, status, kind: 'interactive', entrypoint: 'cli' }));
    write();
    const keys = await keysOf(service); expect(keys).toHaveLength(10);
    const own = await call(service, 'sessions.create'); keys.push(own.key);
    let reads = 0, opened = 0, blocked = 0;
    for (let second = 0; second < 3_600; second += 5) {
      await claudeHolders(); await claudeDesk(); reads += 2;
      if (second % 30 === 0) {
        const { sessions } = await call(service, 'sessions.sync') as { sessions?: Array<{ canContinue?: boolean }> };
        blocked += (sessions ?? []).filter(row => row.canContinue === false).length;
        await call(service, 'sessions.activity', { keys }); reads += 2;
      }
      if (second % 300 === 0) for (const key of keys) { service.historyStamp(key); await call(service, 'chat.history', { sessionKey: key }); reads++; }
      if (second % 60 === 0) {
        // The user goes through the conversations; the page shows the chosen model and level, and nobody opened their list.
        const key = keys[opened++ % keys.length];
        await call(service, 'chat.history', { sessionKey: key }); await service.modelChoices({ key }); service.nativeRef(key); service.isLive(key); reads += 2;
      }
      if (second === 1_800) { status = 'idle'; write(); }
      seconds(5);
    }
    console.log(`[process starts] the engine, one hour, ${reads} reads, ${opened} conversations opened:`, tally());
    expect(opened).toBe(60); expect(reads).toBeGreaterThan(1_800); expect(blocked).toBeGreaterThan(0);
    expect(tally()).toEqual({ total: 0, agents: 0, session: 0, auth: 0 });

    expect((await service.modelChoices({ key: own.key }, true)).models).toHaveLength(1);
    for (let again = 0; again < 60; again++) { await service.modelChoices({ key: own.key }, again % 2 === 0); await call(service, 'sessions.sync'); seconds(1_800); }
    console.log('[process starts] the model list the user opened, then opened 30 times more in 30 hours:', tally());
    expect(tally()).toEqual({ total: 1, agents: 0, session: 1, auth: 0 }); expect(claude.prompts).toEqual([]);
  });

  it('asks Claude Code once and starts one process for a message, and asks nothing when files already show a holder', async () => {
    let owners: Awaited<ReturnType<typeof claudeHolders>> = { known: true, owners: [] };
    const { service } = computer({ listOwners: async () => owners });
    const [first, second] = await keysOf(service);
    await call(service, 'chat.send', { sessionKey: first, text: 'Hello', idempotencyKey: 'one' });
    console.log('[process starts] the engine, one message to a conversation from the computer:', tally());
    expect(tally()).toEqual({ total: 2, agents: 1, session: 1, auth: 0 });
    await vi.waitFor(() => expect(claude.prompts).toHaveLength(1));
    owners = { known: true, owners: [{ sessionId: service.nativeRef(second)!.nativeId, cwd: '', pid: 4242, status: 'idle' }] };
    await expect(call(service, 'chat.send', { sessionKey: second, text: 'Hello', idempotencyKey: 'two' })).rejects.toThrow('unavailable for continuation');
    // Files may be late: what Claude Code itself says just before the start decides.
    owners = { known: true, owners: [] }; claude.roster = () => [{ sessionId: service.nativeRef(second)!.nativeId, cwd: '/one', pid: 4242, status: 'idle' }];
    await expect(call(service, 'chat.send', { sessionKey: second, text: 'Hello', idempotencyKey: 'two' })).rejects.toThrow('still open in Claude');
    expect(tally()).toEqual({ total: 3, agents: 2, session: 1, auth: 0 }); expect(claude.prompts).toHaveLength(1);
  });
});

describe('Decisions never rest on what lists were shown', () => {
  const held = (status: string, pid = process.pid) => () => [{ sessionId: native.rows[0].sessionId, cwd: native.rows[0].cwd, pid, status }];
  const updates = (service: ClaudeService) => { const seen: any[] = []; service.on('update', update => seen.push(update)); return () => seen.filter(update => update.type === 'session_info_update').at(-1)?.session; };

  it.each([['a held conversation', () => held('idle')()], ['an unreadable answer', () => new Error('agents failed')]])(
    'asks Claude Code again before a message and refuses on %s, although the list had just shown it free', async (_case, roster) => {
      const { service } = computer();
      const [{ key, canContinue }] = await call(service, 'sessions.list') as Array<{ key: string; canContinue: boolean }>;
      expect(canContinue).toBe(true);
      claude.roster = roster; claude.starts.length = 0;
      await expect(call(service, 'chat.send', { sessionKey: key, text: 'Hello', idempotencyKey: 'one' })).rejects.toThrow('unavailable for continuation');
      await expect(call(service, 'models.select', { sessionKey: key, scope: 'session', model: 'sonnet' })).rejects.toThrow('unavailable for continuation');
      expect(tally()).toEqual({ total: 2, agents: 2, session: 0, auth: 0 });
      expect(claude.prompts).toEqual([]);
    });

  it('checks an adopted conversation again for every message that needs a process', async () => {
    const { service } = computer();
    const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
    claude.starts.length = 0;
    await call(service, 'chat.send', { sessionKey: key, text: 'Hello', idempotencyKey: 'one' });
    // Once to adopt the conversation, once immediately before its process starts.
    expect(tally()).toMatchObject({ agents: 2, session: 1 });
    await vi.waitFor(() => expect(claude.prompts).toHaveLength(1));
  });

  it('asks again before reusing a kept process, and gives it up when the conversation was opened on the computer meanwhile', async () => {
    const { service } = computer();
    const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
    const send = (text: string) => call(service, 'chat.send', { sessionKey: key, text, idempotencyKey: text });
    const finish = async () => { claude.finish(); await vi.waitFor(() => expect((service as any).sessions.get(key).activeRun).toBeUndefined()); };
    await send('one'); const own = held('idle')(); claude.roster = () => own; await finish();
    await vi.waitFor(() => expect((service as any).keptStamps.has(key)).toBe(true));
    seconds(30); await call(service, 'sessions.list'); claude.starts.length = 0;
    await call(service, 'sessions.list'); expect(claude.starts).toEqual([]);
    await send('two'); expect(tally()).toEqual({ total: 1, agents: 1, session: 0, auth: 0 }); await finish();
    seconds(30); await call(service, 'sessions.list');
    // Lists still show only this Bridge's process; the transcript is unchanged because nothing has been typed yet.
    claude.roster = () => [...own, ...held('idle', 4242)()]; seconds(5); claude.starts.length = 0;
    await call(service, 'sessions.list'); expect(claude.starts).toEqual([]);
    await expect(send('three')).rejects.toThrow('still open in Claude');
    // Once before the reuse it refused, once more before the start it refused.
    expect(tally()).toEqual({ total: 2, agents: 2, session: 0, auth: 0 });
    expect((service as any).sessions.size).toBe(0); expect(claude.prompts).toHaveLength(2);
  });

  it('publishes a conversation closed on the computer as free on the very next read', async () => {
    const { service } = computer(); const shown = updates(service);
    claude.roster = held('idle');
    const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
    await call(service, 'chat.history', { sessionKey: key });
    expect(shown()).toMatchObject({ key, canContinue: false, continuationBlockedReason: 'in_use' });
    claude.roster = () => []; seconds(1);
    await call(service, 'chat.history', { sessionKey: key });
    expect(shown()).toMatchObject({ key, canContinue: true });
  });

  it('shows a conversation as free ten seconds after a program that keeps running moved on from it', async () => {
    const { service } = computer(); const shown = updates(service);
    claude.roster = held('busy');
    const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
    claude.roster = () => [{ ...held('busy')()[0], sessionId: native.rows[1].sessionId }];
    seconds(9); await call(service, 'chat.history', { sessionKey: key }); expect(shown()).toMatchObject({ key, canContinue: false });
    seconds(1); await call(service, 'chat.history', { sessionKey: key }); expect(shown()).toMatchObject({ key, canContinue: true });
  });

  it('reads a running holder again as soon as its process is gone', async () => {
    const { service } = computer(); const shown = updates(service);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); });
    try {
      claude.roster = held('busy', 4242);
      const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
      claude.roster = () => []; seconds(1);
      await call(service, 'chat.history', { sessionKey: key });
      expect(shown()).toMatchObject({ key, canContinue: true });
      expect(kill).toHaveBeenCalledWith(4242, 0);
    } finally { kill.mockRestore(); }
  });
});

describe('Model choices without a process for the conversation', () => {
  it('reads them again after a settings change, a new executable or twelve hours, and only then', async () => {
    const { service, folders } = computer();
    const [{ key }] = (await call(service, 'sessions.list') as Array<{ key: string; project: { path: string } }>).filter(row => row.project.path === folders[0]);
    const read = () => call(service, 'models.list', { sessionKey: key });
    claude.starts.length = 0;
    await Promise.all([read(), read(), read()]); seconds(11 * 3_600); await read();
    expect(count('session')).toBe(1);
    mkdirSync(join(folders[0], '.claude')); writeFileSync(join(folders[0], '.claude', 'settings.json'), '{"model":"opus"}');
    await read(); await read();
    expect(count('session')).toBe(2);
    seconds(12 * 3_600); await read();
    expect(count('session')).toBe(3);
  });

  it('backs off after a failed read, keeps its error, and starts over once Claude Code answers', async () => {
    const { service } = computer();
    const [{ key }] = await call(service, 'sessions.list') as Array<{ key: string }>;
    claude.models = () => new Error('native detail'); claude.starts.length = 0;
    let refused = 0;
    for (let second = 0; second < 3_600; second += 5) {
      await call(service, 'models.list', { sessionKey: key }).catch(error => { refused++; expect(error.message).toBe('native detail'); }); seconds(5);
    }
    console.log(`[process starts] an hour of failing model reads, ${refused} asked:`, tally());
    expect(refused).toBe(720);
    expect(count('session')).toBeLessThanOrEqual(33);
    claude.models = () => [{ value: 'opus', displayName: 'Opus' }]; seconds(120);
    expect(await call(service, 'models.list', { sessionKey: key })).toMatchObject({ models: [{ id: 'opus' }] });
  });

  it('answers at once after a message showed that Claude Code starts in the folder again', async () => {
    const { service } = computer();
    const [first, second] = [await call(service, 'sessions.create'), await call(service, 'sessions.create')];
    claude.initialize = () => new Error('folder access pending');
    for (let attempt = 0; attempt < 5; attempt++) { await expect(call(service, 'models.list', { sessionKey: second.key })).rejects.toThrow(/did not start|could not initialize/); seconds(120); }
    await expect(call(service, 'models.list', { sessionKey: second.key })).rejects.toThrow();
    claude.initialize = () => ({}); claude.starts.length = 0;
    await expect(call(service, 'models.list', { sessionKey: second.key })).rejects.toThrow(); expect(claude.starts).toEqual([]);
    await call(service, 'chat.send', { sessionKey: first.key, text: 'Hello', idempotencyKey: 'one' });
    expect(await call(service, 'models.list', { sessionKey: second.key })).toMatchObject({ currentModel: 'sonnet', models: [{ id: 'sonnet' }] });
    expect(count('session')).toBe(2);
  });

  it('asks again soon when the folder’s default model could not be read', async () => {
    const { service } = computer();
    const { key } = await call(service, 'sessions.create');
    const read = async () => (await call(service, 'models.list', { sessionKey: key })).currentModel;
    claude.usage = () => new Error('native detail'); claude.starts.length = 0;
    expect(await read()).toBe(''); claude.usage = () => ({ model: 'claude-sonnet' });
    seconds(14); expect(await read()).toBe(''); expect(count('session')).toBe(1);
    seconds(1); expect(await read()).toBe('sonnet'); seconds(11 * 3_600); expect(await read()).toBe('sonnet'); expect(count('session')).toBe(2);
  });

  it('reads the lists again after a signed-out computer signs in', async () => {
    const { service } = computer();
    const { key } = await call(service, 'sessions.create');
    const read = () => call(service, 'models.list', { sessionKey: key });
    claude.signedIn = false; claude.starts.length = 0;
    await call(service, 'health'); await read(); seconds(60); await call(service, 'health'); await read(); expect(count('session')).toBe(1);
    claude.signedIn = true; seconds(60); await call(service, 'health'); await read(); expect(count('session')).toBe(2);
    seconds(601); await call(service, 'health'); await read(); expect(tally()).toMatchObject({ session: 2, auth: 4 });
  });

  it('validates an explicit change against the conversation’s own process and drops a list that offered a refused model', async () => {
    const { service } = computer();
    const { key } = await call(service, 'sessions.create');
    await call(service, 'models.list', { sessionKey: key });
    claude.starts.length = 0;
    await expect(call(service, 'models.select', { sessionKey: key, scope: 'session', model: 'retired' })).rejects.toThrow('Unsupported Claude model');
    expect(count('session')).toBe(1);
    await call(service, 'models.list'); expect(count('session')).toBe(2);
    expect(await call(service, 'models.select', { sessionKey: key, scope: 'session', model: 'sonnet' })).toMatchObject({ ok: true, currentModel: 'sonnet' });
    expect(count('session')).toBe(2);
  });
});

it('joins and reuses one sign-in check, sooner again when signed out or unreadable', async () => {
  const { service } = computer();
  await Promise.all([call(service, 'health'), call(service, 'health'), call(service, 'health')]);
  seconds(599); await call(service, 'health'); expect(count('auth')).toBe(1);
  claude.signedIn = false; seconds(2);
  expect(await call(service, 'health')).toMatchObject({ signIn: 'signed-out', modelReady: false }); expect(count('auth')).toBe(2);
  seconds(9); await call(service, 'health'); expect(count('auth')).toBe(2);
  claude.signedIn = true; seconds(2);
  expect(await call(service, 'health')).toMatchObject({ signIn: 'signed-in' }); expect(count('auth')).toBe(3);
});

it('asks about the sign-in again after Claude Code did not start for a message', async () => {
  const { service } = computer();
  const { key } = await call(service, 'sessions.create');
  await call(service, 'health'); await call(service, 'health'); expect(count('auth')).toBe(1);
  claude.initialize = () => new Error('not signed in'); claude.signedIn = false;
  await expect(call(service, 'chat.send', { sessionKey: key, text: 'Hello', idempotencyKey: 'one' })).rejects.toThrow();
  expect(await call(service, 'health')).toMatchObject({ signIn: 'signed-out' }); expect(count('auth')).toBe(2);
});
