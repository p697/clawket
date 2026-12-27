import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import zlib from 'node:zlib';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUpdate } from '@clawket/agent-protocol';
import { AcpConnection } from './acp.js';
import { DshService, dshPromptFailure } from './service.js';
import { sampleEvents } from './log-fixture.test.js';
import type { DshSignIn } from './sign-in.js';

const compress = (zlib as unknown as { zstdCompressSync: (input: Buffer) => Buffer }).zstdCompressSync;
const OPTIONS = [
  { id: 'model', category: 'model', type: 'select', currentValue: '["deepseek-official","deepseek-v4-flash"]',
    options: [{ group: 'deepseek-official', name: 'DeepSeek', options: [
      { value: '["deepseek-official","deepseek-v4-flash"]', name: 'deepseek-v4-flash' },
      { value: '["deepseek-official","deepseek-v4-pro"]', name: 'DeepSeek-V4-Pro' }] }] },
  { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'high',
    options: [{ value: 'off' }, { value: 'low' }, { value: 'high' }, { value: 'max' }] },
];

type Script = (method: string, params: Record<string, unknown>, fake: FakeAcp) => unknown;
/** A scripted `dsh --profile acp` speaking newline-delimited JSON-RPC. */
class FakeAcp {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly child = Object.assign(new EventEmitter(), { stdin: this.stdin, stdout: this.stdout, stderr: this.stderr, pid: 4242, kill: () => this.exit() });
  readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  private nextId = 1000;
  private pending = new Map<number, (value: unknown) => void>();
  private held = new Set<string>();
  constructor(readonly script: Script) {
    let buffer = '';
    this.stdin.on('data', chunk => {
      buffer += chunk.toString();
      for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        if (line) void this.handle(JSON.parse(line));
      }
    });
    this.stdin.on('finish', () => this.exit());
  }
  private async handle(frame: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown }) {
    if (frame.method === undefined && frame.id !== undefined) { this.pending.get(frame.id)?.(frame.result); this.pending.delete(frame.id); return; }
    const params = frame.params ?? {};
    this.calls.push({ method: frame.method!, params });
    if (frame.id === undefined) { this.script(frame.method!, params, this); return; }
    try {
      let result: unknown;
      if (frame.method === 'initialize') result = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {}, list: {}, resume: {} } } };
      else if (frame.method === 'session/resume' && this.held.has(String(params.sessionId))) {
        this.send({ id: frame.id, error: { code: -32603, message: 'Internal error', data: { details: `session "${params.sessionId}" is already owned by an active write handle` } } });
        return;
      } else result = await this.script(frame.method!, params, this);
      this.send({ id: frame.id, result: result ?? {} });
    } catch (error) { this.send({ id: frame.id, error: { code: -32603, message: (error as Error).message } }); }
  }
  hold(id: string) { this.held.add(id); }
  send(frame: object) { this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`); }
  update(sessionId: string, update: object) { this.send({ method: 'session/update', params: { sessionId, update } }); }
  ask(params: object): Promise<unknown> {
    const id = this.nextId++;
    return new Promise(resolve => { this.pending.set(id, resolve); this.send({ id, method: 'session/request_permission', params }); });
  }
  exit() { this.child.emit('exit', 0); }
}

let home: string, state: string, project: string;
beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-service-'));
  home = join(root, 'dsh'); state = join(root, 'state'); project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  // A conversation started on the desktop.
  const dir = join(home, 'sessions', '--project--', 'desk-1');
  mkdirSync(dir, { recursive: true });
  const header = { type: 'session', version: 4, id: 'desk-1', createdAt: 1, cwd: project, isSeeded: false, delegationDepth: 0 };
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([compress(Buffer.from(`${JSON.stringify(header)}\n`)),
    compress(Buffer.from(sampleEvents.map(event => `${JSON.stringify(event)}\n`).join('')))]));
  writeFileSync(join(dir, 'session.lock'), '');
});
afterEach(() => rmSync(join(home, '..'), { recursive: true, force: true }));

function service(script: Script, extra: Partial<ConstructorParameters<typeof DshService>[0]> = {}) {
  const fake = new FakeAcp(script);
  const updates: SessionUpdate[] = [];
  const instance = new DshService({ home, directory: state, executable: '/bin/dsh', defaultProject: join(project, 'chats'), idleCloseMs: 10,
    lockHolders: async () => new Set(), signIn: () => ({ key: true, account: false }), acp: () => new AcpConnection({ executable: '/bin/dsh', spawnProcess: () => fake.child as unknown as ChildProcessWithoutNullStreams }),
    ...extra });
  instance.on('update', update => updates.push(update));
  return { instance, fake, updates };
}
const req = (method: string, params?: Record<string, unknown>) => ({ type: 'req' as const, id: `r-${Math.random()}`, method, ...(params ? { params } : {}) });
const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5)); expect(check()).toBe(true); };

describe('DshService', () => {
  it('keeps a DeepSeek draft on the Bridge instead of offering a partial index', async () => {
    const seen: unknown[] = [];
    const { instance, fake } = service(() => ({}), { linkUpgrade: {
      available: () => true, upgrade: async (_phone, _authority, moves) => {
        seen.push(moves);
        return { ok: false, reason: 'not_ready' };
      },
    } });
    try {
      const join = () => instance.request(req('bridge.link.join', { v: 1, key: 'a'.repeat(43), name: 'Phone', kind: 'phone' }));
      instance.store.adopt('desk-1', project);
      await join();
      expect(seen).toEqual([[{ key: 'desk-1', nativeId: 'desk-1' }]]);
      await instance.request(req('sessions.create'));
      expect(await join()).toEqual({ ok: false, reason: 'limited' });
      expect(seen).toHaveLength(1);
      expect(fake.calls).toEqual([]);
    } finally { await instance.stop(); }
  });

  it('lists desktop history and reads it without starting dsh', async () => {
    const { instance, fake } = service(() => ({}));
    const sessions = await instance.request(req('sessions.list')) as Array<Record<string, unknown>>;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ key: 'desk-1', agentId: 'deepseek-harness', title: '列出文件', source: 'native', canContinue: true, preview: '只有 README.md' });
    const history = await instance.request(req('chat.history', { sessionKey: 'desk-1' })) as { messages: Array<{ role: string }> };
    expect(history.messages.map(row => row.role)).toEqual(['user', 'tool', 'assistant']);
    expect(fake.calls).toEqual([]);
    await instance.stop();
  });

  it('continues a free desktop conversation, streams the reply and hands it back', async () => {
    const { instance, fake, updates } = service((method, params, acp) => {
      if (method === 'session/resume') return { configOptions: OPTIONS };
      if (method === 'session/prompt') {
        acp.update('desk-1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你好' } });
        acp.update('desk-1', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'bash', kind: 'other', status: 'in_progress', rawInput: { command: 'ls' } });
        acp.update('desk-1', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'a.txt' } }] });
        return new Promise(resolve => setTimeout(() => resolve({ stopReason: 'end_turn' }), 20));
      }
      return {};
    });
    await instance.request(req('sessions.list'));
    const { runId } = await instance.request(req('chat.send', { sessionKey: 'desk-1', text: '继续', idempotencyKey: 'k1' })) as { runId: string };
    await until(() => updates.some(update => update.type === 'run_finished'));
    expect(updates.find(update => update.type === 'run_finished')).toMatchObject({ runId, stopReason: 'end_turn', message: { content: '你好' } });
    expect(updates.find(update => update.type === 'tool_call_update')).toMatchObject({ toolCallId: 't1', status: 'success', rawOutput: 'a.txt' });
    // The same message identity never sends twice.
    expect(await instance.request(req('chat.send', { sessionKey: 'desk-1', text: '继续', idempotencyKey: 'k1' }))).toEqual({ runId });
    await until(() => fake.calls.some(call => call.method === 'session/close'));
    expect(fake.calls.map(call => call.method)).toEqual(['initialize', 'session/resume', 'session/prompt', 'session/close']);
    await instance.stop();
  });

  it('reports a conversation the desktop holds as in use and never retries it', async () => {
    const { instance, fake } = service(() => ({}));
    fake.hold('desk-1');
    await instance.request(req('sessions.list'));
    await expect(instance.request(req('chat.send', { sessionKey: 'desk-1', text: 'hi', idempotencyKey: 'k2' }))).rejects.toThrow(/open in DeepSeek Harness on the computer/);
    const sessions = await instance.request(req('sessions.list')) as Array<Record<string, unknown>>;
    expect(sessions[0]).toMatchObject({ canContinue: false, continuationBlockedReason: 'in_use' });
    expect(fake.calls.filter(call => call.method === 'session/prompt')).toEqual([]);
    await instance.stop();
  });

  it('creates a phone conversation only at its first message, with the chosen model and effort', async () => {
    const { instance, fake, updates } = service((method, params) => {
      if (method === 'session/new') return { sessionId: 'new-1', configOptions: OPTIONS };
      if (method === 'session/set_config_option') return { configOptions: OPTIONS.map(option => option.id === params.configId ? { ...option, currentValue: params.value } : option) };
      if (method === 'session/prompt') return { stopReason: 'end_turn' };
      return {};
    });
    const created = await instance.request(req('sessions.create', { title: '新对话' })) as { key: string; source: string };
    expect(created.source).toBe('bridge');
    expect(fake.calls).toEqual([]);
    instance.store.catalog = OPTIONS;
    await instance.request(req('models.select', { sessionKey: created.key, model: 'deepseek-v4-pro', scope: 'session' }));
    expect(fake.calls).toEqual([]);
    await instance.request(req('chat.send', { sessionKey: created.key, text: 'hi', idempotencyKey: 'k3', thinkingLevel: 'max' }));
    await until(() => updates.some(update => update.type === 'run_finished'));
    const sets = fake.calls.filter(call => call.method === 'session/set_config_option').map(call => [call.params.configId, call.params.value]);
    expect(sets).toEqual([['model', '["deepseek-official","deepseek-v4-pro"]'], ['reasoning_effort', 'max']]);
    expect(instance.store.record(created.key)?.nativeId).toBe('new-1');
    await instance.stop();
  });

  it('relays approvals to the phone and the answer back to dsh', async () => {
    let answer: unknown;
    const { instance, updates } = service((method, _params, acp) => {
      if (method === 'session/resume') return { configOptions: OPTIONS };
      if (method === 'session/prompt') {
        acp.update('desk-1', { sessionUpdate: 'tool_call', toolCallId: 't9', title: 'bash', status: 'in_progress', rawInput: { command: 'rm -rf build', justification: '清理' } });
        return acp.ask({ sessionId: 'desk-1', toolCall: { toolCallId: 't9' }, options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }] })
          .then(result => { answer = result; return { stopReason: 'end_turn' }; });
      }
      return {};
    });
    await instance.request(req('sessions.list'));
    await instance.request(req('chat.send', { sessionKey: 'desk-1', text: '清理', idempotencyKey: 'k4' }));
    await until(() => updates.some(update => update.type === 'approval_requested'));
    const requested = updates.find(update => update.type === 'approval_requested') as Extract<SessionUpdate, { type: 'approval_requested' }>;
    expect(requested.approval).toMatchObject({ kind: 'exec', command: 'rm -rf build', category: 'command', reason: '清理' });
    await instance.request(req('approvals.resolve', { id: requested.approval.id, decision: 'deny' }));
    await until(() => updates.some(update => update.type === 'run_finished'));
    expect(answer).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } });
    await instance.stop();
  });

  it('stops a running turn through session/cancel', async () => {
    let finish: (value: unknown) => void = () => {};
    const { instance, fake, updates } = service((method) => {
      if (method === 'session/resume') return { configOptions: OPTIONS };
      if (method === 'session/prompt') return new Promise(resolve => { finish = resolve; });
      if (method === 'session/cancel') finish({ stopReason: 'cancelled' });
      return {};
    });
    await instance.request(req('sessions.list'));
    await instance.request(req('chat.send', { sessionKey: 'desk-1', text: '数到一万', idempotencyKey: 'k5' }));
    await until(() => fake.calls.some(call => call.method === 'session/prompt'));
    await instance.request(req('chat.abort', { sessionKey: 'desk-1' }));
    await until(() => updates.some(update => update.type === 'run_finished'));
    expect(updates.find(update => update.type === 'run_finished')).toMatchObject({ stopReason: 'cancelled' });
    await instance.stop();
  });

  describe('model by sign-in', () => {
    const pair = (provider: string, model: string) => JSON.stringify([provider, model]);
    /** What dsh 0.2.2 lists: the current model always, a route's full list only with its credential. */
    const optionsFor = (signIn: DshSignIn, current: string, custom = false) => {
      const [provider, model] = JSON.parse(current) as [string, string];
      const groups = new Map<string, string[]>([
        ...(signIn.key ? [['deepseek-official', ['deepseek-v4-flash', 'deepseek-flash', 'deepseek-v4-pro']] as [string, string[]]] : []),
        ...(signIn.account ? [['deepseek-account', ['deepseek-flash', 'deepseek-v4-pro']] as [string, string[]]] : []),
        ...(custom ? [['my-provider', ['my-model']] as [string, string[]]] : []),
      ]);
      if (!groups.get(provider)?.includes(model)) groups.set(provider, [model, ...groups.get(provider) ?? []]);
      return [{ ...OPTIONS[0], currentValue: current, options: [...groups].map(([group, models]) => ({ group, name: group, options: models.map(id => ({ value: pair(group, id), name: id })) })) }, OPTIONS[1]];
    };
    const DEFAULT = pair('deepseek-official', 'deepseek-v4-flash');
    /** A dsh that refuses a turn on a route without a credential, as the real one does. */
    const harness = (start: DshSignIn, { current = DEFAULT, custom = false } = {}) => {
      const signIn = { ...start };
      const models = new Map<string, string>([['desk-1', current]]);
      let created = 0;
      const script: Script = (method, params) => {
        const id = String(params.sessionId);
        if (method === 'session/new') { const sessionId = `new-${++created}`; models.set(sessionId, current); return { sessionId, configOptions: optionsFor(signIn, current, custom) }; }
        if (method === 'session/set_config_option' && params.configId === 'model') models.set(id, String(params.value));
        if (method === 'session/resume' || method === 'session/set_config_option') return { configOptions: optionsFor(signIn, models.get(id)!, custom) };
        if (method === 'session/prompt') {
          const [provider] = JSON.parse(models.get(id)!) as [string];
          if (provider === 'deepseek-official' && !signIn.key || provider === 'deepseek-account' && !signIn.account) throw new Error(`no API key for provider route "${provider}"`);
          return { stopReason: 'end_turn' };
        }
        return {};
      };
      // A sign-in change replaces the process, so each connection gets its own.
      const fakes: FakeAcp[] = [];
      const made = service(script, { signIn: () => ({ ...signIn }), acp: () => {
        const fake = new FakeAcp(script);
        fakes.push(fake);
        return new AcpConnection({ executable: '/bin/dsh', spawnProcess: () => fake.child as unknown as ChildProcessWithoutNullStreams });
      } });
      const calls = () => fakes.flatMap(fake => fake.calls);
      let sent = 0;
      const send = async (sessionKey: string) => {
        const { runId } = await made.instance.request(req('chat.send', { sessionKey, text: 'hi', idempotencyKey: `s-${++sent}` })) as { runId: string };
        const done = () => made.updates.find(update => update.type === 'run_finished' && update.runId === runId) as Extract<SessionUpdate, { type: 'run_finished' }> | undefined;
        await until(() => !!done());
        return done()!.stopReason;
      };
      const create = async () => (await made.instance.request(req('sessions.create')) as { key: string }).key;
      const list = (sessionKey?: string) => made.instance.request(req('models.list', sessionKey ? { sessionKey } : {})) as Promise<{ currentModel: string; currentProvider: string; models: Array<{ id: string; provider: string }> }>;
      return { ...made, calls, signIn, models, send, create, list };
    };

    it('uses the account when there is no API key, for new and existing conversations', async () => {
      const h = harness({ key: false, account: true });
      const key = await h.create();
      expect(await h.send(key)).toBe('end_turn');
      expect(h.models.get('new-1')).toBe(pair('deepseek-account', 'deepseek-flash'));
      await h.instance.request(req('sessions.list'));
      expect(await h.send('desk-1')).toBe('end_turn');
      expect(h.models.get('desk-1')).toBe(pair('deepseek-account', 'deepseek-flash'));
      const listed = await h.list();
      expect(listed.models.map(row => `${row.provider}/${row.id}`)).toEqual(['deepseek-account/deepseek-flash', 'deepseek-account/deepseek-v4-pro']);
      expect(listed).toMatchObject({ currentProvider: 'deepseek-account', currentModel: 'deepseek-flash' });
      await h.instance.stop();
    });

    it('keeps the same model when the account offers it', async () => {
      const h = harness({ key: false, account: true }, { current: pair('deepseek-official', 'deepseek-v4-pro') });
      expect(await h.send(await h.create())).toBe('end_turn');
      expect(h.models.get('new-1')).toBe(pair('deepseek-account', 'deepseek-v4-pro'));
      await h.instance.stop();
    });

    it.each([['an API key alone', { key: true, account: false }], ['both', { key: true, account: true }]])('leaves the native default with %s', async (_label, signIn) => {
      const h = harness(signIn);
      expect(await h.send(await h.create())).toBe('end_turn');
      expect(h.calls().filter(call => call.method === 'session/set_config_option')).toEqual([]);
      const providers = new Set((await h.list()).models.map(row => row.provider));
      expect([...providers]).toEqual(signIn.account ? ['deepseek-official', 'deepseek-account'] : ['deepseek-official']);
      await h.instance.stop();
    });

    it('changes nothing without any sign-in, so dsh reports it, and offers no dead model', async () => {
      const h = harness({ key: false, account: false });
      expect(await h.send(await h.create())).toBe('error');
      expect(h.updates.find(update => update.type === 'error')).toMatchObject({ message: expect.stringMatching(/no usable sign-in/) });
      expect(h.calls().filter(call => call.method === 'session/set_config_option')).toEqual([]);
      expect(await h.list()).toMatchObject({ models: [], currentModel: '' });
      await h.instance.stop();
    });

    it('never moves a conversation off or onto a provider the user configured', async () => {
      const own = harness({ key: false, account: true }, { current: pair('my-provider', 'my-model'), custom: true });
      expect(await own.send(await own.create())).toBe('end_turn');
      expect(own.models.get('new-1')).toBe(pair('my-provider', 'my-model'));
      expect((await own.list()).models.map(row => row.provider)).toContain('my-provider');
      await own.instance.stop();

      const none = harness({ key: false, account: false }, { custom: true });
      expect(await none.send(await none.create())).toBe('error');
      expect(none.models.get('new-1')).toBe(DEFAULT);
      expect((await none.list()).models.map(row => row.provider)).toEqual(['my-provider']);
      await none.instance.stop();
    });

    it('continues a conversation that failed before the user signed in, and asks for the models again', async () => {
      const h = harness({ key: false, account: false });
      const key = await h.create();
      expect(await h.send(key)).toBe('error');
      h.signIn.account = true;
      expect((await h.list(key)).models.map(row => row.provider)).toEqual(['deepseek-account', 'deepseek-account']);
      expect(h.calls().filter(call => call.method === 'session/new')).toHaveLength(1);
      expect(await h.send(key)).toBe('end_turn');
      expect(h.models.get('new-1')).toBe(pair('deepseek-account', 'deepseek-flash'));
      // Back to a key alone: the same conversation moves again.
      Object.assign(h.signIn, { key: true, account: false });
      expect(await h.send(key)).toBe('end_turn');
      expect(h.models.get('new-1')).toBe(pair('deepseek-official', 'deepseek-flash'));
      await h.instance.stop();
    });

    it('moves a saved default and a model chosen before the first message to the account', async () => {
      const h = harness({ key: true, account: false });
      const key = await h.create();
      await h.send(await h.create());
      const { version } = await h.instance.request(req('profile.defaults')) as { version: string };
      await h.instance.request(req('profile.defaults.set', { model: 'deepseek-v4-flash', thinking: null, version }));
      await h.instance.request(req('models.select', { sessionKey: key, model: 'deepseek-v4-pro', provider: 'deepseek-official' }));
      Object.assign(h.signIn, { key: false, account: true });
      expect(await h.instance.request(req('profile.defaults'))).toMatchObject({ model: 'deepseek-flash' });
      const next = await h.create();
      expect(await h.send(key)).toBe('end_turn');
      expect(await h.send(next)).toBe('end_turn');
      expect(h.models.get('new-2')).toBe(pair('deepseek-account', 'deepseek-v4-pro'));
      expect(h.models.get('new-3')).toBe(pair('deepseek-account', 'deepseek-flash'));
      await h.instance.stop();
    });

    it('shows what a new conversation will use, not what another one uses', async () => {
      const h = harness({ key: true, account: false });
      const shown = async (key?: string) => { const { currentModel, currentProvider } = await h.list(key); return `${currentProvider}/${currentModel}`; };
      const first = await h.create();
      await h.send(first);
      await h.instance.request(req('models.select', { sessionKey: first, model: 'deepseek-v4-pro', provider: 'deepseek-official' }));

      // Without a choice: dsh's default, although the other conversation moved to another model.
      const plain = await h.create();
      expect(await shown(plain)).toBe('deepseek-official/deepseek-v4-flash');
      expect(await shown()).toBe('deepseek-official/deepseek-v4-flash');

      // With a choice: the choice, in the reply and in later reads.
      expect(await h.instance.request(req('models.select', { sessionKey: plain, model: 'deepseek-flash', provider: 'deepseek-official' })))
        .toMatchObject({ currentModel: 'deepseek-flash', currentProvider: 'deepseek-official' });
      expect(await shown(plain)).toBe('deepseek-official/deepseek-flash');
      expect(await h.send(plain)).toBe('end_turn');
      expect(h.models.get('new-2')).toBe(pair('deepseek-official', 'deepseek-flash'));

      // A saved default, with its thinking level, is what the next conversation shows; dsh's own default stays marked.
      const { version } = await h.instance.request(req('profile.defaults')) as { version: string };
      expect(await h.instance.request(req('profile.defaults.set', { model: 'deepseek-v4-pro', thinking: 'max', version }))).toMatchObject({ model: 'deepseek-v4-pro', thinking: 'max',
        models: expect.arrayContaining([expect.objectContaining({ id: 'deepseek-v4-flash', defaultLevel: 'high' })]) });
      const next = await h.create();
      expect(await h.list(next)).toMatchObject({ currentModel: 'deepseek-v4-pro', thinkingLevel: 'max' });
      expect(await h.list()).toMatchObject({ currentModel: 'deepseek-v4-pro', thinkingLevel: 'max' });

      // A choice whose route lost its credential shows its substitute, as the turn will use.
      Object.assign(h.signIn, { key: false, account: true });
      expect(await shown(next)).toBe('deepseek-account/deepseek-v4-pro');
      expect(await h.send(next)).toBe('end_turn');
      expect(h.models.get('new-3')).toBe(pair('deepseek-account', 'deepseek-v4-pro'));
      await h.instance.stop();
    });

    it('does not take a computer conversation’s model for the default', async () => {
      const h = harness({ key: true, account: false }, { current: pair('deepseek-official', 'deepseek-v4-pro') });
      await h.instance.request(req('sessions.list'));
      await h.send('desk-1');
      expect(await h.list()).toMatchObject({ currentModel: '' });
      await h.instance.stop();
    });

    it('does not open a computer conversation only to refresh the models', async () => {
      const h = harness({ key: false, account: true });
      await h.instance.request(req('sessions.list'));
      await h.send('desk-1');
      await until(() => h.calls().some(call => call.method === 'session/close'));
      const before = h.calls().length;
      h.signIn.key = true;
      await h.list('desk-1');
      expect(h.calls()).toHaveLength(before);
      await h.instance.stop();
    });
  });

  describe('hooks for the 4.0 engine', () => {
    /** A dsh that keeps what is set per conversation. */
    const harness = () => {
      const chosen = new Map<string, Record<string, string>>();
      const options = (id: string) => ({ configOptions: OPTIONS.map(option => ({ ...option, currentValue: chosen.get(id)?.[option.id] ?? option.currentValue })) });
      const made = service((method, params) => {
        const id = String(params.sessionId);
        if (method === 'session/new') return { sessionId: 'new-1', ...options('new-1') };
        if (method === 'session/set_config_option') chosen.set(id, { ...chosen.get(id), [String(params.configId)]: String(params.value) });
        if (method === 'session/resume' || method === 'session/set_config_option') return options(id);
        return method === 'session/prompt' ? { stopReason: 'end_turn' } : {};
      });
      made.instance.store.catalog = OPTIONS;
      made.instance.store.catalogSignIn = { key: true, account: false };
      return { ...made, chosen, methods: () => made.fake.calls.map(call => call.method),
        send: async (sessionKey: string) => {
          made.updates.length = 0;
          await made.instance.request(req('chat.send', { sessionKey, text: 'hi', idempotencyKey: `k-${Math.random()}` }));
          await until(() => made.updates.some(update => update.type === 'run_finished'));
        } };
    };
    const PRO = '["deepseek-official","deepseek-v4-pro"]';

    it('names the native conversation only once there is one', async () => {
      const { instance, send } = harness();
      expect(instance.nativeRef('desk-1')).toBeUndefined();
      await instance.request(req('sessions.list'));
      expect(instance.nativeRef('desk-1')).toEqual({ nativeId: 'desk-1', cwd: project });
      const { key, project: chats } = await instance.request(req('sessions.create')) as { key: string; project: { path: string } };
      expect(instance.nativeRef(key)).toBeUndefined();
      await send(key);
      expect(instance.nativeRef(key)).toEqual({ nativeId: 'new-1', cwd: chats.path });
      await instance.stop();
    });

    it('starts a conversation in a folder the user chose, and refuses one that is gone', async () => {
      const { instance } = harness();
      const folder = join(project, 'chosen');
      mkdirSync(folder);
      const { id } = await instance.addProject(folder);
      expect(await instance.request(req('sessions.create', { projectId: id }))).toMatchObject({ project: { id, name: 'chosen', available: true } });
      await expect(instance.addProject(join(project, 'missing'))).rejects.toThrow(/no longer exists/);
      await expect(instance.addProject('relative')).rejects.toThrow(/Invalid/);
      await instance.stop();
    });

    it('keeps the choice for a conversation without messages until dsh creates it', async () => {
      const { instance, chosen, methods, send } = harness();
      const { key } = await instance.request(req('sessions.create')) as { key: string };
      await instance.prepareModel(key, { model: 'deepseek-v4-pro', provider: 'deepseek-official', level: 'max' });
      expect(methods()).toEqual([]);
      expect(await instance.request(req('models.list', { sessionKey: key }))).toMatchObject({ currentModel: 'deepseek-v4-pro', thinkingLevel: 'max' });
      await send(key);
      expect(chosen.get('new-1')).toEqual({ model: PRO, reasoning_effort: 'max' });

      const { key: plain } = await instance.request(req('sessions.create')) as { key: string };
      await instance.prepareModel(plain, { level: 'max' });
      await instance.prepareModel(plain, { level: null });
      expect(await instance.request(req('models.list', { sessionKey: plain }))).toMatchObject({ currentModel: 'deepseek-v4-flash', thinkingLevel: 'high' });
      await instance.stop();
    });

    it('changes a conversation that exists before the message, opening it once', async () => {
      const { instance, chosen, methods, send } = harness();
      await instance.prepareModel('desk-1', { model: 'deepseek-v4-pro', level: 'low' });
      expect(chosen.get('desk-1')).toEqual({ model: PRO, reasoning_effort: 'low' });
      await send('desk-1');
      expect(methods().slice(0, 5)).toEqual(['initialize', 'session/resume', 'session/set_config_option', 'session/set_config_option', 'session/prompt']);
      await until(() => methods().includes('session/close'));
      expect(await instance.request(req('models.list', { sessionKey: 'desk-1' }))).toMatchObject({ thinkingLevel: 'low' });
      await instance.stop();
    });

    it('goes back to the usual level of dsh in a conversation that exists, or says that it cannot', async () => {
      const { instance, chosen } = harness();
      await instance.prepareModel('desk-1', { level: 'max' });
      await instance.prepareModel('desk-1', { level: null });
      expect(chosen.get('desk-1')).toEqual({ reasoning_effort: 'high' });
      expect(await instance.request(req('models.list', { sessionKey: 'desk-1' }))).toMatchObject({ thinkingLevel: 'high' });

      // Known only once dsh has created a conversation for Clawket.
      instance.store.catalog = OPTIONS.map(option => ({ ...option, currentValue: undefined }));
      await instance.prepareModel('desk-1', { level: 'max' });
      await expect(instance.prepareModel('desk-1', { model: 'deepseek-v4-pro', level: null })).rejects.toThrow(/has not reported its usual thinking level/);
      expect(chosen.get('desk-1')).toEqual({ reasoning_effort: 'max' });
      await instance.stop();
    });

    it('refuses what dsh does not offer, a conversation another process holds and an unknown one', async () => {
      const { instance, fake, chosen } = harness();
      const { key } = await instance.request(req('sessions.create')) as { key: string };
      for (const target of [key, 'desk-1']) {
        await expect(instance.prepareModel(target, { model: 'unknown' })).rejects.toThrow(/model is not available/);
        await expect(instance.prepareModel(target, { level: 'xhigh' })).rejects.toThrow(/thinking level is not available/);
        // Half a choice would send the next message on a model the caller still shows as refused.
        await expect(instance.prepareModel(target, { model: 'deepseek-v4-pro', level: 'xhigh' })).rejects.toThrow(/thinking level is not available/);
        await expect(instance.prepareModel(target, { model: 'unknown', level: 'max' })).rejects.toThrow(/model is not available/);
        expect(instance.store.record(target)).not.toHaveProperty('model');
        expect(instance.store.record(target)).not.toHaveProperty('effort');
      }
      expect(chosen.size).toBe(0);
      await until(() => fake.calls.some(call => call.method === 'session/close'));
      fake.hold('desk-1');
      await expect(instance.prepareModel('desk-1', { level: 'max' })).rejects.toThrow(/open in DeepSeek Harness on the computer/);
      await expect(instance.prepareModel('missing', { level: 'max' })).rejects.toThrow(/Unknown DeepSeek Harness conversation/);
      await instance.stop();
    });
  });

  it('turns provider failures into fixed messages', () => {
    expect(dshPromptFailure(new Error('401 Unauthorized: invalid api key'))).toMatch(/sign-in/);
    expect(dshPromptFailure(new Error('stack trace with secrets'))).toBe('DeepSeek Harness could not finish this reply. Check the computer, then send again.');
  });
});
