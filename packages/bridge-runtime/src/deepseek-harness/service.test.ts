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
    lockHolders: async () => new Set(), acp: () => new AcpConnection({ executable: '/bin/dsh', spawnProcess: () => fake.child as unknown as ChildProcessWithoutNullStreams }),
    ...extra });
  instance.on('update', update => updates.push(update));
  return { instance, fake, updates };
}
const req = (method: string, params?: Record<string, unknown>) => ({ type: 'req' as const, id: `r-${Math.random()}`, method, ...(params ? { params } : {}) });
const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5)); expect(check()).toBe(true); };

describe('DshService', () => {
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

  it('turns provider failures into fixed messages', () => {
    expect(dshPromptFailure(new Error('401 Unauthorized: invalid api key'))).toMatch(/sign-in/);
    expect(dshPromptFailure(new Error('stack trace with secrets'))).toBe('DeepSeek Harness could not finish this reply. Check the computer, then send again.');
  });
});
