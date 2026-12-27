import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const mock = vi.hoisted(() => ({ instances: [] as any[], request: vi.fn(), respond: vi.fn(), refuse: vi.fn() }));
// Whether a history is complete is the subject of `history-index.test.ts` and `history-head.test.ts`; here it always is.
vi.mock('./history-index.js', async importOriginal => ({ ...await importOriginal<typeof import('./history-index.js')>(), indexedHistory: async () => ({ newest: true, earlier: true }) }));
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
// The entry the engine imports: what is missing there does not exist for it.
import { CodexService, requestSession, sessionOwner, type CodexElicitation, type CodexOptions } from '../engine.js';
import { DesktopIpc } from './desktop-ipc.js';
import { CodexRpcError } from './rpc.js';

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
  const threadId = service.nativeRef(key)!.nativeId, turnId = `turn-${threadId}`;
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
    if (method === 'thread/read') return { thread: { id: params.threadId, cwd: project, path: join(root, `rollout-${params.threadId}.jsonl`) } };
    if (method === 'turn/start') return { turn: { id: `turn-${params.threadId}` } };
    if (method === 'thread/turns/list' || method === 'thread/items/list' || method === 'model/list') return { data: [] };
    return {};
  });
  await open();
});
afterEach(async () => { vi.useRealTimers(); await service.stop(); rmSync(root, { recursive: true, force: true }); });

it('shares project lookups within a catalog only and preserves independent rows and project names', async () => {
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  writeFileSync(join(root, 'codex-home', '.codex-global-state.json'), JSON.stringify({
    'electron-saved-workspace-roots': [cwd], 'electron-workspace-root-labels': { [cwd]: 'Shared project' },
  }));
  threads = Array.from({ length: 40 }, (_, i) => thread(i, { cwd }));
  const rows = await service.engineSessions();
  expect(rows).toHaveLength(40);
  expect(rows.every(row => row.project?.available && row.project.name === 'Shared project')).toBe(true);
  expect(rows[0].project).not.toBe(rows[1].project);
  renameSync(cwd, join(root, 'gone'));
  expect((await service.engineSessions()).every(row => row.project?.available === false)).toBe(true);
  answers['thread/list'] = () => ({ data: threads });
  const archived = await request('sessions.archived');
  expect(archived).toHaveLength(40);
  expect(archived[0].project).toMatchObject({ available: false, name: 'Shared project' });
});

describe('a yes-or-no question from a tool', () => {
  it('reaches the listener, and an allowed app stays allowed for this conversation only', async () => {
    const run = await running();
    ask(run, 7);
    expect(asked).toEqual([{ id: expect.any(String), key: run.key, serverName: 'node_repl', app: 'com.example.notes', message: 'Allow Computer Use to use "Notes"?' }]);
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
      { id: expect.any(String), key: run.key, serverName: 'node_repl', message: 'Run JavaScript?', detail: JSON.stringify({ code, app: 'demo' }) },
      { id: expect.any(String), key: run.key, serverName: 'node_repl', app: 'com.example.notes', message: expect.any(String), detail: '{"text":"typed"}' },
    ]);
    expect(mock.refuse.mock.calls).toEqual([[3], [4]]);
  });
  // Both as computer use sends them: on Windows the request looks like one for an app.
  it.each([
    ['Windows', { app: 'computer-audio' }, { detail: '{"app":"computer-audio"}' }],
    ['macOS', {}, {}],
  ])('never takes recording the sound of a %s computer for an app, and allows it one time', async (_name, tool_params, shown) => {
    const run = await running(), message = 'Allow Computer Use to record computer audio?';
    ask(run, 1, { message, _meta: { ...meta, persist: ['session'], riskLevel: 'high', tool_name: 'start_audio_recording', tool_params } });
    expect(asked).toEqual([{ id: expect.any(String), key: run.key, serverName: 'node_repl', message, highRisk: true, ...shown }]);
    service.answerElicitation(asked[0].id, true);
    expect(mock.respond.mock.calls).toEqual([[1, { action: 'accept', content: {}, _meta: null }]]);
  });
  it('recognises that recording by either of its two marks', async () => {
    const run = await running();
    ask(run, 1, { _meta: { ...meta, tool_params: { app: 'computer-audio' } } }); ask(run, 2, { _meta: { ...meta, tool_name: 'start_audio_recording' } });
    expect(asked.map(({ app }) => app)).toEqual([undefined, undefined]);
  });
  it('passes on who asks, the warning and the risk', async () => {
    const run = await running(), subtitle = 'Terminal can run any command.';
    ask(run, 1, { _meta: { ...meta, riskLevel: 'high', subtitle } });
    ask(run, 2, { serverName: 'my-server', message: 'Delete 3 files?', _meta: null });
    ask(run, 3, { _meta: { ...meta, riskLevel: 'low', subtitle: null } });
    expect(asked).toEqual([
      { id: expect.any(String), key: run.key, serverName: 'node_repl', app: 'com.example.notes', message: expect.any(String), subtitle, highRisk: true },
      { id: expect.any(String), key: run.key, serverName: 'my-server', message: 'Delete 3 files?' },
      { id: expect.any(String), key: run.key, serverName: 'node_repl', app: 'com.example.notes', message: expect.any(String) },
    ]);
    // Message and warning are shown together, so together they have to fit.
    const half = 'x'.repeat(70_000); ask(run, 4, { message: half, _meta: { ...meta, subtitle: half } });
    expect(asked).toHaveLength(3); expect(mock.refuse.mock.calls).toEqual([[4]]);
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
    ['nobody named', { serverName: undefined }],
    ['a warning that is no text', { _meta: { ...meta, subtitle: { text: 'Careful' } } }],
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

it('upgrades only settled Codex rows with a materialized thread and never makes an RPC for the mapping', async () => {
  const upgrade = vi.fn(async () => ({ ok: false as const, reason: 'not_ready' as const }));
  await open({ linkUpgrade: { available: () => true, upgrade } });
  const phone = { v: 1, key: 'a'.repeat(43), name: 'Phone', kind: 'phone' };
  const join = () => request('bridge.link.join', phone);
  const run = await running();
  expect(await join()).toEqual({ ok: false, reason: 'limited' });
  run.end();
  await vi.waitFor(() => expect(service.activeRun(run.key)).toBeUndefined());
  mock.request.mockClear();
  await join();
  expect(upgrade).toHaveBeenCalledWith(phone, undefined, [{ key: run.key, nativeId: run.threadId }]);
  expect(mock.request).not.toHaveBeenCalled();
  await request('sessions.create');
  expect(await join()).toEqual({ ok: false, reason: 'limited' });
  expect(upgrade).toHaveBeenCalledTimes(1);
});

describe('what the engine reads', () => {
  it('names the Codex conversation behind a key without importing it', async () => {
    const native = thread(5); threads = [native];
    expect(service.nativeRef(`native:${native.id}`)).toBeUndefined();
    await request('sessions.list');
    expect(service.nativeRef(`native:${native.id}`)).toEqual({ nativeId: native.id, cwd: project });
    const { key } = await request('sessions.create');
    expect(service.nativeRef(key)).toBeUndefined();
    expect(JSON.parse(readFileSync(join(root, 'state', 'sessions.json'), 'utf8')).sessions).toHaveLength(1);
  });
  it('names the active run, with the turn ID guidance needs', async () => {
    const { key } = await request('sessions.create');
    expect(service.activeRun(key)).toBeUndefined();
    const run = await running();
    expect(service.activeRun(run.key)).toEqual({ runId: run.runId, turnId: run.turnId, external: false });
    run.end(); expect(service.activeRun(run.key)).toBeUndefined();
  });
  it('marks a run of another process as external', async () => {
    await open({ heldProbe: 'beforeSend' });
    const native = thread(5), key = `native:${native.id}`; threads = [native]; held.add(native.id);
    answers['thread/turns/list'] = () => ({ data: [{ id: 'theirs', status: 'interrupted', completedAt: null, startedAt: Math.floor(Date.now() / 1000), items: [] }] });
    await request('sessions.list'); await request('chat.history', { sessionKey: key });
    await vi.waitFor(() => expect(service.activeRun(key)).toEqual({ runId: 'desktop:theirs', turnId: 'theirs', external: true }));
    ask({ key, threadId: native.id, turnId: 'theirs' } as Running, 4);
    expect(asked).toEqual([]); expect(mock.refuse.mock.calls).toEqual([[4]]);
  });
  it('pages turns from the newest and tells how each ended', async () => {
    const native = thread(5), key = `native:${native.id}`; threads = [native];
    const said = (text: string, phase?: string) => ({ type: 'agentMessage', id: text, text, phase });
    const rows = [
      { id: 't5', status: 'inProgress', completedAt: null, items: [said('Working')] },
      { id: 't4', status: 'interrupted', completedAt: null, items: [said('Working')] },
      { id: 't3', status: 'interrupted', completedAt: 3, items: [said('Half')] },
      { id: 't2', status: 'failed', completedAt: 2, items: [] },
      { id: 't1', status: 'completed', completedAt: 1, items: [said('Looking', 'commentary'), said('Done.', 'final_answer')] },
    ];
    answers['thread/turns/list'] = ({ limit, cursor }) => {
      const from = Number(cursor ?? 0), next = from + limit;
      return { data: rows.slice(from, next), nextCursor: next < rows.length ? String(next) : null };
    };
    await request('sessions.list'); mock.request.mockClear();
    const first = await service.turns(key, { limit: 3 });
    expect(first).toEqual({ turns: [{ id: 't5', status: 'unfinished' }, { id: 't4', status: 'unfinished' }, { id: 't3', status: 'stopped' }], cursor: '3' });
    expect(await service.turns(key, { limit: 3, cursor: first.cursor })).toEqual({ turns: [{ id: 't2', status: 'failed' }, { id: 't1', status: 'completed', reply: 'Done.' }] });
    expect(mock.request.mock.calls).toEqual([undefined, '3'].map(cursor => ['thread/turns/list', { threadId: native.id, limit: 3, itemsView: 'summary', sortDirection: 'desc', ...(cursor ? { cursor } : {}) }]));
  });
  it('has no turns before the first message, and does not take an unknown key for an empty conversation', async () => {
    const { key } = await request('sessions.create'); mock.request.mockClear();
    expect(await service.turns(key, { limit: 1 })).toEqual({ turns: [] });
    await expect(service.turns('native:gone', { limit: 1 })).rejects.toThrow('Session unavailable');
    expect(mock.request).not.toHaveBeenCalled();
    answers['thread/turns/list'] = () => ({ data: null });
    await expect(service.turns((await running()).key, { limit: 1 })).rejects.toThrow('Invalid native turn list');
  });
  it('reads the defaults of a folder and nothing else of its configuration', async () => {
    answers['config/read'] = () => ({ config: { model: 'gpt', model_provider: 'custom', model_reasoning_effort: 'high', service_tier: 'priority',
      mcp_servers: { private: { command: 'private', env: { TOKEN: 'private' } } } } });
    expect(await service.readConfig(project)).toEqual({ model: 'gpt', provider: 'custom', effort: 'high', speed: 'fast' });
    expect(called('config/read')).toEqual([['config/read', { includeLayers: false, cwd: project }]]);
    answers['config/read'] = () => ({ config: { model: null, service_tier: 'ultrafast' } });
    expect(await service.readConfig(project)).toEqual({ speed: 'ultrafast' });
    answers['config/read'] = () => ({});
    await expect(service.readConfig(project)).rejects.toThrow('Invalid native configuration');
  });
  it('describes the models, with speeds only where the provider honours them', async () => {
    answers['model/list'] = () => ({ data: [
      { model: 'big', displayName: 'Big', description: 'For hard work', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }],
        serviceTiers: [{ id: 'priority', name: 'Fast', description: '1.5x speed' }, { id: 'ultrafast', name: 'Ultrafast', description: '3x speed' }] },
      { model: 'small', displayName: '' }, { model: 'hidden', hidden: true },
    ] });
    const small = { id: 'small', name: 'small', isDefault: false, efforts: [], speeds: [] };
    const big = { id: 'big', name: 'Big', description: 'For hard work', isDefault: true, efforts: ['low', 'medium'], defaultEffort: 'medium' };
    expect(await service.modelCatalog()).toEqual([{ ...big, speeds: [{ id: 'fast', description: '1.5x speed' }, { id: 'ultrafast', description: '3x speed' }] }, small]);
    expect(await service.modelCatalog('custom')).toEqual([{ ...big, speeds: [] }, small]);
  });
  it('starts a conversation in a folder the user added', async () => {
    const folder = join(root, 'added'); mkdirSync(folder); symlinkSync(folder, join(root, 'link'), 'junction');
    const added = service.addProject(join(root, 'link'));
    expect(added).toMatchObject({ name: 'added', path: folder, available: true });
    const created = await request('sessions.create', { projectId: added.id });
    expect(created.project).toMatchObject({ id: added.id, path: folder });
    expect(() => service.addProject(join(root, 'missing'))).toThrow('unavailable');
    expect(() => service.addProject('added')).toThrow('Invalid Codex working directory');
    await open({ device: false, directory: join(root, 'project-only') });
    expect(() => service.addProject(folder)).toThrow('Project browsing is unavailable');
  });
  it('stamps the stored history: the same until native writes, compresses or continues it elsewhere', async () => {
    const id = randomUUID(), key = `native:${id}`, first = join(root, `rollout-2026-01-01T00-00-00-${id}.jsonl`);
    writeFileSync(first, 'one\n'); threads = [{ ...thread(5), id, path: first }];
    await request('sessions.list');
    const stamps = [service.historyStamp(key)];
    expect(stamps[0]).toEqual(expect.any(String)); expect(service.historyStamp(key)).toBe(stamps[0]);
    appendFileSync(first, 'two\n'); stamps.push(service.historyStamp(key));
    renameSync(first, `${first}.zst`); stamps.push(service.historyStamp(key));
    const next = first.replace('.jsonl', `_${randomUUID()}.jsonl`); writeFileSync(next, 'one\ntwo\n'); threads = [{ ...threads[0], path: next }];
    await request('sessions.list'); stamps.push(service.historyStamp(key));
    expect(stamps.every(stamp => typeof stamp === 'string')).toBe(true); expect(new Set(stamps).size).toBe(4);
    rmSync(next); expect(service.historyStamp(key)).toBeUndefined();
    // A path that is not this conversation's file proves nothing about it.
    threads = [{ ...threads[0], path: join(project, 'notes.jsonl') }]; writeFileSync(threads[0].path, '');
    await request('sessions.list'); expect(service.historyStamp(key)).toBeUndefined();
  });
  it('gives no stamp from the start of a run until a list read after it, which alone names the file it ended in', async () => {
    const run = await running(), file = (segment = '') => join(root, `rollout-2026-01-01T00-00-00-${run.threadId}${segment}.jsonl`);
    const first = file(), next = file(`_${randomUUID()}`), before = { ...thread(5), id: run.threadId, path: first };
    writeFileSync(first, 'one\n'); threads = [before];
    await request('sessions.list'); expect(service.historyStamp(run.key)).toBeUndefined();
    // A list read begun during the run and answered after it still names the old file, which did not change.
    let answer: (() => void) | undefined;
    answers['thread/list'] = () => new Promise(resolve => { answer = () => resolve({ data: [before] }); });
    const late = request('sessions.list'); await vi.waitFor(() => expect(answer).toBeDefined());
    writeFileSync(next, 'one\ntwo\n'); run.end(); answer!(); await late;
    expect(service.historyStamp(run.key)).toBeUndefined();
    delete answers['thread/list']; threads = [{ ...before, updatedAt: 6, path: next }];
    await request('sessions.list'); expect(service.historyStamp(run.key)).toContain(basename(next));
  });
});

describe('the size of the index', () => {
  const stored = () => JSON.parse(readFileSync(join(root, 'state', 'sessions.json'), 'utf8')).sessions as any[];
  const rename = (id: string) => request('sessions.rename', { sessionKey: `native:${id}`, title: 'Opened' });
  it('forgets the oldest conversation that was only opened, and brings it back under the same key', async () => {
    await open({ maxRecords: 3 });
    const old = thread(10), older = thread(5), recent = thread(20); threads = [recent, old, older];
    await request('sessions.list');
    for (const row of [recent, older, old]) await rename(row.id);
    const { key } = await request('sessions.create');
    expect(stored().map(row => row.id)).toEqual([`native:${recent.id}`, `native:${old.id}`, key]);
    expect((await request('sessions.list')).filter((row: any) => row.key === `native:${older.id}`)).toHaveLength(1);
    await rename(older.id);
    expect(stored().map(row => row.id)).toEqual([`native:${recent.id}`, key, `native:${older.id}`]);
    await open({ maxRecords: 3 });
    expect((await request('sessions.list')).map((row: any) => row.key)).toContain(key);
  });
  it('never forgets what only the index knows, and then refuses', async () => {
    await open({ maxRecords: 2 });
    const sent = thread(1), gone = thread(2); threads = [sent, gone];
    await request('sessions.list'); await rename(gone.id);
    await request('chat.send', { sessionKey: `native:${sent.id}`, text: 'hello', idempotencyKey: 'receipt' });
    rpc().emit('notification', { method: 'turn/completed', params: { threadId: sent.id, turn: { id: `turn-${sent.id}`, status: 'completed' } } });
    // After a restart nothing is loaded, so only the receipt protects the first one.
    await open({ maxRecords: 2 }); threads = [sent]; await request('sessions.list');
    await expect(request('sessions.create')).rejects.toThrow('Project session limit reached');
    expect(await request('chat.promptStatus', { sessionKey: `native:${sent.id}`, idempotencyKey: 'receipt' })).toMatchObject({ status: 'recorded' });
    expect(stored()).toHaveLength(2);
  });
  it('has room for a copy before Codex makes it', async () => {
    await open({ maxRecords: 1 });
    const native = thread(1); threads = [native]; await request('sessions.list');
    const { key } = await request('sessions.create');
    await expect(request('sessions.create', { fromSession: `native:${native.id}` })).rejects.toThrow('Project session limit reached');
    expect(called('thread/fork')).toEqual([]);
    expect(stored().map(row => row.id)).toEqual([key]);
  });
  /** A conversation that fills an index of one, oldest and only. */
  const only = async (more: object = {}, options: Partial<CodexOptions> = {}) => {
    const native = thread(5), key = `native:${native.id}`; threads = [native];
    await service.stop();
    writeFileSync(join(root, 'state', 'sessions.json'), JSON.stringify({ project, sessions: [{ id: key, native: true, threadId: native.id, cwd: project, title: native.name, created: 1, activity: 5000, keys: {}, ...more }] }));
    await open({ maxRecords: 1, heldProbe: 'beforeSend', ...options }); await request('sessions.list');
    return { native, key, kept: async () => {
      const outcome = await request('sessions.create').then(() => 'forgotten', (error: Error) => error.message);
      return outcome === 'Project session limit reached' && stored().map(row => row.id).join() === key ? 'kept' : outcome;
    } };
  };
  it.each<[string, object, string]>([
    ['nothing', {}, 'forgotten'],
    ['a prompt receipt', { keys: { sent: { hash: 'hash', runId: 'run' } } }, 'kept'],
    ['a queue receipt', { queueReceipts: { sent: { hash: 'hash', status: 'unknown' } } }, 'kept'],
    ['a speed choice', { speedPreference: { serviceTier: 'priority', provider: 'openai' } }, 'kept'],
    ['unconfirmed permissions', { permissionsUnconfirmed: true }, 'kept'],
  ])('with %s in its record, a conversation is dealt with accordingly', async (_name, more, outcome) => {
    const { key, kept } = await only(more);
    expect(service.unconfirmedSessions()).toEqual('permissionsUnconfirmed' in more ? [key] : []);
    expect(await kept()).toBe(outcome);
  });
  it('keeps a conversation while a send is being prepared', async () => {
    const { key, kept } = await only();
    let answer: (() => void) | undefined;
    answers['thread/resume'] = ({ threadId }) => new Promise(resolve => { answer = () => resolve({ ...settings(), thread: { id: threadId, cwd: project } }); });
    const sent = request('chat.send', { sessionKey: key, text: 'hello', idempotencyKey: 'slow' });
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(await kept()).toBe('kept');
    answer!(); expect((await sent).runId).toEqual(expect.any(String));
  });
  it('keeps a conversation native has loaded, also when the shared record of it cannot be written', async () => {
    const { native, key, kept } = await only(), owners = join(homedir(), '.clawket', 'codex', 'session-owners');
    mkdirSync(owners, { recursive: true }); writeFileSync(join(owners, createHash('sha256').update(native.id).digest('hex')), 'not a directory');
    // Refused after loading it and before anything is recorded.
    await expect(request('chat.send', { sessionKey: key, text: 'hello', idempotencyKey: 'level', thinkingLevel: 'unknown' })).rejects.toThrow('reasoning level');
    expect(sessionOwner('codex', native.id)).toBeUndefined();
    expect(await kept()).toBe('kept');
  });
  it('keeps a conversation the desktop app is running', async () => {
    const desktop = new DesktopIpc(), { native, key, kept } = await only({}, { desktop });
    desktop.emit('snapshot', native.id, { state: { turns: [{ turnId: 'theirs', status: 'inProgress', items: [] }], requests: [] }, source: 'desktop', fresh: true });
    expect(service.activeRun(key)).toMatchObject({ turnId: 'theirs' });
    expect(await kept()).toBe('kept');
  });
  it('keeps a conversation somebody is reading, and forgets it a while after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { key, kept } = await only();
    answers['thread/turns/list'] = () => ({ data: [{ id: 'done', status: 'completed', completedAt: 2, items: [] }] });
    await request('chat.history', { sessionKey: key }); await vi.advanceTimersByTimeAsync(10);
    expect(await kept()).toBe('kept');
    await vi.advanceTimersByTimeAsync(65_000);
    expect(await kept()).toBe('forgotten');
  });
  it('keeps a conversation native may have loaded after an unknown outcome, so that it can still be left for another process', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const { native, key, kept } = await only();
    answers['thread/resume'] = () => { throw new CodexRpcError('Codex request timed out', 'uncertain'); };
    await expect(request('chat.send', { sessionKey: key, text: 'hello', idempotencyKey: 'unknown' })).rejects.toThrow('timed out');
    expect(await kept()).toBe('kept');
    const withdraw = requestSession('codex', native.id);
    try {
      await vi.advanceTimersByTimeAsync(3_000);
      expect(called('thread/unsubscribe')).toEqual([['thread/unsubscribe', { threadId: native.id }]]);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(sessionOwner('codex', native.id)).toBeUndefined();
      expect(await kept()).toBe('forgotten');
    } finally { withdraw(); }
  });
  it('stays at 1000 without the option, where a full index refuses', async () => {
    const native = Array.from({ length: 1000 }, (_, index) => thread(index + 1));
    await service.stop();
    writeFileSync(join(root, 'state', 'sessions.json'), JSON.stringify({ project, sessions: native.map(row => ({ id: `native:${row.id}`, native: true, threadId: row.id, cwd: project, title: row.name, created: 1, activity: row.updatedAt, keys: {} })) }));
    await open(); threads = [...native, thread(2000)]; await request('sessions.list');
    await expect(request('sessions.create')).rejects.toThrow('Project session limit reached');
    await expect(rename(threads[1000].id)).rejects.toThrow('Conversation index limit reached');
    expect(stored()).toHaveLength(1000);
    await open({ maxRecords: 1001 }); await request('sessions.create'); expect(stored()).toHaveLength(1001);
    await service.stop(); expect(() => new CodexService({ project, directory: join(root, 'state'), device: true })).toThrow('Invalid Codex session index');
  });
});

describe('when to find out who holds a conversation', () => {
  const blocked = (key: string) => updates.filter(update => update.type === 'session_info_update' && update.session.key === key).at(-1)?.session.continuationBlockedReason;
  const opened = async (options: Partial<CodexOptions>) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    await open(options);
    const native = thread(5), key = `native:${native.id}`; threads = [native];
    answers['thread/turns/list'] = () => ({ data: [{ id: 'done', status: 'completed', completedAt: 2, items: [] }] });
    await request('sessions.list'); await request('chat.history', { sessionKey: key }); await vi.advanceTimersByTimeAsync(10);
    return { native, key };
  };
  it('asks as soon as a conversation is opened by default', async () => {
    await opened({}); expect(called('thread/resume')).toHaveLength(1);
  });
  it('opens without loading the conversation, learns it from the refused send, and asks again on opening until it is free', async () => {
    const { native, key } = await opened({ heldProbe: 'beforeSend' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(called('thread/resume')).toHaveLength(0);
    held.add(native.id);
    await expect(request('chat.send', { sessionKey: key, text: 'hello', idempotencyKey: 'refused' })).rejects.toMatchObject({ outcome: 'rejected', code: 'native_writer_busy' });
    expect(called('turn/start')).toHaveLength(0); expect(blocked(key)).toBe('in_use');
    expect(await request('chat.promptStatus', { sessionKey: key, idempotencyKey: 'refused' })).toMatchObject({ status: 'unknown' });
    held.clear(); await vi.advanceTimersByTimeAsync(3_000);
    await request('chat.history', { sessionKey: key });
    expect(blocked(key)).toBeUndefined();
    expect((await request('chat.send', { sessionKey: key, text: 'hello', idempotencyKey: 'again' })).runId).toEqual(expect.any(String));
  });
});
