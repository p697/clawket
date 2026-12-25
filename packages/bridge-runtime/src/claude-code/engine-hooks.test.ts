import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Fake = { options: any; model: string; effort: string | null; prompts: string[]; calls: string[]; closed: boolean; push(message: unknown): void; dead?: boolean };
/** A Claude Code process that exists only in this test. It keeps a model and a level, and takes a level above `cap` down quietly, as the real one does. */
const claude = vi.hoisted(() => ({ running: [] as Fake[], byService: 0, cap: 'max', blocked: '', asked: 0, roster: '[]', rows: [] as any[] }));
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODELS = [
  { value: 'default', displayName: 'Default', description: 'For most work', resolvedModel: 'claude-opus', supportsEffort: true, supportedEffortLevels: LEVELS },
  { value: 'opus', displayName: 'Opus', description: '', resolvedModel: 'claude-opus', supportsEffort: true, supportedEffortLevels: LEVELS },
  { value: 'haiku', displayName: 'Haiku', description: '' },
  { value: 'restricted', displayName: 'Restricted', description: '', supportsEffort: true, supportedEffortLevels: LEVELS },
];
function fakeQuery({ prompt, options }: any): any {
  const messages: unknown[] = []; let wake = () => {};
  const self: Fake = { options, model: options.model ?? 'claude-opus', effort: options.effort ?? 'high', prompts: [], calls: [], closed: false, push: message => { messages.push(message); wake(); } };
  claude.running.push(self);
  void (async () => { for await (const message of prompt) self.prompts.push(message.message.content[0].text); })();
  const answer = <T>(call: string, value: () => T) => async () => { if (self.dead) throw new Error('ended'); if (call) self.calls.push(call); return value(); };
  return { async *[Symbol.asyncIterator]() { while (!self.closed) { if (messages.length) yield messages.shift(); else await new Promise<void>(resolve => { wake = resolve; }); } },
    initializationResult: async () => ({}), interrupt: async () => {}, supportedModels: async () => MODELS, getContextUsage: async () => ({ model: self.model }),
    setModel: (model?: string) => answer(`model ${model}`, () => { if (model === claude.blocked) throw new Error('not allowed here'); self.model = model ?? 'claude-opus'; })(),
    applyFlagSettings: ({ effortLevel }: any) => answer(`level ${effortLevel}`, () => { self.effort = LEVELS[Math.min(LEVELS.indexOf(effortLevel ?? 'high'), LEVELS.indexOf(claude.cap))]; })(),
    getSettings: answer('', () => ({ effective: { env: { SOME_KEY: 'secret' } }, applied: { model: self.model, effort: self.effort } })),
    close: () => { self.closed = true; wake(); } };
}
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (args: any) => fakeQuery(args), listSessions: async () => claude.rows, getSessionMessages: async () => [],
  getSessionInfo: async (id: string) => claude.rows.find(row => row.sessionId === id) ?? { sessionId: id, lastModified: 1 },
  forkSession: async () => ({ sessionId: randomUUID() }),
}));
vi.mock('node:child_process', async original => ({ ...await original<object>(),
  execFile: (_command: string, _args: string[], _options: unknown, done: (error: null, stdout: string) => void) => { claude.asked++; queueMicrotask(() => done(null, claude.roster)); return {}; } }));
import { ClaudeChoiceRefused, ClaudeService, type ClaudeOptions, type ClaudeToolRequest } from '../engine.js';

let root = '', services: ClaudeService[] = [];
const service = (options: Partial<ClaudeOptions> = {}): ClaudeService => {
  const made = new ClaudeService({ project: join(root, 'project'), directory: join(root, 'state'), ownershipDirectory: join(root, 'writers'), executable: '/fake/claude', device: true,
    listOwners: async () => ({ known: true, owners: [] }), query: args => { claude.byService++; return fakeQuery(args); }, ...options });
  services.push(made); return made;
};
const call = (made: ClaudeService, method: string, params?: Record<string, unknown>): Promise<any> => made.request({ type: 'req', id: randomUUID(), method, params });
const create = async (made: ClaudeService): Promise<string> => (await call(made, 'sessions.create')).key;
const send = (made: ClaudeService, key: string, text: string, idempotencyKey = text) => call(made, 'chat.send', { sessionKey: key, text, idempotencyKey });
const records = () => JSON.parse(readFileSync(join(root, 'state', 'sessions.json'), 'utf8')).sessions as any[];
const last = () => claude.running.at(-1)!;
const finish = async (made: ClaudeService, key: string) => {
  const settled = new Promise<void>(resolve => made.on('update', update => { if (update.type === 'run_finished' && update.sessionKey === key) resolve(); }));
  claude.running.find(row => !row.closed && [row.options.sessionId, row.options.resume].includes(made.nativeRef(key)!.nativeId))!.push({ type: 'result', subtype: 'success', is_error: false, result: 'Reply' });
  await settled;
};

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-claude-engine-'))); mkdirSync(join(root, 'project')); mkdirSync(join(root, 'config'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'config'));
  Object.assign(claude, { byService: 0, cap: 'max', blocked: '', asked: 0, roster: '[]', rows: [] }); claude.running.length = 0;
});
afterEach(async () => { for (const made of services) await made.stop(); services = []; vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

describe('Model and thinking level of the next message', () => {
  it('starts nothing for a choice; the next message takes it along and later processes start with it', async () => {
    const made = service(), key = await create(made);
    await made.prepareModel(key, { model: 'opus' }); await made.prepareModel(key, { level: 'low' });
    expect(claude.running).toHaveLength(0);
    expect(records()[0]).toMatchObject({ next: { model: 'opus', effort: 'low' } });
    await send(made, key, 'one');
    expect(claude.running).toHaveLength(1); expect(last()).toMatchObject({ calls: ['model opus', 'level low'], model: 'opus', effort: 'low' });
    await vi.waitFor(() => expect(last().prompts).toEqual(['one']));
    expect(records()[0]).toMatchObject({ model: 'opus', effort: 'low' }); expect(records()[0].next).toBeUndefined();
    await finish(made, key); await send(made, key, 'two'); expect(last().calls).toHaveLength(2);
    await made.stop();
    const later = service(); await send(later, key, 'three');
    expect(claude.running).toHaveLength(2); expect(last().options).toMatchObject({ model: 'opus', effort: 'low' }); expect(last().calls).toEqual([]);
  });

  it('can change them while a turn runs, for the message after it', async () => {
    const made = service(), key = await create(made); await send(made, key, 'one');
    await made.prepareModel(key, { level: 'max' }); expect(last().effort).toBe('high');
    await finish(made, key); await send(made, key, 'two');
    expect(claude.running).toHaveLength(1); expect(last().effort).toBe('max');
  });

  it.each([['quietly takes a lower level', () => { claude.cap = 'medium'; }, 'level'], ['does not allow the model', () => { claude.blocked = 'restricted'; }, 'model']] as const)(
    'keeps the earlier choice and sends nothing when the running process %s', async (_case, limit, what) => {
      const made = service(), key = await create(made);
      await made.prepareModel(key, { model: 'opus', level: 'low' }); await send(made, key, 'one'); await finish(made, key);
      limit(); await made.prepareModel(key, { model: 'restricted', level: 'high' });
      await expect(send(made, key, 'two')).rejects.toMatchObject({ name: 'ClaudeChoiceRefused', what });
      expect(last()).toMatchObject({ model: 'opus', effort: 'low', prompts: ['one'] });
      expect(records()[0]).toMatchObject({ model: 'opus', effort: 'low' }); expect(records()[0].next).toBeUndefined();
      expect(Object.keys(records()[0].fingerprints)).toHaveLength(1);
      await send(made, key, 'two');
      await vi.waitFor(() => expect(last().prompts).toEqual(['one', 'two'])); expect(claude.running).toHaveLength(1);
    });

  it('ends a process that no longer answers and gives the choice to the next one', async () => {
    const made = service(), key = await create(made); await send(made, key, 'one'); await finish(made, key);
    await made.prepareModel(key, { level: 'max' }); last().dead = true;
    await expect(send(made, key, 'two')).rejects.toThrow('did not confirm'); expect(last().closed).toBe(true); expect(made.isLive(key)).toBe(false);
    await send(made, key, 'two'); expect(claude.running).toHaveLength(2); expect(last().effort).toBe('max');
    await vi.waitFor(() => expect(last().prompts).toEqual(['two']));
  });

  it('starts a new model at its own default level and drops a choice that is taken back', async () => {
    const made = service(), key = await create(made);
    await made.prepareModel(key, { model: 'opus', level: 'low' }); await send(made, key, 'one'); await finish(made, key);
    await made.prepareModel(key, { model: 'opus' }); expect(records()[0].next).toBeUndefined();
    await made.prepareModel(key, { model: 'haiku' }); expect(records()[0].next).toEqual({ model: 'haiku', effort: null });
    await made.prepareModel(key, { model: 'opus', level: 'low' }); expect(records()[0].next).toBeUndefined();
    await made.prepareModel(key, { level: null }); await send(made, key, 'two');
    expect(last().calls.slice(-1)).toEqual(['level null']); expect(records()[0].effort).toBeUndefined();
  });

  it('refuses at once what the list read in that folder does not offer', async () => {
    const made = service(), key = await create(made);
    await expect(made.prepareModel(key, { level: 'Very high' })).rejects.toBeInstanceOf(ClaudeChoiceRefused);
    await made.modelChoices({ key }, true);
    await expect(made.prepareModel(key, { model: 'retired' })).rejects.toMatchObject({ what: 'model' });
    await expect(made.prepareModel(key, { model: 'haiku', level: 'low' })).rejects.toMatchObject({ what: 'level' });
    expect(records()[0].next).toBeUndefined(); expect(claude.running).toHaveLength(1);
  });
});

describe('The model list', () => {
  it('is read once, only when the user opens it, and never through the conversation starter', async () => {
    const made = service(), key = await create(made);
    expect(await made.modelChoices({ key })).toEqual({ models: [], now: {} }); expect(claude.running).toHaveLength(0);
    const opened = await made.modelChoices({ key }, true);
    expect(opened).toMatchObject({ usual: 'default', now: { model: 'default' } });
    expect(opened.models.map(model => [model.id, model.levels])).toEqual([['default', LEVELS], ['opus', LEVELS], ['haiku', []], ['restricted', LEVELS]]);
    await made.prepareModel(key, { model: 'opus', level: 'max' });
    expect((await made.modelChoices({ key })).now).toEqual({ model: 'opus', level: 'max' });
    // A new conversation in the same folder, chosen through a link to it: no conversation, so nothing it uses.
    symlinkSync(join(root, 'project'), join(root, 'link'), 'junction');
    for (const cwd of ['project', 'link']) expect((await made.modelChoices({ cwd: join(root, cwd) }, true)).now).toEqual({});
    expect(claude.running).toHaveLength(1); expect(last().prompts).toEqual([]); expect(claude.byService).toBe(0);
    mkdirSync(join(root, 'project', '.claude')); writeFileSync(join(root, 'project', '.claude', 'settings.json'), '{}');
    expect((await made.modelChoices({ key })).models).toEqual([]); expect(claude.running).toHaveLength(1);
    await send(made, key, 'one'); expect(claude.byService).toBe(1);
  });

  it('leaves the answers a phone gets as they were', async () => {
    const made = service(), key = await create(made); await made.prepareModel(key, { model: 'opus', level: 'max' });
    const listed = await call(made, 'models.list', { sessionKey: key });
    expect(Object.keys(listed).sort()).toEqual(['currentBaseUrl', 'currentModel', 'currentProvider', 'models']);
    expect(JSON.stringify(listed)).not.toMatch(/level|effort/i);
    expect((await call(made, 'health')).capabilities).toMatchObject({ thinkingLevels: false });
    await expect(call(made, 'models.prepare', {})).rejects.toThrow('Unsupported Claude method');
  });
});

describe('Processes and records', () => {
  it('runs a third conversation only with maxSessions', async () => {
    for (const [maxSessions, runs] of [[undefined, 2], [3, 3]] as const) {
      const made = service({ maxSessions, directory: join(root, `state-${runs}`) });
      for (let index = 0; index < runs; index++) await send(made, await create(made), `task ${index}`);
      await expect(send(made, await create(made), 'one more')).rejects.toThrow(`${runs === 2 ? 'Two' : runs} Claude tasks are already running. Wait for one to finish.`);
      expect(claude.running.filter(row => !row.closed)).toHaveLength(runs); await made.stop();
    }
    console.log('[claude engine] 2 conversations run at once by default, 3 with maxSessions: 3');
  });

  it('gives a conversation back only when nothing runs in it', async () => {
    const made = service(), key = await create(made);
    expect(await made.release(key)).toBe(true); expect(made.isLive(key)).toBe(false);
    await send(made, key, 'one'); expect(made.isLive(key)).toBe(true); expect(await made.release(key)).toBe(false);
    last().push({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Reply' } } });
    last().push({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', delta: { stop_reason: 'end_turn' } } });
    await vi.waitFor(() => expect(made.isSettling(key)).toBe(true));
    expect(await made.release(key)).toBe(false); expect(last().closed).toBe(false);
    last().push({ type: 'result', subtype: 'success', is_error: false, result: 'Reply' });
    await vi.waitFor(() => expect(made.isSettling(key)).toBe(false));
    expect(await made.release(key)).toBe(true); expect(last().closed).toBe(true); expect(made.isLive(key)).toBe(false);
  });

  it('keeps as many conversations as it was told to', async () => {
    const made = service({ maxRecords: 2 }); await create(made); await create(made);
    await expect(create(made)).rejects.toThrow('limit reached'); expect(records()).toHaveLength(2);
  });

  it('names the native conversation, stamps its transcript and accepts only an existing folder', async () => {
    const native = randomUUID(), file = join(root, 'config', 'projects', join(root, 'project').replace(/[^a-zA-Z0-9]/g, '-'), `${native}.jsonl`);
    claude.rows = [{ sessionId: native, cwd: join(root, 'project'), summary: 'From the computer', lastModified: 1 }];
    const made = service(), key = await create(made); expect(made.nativeRef(key)).toBeUndefined(); expect(made.historyStamp(key)).toBeUndefined();
    const [listed] = (await call(made, 'sessions.list')).filter((row: any) => row.source === 'native');
    expect(made.nativeRef(listed.key)).toEqual({ nativeId: native, cwd: join(root, 'project') }); expect(made.nativeRef('nobody')).toBeUndefined();
    expect(made.historyStamp(listed.key)).toBeUndefined();
    mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'one\n');
    const before = made.historyStamp(listed.key); expect(before).toEqual(expect.any(String)); expect(made.historyStamp(listed.key)).toBe(before);
    appendFileSync(file, 'two\n'); expect(made.historyStamp(listed.key)).not.toBe(before);
    await send(made, listed.key, 'one'); expect(made.historyStamp(listed.key)).toBeUndefined();
    await finish(made, listed.key); expect(made.historyStamp(listed.key)).toEqual(expect.any(String));
    const other = join(root, 'other'); mkdirSync(other);
    expect((await call(made, 'sessions.create', { projectId: (await made.addProject(other)).id })).project.path).toBe(other);
    await expect(made.addProject(join(root, 'missing'))).rejects.toThrow('no longer exists');
  });

  it('shows what a wrapper of the permission request adds, on the approval of that conversation', async () => {
    const made = service({ query: args => fakeQuery({ ...args, options: { ...args.options, canUseTool: (tool: string, input: Record<string, unknown>, options: ClaudeToolRequest) => {
      const named: ClaudeToolRequest = { ...options, title: 'Open example.com', subject: { kind: 'site', name: 'example.com' } };
      return args.options!.canUseTool!(tool, input, named);
    } } }) });
    const key = await create(made); await send(made, key, 'one');
    void last().options.canUseTool('mcp__browser__navigate', {}, { signal: new AbortController().signal, toolUseID: 'call' });
    expect(await call(made, 'approvals.list', { sessionKey: key })).toMatchObject([{ kind: 'exec', reason: 'Open example.com', subject: { kind: 'site', name: 'example.com' } }]);
  });
});

describe('One question to Claude Code for one message', () => {
  /** One turn, which writes the transcript. Its process is kept from the moment that state was read back. */
  const turn = async (made: ClaudeService, key: string, text: string) => {
    await send(made, key, text); const written = ++claude.rows[0].lastModified; await finish(made, key);
    await vi.waitFor(() => expect((made as any).keptStamps.get(key)).toBe(`${written}:`));
  };
  const start = async (made: ClaudeService): Promise<string> => {
    claude.rows = [{ sessionId: randomUUID(), cwd: join(root, 'project'), summary: 'From the computer', lastModified: 1 }];
    const [{ key }] = await call(made, 'sessions.list'); await turn(made, key, 'one'); return key;
  };

  it('asks once to continue a conversation from the computer, to reuse its process and to replace it', async () => {
    const made = service(), key = await start(made); expect(claude.asked).toBe(1);
    await turn(made, key, 'two'); expect(claude.asked).toBe(2); expect(claude.running).toHaveLength(1);
    claude.rows[0].lastModified++; await send(made, key, 'three');
    expect(claude.asked).toBe(3); expect(claude.running).toHaveLength(2); expect(claude.running[0].closed).toBe(true);
  });

  it('asks once to refuse a kept conversation that somebody opened meanwhile', async () => {
    const made = service(), key = await start(made), { nativeId } = made.nativeRef(key)!;
    claude.roster = JSON.stringify([1, 2].map(pid => ({ pid, sessionId: nativeId, cwd: root, status: 'idle' })));
    await expect(send(made, key, 'two')).rejects.toThrow('still open in Claude');
    expect(claude.asked).toBe(2); expect(claude.running).toHaveLength(1); expect(last()).toMatchObject({ closed: true, prompts: ['one'] });
  });

  it('refuses a conversation the files show as held, without asking or starting', async () => {
    const native = randomUUID(); claude.rows = [{ sessionId: native, cwd: join(root, 'project'), summary: 'From the computer', lastModified: 1 }];
    let owners: Awaited<ReturnType<NonNullable<ClaudeOptions['listOwners']>>> = { known: true, owners: [{ sessionId: native, cwd: '', status: 'idle' }] };
    const made = service({ listOwners: async () => owners }), [row] = await call(made, 'sessions.list');
    expect(row).toMatchObject({ canContinue: false, continuationBlockedReason: 'in_use' });
    await expect(send(made, row.key, 'one')).rejects.toThrow('unavailable for continuation');
    owners = { known: false, owners: [] }; await expect(send(made, row.key, 'one')).rejects.toThrow('unavailable for continuation');
    expect(claude).toMatchObject({ asked: 0, running: [] });
  });
});
