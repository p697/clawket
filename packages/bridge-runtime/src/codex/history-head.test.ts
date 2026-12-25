import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IndexedHistory } from './history-index.js';

/**
 * Codex as `history-index.integration.test.ts` finds it: history comes from an index, loading a conversation nobody
 * holds completes that index, and a request that arrives while it is loading is answered from what is there.
 */
const codex = vi.hoisted(() => ({ request: vi.fn(), proof: vi.fn() }));
vi.mock('./history-index.js', async importOriginal => ({ ...await importOriginal<typeof import('./history-index.js')>(), indexedHistory: codex.proof }));
vi.mock('./resume-settings.js', async importOriginal => ({ ...await importOriginal<typeof import('./resume-settings.js')>(), nativeResumeSpeed: async () => ({ kind: 'absent' }) }));
vi.mock('./rpc.js', async importOriginal => {
  const { EventEmitter } = await import('node:events');
  return { ...await importOriginal<typeof import('./rpc.js')>(), CodexRpc: class extends EventEmitter {
    nativeVersion = '0.177.4'; request = codex.request; respond() {} refuse() {}
    async stop() { this.emit('closed'); }
  } };
});
vi.mock('./desktop-ipc.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./desktop-ipc.js')>();
  return { ...actual, DesktopIpc: class extends actual.DesktopIpc { constructor() { super([]); } } };
});
import { CodexService, type CodexOptions } from './service.js';
import { CodexRpcError } from './rpc.js';

const id = '01a2ab7f-8b4d-7190-a3f4-8cc9fc32a6dc', key = `native:${id}`;
let root: string, project: string, service: CodexService, updates: any[], order: string[];
/** How many of the turns are in the index, how many in the file, and whether an earlier file lacks some that no loading brings back. */
let indexed: number, written: number, gap: boolean, held: boolean, running: boolean;
/** While set, loading the conversation is not answered. */
let loading: Promise<void> | undefined;
const turn = (at: number) => ({ id: `turn-${at}`, status: running && at === written ? 'interrupted' : 'completed', startedAt: 100 + at, completedAt: running && at === written ? null : 101 + at });
const row = (at: number) => ({ turnId: `turn-${at}`, item: { type: 'agentMessage', id: `reply-${at}`, text: `Answer ${at}`, phase: 'final_answer' }, startedAtMs: at * 1_000, completedAtMs: at * 1_000 + 1 });
const newest = <T>(make: (at: number) => T) => Array.from({ length: indexed }, (_, at) => make(indexed - at));
const request = (method: string, params: Record<string, unknown> = {}) => service.request({ type: 'req', id: randomUUID(), method, params }) as Promise<any>;
const history = (more: object = {}) => request('chat.history', { sessionKey: key, ...more });
const told = (type: string) => updates.filter(update => update.type === type);
const texts = (page: any) => page.messages.map((message: any) => message.text);
const all = (count: number) => Array.from({ length: count }, (_, at) => `Answer ${at + 1}`);
const quietly = () => new Promise(resolve => setTimeout(resolve, 20));
const settings = () => ({ cwd: project, model: 'gpt', modelProvider: 'openai', effort: null, reasoningEffort: null, serviceTier: null, approvalPolicy: 'on-request', approvalsReviewer: 'user',
  activePermissionProfile: { id: ':workspace', extends: null }, sandbox: { type: 'workspaceWrite', writableRoots: [project], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
  collaborationMode: { mode: 'default', settings: { model: 'gpt', reasoning_effort: null, developer_instructions: null } } });
async function open(options: Partial<CodexOptions> = {}): Promise<void> {
  await service?.stop();
  service = new CodexService({ project, directory: join(root, `state-${randomUUID()}`), device: true, env: { ...process.env, CODEX_HOME: join(root, 'codex-home') }, ...options });
  updates = []; service.on('update', update => updates.push(update));
  await request('sessions.list'); order = []; codex.request.mockClear();
}
/** What the real proof finds in this state, and what it says without an index it knows, of one file and of several. */
const state = (): IndexedHistory => ({ newest: indexed === written, earlier: !gap });
const complete: IndexedHistory = { newest: true, earlier: true }, oneFile: IndexedHistory = { earlier: true }, nothing: IndexedHistory = {};
/** Sends a message and lets the reply to it end. The conversation stays loaded afterwards. */
async function reply(): Promise<void> {
  await request('chat.send', { sessionKey: key, text: 'Hello', idempotencyKey: randomUUID() });
  for (const [method, status] of [['turn/started', 'inProgress'], ['turn/completed', 'completed']]) (service as any).rpc.emit('notification', { method, params: { threadId: id, turn: { id: 'turn-new', status, items: [] } } });
  await vi.waitFor(() => expect(told('run_finished')).toHaveLength(1));
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'clawket-codex-head-'))); project = join(root, 'project'); mkdirSync(project); mkdirSync(join(root, 'codex-home'));
  indexed = written = 4; gap = held = running = false; loading = undefined; order = [];
  codex.proof.mockReset().mockImplementation(async () => state());
  codex.request.mockReset().mockImplementation(async (method: string, params: any = {}) => {
    order.push(method); await new Promise(resolve => setImmediate(resolve));
    if (method === 'thread/list') return { data: params.archived ? [] : [{ id, cwd: project, createdAt: 1, updatedAt: 2, modelProvider: 'openai', name: 'Task' }] };
    if (method === 'thread/read') return { thread: { id, cwd: project, path: join(root, `rollout-${id}.jsonl`) } };
    if (method === 'thread/items/list') return { data: newest(row).slice(0, params.limit), nextCursor: null };
    if (method === 'thread/turns/list') return { data: newest(turn).slice(0, params.limit) };
    if (method === 'thread/resume') {
      await loading;
      if (held) throw new CodexRpcError('In use', 'rejected', 'native_writer_busy');
      indexed = written;
      return { ...settings(), thread: { id, cwd: project } };
    }
    if (method === 'turn/start') return { turn: { id: 'turn-new' } };
    return method === 'model/list' ? { data: [{ id: 'gpt', model: 'gpt', displayName: 'GPT', supportedReasoningEfforts: [], defaultReasoningEffort: null }] } : {};
  });
  await open();
});
afterEach(async () => { await service.stop(); rmSync(root, { recursive: true, force: true }); });

describe('a conversation opened on a 3.x phone', () => {
  const asked = () => vi.waitFor(() => expect(order).toContain('thread/resume'));
  const blocked = () => told('session_info_update').at(-1)?.session.continuationBlockedReason;

  it('shows a complete page before finding out that another process holds the conversation', async () => {
    held = true; let answer!: () => void; loading = new Promise(resolve => { answer = resolve; });
    expect(texts(await history())).toEqual(all(4));
    expect(order.indexOf('thread/items/list')).toBeLessThan(order.indexOf('thread/resume')); expect(blocked()).toBeUndefined();
    answer(); await vi.waitFor(() => expect(blocked()).toBe('in_use'));
    await quietly(); expect(told('history_reconciled')).toEqual([]);
    // Seen held, it is asked about before every answer, as ever.
    held = false; loading = undefined; order = []; await vi.waitFor(async () => { await history(); expect(blocked()).toBeUndefined(); }, 5_000);
    expect(order.indexOf('thread/resume')).toBeLessThan(order.lastIndexOf('thread/items/list'));
  });

  it('follows a turn another process is running, as before', async () => {
    held = running = true;
    expect(texts(await history())).toEqual(all(4));
    await vi.waitFor(() => expect(told('run_started')).toMatchObject([{ sessionKey: key }]));
    expect(service.activeRun(key)).toMatchObject({ turnId: 'turn-4', external: true }); expect(blocked()).toBe('in_use');
  });

  it('loads a conversation first when the index is known to lack something', async () => {
    indexed = 0; expect(texts(await history())).toEqual(all(4));
    expect(order.indexOf('thread/resume')).toBeLessThan(order.indexOf('thread/items/list'));
    await quietly(); expect(told('history_reconciled')).toEqual([]);
  });

  it.each([['ends later', undefined], ['times out while Codex goes on with it', new CodexRpcError('Codex request timed out', 'uncertain')]])('waits a few seconds for a load that %s, and sends the rest afterwards', async (_how, failure) => {
    indexed = 3; let answer!: () => void; loading = new Promise((resolve, reject) => { answer = () => { indexed = 4; if (failure) reject(failure); else resolve(); }; });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let page: any; const opening = history().then(value => { page = value; });
      await asked(); await vi.advanceTimersByTimeAsync(4_900); expect(page).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200); await opening; expect(texts(page)).toEqual(all(3));
    } finally { vi.useRealTimers(); }
    expect(told('history_reconciled')).toEqual([]); answer();
    await vi.waitFor(() => expect(told('history_reconciled').map(update => texts(update.history))).toEqual([all(4)]));
  });

  it('does not wait for a load that cannot bring back what an earlier file lacks', async () => {
    gap = true; let answer!: () => void; loading = new Promise(resolve => { answer = resolve; });
    expect(texts(await history())).toEqual(all(4)); await asked();
    answer(); await quietly(); expect(told('history_reconciled')).toEqual([]);
  });

  it.each<[string, IndexedHistory]>([['the proof is wrong', complete], ['nothing can be proven', nothing]])('ends with the complete history although %s', async (_why, proof) => {
    codex.proof.mockResolvedValue(proof); indexed = 3; let answer!: () => void; loading = new Promise(resolve => { answer = resolve; });
    expect(texts(await history())).toEqual(all(3)); await asked(); await quietly(); expect(told('history_reconciled')).toEqual([]);
    answer(); await vi.waitFor(() => expect(told('history_reconciled')).toHaveLength(1));
    expect(told('history_reconciled')[0]).toEqual({ type: 'history_reconciled', sessionKey: key, history: await history() });
    expect(texts(told('history_reconciled')[0].history)).toEqual(all(4));
    // Without a proof the order is the one of every released Bridge.
    if (proof === nothing) expect(order.indexOf('thread/resume')).toBeLessThan(order.indexOf('thread/items/list'));
  });

  it('corrects the page of a second phone that opens it meanwhile, too', async () => {
    codex.proof.mockResolvedValue(complete); indexed = 3; let answer!: () => void; loading = new Promise(resolve => { answer = resolve; });
    await history(); expect(texts(await history())).toEqual(all(3));
    answer(); await vi.waitFor(() => expect(told('history_reconciled').length).toBeGreaterThan(0)); expect(order.filter(method => method === 'thread/resume')).toHaveLength(1);
  });

  it('corrects nothing once a message was sent, whose run brings its own updates', async () => {
    codex.proof.mockResolvedValue(complete); indexed = 3; let answer!: () => void; loading = new Promise(resolve => { answer = resolve; });
    await history(); const sent = request('chat.send', { sessionKey: key, text: 'Hello', idempotencyKey: 'one' });
    answer(); await sent; await quietly(); expect(told('run_started')).toHaveLength(1); expect(told('history_reconciled')).toEqual([]);
  });

  it('still finds out who holds the conversation when its page cannot be read', async () => {
    held = true; const answer = codex.request.getMockImplementation()!;
    codex.request.mockImplementation(async (method: string, params: any) => { if (method === 'thread/items/list') throw new CodexRpcError('Codex request timed out', 'uncertain'); return answer(method, params); });
    await expect(history()).rejects.toThrow('timed out'); await vi.waitFor(() => expect(blocked()).toBe('in_use'));
  });

  // A rename has never asked who holds the conversation; it only waits its turn.
  const writes: Array<[string, Record<string, unknown>, string, boolean]> = [['chat.send', { text: 'Hello', idempotencyKey: 'one' }, 'turn/start', false],
    ['models.select', { model: 'gpt', provider: 'openai' }, 'thread/settings/update', false], ['sessions.rename', { title: 'New' }, 'thread/name/set', true]];
  it.each(writes)('%s waits for the open question and then for its own check', async (method, params, write, allowed) => {
    held = true; let answer!: () => void; loading = new Promise(resolve => { answer = resolve; });
    await history(); await asked();
    const outcome = request(method, { sessionKey: key, ...params }).then(() => 'done', error => error);
    await quietly(); expect(order).not.toContain(write);
    answer();
    if (allowed) expect(await outcome).toBe('done'); else { expect(await outcome).toBeInstanceOf(Error); expect(order).not.toContain(write); }
  });

  it('refuses a send that comes while the page is still being read', async () => {
    held = true; let page!: () => void; const wait = new Promise<void>(resolve => { page = resolve; }), answer = codex.request.getMockImplementation()!;
    codex.request.mockImplementation(async (method: string, params: any) => { if (method === 'thread/items/list') await wait; return answer(method, params); });
    const opening = history(); await vi.waitFor(() => expect(codex.request.mock.calls.map(([method]) => method)).toContain('thread/items/list'));
    await expect(request('chat.send', { sessionKey: key, text: 'Hello', idempotencyKey: 'one' })).rejects.toMatchObject({ code: 'native_writer_busy' });
    page(); await opening; expect(order).not.toContain('turn/start');
  });
});

describe('a conversation opened by the 4.0 engine', () => {
  beforeEach(() => open({ heldProbe: 'beforeSend' }));
  const loads = () => order.filter(method => method === 'thread/resume').length;

  it('is not loaded when its history is provably complete', async () => {
    const page = await history(); await quietly();
    expect(texts(page)).toEqual(all(4)); expect(page).not.toHaveProperty('incomplete'); expect(loads()).toBe(0);
  });

  it.each([['was never indexed', 0], ['lacks its last turn', 3]])('is completed first when it %s', async (_what, count) => {
    indexed = count; const page = await history();
    expect(texts(page)).toEqual(all(4)); expect(page).not.toHaveProperty('incomplete');
    expect(loads()).toBe(1); expect(order).toContain('thread/unsubscribe'); expect(order.indexOf('thread/resume')).toBeLessThan(order.indexOf('thread/items/list'));
  });

  it('is read again when another process wrote to it meanwhile', async () => {
    codex.proof.mockImplementationOnce(async () => { written = 5; return complete; });
    const page = await history(); expect(texts(page)).toEqual(all(5)); expect(page).not.toHaveProperty('incomplete');
  });

  it('is never called complete when it cannot be completed', async () => {
    indexed = 3; held = true;
    for (let time = 0; time < 2; time++) { const page = await history(); expect(texts(page)).toEqual(all(3)); expect(page.incomplete).toBe(true); }
    codex.proof.mockResolvedValue(oneFile); await open({ heldProbe: 'beforeSend' }); expect((await history()).incomplete).toBe(true);
    // The other process has let go of it: loading completes it.
    held = false; await open({ heldProbe: 'beforeSend' }); const page = await history(); expect(texts(page)).toEqual(all(4)); expect(page).not.toHaveProperty('incomplete');
  });

  it('is not loaded for what an earlier file lacks, and stays incomplete after a message was sent', async () => {
    gap = true; expect((await history()).incomplete).toBe(true); expect(loads()).toBe(0);
    await reply(); expect((await history()).incomplete).toBe(true);
    gap = false; expect(await history()).not.toHaveProperty('incomplete');
  });

  it('is incomplete when nothing can be proven and other files belong to it, which loading does not index', async () => {
    codex.proof.mockResolvedValue(nothing); indexed = 0; const page = await history();
    expect(loads()).toBe(1); expect(texts(page)).toEqual(all(4)); expect(page.incomplete).toBe(true);
  });

  it('is loaded once for several readings when nothing can be proven of its only file', async () => {
    codex.proof.mockResolvedValue(oneFile); indexed = 0;
    for (let time = 0; time < 3; time++) expect(await history()).not.toHaveProperty('incomplete');
    expect(loads()).toBe(1);
  });
});

describe('reading ahead with `quiet`', () => {
  const stored = () => { const path = join((service as any).options.directory, 'sessions.json'); return existsSync(path) ? readFileSync(path, 'utf8') : ''; };
  it.each([undefined, 'beforeSend'] as const)('only reads, and gives what opening the conversation then shows (%s)', async heldProbe => {
    await open({ heldProbe }); updates.length = 0; const before = stored();
    const ahead = await history({ quiet: true }); await quietly();
    expect(new Set(order)).toEqual(new Set(['thread/read', 'thread/items/list', 'thread/turns/list'])); expect(updates).toEqual([]); expect(stored()).toBe(before);
    expect(texts(ahead)).toEqual(all(4)); expect(await history()).toEqual(ahead);
    expect(JSON.parse(stored()).sessions).toHaveLength(1);
  });

  it('is refused whenever the newest page is not certain, and asks for nothing more', async () => {
    const refused = () => expect(history({ quiet: true })).rejects.toThrow('cannot be read ahead now');
    for (const proof of [{ newest: false, earlier: true }, { newest: true, earlier: false }, oneFile, nothing]) { codex.proof.mockResolvedValue(proof); await refused(); }
    codex.proof.mockReset().mockResolvedValueOnce(complete).mockResolvedValueOnce({ newest: false, earlier: true }); await refused();
    codex.proof.mockResolvedValue(complete);
    await expect(history({ quiet: true, cursor: 'x' })).rejects.toThrow('cannot be read ahead now');
    await expect(request('chat.history', { sessionKey: 'native:unknown', quiet: true })).rejects.toThrow('Session unavailable');
    expect(new Set(order)).toEqual(new Set(['thread/read', 'thread/items/list', 'thread/turns/list'])); expect(updates).toEqual([]);
    await request('chat.send', { sessionKey: key, text: 'Hello', idempotencyKey: 'one' }); await refused();
  });

  it('is answered again once the reply has ended, although the conversation is still loaded', async () => {
    await reply(); order = []; updates.length = 0;
    expect(texts(await history({ quiet: true }))).toEqual(all(4)); expect(order).not.toContain('thread/resume'); expect(updates).toEqual([]);
    codex.proof.mockResolvedValue({ newest: false, earlier: true }); await expect(history({ quiet: true })).rejects.toThrow('cannot be read ahead now');
  });

  it('starts no Codex process that has ended', async () => {
    (service as any).disconnected = true; await expect(history({ quiet: true })).rejects.toThrow('cannot be read ahead now'); expect(order).toEqual([]);
  });

  it('leaves the dates alone that a conversation somebody scrolls back in has collected', async () => {
    // Three pages of one item, each of a turn from another page of turns.
    const others = Array.from({ length: 8 }, () => randomUUID()), answer = codex.request.getMockImplementation()!; let walked = 0;
    codex.request.mockImplementation(async (method: string, params: any) => {
      const at = Number(params?.cursor ?? 0), next = at < 2 ? String(at + 1) : null;
      if (method === 'thread/list') return { data: params.archived ? [] : [id, ...others].map(id => ({ id, cwd: project, createdAt: 1, updatedAt: 2, modelProvider: 'openai', name: 'Task' })) };
      if (method === 'thread/items/list') return { data: [row(3 - at)], nextCursor: next };
      if (method === 'thread/turns/list') { if (params.threadId === id && params.limit === 100) walked++; return { data: [turn(3 - at)], nextCursor: next }; }
      return answer(method, params);
    });
    let loaded!: () => void; loading = new Promise(resolve => { loaded = resolve; });
    await request('sessions.list'); let page = await history(); page = await history({ cursor: page.nextCursor }); expect(texts(page)).toEqual(['Answer 2']);
    // Read once more after the load, with nothing new.
    walked = 0; loaded(); await vi.waitFor(() => expect(walked).toBe(1)); await quietly(); expect(told('history_reconciled')).toEqual([]);
    for (const other of others) await request('chat.history', { sessionKey: `native:${other}`, quiet: true });
    walked = 0; page = await history({ cursor: page.nextCursor }); expect(texts(page)).toEqual(['Answer 1']); expect(walked).toBe(1);
  });

  it('counts only a real true', async () => { await history({ quiet: 'true' }); await vi.waitFor(() => expect(order).toContain('thread/resume')); });
});
