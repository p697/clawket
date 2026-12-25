import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ starts: vi.fn(), send: vi.fn(), close: vi.fn(), roster: vi.fn(), snapshot: vi.fn(), shared: vi.fn(), shownFor: vi.fn(), forget: vi.fn(), list: vi.fn(), history: vi.fn(), info: vi.fn(), fork: vi.fn(), questions: vi.fn(), interrupt: vi.fn() }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ listSessions: mocks.list, getSessionMessages: mocks.history, getSessionInfo: mocks.info, forkSession: mocks.fork }));
vi.mock('./saved-projects.js', () => ({ savedClaudeProjects: async () => [] }));
// `roster` is what the computer would answer now. Each read is its own mock, so a test can give lists an older answer than decisions.
vi.mock('./owners.js', () => ({ ClaudeOwners: class { snapshot = mocks.snapshot; shared = mocks.shared; shownFor = mocks.shownFor; forget = mocks.forget; } }));
vi.mock('./session.js', () => ({ claudePromptContent: (input: { text: string }) => { if (!input.text.trim()) throw new Error('empty'); },
  ClaudeSession: class extends EventEmitter {
    constructor(options: unknown) { super(); mocks.starts(options, this); }
    activeRun: { runId: string } | undefined;
    settling = false;
    interactions = { questions: mocks.questions, approvals: () => [] };
    currentModel = 'sonnet';
    interrupt = mocks.interrupt;
    start = async () => {};
    models = async () => [{ value: 'sonnet', displayName: 'Sonnet' }];
    close = async () => { mocks.close(); this.activeRun = undefined; };
    send(runId: string, input: unknown) { mocks.send(runId, input); this.activeRun = { runId }; }
  },
}));
import { ClaudeService } from './service.js';
import { requestSession, sessionOwner } from '../session-owner.js';
const services: ClaudeService[] = [], dirs: string[] = [];
const request = (service: ClaudeService, method: string, params?: Record<string, unknown>) => service.request({ type: 'req', id: randomUUID(), method, params });
function fixture(device = false) {
  const project = realpathSync.native(mkdtempSync(join(tmpdir(), 'clawket-claude-service-'))); dirs.push(project);
  const options = { project, directory: join(project, 'state'), executable: '/unused/claude', ownershipDirectory: join(project, 'writers'), device, inspectSignIn: async () => 'unknown' as const };
  const open = () => { const service = new ClaudeService(options); services.push(service); return service; };
  return { project, open, service: open() };
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.questions.mockReturnValue([]); mocks.interrupt.mockResolvedValue(undefined); mocks.list.mockResolvedValue([]); mocks.history.mockResolvedValue([]);
  mocks.roster.mockResolvedValue({ known: true, owners: [] }); mocks.info.mockResolvedValue({}); mocks.send.mockReset();
  for (const read of [mocks.snapshot, mocks.shared, mocks.shownFor]) read.mockReset().mockImplementation(() => mocks.roster());
});
afterEach(async () => { for (const service of services.splice(0)) await service.stop(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
describe('Claude service durable send and ownership boundary', () => {
  it('reads an occupied native conversation model in its own project without resuming or persisting it', async () => {
    const { project, service } = fixture(true); const nativeId = randomUUID();
    const other = join(project, 'other'); mkdirSync(other);
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: other, summary: 'Native', lastModified: 10 }]);
    mocks.history.mockResolvedValue([{ uuid: 'reply', type: 'assistant', message: { model: 'claude-haiku-test', content: [{ type: 'text', text: 'Reply' }] } }]);
    mocks.roster.mockResolvedValue({ known: true, owners: [{ sessionId: nativeId, status: 'idle' }] });
    const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
    expect(await request(service, 'models.list', { sessionKey: row.key })).toMatchObject({ currentModel: 'claude-haiku-test' });
    expect(mocks.starts.mock.calls.every(([options]) => options.key === 'model-catalog' && !options.resume)).toBe(true);
    expect(mocks.starts.mock.calls.at(-1)![0].cwd).toBe(other);
    expect(mocks.history.mock.calls.at(-1)![1]).toEqual({ dir: other });
    expect(mocks.send).not.toHaveBeenCalled();
    expect((service as any).store.records).toEqual([]);
  });

  it('persists observed model metadata without turning it into a launch override on restart', async () => {
    const { service, open } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: 'Hello', idempotencyKey: 'one' });
    const session = mocks.starts.mock.calls.at(-1)![1];
    session.currentModel = 'claude-effective'; session.emit('model', 'claude-effective');
    expect(await request(service, 'models.list', { sessionKey: row.key })).toMatchObject({ currentModel: 'claude-effective' });
    expect(mocks.starts).toHaveBeenCalledTimes(1);
    expect((await request(service, 'sessions.list') as any[])[0].model).toBe('claude-effective');
    expect((service as any).store.records[0]).toMatchObject({ observedModel: 'claude-effective' });
    expect((service as any).store.records[0].model).toBeUndefined();
    await service.stop(); const restarted = open();
    expect((await request(restarted, 'sessions.list') as any[])[0].model).toBe('claude-effective');
    expect(await request(restarted, 'models.list', { sessionKey: row.key })).toMatchObject({ currentModel: 'claude-effective' });
    expect(mocks.starts.mock.calls.at(-1)![0].key).toBe('model-catalog');
    await request(restarted, 'chat.send', { sessionKey: row.key, text: 'Again', idempotencyKey: 'two' });
    expect(mocks.starts.mock.calls.at(-1)![0]).toMatchObject({ key: row.key });
    expect(mocks.starts.mock.calls.at(-1)![0].model).toBeUndefined();
  });

  it('keeps legacy explicit model pins while preferring the current native read over stale metadata', async () => {
    const { service } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    (service as any).store.records[0].model = 'legacy-pin';
    expect(await request(service, 'models.list', { sessionKey: row.key })).toMatchObject({ currentModel: 'legacy-pin' });
    await request(service, 'chat.send', { sessionKey: row.key, text: 'Hello', idempotencyKey: 'one' });
    expect(mocks.starts.mock.calls.at(-1)![0].model).toBe('legacy-pin');
    expect(await request(service, 'models.list', { sessionKey: row.key })).toMatchObject({ currentModel: 'sonnet' });
  });

  it('shows the model of an unused conversation from its folder without starting a process for the conversation', async () => {
    const { service } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    expect(await request(service, 'models.list', { sessionKey: row.key })).toMatchObject({ currentModel: 'sonnet', models: [{ id: 'sonnet' }] });
    expect(mocks.starts.mock.calls.map(([options]) => options.key)).toEqual(['model-catalog']);
    expect((service as any).locks.size).toBe(0);
  });

  it('rejects an unknown scoped model read before starting a catalog probe', async () => {
    const { service } = fixture();
    await expect(request(service, 'models.list', { sessionKey: 'unknown-session' })).rejects.toThrow('Unknown');
    expect(mocks.starts).not.toHaveBeenCalled();
  });

  it('a rename acknowledgement prevents a new sync from reusing a pre-rename multi-row scan', async () => {
    const { service } = fixture();
    const first = await request(service, 'sessions.create', { title: 'Before rename' }) as any;
    const second = await request(service, 'sessions.create', { title: 'Second' }) as any;
    const original = (service as any).descriptor.bind(service);
    let reached!: () => void, release!: () => void, blocked = false;
    const entered = new Promise<void>(resolve => { reached = resolve; });
    const barrier = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(service as any, 'descriptor').mockImplementation(async (...args: any[]) => {
      const value = await original(...args);
      if (args[0].key === second.key && !blocked) { blocked = true; reached(); await barrier; }
      return value;
    });
    const older = request(service, 'sessions.sync') as Promise<any>; await entered;
    await request(service, 'sessions.rename', { sessionKey: first.key, title: 'Confirmed name' });
    const newer = await request(service, 'sessions.sync') as any;
    release();
    const retried = await older;
    for (const response of [newer, retried]) expect(response.sessions.find((row: any) => row.key === first.key).title).toBe('Confirmed name');
  });
  it('negotiates catalog sync without replacing legacy list, and retains the baseline after incomplete native reads', async () => {
    const { service, project } = fixture();
    await request(service, 'sessions.create', { title: 'Owned' });
    const info = { sessionId: randomUUID(), cwd: project, summary: 'Native', lastModified: 1 };
    mocks.list.mockResolvedValue([info]);
    const first = await request(service, 'sessions.sync') as any;
    const base = { epoch: first.epoch, revision: first.revision };
    expect(first).toMatchObject({ kind: 'full', total: 2, nextOffset: null });
    expect(await request(service, 'sessions.list')).toEqual(first.sessions);
    expect(await service.health()).toMatchObject({ sessionCatalogSync: 1 });
    mocks.list.mockRejectedValue(new Error('private native path'));
    await expect(request(service, 'sessions.sync', { base })).rejects.toThrow('Conversation catalog could not be refreshed completely');
    expect(await request(service, 'sessions.sync', { page: { ...base, offset: 0 } })).toEqual(first);
    expect(await request(service, 'sessions.list')).toHaveLength(1);
    const nativeKey = first.sessions.find((session: any) => session.source === 'native').key;
    mocks.list.mockResolvedValue([{ sessionId: info.sessionId, cwd: project }]);
    await expect(request(service, 'sessions.sync', { base })).rejects.toThrow('Conversation catalog could not be refreshed completely');
    expect(await request(service, 'chat.history', { sessionKey: nativeKey })).toMatchObject({ messages: [] });
    mocks.list.mockResolvedValue([info]);
    expect(await request(service, 'sessions.sync', { base })).toEqual({ kind: 'unchanged', ...base });
    mocks.list.mockResolvedValue([]);
    expect(await request(service, 'sessions.sync')).toMatchObject({ kind: 'full', total: 1 });
    await expect(request(service, 'chat.history', { sessionKey: nativeKey })).rejects.toThrow('Unknown');
  });
  it('rejects truncated Claude discovery for sync while preserving legacy partial listing', async () => {
    const { service, project } = fixture();
    const rows = Array.from({ length: 100 }, () => ({ sessionId: randomUUID(), cwd: project, summary: 'Native', lastModified: 1 }));
    mocks.list.mockResolvedValue(rows);
    await expect(request(service, 'sessions.sync')).rejects.toThrow('Conversation catalog could not be refreshed completely');
    expect(await request(service, 'sessions.list')).toHaveLength(100);
  });
  it.each([false, true])('syncs native and owned history despite an SDK row without cwd, without starting a writer (device=%s)', async device => {
    const { service, project } = fixture(device);
    await request(service, 'sessions.create', { title: 'Owned' });
    const native = { sessionId: randomUUID(), cwd: project, summary: 'Native', lastModified: 1 };
    mocks.list.mockResolvedValue([native, { sessionId: randomUUID(), summary: 'Unscoped', lastModified: 2 }]);
    const first = await request(service, 'sessions.sync') as any;
    expect(first).toMatchObject({ kind: 'full', total: 2, nextOffset: null });
    expect(first.sessions.map((session: any) => session.title)).toEqual(['Owned', 'Native']);
    expect(await request(service, 'sessions.list')).toEqual(first.sessions);
    const base = { epoch: first.epoch, revision: first.revision };
    expect(await request(service, 'sessions.sync', { base })).toEqual({ kind: 'unchanged', ...base });
    const nativeKey = first.sessions.find((session: any) => session.source === 'native').key;
    expect(await request(service, 'chat.history', { sessionKey: nativeKey })).toMatchObject({ messages: [] });
    mocks.list.mockResolvedValue([{ sessionId: native.sessionId, summary: 'Native', lastModified: 2 }]);
    const next = await request(service, 'sessions.sync') as any;
    expect(next).toMatchObject({ kind: 'full', total: 1 });
    await expect(request(service, 'chat.history', { sessionKey: nativeKey })).rejects.toThrow('Unknown');
    // The last frozen page remains intact; no global/project fallback gains write authority.
    expect(await request(service, 'sessions.sync', { page: { ...base, offset: 0 } })).toEqual(first);
    expect(mocks.starts).not.toHaveBeenCalled(); expect(mocks.send).not.toHaveBeenCalled();
  });
  it('looks up durable receipts after restart without native discovery, owner takeover or replay', async () => {
    const { service, open } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    const input = { sessionKey: row.key, text: 'receipt', idempotencyKey: '__proto__' };
    expect(await request(service, 'chat.promptStatus', input)).toEqual({ status: 'unknown' });
    expect(mocks.starts).not.toHaveBeenCalled();
    const sent = await request(service, 'chat.send', input) as { runId: string };
    await service.stop();
    const restarted = open(); vi.clearAllMocks();
    expect(await request(restarted, 'chat.promptStatus', input)).toEqual({ status: 'recorded', runId: sent.runId });
    expect(await request(restarted, 'chat.promptStatus', { ...input, sessionKey: 'other' })).toEqual({ status: 'unknown' });
    expect(await request(restarted, 'chat.promptStatus', { ...input, idempotencyKey: 'constructor' })).toEqual({ status: 'unknown' });
    await expect(request(restarted, 'chat.promptStatus', { ...input, idempotencyKey: '' })).rejects.toThrow('Invalid');
    expect(mocks.starts).not.toHaveBeenCalled(); expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled(); expect(mocks.roster).not.toHaveBeenCalled();
  });
  it('shows the accepted user message, then the completed assistant reply without persisting transcript text', async () => {
    const { service } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: '## Question', idempotencyKey: 'preview' });
    expect((await request(service, 'sessions.list') as any[])[0].preview).toBe('Question');
    const session = mocks.starts.mock.calls.at(-1)![1] as EventEmitter;
    session.emit('settled', { text: '**Latest reply**', timestampMs: 1234 });
    expect((await request(service, 'sessions.list') as any[])[0]).toMatchObject({ preview: 'Latest reply', lastActivityAt: 1234 });
  });
  it('waits for a reply that has just ended to reach the transcript before answering a history read', async () => {
    const { service } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    const sent = await request(service, 'chat.send', { sessionKey: row.key, text: 'Hello', idempotencyKey: 'hello' }) as { runId: string };
    const session = mocks.starts.mock.calls.at(-1)![1] as EventEmitter & { activeRun?: unknown; settlingMessageId?: string };
    session.activeRun = undefined; session.settlingMessageId = sent.runId;
    const asked = { uuid: sent.runId, type: 'user', message: { content: 'Hello' } };
    mocks.history.mockResolvedValueOnce([asked]).mockResolvedValueOnce([asked]).mockResolvedValue([asked, { uuid: 'reply', type: 'assistant', message: { content: 'Hi' } }]);
    const history = await request(service, 'chat.history', { sessionKey: row.key }) as any;
    expect(history.messages.map((message: any) => message.role)).toEqual(['user', 'assistant']);
    expect(mocks.history).toHaveBeenCalledTimes(3);
    // A reply that never arrives does not hold the read for long, and an ordinary read is not delayed at all.
    mocks.history.mockReset(); mocks.history.mockResolvedValue([asked]);
    const started = Date.now();
    expect(((await request(service, 'chat.history', { sessionKey: row.key })) as any).messages).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1_500); expect(mocks.history).toHaveBeenCalledTimes(9);
    session.settlingMessageId = undefined; mocks.history.mockClear();
    await request(service, 'chat.history', { sessionKey: row.key });
    expect(mocks.history).toHaveBeenCalledTimes(1);
  });
  it('clears the ephemeral preview when a Bridge-owned conversation is reset', async () => {
    const { service } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: 'Before reset', idempotencyKey: 'reset-preview' });
    const session = mocks.starts.mock.calls.at(-1)![1] as EventEmitter & { activeRun?: unknown };
    session.activeRun = undefined;
    session.emit('settled', { text: 'Old reply', timestampMs: Date.now() });
    await request(service, 'sessions.reset', { sessionKey: row.key });
    expect((await request(service, 'sessions.list') as any[])[0].preview).toBeUndefined();
  });
  it('restores an owned conversation preview from native history after Bridge restart', async () => {
    const { service, open } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: 'Old question', idempotencyKey: 'restart-preview' });
    await service.stop();
    mocks.history.mockResolvedValue([{ uuid: 'reply', type: 'assistant', timestamp: '2026-09-27T10:01:00.000Z',
      message: { content: [{ type: 'text', text: 'Recovered answer' }] } }]);
    const restarted = open();
    expect((await request(restarted, 'sessions.list') as any[])[0])
      .toMatchObject({ preview: 'Recovered answer', lastActivityAt: Date.parse('2026-09-27T10:01:00.000Z') });
    await request(restarted, 'sessions.list');
    expect(mocks.history).toHaveBeenCalledTimes(1);
  });
  it('does not create an empty conversation when connecting or reading model choices', async () => {
    const { service } = fixture(); await service.health(); await request(service, 'models.list');
    expect(await request(service, 'sessions.list')).toEqual([]);
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });
  it('persists acceptance before sending and retries the same input without another model call, including restart', async () => {
    const { service, open } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    const input = { sessionKey: row.key, text: 'remember', idempotencyKey: 'message-once' };
    const first = await request(service, 'chat.send', input);
    expect(await request(service, 'chat.send', input)).toEqual(first);
    await expect(request(service, 'chat.send', { ...input, text: 'changed' })).rejects.toThrow('different content');
    await service.stop(); const restarted = open();
    expect(await request(restarted, 'chat.send', input)).toEqual(first);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it('keeps uncertain acceptance after a native send error instead of silently executing twice', async () => {
    const { service } = fixture(); const row = await request(service, 'sessions.create') as { key: string };
    const input = { sessionKey: row.key, text: 'work', idempotencyKey: 'uncertain' };
    mocks.send.mockImplementationOnce(() => { throw new Error('native ended'); });
    await expect(request(service, 'chat.send', input)).rejects.toThrow('native ended');
    await expect(request(service, 'chat.send', input)).resolves.toHaveProperty('runId');
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it('publishes native question attention and clears it after resolution', async () => {
    const { service } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: 'Ask me', idempotencyKey: 'ask' });
    const session = mocks.starts.mock.calls.at(-1)![1] as EventEmitter;
    const updates = vi.fn(); service.on('update', updates);
    session.emit('update', { type: 'question_requested', sessionKey: row.key, question: { id: 'q', kind: 'input', title: 'Answer' } });
    expect((await request(service, 'sessions.list') as any[])[0].attention).toBe('input');
    expect(updates).toHaveBeenCalledWith({ type: 'session_info_update', session: { key: row.key, attention: 'input' } });
    session.emit('update', { type: 'question_resolved', sessionKey: row.key, questionId: 'q' });
    expect((await request(service, 'sessions.list') as any[])[0].attention).toBeNull();
  });

  it('names owned conversations from their first accepted prompt while retaining explicit titles', async () => {
    const { service, open } = fixture();
    const first = await request(service, 'sessions.create') as { key: string };
    const named = await request(service, 'sessions.create', { title: 'My chosen title' }) as { key: string };
    await request(service, 'chat.send', { sessionKey: first.key, text: '  Diagnose the staging build  ', idempotencyKey: 'first-title' });
    await request(service, 'chat.send', { sessionKey: named.key, text: 'Do not replace my title', idempotencyKey: 'named-title' });
    await service.stop();
    const rows = await request(open(), 'sessions.list') as Array<{ key: string; title: string }>;
    expect(rows.find(row => row.key === first.key)?.title).toBe('Diagnose the staging build');
    expect(rows.find(row => row.key === named.key)?.title).toBe('My chosen title');
  });
  it('never resumes an owned transcript while native ownership is unknown or still present', async () => {
    const { service, open } = fixture(); const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: 'first', idempotencyKey: 'first' });
    await service.stop(); const restarted = open(); mocks.roster.mockResolvedValue({ known: false, owners: [] });
    await expect(request(restarted, 'chat.send', { sessionKey: row.key, text: 'next', idempotencyKey: 'next' })).rejects.toThrow('Could not verify');
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it('creates in the explicitly selected discovered project and rejects arbitrary project IDs', async () => {
    const { service } = fixture(true);
    const other = fixture().project;
    mocks.list.mockResolvedValue([{ sessionId: randomUUID(), cwd: other, summary: 'Other project', lastModified: 1 }]);
    const projects = await request(service, 'projects.list') as Array<{ id: string; path: string }>;
    const selected = projects.find(project => project.path === other)!;
    expect(selected).toBeDefined();
    const row = await request(service, 'sessions.create', { projectId: selected.id }) as { project: { path: string } };
    expect(row.project.path).toBe(other);
    await expect(request(service, 'sessions.create', { projectId: '/arbitrary/client/path' })).rejects.toThrow('Unknown Claude project');
  });

  it('imports native history read-only and forks only the discovered source in its original project', async () => {
    const { project, service } = fixture(); const nativeId = randomUUID(), forkId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native work', lastModified: 1 }]); mocks.fork.mockResolvedValue({ sessionId: forkId });
    mocks.roster.mockResolvedValue({ known: true, owners: [{ sessionId: nativeId, status: 'idle' }] });
    const rows = await request(service, 'sessions.list') as { key: string }[];
    await expect(request(service, 'chat.send', { sessionKey: rows[0].key, text: 'write', idempotencyKey: 'bad' })).rejects.toThrow('unavailable for continuation');
    await expect(request(service, 'sessions.create', { fromSession: 'arbitrary-id' })).rejects.toThrow('Unknown');
    const fork = await request(service, 'sessions.create', { fromSession: rows[0].key }) as { source: string; project: { path: string } };
    expect(fork).toMatchObject({ source: 'bridge', project: { path: project } });
    expect(mocks.fork).toHaveBeenCalledWith(nativeId, { dir: project, title: 'Native work' });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('stops a question through native interruption and keeps consent pending until native settlement', async () => {
    const { service } = fixture(); const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: 'Ask me', idempotencyKey: 'question' });
    mocks.questions.mockReturnValue([{ id: 'pending' }]);
    await expect(request(service, 'questions.respond', { sessionKey: row.key, questionId: 'stale', cancelled: true })).rejects.toThrow('no longer pending');
    expect(mocks.interrupt).not.toHaveBeenCalled();
    await request(service, 'questions.respond', { sessionKey: row.key, questionId: 'pending', cancelled: true });
    expect(mocks.interrupt).toHaveBeenCalledWith(mocks.send.mock.calls[0][0]);
    expect(await request(service, 'questions.list', { sessionKey: row.key })).toEqual([{ id: 'pending' }]);
  });

  it('continues a released native session with the same key, native id and cwd, without forking; restart retries do not duplicate', async () => {
    const { project, service, open } = fixture(); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
    const [row] = await request(service, 'sessions.list') as Array<{ key: string; canContinue: boolean }>;
    expect(row.canContinue).toBe(true);
    const input = { sessionKey: row.key, text: 'continue original', idempotencyKey: 'native-once' };
    const sent = await request(service, 'chat.send', input);
    expect(mocks.starts).toHaveBeenLastCalledWith(expect.objectContaining({ key: row.key, cwd: project, resume: nativeId }), expect.anything());
    expect(mocks.fork).not.toHaveBeenCalled();
    expect(await request(service, 'sessions.list')).toEqual([expect.objectContaining({ key: row.key, source: 'native', allowedActions: { rename: false, reset: false, delete: false, pin: true } })]);
    for (const method of ['sessions.rename', 'sessions.reset', 'sessions.delete']) {
      await expect(request(service, method, { sessionKey: row.key, title: 'change' })).rejects.toThrow('Native');
    }
    await service.stop(); const restarted = open();
    expect(await request(restarted, 'chat.send', input)).toEqual(sent);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await request(restarted, 'chat.send', { ...input, idempotencyKey: 'native-two' });
    expect(mocks.starts.mock.calls.at(-1)?.[0].resume).toBe(nativeId);
  });
  it('prefers a newer native reply over the last phone preview without rereading an unchanged transcript', async () => {
    const { project, service } = fixture(); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native title', lastModified: 1 }]);
    mocks.history.mockResolvedValue([{ uuid: 'first', type: 'user', timestamp: '2026-09-27T08:00:00.000Z', message: { content: 'Original' } }]);
    const [row] = await request(service, 'sessions.list') as Array<{ key: string; preview: string }>;
    expect(row.preview).toBe('Original');
    await request(service, 'chat.send', { sessionKey: row.key, text: 'Phone turn', idempotencyKey: 'native-preview' });
    expect((await request(service, 'sessions.list') as any[])[0].preview).toBe('Phone turn');
    const session = mocks.starts.mock.calls.at(-1)![1] as EventEmitter & { activeRun?: unknown };
    session.activeRun = undefined;
    session.emit('settled', { text: 'Phone reply', timestampMs: Date.now() });
    const desktopTime = Date.now() + 60_000;
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native title', lastModified: 2 }]);
    mocks.history.mockResolvedValue([{ uuid: 'later', type: 'assistant', timestamp: new Date(desktopTime).toISOString(), message: { content: 'Desktop reply' } }]);
    expect((await request(service, 'sessions.list') as any[])[0].preview).toBe('Desktop reply');
    await request(service, 'sessions.list');
    expect(mocks.history).toHaveBeenCalledTimes(2);
  });

  it.each(['busy', 'idle', 'waiting', 'unknown'])('keeps %s native owners read-only with a precise reason', async status => {
    const { project, service } = fixture(); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
    mocks.roster.mockResolvedValue({ known: true, owners: [{ sessionId: nativeId, status }] });
    const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
    expect(row).toMatchObject({ canContinue: false, continuationBlockedReason: 'in_use' });
    await expect(request(service, 'chat.send', { sessionKey: row.key, text: 'no', idempotencyKey: 'blocked' })).rejects.toThrow();
    expect(mocks.starts).not.toHaveBeenCalled(); expect(mocks.send).not.toHaveBeenCalled();
  });

  it('rechecks native ownership immediately before resume even when discovery said available', async () => {
    const { project, service } = fixture(); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
    const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
    mocks.roster.mockResolvedValueOnce({ known: true, owners: [] }).mockResolvedValue({ known: true, owners: [{ sessionId: nativeId, status: 'idle' }] });
    await expect(request(service, 'chat.send', { sessionKey: row.key, text: 'no', idempotencyKey: 'raced' })).rejects.toThrow('still open');
    expect(mocks.starts).not.toHaveBeenCalled();
    mocks.roster.mockResolvedValue({ known: true, owners: [] });
    await request(service, 'chat.send', { sessionKey: row.key, text: 'yes', idempotencyKey: 'raced' });
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('unknown owners fail closed and a history refresh publishes newly released input state', async () => {
    const { project, service } = fixture(); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
    mocks.roster.mockResolvedValue({ known: false, owners: [] });
    const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
    expect(row).toMatchObject({ canContinue: false, continuationBlockedReason: 'ownership_unknown' });
    const update = vi.fn(); service.on('update', update);
    mocks.roster.mockResolvedValue({ known: true, owners: [] });
    await request(service, 'chat.history', { sessionKey: row.key });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ type: 'session_info_update', session: expect.objectContaining({ key: row.key, canContinue: true }) }));
  });

  it('excludes a second Bridge writer even when native roster has not registered the first process yet', async () => {
    const { project, service } = fixture(); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
    const second = new ClaudeService({ project, directory: join(project, 'second'), ownershipDirectory: join(project, 'writers'), executable: '/unused/claude' }); services.push(second);
    const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
    await request(service, 'chat.send', { sessionKey: row.key, text: 'one', idempotencyKey: 'one' });
    await expect(request(second, 'chat.send', { sessionKey: row.key, text: 'two', idempotencyKey: 'two' })).rejects.toThrow('another Clawket Bridge');
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await service.stop();
    await request(second, 'chat.send', { sessionKey: row.key, text: 'two', idempotencyKey: 'two' });
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it('releases the imported native process after settlement when its transcript cannot be stamped, and resumes on the next turn', async () => {
    const { project, service } = fixture(); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
    const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
    await request(service, 'chat.send', { sessionKey: row.key, text: 'one', idempotencyKey: 'one' });
    const running = mocks.starts.mock.calls.at(-1)![1]; running.activeRun = undefined; running.emit('settled');
    await request(service, 'chat.send', { sessionKey: row.key, text: 'two', idempotencyKey: 'two' });
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(mocks.starts).toHaveBeenCalledTimes(2);
    expect(mocks.starts.mock.calls.at(-1)![0].resume).toBe(nativeId);
  });

  describe('imported conversation kept between turns', () => {
    afterEach(() => { vi.useRealTimers(); });
    async function settledTurn() {
      const { project, service } = fixture(); const nativeId = randomUUID();
      mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
      mocks.info.mockResolvedValue({ sessionId: nativeId, lastModified: 20, fileSize: 400 });
      const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
      await request(service, 'chat.send', { sessionKey: row.key, text: 'one', idempotencyKey: 'one' });
      const running = mocks.starts.mock.calls.at(-1)![1]; running.activeRun = undefined; running.emit('settled');
      await new Promise(resolve => setImmediate(resolve)); // the transcript is stamped as the turn settles
      // The kept process is what the native roster now lists for this conversation.
      const kept = { known: true, owners: [{ sessionId: nativeId, status: 'idle', pid: 1 }] };
      mocks.roster.mockResolvedValue(kept);
      // Lists keep showing this answer whatever happens next: reusing the process must never rest on it.
      mocks.shared.mockResolvedValue(kept);
      return { service, project, row, nativeId, running, next: () => request(service, 'chat.send', { sessionKey: row.key, text: 'two', idempotencyKey: 'two' }) };
    }
    it('reuses the process while nobody else holds the conversation and its transcript is unchanged', async () => {
      const { next, running, service, row } = await settledTurn();
      await next();
      expect(mocks.close).not.toHaveBeenCalled();
      expect(mocks.starts).toHaveBeenCalledTimes(1);
      expect(mocks.send).toHaveBeenCalledTimes(2);
      // The transcript now carries this process's second turn; a third turn reuses it again.
      mocks.info.mockResolvedValue({ lastModified: 30, fileSize: 900 });
      running.activeRun = undefined; running.emit('settled');
      await request(service, 'chat.send', { sessionKey: row.key, text: 'three', idempotencyKey: 'three' });
      expect(mocks.starts).toHaveBeenCalledTimes(1); expect(mocks.send).toHaveBeenCalledTimes(3);
    });
    it.each([['a later modification', { lastModified: 21, fileSize: 400 }], ['a different size', { lastModified: 20, fileSize: 512 }]])(
      'starts over when the transcript shows %s', async (_label, info) => {
        const { next, nativeId } = await settledTurn();
        mocks.roster.mockResolvedValueOnce({ known: true, owners: [{ sessionId: nativeId, status: 'idle', pid: 1 }] }).mockResolvedValue({ known: true, owners: [] });
        mocks.info.mockResolvedValue(info);
        await next();
        expect(mocks.close).toHaveBeenCalledTimes(1);
        expect(mocks.starts).toHaveBeenCalledTimes(2);
        expect(mocks.starts.mock.calls.at(-1)![0].resume).toBe(nativeId);
        expect(mocks.send).toHaveBeenCalledTimes(2);
      });
    it('gives the conversation up when a second process holds it, and sends nothing', async () => {
      const { next, nativeId, row, service } = await settledTurn();
      const elsewhere = { known: true, owners: [{ sessionId: nativeId, status: 'idle', pid: 1 }, { sessionId: nativeId, status: 'idle', pid: 2 }] };
      // After the kept process closes, the other one is still listed.
      mocks.roster.mockResolvedValueOnce(elsewhere).mockResolvedValue({ known: true, owners: [{ sessionId: nativeId, status: 'idle', pid: 2 }] });
      await expect(next()).rejects.toThrow('still open in Claude');
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(mocks.starts).toHaveBeenCalledTimes(1);
      expect(mocks.send).toHaveBeenCalledTimes(1);
      mocks.shared.mockImplementation(() => mocks.roster());
      expect((await request(service, 'sessions.list') as any[]).find(item => item.key === row.key)).toMatchObject({ canContinue: false, continuationBlockedReason: 'in_use' });
    });
    it('fails closed when ownership cannot be read', async () => {
      const { next } = await settledTurn();
      mocks.roster.mockResolvedValue({ known: false, owners: [] });
      await expect(next()).rejects.toThrow('Could not verify');
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(mocks.send).toHaveBeenCalledTimes(1);
    });
    it('reads the model list from the kept process without closing it', async () => {
      const { service, row, next } = await settledTurn();
      await request(service, 'models.list', { sessionKey: row.key });
      expect(mocks.close).not.toHaveBeenCalled();
      await next();
      expect(mocks.starts).toHaveBeenCalledTimes(1); expect(mocks.send).toHaveBeenCalledTimes(2);
    });
    it('treats a turn that is still closing natively as its own work: no check, no restart, no release', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { service, row, running, nativeId } = await settledTurn();
      (running as any).settling = true;
      // Someone else appearing now is the same situation as during a running turn.
      mocks.roster.mockResolvedValue({ known: true, owners: [{ sessionId: nativeId, status: 'idle', pid: 1 }, { sessionId: nativeId, status: 'idle', pid: 2 }] });
      await request(service, 'models.list', { sessionKey: row.key });
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(mocks.close).not.toHaveBeenCalled();
      await request(service, 'chat.send', { sessionKey: row.key, text: 'two', idempotencyKey: 'two' });
      expect(mocks.starts).toHaveBeenCalledTimes(1); expect(mocks.send).toHaveBeenCalledTimes(2);
    });
    it('does not end the process for a Clawket process that is waiting for the conversation', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      const { service, project, nativeId } = await settledTurn();
      const root = join(project, 'writers'), withdraw = requestSession('claude-code', nativeId, root);
      await vi.advanceTimersByTimeAsync(110_000);
      expect(mocks.close).not.toHaveBeenCalled();
      expect(sessionOwner('claude-code', nativeId, root)).toEqual({ pid: process.pid, native: false });
      withdraw(); await service.stop();
      expect(sessionOwner('claude-code', nativeId, root)).toBeUndefined();
    });
    it('closes the process two idle minutes after its turn', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { service, row, nativeId } = await settledTurn();
      await vi.advanceTimersByTimeAsync(110_000);
      expect(mocks.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(mocks.close).toHaveBeenCalledTimes(1);
      mocks.roster.mockResolvedValue({ known: true, owners: [] });
      await request(service, 'chat.send', { sessionKey: row.key, text: 'two', idempotencyKey: 'two' });
      expect(mocks.starts).toHaveBeenCalledTimes(2);
      expect(mocks.starts.mock.calls.at(-1)![0].resume).toBe(nativeId);
    });
  });

  describe('conversations removed on the phone', () => {
    it.each(['sessions.delete', 'sessions.reset'])('%s keeps the native transcript out of the list, also after restart', async method => {
      const { project, service, open } = fixture();
      const row = await request(service, 'sessions.create') as { key: string };
      await request(service, 'chat.send', { sessionKey: row.key, text: 'made on the phone', idempotencyKey: 'made' });
      const nativeId = mocks.starts.mock.calls.at(-1)![0].sessionId as string;
      const running = mocks.starts.mock.calls.at(-1)![1]; running.activeRun = undefined; running.emit('settled');
      await request(service, method, { sessionKey: row.key });
      // The transcript is still on the computer, and another conversation beside it.
      const other = randomUUID();
      mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'made on the phone', lastModified: 10 }, { sessionId: other, cwd: project, summary: 'From the computer', lastModified: 9 }]);
      const titles = async (subject: ClaudeService) => (await request(subject, 'sessions.list') as any[]).filter(item => item.source === 'native').map(item => item.title);
      expect(await titles(service)).toEqual(['From the computer']);
      await service.stop();
      expect(await titles(open())).toEqual(['From the computer']);
    });
    it('lets an imported conversation be removed once its transcript is gone, and only then', async () => {
      const { project, service, open } = fixture(); const nativeId = randomUUID();
      mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
      const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
      await request(service, 'chat.send', { sessionKey: row.key, text: 'continue', idempotencyKey: 'continue' });
      const running = mocks.starts.mock.calls.at(-1)![1]; running.activeRun = undefined; running.emit('settled');
      await expect(request(service, 'sessions.delete', { sessionKey: row.key })).rejects.toThrow('Native');
      // The transcript is deleted on the computer.
      mocks.list.mockResolvedValue([]); mocks.info.mockResolvedValue(undefined);
      expect(await request(service, 'sessions.list')).toEqual([expect.objectContaining({ key: row.key, allowedActions: { rename: false, reset: false, delete: true, pin: true } })]);
      await expect(request(service, 'sessions.reset', { sessionKey: row.key })).rejects.toThrow('Native');
      await request(service, 'sessions.delete', { sessionKey: row.key });
      expect(await request(service, 'sessions.list')).toEqual([]);
      await service.stop();
      expect(await request(open(), 'sessions.list')).toEqual([]);
    });
    it('does not offer removal when the transcript cannot be read', async () => {
      const { project, service } = fixture(); const nativeId = randomUUID();
      mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
      const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
      await request(service, 'chat.send', { sessionKey: row.key, text: 'continue', idempotencyKey: 'continue' });
      const running = mocks.starts.mock.calls.at(-1)![1]; running.activeRun = undefined; running.emit('settled');
      mocks.list.mockResolvedValue([]); mocks.info.mockRejectedValue(new Error('unreadable'));
      expect((await request(service, 'sessions.list') as any[])[0].allowedActions.delete).toBe(false);
      await expect(request(service, 'sessions.delete', { sessionKey: row.key })).rejects.toThrow('Native');
    });
  });

  it('does not resume native conversations merely to display the model catalog', async () => {
    const { project, service } = fixture(); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 10 }]);
    const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
    await request(service, 'models.list', { sessionKey: row.key });
    expect(mocks.starts.mock.calls.at(-1)![0]).toMatchObject({ key: 'model-catalog' });
    expect(mocks.starts.mock.calls.at(-1)![0].resume).toBeUndefined();
    await request(service, 'chat.send', { sessionKey: row.key, text: 'first', idempotencyKey: 'first' });
    const started = mocks.starts.mock.calls.length;
    await request(service, 'models.list', { sessionKey: row.key });
    expect(mocks.starts).toHaveBeenCalledTimes(started);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('keeps missing project histories visible but unavailable for original continuation', async () => {
    const { project, service } = fixture(true); const nativeId = randomUUID();
    mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: join(project, 'missing'), summary: 'Native', lastModified: 10 }]);
    const [row] = await request(service, 'sessions.list') as Array<{ key: string }>;
    expect(row).toMatchObject({ canContinue: false, continuationBlockedReason: 'project_unavailable' });
    await expect(request(service, 'chat.send', { sessionKey: row.key, text: 'no', idempotencyKey: 'no' })).rejects.toThrow();
    expect(mocks.starts).not.toHaveBeenCalled();
  });

});

it('serves assistant-delivered native Claude attachments inside their actual project without resuming a writer', async () => {
  const { service, project } = fixture();
  writeFileSync(join(project, 'report.txt'), 'Claude attachment');
  mocks.list.mockResolvedValue([{ sessionId: randomUUID(), cwd: project, summary: 'Native', lastModified: 1 }]);
  mocks.history.mockResolvedValue([{ uuid: 'reply', type: 'assistant', message: { content: '[Report](report.txt)' } }]);
  const rows = await request(service, 'sessions.list') as any[];
  const key = rows.find(row => row.source === 'native').key;
  const history = await request(service, 'chat.history', { sessionKey: key }) as any;
  const artifactId = history.messages[0].attachments[0].artifactId;
  const file = await request(service, 'clawket.artifacts.open', { sessionKey: key, artifactId }) as any;
  expect(Buffer.from((await request(service, 'clawket.artifacts.read', { sessionKey: key, id: file.id, offset: 0 }) as any).data, 'base64').toString()).toBe('Claude attachment');
  expect(mocks.starts).not.toHaveBeenCalled();
  await expect(request(service, 'clawket.artifacts.read', { sessionKey: 'other', id: file.id, offset: 0 })).rejects.toThrow();
});


it('projects native busy/idle/waiting/unknown without changing ownership or starting an SDK session', async () => {
  const { service, project } = fixture();
  const nativeId = randomUUID(); mocks.list.mockResolvedValue([{ sessionId: nativeId, cwd: project, summary: 'Native', lastModified: 1 }]);
  const rows = await request(service, 'sessions.list') as any[];
  const key = rows[0].key; mocks.history.mockClear();
  for (const [status, state] of [['busy', 'running'], ['idle', 'idle'], ['waiting', 'waiting'], ['unknown', 'unknown']]) {
    mocks.roster.mockResolvedValue({ known: true, owners: [{ sessionId: nativeId, status }] });
    expect(await request(service, 'sessions.activity', { keys: [key] })).toEqual([{ key, state }]);
    const listed = await request(service, 'sessions.list') as any[];
    expect(listed[0].hasActiveRun).toBe(status === 'busy');
    expect(listed[0].canContinue).toBe(false); // An idle owner still owns the native thread.
  }
  mocks.roster.mockResolvedValue({ known: false, owners: [] });
  expect(await request(service, 'sessions.activity', { keys: [key, 'missing'] })).toEqual([{ key, state: 'unknown' }, { key: 'missing', state: 'unknown' }]);
  expect(mocks.starts).not.toHaveBeenCalled(); expect(mocks.history).not.toHaveBeenCalled();
  await expect(request(service, 'sessions.activity', { keys: ['same', 'same'] })).rejects.toThrow('Invalid session activity request');
});

it('reports package version and protects active work before fencing update admission', async () => {
  const { service: subject } = fixture();
  (subject as any).options.bridgeVersion = '3.1.11';
  expect(await subject.request({ type: 'req', id: 'version', method: 'health' })).toMatchObject({ backend: 'claude-code', bridgeVersion: '3.1.11' });
  (subject as any).sessions.set('update-test', { activeRun: {} });
  expect(subject.prepareForUpdate()).toBe(false);
  (subject as any).sessions.delete('update-test');
  // The ordinary fixture may have a real idle native process; those remain restartable.
  expect(subject.prepareForUpdate()).toBe(true);
  await expect(subject.request({ type: 'req', id: 'after', method: 'sessions.list' })).rejects.toThrow('restarting');
});

it('answers phone-started update only through the injected control', async () => {
  const { service: subject } = fixture();
  const call = (method: string, params?: Record<string, unknown>) => subject.request({ type: 'req', id: method, method, ...(params ? { params } : {}) } as any);
  expect(await call('health')).not.toHaveProperty('remoteUpdate');
  await expect(call('bridge.update.status')).rejects.toThrow('unavailable');
  const status = { id: '5b0c7a0e-3c1f-4e8e-9b2a-6f1d2c3b4a59', state: 'checking' as const, startedAt: 1 }, start = vi.fn(async () => ({ accepted: true, status }));
  (subject as any).options.remoteUpdate = { available: () => true, start, status: () => status };
  expect(await call('health')).toMatchObject({ remoteUpdate: 1 });
  expect(await call('bridge.update.start', { version: '0.0.1' })).toEqual({ accepted: true, status });
  expect(await call('bridge.update.status')).toEqual({ status });
  expect(start).toHaveBeenCalledExactlyOnceWith();
});

describe('Claude owned process idle release', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('closes an owned process half an hour after its last turn and starts a fresh one on the next send', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { service } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: 'one', idempotencyKey: 'one' });
    const running = mocks.starts.mock.calls.at(-1)![1];
    // A running task keeps its process however long it takes.
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
    expect(mocks.close).not.toHaveBeenCalled();
    running.activeRun = undefined; running.emit('settled');
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(mocks.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(mocks.close).toHaveBeenCalledTimes(1);
    await request(service, 'chat.send', { sessionKey: row.key, text: 'two', idempotencyKey: 'two' });
    expect(mocks.starts).toHaveBeenCalledTimes(2);
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });
  it('counts idle time from the latest turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { service } = fixture();
    const row = await request(service, 'sessions.create') as { key: string };
    await request(service, 'chat.send', { sessionKey: row.key, text: 'one', idempotencyKey: 'one' });
    const running = mocks.starts.mock.calls.at(-1)![1];
    running.activeRun = undefined; running.emit('settled');
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await request(service, 'chat.send', { sessionKey: row.key, text: 'two', idempotencyKey: 'two' });
    running.activeRun = undefined; running.emit('settled');
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.starts).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });
});

it('reports Claude Code sign-in in health, reusing the answer and rechecking a signed-out one sooner', async () => {
  vi.useFakeTimers();
  try {
    const { service: subject } = fixture();
    const inspect = vi.fn(async () => 'signed-out' as const);
    (subject as any).options.inspectSignIn = inspect;
    expect(await subject.health()).toMatchObject({ signIn: 'signed-out', modelReady: false });
    await subject.health();
    expect(inspect).toHaveBeenCalledTimes(1);
    inspect.mockResolvedValue('signed-in' as never);
    await vi.advanceTimersByTimeAsync(11_000);
    const healthy = await subject.health();
    expect(healthy).toMatchObject({ signIn: 'signed-in' }); expect(healthy).not.toHaveProperty('modelReady');
    expect(inspect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000); await subject.health();
    expect(inspect).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('asks about the sign-in again after a turn Claude refused for it', async () => {
  const { service: subject } = fixture();
  const inspect = vi.fn(async () => 'signed-in' as const);
  (subject as any).options.inspectSignIn = inspect;
  const row = await request(subject, 'sessions.create') as { key: string };
  await request(subject, 'chat.send', { sessionKey: row.key, text: 'Hello', idempotencyKey: 'one' });
  await subject.health(); await subject.health(); expect(inspect).toHaveBeenCalledTimes(1);
  const session = mocks.starts.mock.calls.at(-1)![1];
  session.emit('update', { type: 'run_finished', sessionKey: row.key, runId: 'one', stopReason: 'end_turn', message: { role: 'assistant', content: 'Reply' } });
  await subject.health(); expect(inspect).toHaveBeenCalledTimes(1);
  session.emit('update', { type: 'run_finished', sessionKey: row.key, runId: 'two', stopReason: 'error', terminalMessage: { id: 'claude-signed-out:reply', role: 'system', text: 'Signed out' } });
  await subject.health(); expect(inspect).toHaveBeenCalledTimes(2);
});

it('never shows a roster from before its own turn ended or its own process closed', async () => {
  const { service: subject } = fixture();
  const row = await request(subject, 'sessions.create') as { key: string };
  await request(subject, 'chat.send', { sessionKey: row.key, text: 'Hello', idempotencyKey: 'one' });
  const session = mocks.starts.mock.calls.at(-1)![1]; mocks.forget.mockClear();
  session.activeRun = undefined; session.emit('replied', { text: 'Reply', timestampMs: 1 }); expect(mocks.forget).toHaveBeenCalledTimes(1);
  session.emit('settled', { text: 'Reply', timestampMs: 1 }); expect(mocks.forget).toHaveBeenCalledTimes(2);
  session.emit('closed'); await vi.waitFor(() => expect(mocks.close).toHaveBeenCalled()); await vi.waitFor(() => expect(mocks.forget).toHaveBeenCalledTimes(3));
});

it('keeps no attachment of a conversation that was only read ahead, and still opens it on request', async () => {
  const { service, project } = fixture();
  writeFileSync(join(project, 'report.txt'), 'Claude attachment');
  mocks.list.mockResolvedValue([{ sessionId: randomUUID(), cwd: project, summary: 'Native', lastModified: 1 }]);
  mocks.history.mockResolvedValue([{ uuid: 'reply', type: 'assistant', message: { content: '[Report](report.txt)' } }]);
  const key = (await request(service, 'sessions.list') as any[]).find(row => row.source === 'native').key;
  const read = (id: string) => request(service, 'clawket.artifacts.read', { sessionKey: key, id, offset: 0 }) as Promise<any>;
  const [{ attachments: [{ artifactId }] }] = (await request(service, 'chat.history', { sessionKey: key, quiet: true }) as any).messages;
  await expect(read(artifactId)).rejects.toThrow('unavailable');
  const file = await request(service, 'clawket.artifacts.open', { sessionKey: key, artifactId }) as any;
  expect(Buffer.from((await read(file.id)).data, 'base64').toString()).toBe('Claude attachment');
});
