import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const mock = vi.hoisted(() => ({ instances: [] as any[], request: vi.fn(), respond: vi.fn(), refuse: vi.fn() }));
vi.mock('./resume-settings.js', async importOriginal => ({ ...await importOriginal<typeof import('./resume-settings.js')>(), nativeResumeSpeed: async () => ({ kind: 'absent' }) }));
vi.mock('./rpc.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./rpc.js')>();
  const { EventEmitter } = await import('node:events');
  return { ...actual, CodexRpc: class extends EventEmitter {
    constructor() { super(); mock.instances.push(this); }
    nativeVersion = '0.171.0-alpha.13';
    request = mock.request; respond = mock.respond; refuse = mock.refuse;
    async stop() { this.emit('closed'); }
  } };
});
vi.mock('./desktop-ipc.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./desktop-ipc.js')>();
  const { EventEmitter } = await import('node:events');
  const unavailable = () => new actual.DesktopIpcError('uncertain', 'Broker unavailable', 'broker-unavailable');
  return { ...actual, DesktopIpc: class extends EventEmitter {
    ready = false; snapshots = new Map(); handler: unknown;
    async connect() { throw unavailable(); } async request() { throw unavailable(); }
    follow() {} stop() {} broadcast() {} observe() { return true; } unobserve() {} isObservationOnly() { return false; }
  } };
});
import { CodexService, type CodexOptions } from './service.js';
import { CodexRpcError } from './rpc.js';
import type { CodexElicitation } from './elicitation.js';

let root: string, project: string, service: CodexService, updates: any[], asked: CodexElicitation[];
/** Native conversations by ID, as `thread/list` reports them. */
let threads: any[];
/** Conversations another process holds. */
let held: Set<string>;
let answers: Record<string, (params: any) => unknown>;
const settings = () => ({ cwd: project, model: 'gpt', modelProvider: 'openai', effort: null, reasoningEffort: null, serviceTier: null,
  approvalPolicy: 'on-request', approvalsReviewer: 'user', activePermissionProfile: { id: ':workspace', extends: null },
  sandbox: { type: 'workspaceWrite', writableRoots: [project], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
  collaborationMode: { mode: 'default', settings: { model: 'gpt', reasoning_effort: null, developer_instructions: null } } });
const request = (method: string, params: Record<string, unknown> = {}) => service.request({ type: 'req', id: randomUUID(), method, params }) as Promise<any>;
const called = (method: string) => mock.request.mock.calls.filter(([name]) => name === method);
const rpc = () => mock.instances.at(-1);
const thread = (updatedAt: number, more: object = {}) => ({ id: randomUUID(), cwd: project, createdAt: 1, updatedAt, modelProvider: 'openai', name: `Task ${updatedAt}`, ...more });
async function open(options: Partial<CodexOptions> = {}, listen = true) {
  await service?.stop();
  service = new CodexService({ project, directory: join(root, 'state'), device: true, env: { ...process.env, CODEX_HOME: join(root, 'codex-home') }, ...options });
  updates = []; asked = [];
  service.on('update', update => updates.push(update));
  if (listen) service.on('elicitation', request => asked.push(request));
}
/** A new conversation with a turn running in this process. */
async function running(name = 'one') {
  const { key } = await request('sessions.create');
  const { runId } = await request('chat.send', { sessionKey: key, text: 'hello', idempotencyKey: `send-${name}` });
  await Promise.resolve();
  const threadId = mock.request.mock.calls.filter(([method]) => method === 'turn/start').at(-1)![1].threadId, turnId = `turn-${threadId}`;
  rpc().emit('notification', { method: 'turn/started', params: { threadId, turn: { id: turnId } } });
  return { key, runId, threadId, turnId,
    end: (status = 'completed') => rpc().emit('notification', { method: 'turn/completed', params: { threadId, turn: { id: turnId, status } } }) };
}
type Running = Awaited<ReturnType<typeof running>>;
const meta = { codex_approval_kind: 'mcp_tool_call', connector_id: 'computer-use', connector_name: 'Computer Use', persist: ['session', 'always'], tool_name: 'get_app_state', tool_params: { app: 'com.example.notes' } };
/** The shape computer use sends for "may I operate this app". */
const ask = (run: Running, id: string | number, params: object = {}) => rpc().emit('request', { id, method: 'mcpServer/elicitation/request', params: {
  threadId: run.threadId, turnId: run.turnId, serverName: 'node_repl', mode: 'form', message: 'Allow Computer Use to use "Notes"?',
  requestedSchema: { type: 'object', properties: {} }, _meta: meta, ...params } });
const settled = () => updates.filter(update => update.type === 'approval_resolved').map(({ approvalId, decision }) => ({ approvalId, decision }));

beforeEach(async () => {
  for (const fn of [mock.request, mock.respond, mock.refuse]) fn.mockReset();
  mock.instances.length = 0; threads = []; held = new Set(); answers = {};
  root = realpathSync(mkdtempSync(join(tmpdir(), 'clawket-codex-hooks-'))); project = join(root, 'project'); mkdirSync(project); mkdirSync(join(root, 'codex-home'));
  mock.request.mockImplementation(async (method: string, params: any = {}) => {
    if (answers[method]) return answers[method](params);
    if (method === 'thread/list') return { data: params.archived ? [] : threads };
    if (method === 'thread/start') return { ...settings(), cwd: params.cwd, thread: { id: randomUUID(), cwd: params.cwd } };
    if (method === 'thread/resume' && held.has(params.threadId)) throw new CodexRpcError('In use', 'rejected', 'native_writer_busy');
    if (method === 'thread/resume') return { ...settings(), thread: { id: params.threadId, cwd: project } };
    if (method === 'thread/read') return { thread: { id: params.threadId, cwd: project } };
    if (method === 'turn/start') return { turn: { id: `turn-${params.threadId}` } };
    if (method === 'thread/turns/list' || method === 'thread/items/list' || method === 'model/list') return { data: [] };
    return {};
  });
  await open();
});
afterEach(async () => { vi.useRealTimers(); await service.stop(); rmSync(root, { recursive: true, force: true }); });

describe('a yes-or-no question from a tool', () => {
  it('reaches the listener, and an allowed app stays allowed for this conversation only', async () => {
    const run = await running();
    ask(run, 7);
    expect(asked).toEqual([{ id: expect.any(String), key: run.key, app: 'com.example.notes', message: 'Allow Computer Use to use "Notes"?' }]);
    expect(mock.refuse).not.toHaveBeenCalled(); expect(mock.respond).not.toHaveBeenCalled();
    service.answerElicitation(asked[0].id, true);
    expect(mock.respond.mock.calls).toEqual([[7, { action: 'accept', content: {}, _meta: { persist: 'session' } }]]);
    expect(settled()).toEqual([{ approvalId: asked[0].id, decision: 'allow-once' }]);
    expect(() => service.answerElicitation(asked[0].id, true)).toThrow('no longer pending');
    run.end();
    expect(mock.respond).toHaveBeenCalledTimes(1);
  });
  it('is declined in the shape native expects', async () => {
    const run = await running();
    ask(run, 'wire'); service.answerElicitation(asked[0].id, false);
    expect(mock.respond.mock.calls).toEqual([['wire', { action: 'decline', content: null, _meta: null }]]);
    expect(settled()).toEqual([{ approvalId: asked[0].id, decision: 'deny' }]);
  });
  it.each([
    ['another tool that offers to remember it', { ...meta, connector_id: 'browser-use', tool_params: { origin: 'https://example.com' } }],
    ['an app request that does not offer to last', { ...meta, persist: 'always' }],
    ['a plain confirmation without metadata', null],
  ])('allows %s one time', async (_name, _meta) => {
    ask(await running(), 1, { _meta }); service.answerElicitation(asked[0].id, true);
    expect(mock.respond.mock.calls).toEqual([[1, { action: 'accept', content: {}, _meta: null }]]);
  });
  it('shows what a tool would be called with, complete', async () => {
    const run = await running(), code = 'x'.repeat(100_000);
    ask(run, 1, { message: 'Run JavaScript?', _meta: { ...meta, connector_id: 'node_repl', tool_params: { code, app: 'demo' } } });
    ask(run, 2, { _meta: { ...meta, tool_params: { app: 'com.example.notes', text: 'typed' } } });
    ask(run, 3, { _meta: { ...meta, tool_params: { code: code + code } } }); ask(run, 4, { message: code + code });
    expect(asked).toEqual([
      { id: expect.any(String), key: run.key, message: 'Run JavaScript?', detail: JSON.stringify({ code, app: 'demo' }) },
      { id: expect.any(String), key: run.key, app: 'com.example.notes', message: expect.any(String), detail: '{"text":"typed"}' },
    ]);
    expect(mock.refuse.mock.calls).toEqual([[3], [4]]);
  });
  it('is declined when the run ends without an answer', async () => {
    const run = await running(), other = await running('two');
    ask(run, 1); ask(other, 2); run.end('interrupted');
    expect(mock.respond.mock.calls).toEqual([[1, { action: 'decline', content: null, _meta: null }]]);
    expect(settled()).toEqual([{ approvalId: asked[0].id, decision: 'expired' }]);
    expect(() => service.answerElicitation(asked[0].id, true)).toThrow('no longer pending');
    service.answerElicitation(asked[1].id, true);
    expect(mock.respond).toHaveBeenLastCalledWith(2, expect.objectContaining({ action: 'accept' }));
  });
  it('is dropped without an answer when native settles it or its process ends', async () => {
    const run = await running();
    ask(run, 1); ask(run, 2);
    rpc().emit('notification', { method: 'serverRequest/resolved', params: { threadId: run.threadId, requestId: 1 } });
    expect(settled()).toEqual([{ approvalId: asked[0].id, decision: 'expired' }]);
    rpc().emit('closed');
    expect(settled()).toEqual(asked.map(({ id }) => ({ approvalId: id, decision: 'expired' })));
    expect(() => service.answerElicitation(asked[1].id, true)).toThrow('no longer pending');
    expect(mock.respond).not.toHaveBeenCalled();
  });
  it('is refused without a listener, as in every released Bridge', async () => {
    await open({}, false);
    ask(await running(), 9);
    expect(mock.refuse.mock.calls).toEqual([[9]]);
    expect(mock.respond).not.toHaveBeenCalled(); expect(settled()).toEqual([]);
  });
  it.each<[string, object]>([
    ['a link to open', { mode: 'url', url: 'https://example.com', requestedSchema: undefined }],
    ['an identity check', { mode: 'openai/userVerification', title: 'Verify' }],
    ['a form of another kind', { mode: 'openai/form' }],
    ['fields to fill in', { requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } }],
    ['no schema', { requestedSchema: undefined }],
    ['a form hidden in the metadata', { _meta: { ...meta, 'openai/elicitation': { requestedSchema: {} } } }],
    ['a sign-in', { _meta: { ...meta, codex_approval_kind: 'browser_auth' } }],
    ['a plugin to install', { _meta: { ...meta, codex_approval_kind: 'tool_suggestion' } }],
    ['nothing said', { message: ' ' }],
    ['another turn', { turnId: 'turn-old' }],
    ['an unknown conversation', { threadId: randomUUID() }],
  ])('is refused when a bare yes would not answer it: %s', async (_name, params) => {
    ask(await running(), 3, params);
    expect(asked).toEqual([]); expect(mock.refuse.mock.calls).toEqual([[3]]);
  });
  it('is taken without a turn ID, but not once the run has ended', async () => {
    const run = await running();
    ask(run, 1, { turnId: null }); expect(asked).toHaveLength(1);
    run.end(); ask(run, 2, { turnId: null });
    expect(asked).toHaveLength(1); expect(mock.refuse.mock.calls).toEqual([[2]]);
  });
  it('shares the limit of 32 open requests with approvals', async () => {
    const run = await running();
    for (let id = 0; id < 33; id++) ask(run, id);
    rpc().emit('request', { id: 'command', method: 'item/commandExecution/requestApproval', params: { threadId: run.threadId, turnId: run.turnId, itemId: 'i', command: 'ls' } });
    expect(asked).toHaveLength(32); expect(mock.refuse.mock.calls).toEqual([[32], ['command']]);
  });
});
