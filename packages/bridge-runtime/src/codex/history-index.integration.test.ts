import { randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import Module from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import * as zlib from 'node:zlib';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { DesktopIpc } from './desktop-ipc.js';
import { indexedHistory, provenComplete } from './history-index.js';
import { CodexRpc } from './rpc.js';
import { CodexService } from './service.js';

/**
 * An installed Codex, a disposable home and a local mock model. One app server writes and another one reads, and what
 * `history-index.ts` says is compared with what native then answers. Run it with every new Codex version:
 *   CLAWKET_HISTORY_CODEX=/path/to/codex npm run test:codex-history-integration
 */
const command = process.env.CLAWKET_HISTORY_CODEX ?? '';
let home = '', env: Record<string, string | undefined>, server: Server, hanging: Array<() => void> = [], answers = 0, proofs = 0;
const apps = new Set<CodexRpc>(), services = new Set<CodexService>();

beforeAll(async () => {
  if (!command) throw new Error('Set CLAWKET_HISTORY_CODEX to an installed Codex executable');
  server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    const last = JSON.stringify(JSON.parse(body).input.at(-1)), n = ++answers;
    const events = [{ type: 'response.created', response: { id: `r${n}` } }, { type: 'response.output_item.done', item: { type: 'message', id: `msg_${n}`, role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: `Answer 好 ${n}` }] } },
      { type: 'response.completed', response: { id: `r${n}`, status: 'completed', output: [], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }];
    const send = () => res.writeHead(200, { 'content-type': 'text/event-stream' }).end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    if (last.includes('HANG')) hanging.push(send); else send();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
});
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'cki-')));
  env = { HOME: home, CODEX_HOME: home, TMPDIR: home, PATH: process.env.PATH, HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
  writeFileSync(join(home, 'config.toml'), ['model_provider="fixture"', 'model="gpt-5.2"', 'sandbox_mode="danger-full-access"', 'approval_policy="never"', 'check_for_update_on_startup=false',
    '[analytics]', 'enabled=false', '[model_providers.fixture]', 'name="fixture"', `base_url="http://127.0.0.1:${(server.address() as { port: number }).port}/v1"`, 'wire_api="responses"', 'request_max_retries=0', 'stream_max_retries=0'].join('\n'));
  return async () => { await stopAll(); rmSync(home, { recursive: true, force: true }); };
});
afterAll(() => { server.closeAllConnections(); server.close(); console.log(`[codex index] ${proofs} states compared with native's answer`); });

const app = () => { const rpc = new CodexRpc(command, home, env as NodeJS.ProcessEnv); rpc.setMaxListeners(0); apps.add(rpc); return rpc; };
async function stopAll(): Promise<void> {
  hanging.splice(0).forEach(send => send());
  for (const service of services) await service.stop(); services.clear();
  for (const rpc of apps) await rpc.stop(); apps.clear();
}
const start = async (rpc: CodexRpc) => (await rpc.request('thread/start', { cwd: home, model: 'gpt-5.2', modelProvider: 'fixture', sandbox: 'danger-full-access', approvalPolicy: 'never' })).thread.id as string;
/** Runs one turn to its end, or only until the model was asked. */
async function turn(rpc: CodexRpc, threadId: string, text: string): Promise<{ id: string; ended: Promise<void> }> {
  let id = '', running!: () => void; const asked = hanging.length;
  const ended = new Promise<void>(resolve => rpc.on('notification', event => { if (event.method === 'turn/completed' && event.params.threadId === threadId && event.params.turn.id === id) resolve(); })), started = new Promise<void>(resolve => { running = resolve; });
  rpc.on('notification', event => { if (event.method === 'turn/started' && event.params.threadId === threadId && !id) { id = event.params.turn.id; running(); } });
  await rpc.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] }); await started;
  if (text.includes('HANG')) await expect.poll(() => hanging.length, { timeout: 10_000 }).toBeGreaterThan(asked); else await ended;
  return { id, ended };
}
const pathOf = async (rpc: CodexRpc, threadId: string) => (await rpc.request('thread/read', { threadId, includeTurns: false })).thread.path as string;
/** What the user wrote, as native answers it without loading the conversation. */
const asked = async (rpc: CodexRpc, threadId: string) => (await rpc.request('thread/items/list', { threadId, limit: 100, sortDirection: 'desc' })).data.map((row: any) => row.item).filter((item: any) => item.type === 'userMessage').map((item: any) => item.content[0].text).reverse();
/** `short`: the newest file lacks something, `gap`: only an earlier one does. */
async function said(threadId: string, path: string): Promise<'complete' | 'short' | 'gap' | 'unknown'> {
  const proof = await indexedHistory({ id: threadId, path }, env as NodeJS.ProcessEnv);
  return provenComplete(proof) ? 'complete' : proof.newest === false ? 'short' : proof.newest && proof.earlier === false ? 'gap' : 'unknown';
}
/** `complete` has to mean that native answers everything that was written, and the others that it does not. */
async function compare(label: string, rpc: CodexRpc, threadId: string, wanted: string[], expected: 'complete' | 'short' | 'gap'): Promise<void> {
  const proof = await said(threadId, await pathOf(rpc, threadId)), answer = await asked(rpc, threadId);
  expect(proof, label).toBe(expected); if (expected === 'complete') expect(answer, label).toEqual(wanted); else expect(answer, label).not.toEqual(wanted);
  proofs++;
}
async function open(threadId: string, heldProbe?: 'beforeSend') {
  const service = new CodexService({ command, env: env as NodeJS.ProcessEnv, project: home, directory: join(home, `bridge-${randomUUID()}`), device: true, desktop: new DesktopIpc([]), heldProbe }); services.add(service);
  const updates: any[] = []; service.on('update', update => updates.push(update));
  const request = (method: string, params: Record<string, unknown> = {}) => service.request({ type: 'req', id: randomUUID(), method, params }) as Promise<any>;
  await request('sessions.list');
  return { updates, request, texts: (page: any) => page.messages.filter((message: any) => message.role === 'user').map((message: any) => message.text),
    loaded: async () => (await (service as any).rpc.request('thread/loaded/list', {})).data as string[], stop: async () => { services.delete(service); await service.stop(); },
    history: (more: object = {}) => request('chat.history', { sessionKey: `native:${threadId}`, ...more }) };
}
const indexFile = (suffix = '') => join(home, `thread_history_1.sqlite${suffix}`);
/** Codex has to have stopped. */
const unindex = (id?: string) => { if (id) { const db = new DatabaseSync(indexFile()); for (const table of ['thread_items', 'thread_turns', 'thread_history_projection_state']) db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(id); db.close(); }
  else for (const suffix of ['', '-wal', '-shm']) rmSync(indexFile(suffix), { force: true }); };
const pack = (path: string) => { writeFileSync(`${path}.zst`, (zlib as unknown as { zstdCompressSync(data: Buffer): Buffer }).zstdCompressSync(readFileSync(path))); rmSync(path); };
/** As on a Node.js that has none, or with an index in a layout nobody has compared. */
async function withoutSqlite<T>(work: () => Promise<T>): Promise<T> {
  const load = (Module as any)._load, spy = vi.spyOn(Module as any, '_load').mockImplementation((...args: any[]) => { if (args[0] === 'node:sqlite') throw new Error('No such built-in module'); return load(...args); });
  try { return await work(); } finally { spy.mockRestore(); }
}
const folder = () => readdirSync(home).filter(name => name.startsWith('thread_history')).sort();

it('says of a conversation another process is writing what native then answers', async () => {
  const writer = app(), reader = app(), id = await start(writer), texts = ['One 你好', 'Two', 'Three'], turns: string[] = [];
  for (const text of texts) turns.push((await turn(writer, id, text)).id);
  await compare('open elsewhere', reader, id, texts, 'complete');
  const running = await turn(writer, id, 'HANG'); await compare('running elsewhere', reader, id, [...texts, 'HANG'], 'complete');
  hanging.splice(0).forEach(send => send()); await running.ended; await compare('finished elsewhere', reader, id, [...texts, 'HANG'], 'complete');

  const branch = (await writer.request('thread/fork', { threadId: id, excludeTurns: true })).thread.id as string; await turn(writer, branch, 'Branched');
  await compare('a branch', reader, branch, [...texts, 'HANG', 'Branched'], 'complete');
  const before = await pathOf(reader, id); await new Promise(resolve => setTimeout(resolve, 1_100)); await writer.request('thread/revert', { threadId: id, beforeTurnId: turns[2] }); const more = await turn(writer, id, 'After');
  expect(await pathOf(reader, id)).not.toBe(before); await compare('taken back', reader, id, ['One 你好', 'Two', 'After'], 'complete');
  await writer.request('thread/revert', { threadId: id, beforeTurnId: more.id }); await turn(writer, id, 'Again'); await compare('taken back twice', reader, id, ['One 你好', 'Two', 'Again'], 'complete');
  await compare('the branch of a conversation taken back', reader, branch, [...texts, 'HANG', 'Branched'], 'complete');
  const later = (await writer.request('thread/fork', { threadId: id, excludeTurns: true })).thread.id as string; await turn(writer, later, 'Later');
  await compare('a branch of a conversation taken back', reader, later, ['One 你好', 'Two', 'Again', 'Later'], 'complete');
  const far = (await writer.request('thread/fork', { threadId: later, excludeTurns: true, lastTurnId: turns[0] })).thread.id as string; await turn(writer, far, 'Far');
  await compare('a branch of a branch, from before the first', reader, far, ['One 你好', 'Far'], 'complete');
  await stopAll();

  // Everything packed after an idle week, then an earlier file without an index, which loading does not bring back.
  for (const name of readdirSync(join(home, 'sessions'), { recursive: true }) as string[]) if (name.endsWith('.jsonl')) pack(join(home, 'sessions', name));
  let rpc = app(); await compare('packed and split', rpc, id, ['One 你好', 'Two', 'Again'], 'complete'); await compare('packed branch', rpc, branch, [...texts, 'HANG', 'Branched'], 'complete');
  await stopAll(); unindex(id); rpc = app();
  await compare('an earlier file without an index', rpc, id, ['One 你好', 'Two', 'Again'], 'gap'); await compare('a branch of it', rpc, branch, [...texts, 'HANG', 'Branched'], 'gap');
  await stopAll(); let engine = await open(branch, 'beforeSend'), page = await engine.history();
  expect(engine.texts(page)).toEqual(['Branched']); expect(page.incomplete).toBe(true); expect(await engine.loaded()).toEqual([]);
  // The same without a proof: it is loaded, which does not bring the earlier turns back either.
  await engine.stop(); engine = await open(branch, 'beforeSend'); page = await withoutSqlite(() => engine.history());
  expect(engine.texts(page)).toEqual(['Branched']); expect(page.incomplete).toBe(true); expect(await engine.loaded()).toEqual([branch]);
}, 120_000);

it('completes what a process without an index wrote, whoever opens it', async () => {
  let rpc = app(); const id = await start(rpc), texts = ['One 你好', 'Two', 'Three']; await turn(rpc, id, 'One 你好'); await turn(rpc, id, 'Two');
  await stopAll(); const index = new DatabaseSync(indexFile()); index.exec(`VACUUM INTO '${join(home, 'earlier')}'`); index.close();
  rpc = app(); await rpc.request('thread/resume', { threadId: id, excludeTurns: true }); await turn(rpc, id, 'Three');
  const path = await pathOf(rpc, id); await stopAll(); const text = readFileSync(path), last = text.lastIndexOf(10, text.length - 2) + 1;
  // Written without an index: the one from before the last turn, or none at all.
  const states: Record<string, () => void> = { 'one turn short': () => { unindex(); copyFileSync(join(home, 'earlier'), indexFile()); }, 'never indexed': () => unindex(),
    'packed, one turn short': () => { unindex(); copyFileSync(join(home, 'earlier'), indexFile()); pack(path); }, 'packed, never indexed': () => { unindex(); pack(path); } };
  for (const [label, arrange] of Object.entries(states)) {
    for (const heldProbe of [undefined, 'beforeSend'] as const) {
      await stopAll(); rmSync(`${path}.zst`, { force: true }); writeFileSync(path, text); arrange();
      rpc = app(); if (label !== 'never indexed' && label !== 'packed, never indexed') await compare(label, rpc, id, texts, 'short'); else expect(await asked(rpc, id), label).toEqual([]);
      await stopAll(); rmSync(`${path}.zst`, { force: true }); writeFileSync(path, text); arrange();
      const phone = await open(id, heldProbe); await expect(phone.history({ quiet: true })).rejects.toThrow('cannot be read ahead now'); expect(await phone.loaded()).toEqual([]);
      const page = await phone.history(), shown = () => phone.updates.filter(update => update.type === 'history_reconciled').at(-1)?.history ?? page;
      await expect.poll(() => phone.texts(shown()), { timeout: 20_000, message: label }).toEqual(texts); expect(page).not.toHaveProperty('incomplete');
      if (heldProbe) expect(phone.texts(page)).toEqual(texts);
    }
  }
  await stopAll(); rmSync(`${path}.zst`, { force: true }); writeFileSync(path, text); unindex(); copyFileSync(join(home, 'earlier'), indexFile());
  rpc = app(); await rpc.request('thread/resume', { threadId: id, excludeTurns: true }); await compare('completed', rpc, id, texts, 'complete'); await stopAll();
  appendFileSync(path, text.subarray(last, last + 40)); rpc = app(); expect(await said(id, path)).toBe('short');
}, 240_000);

it('reads ahead without loading anything, and sees what another process writes while it is open', async () => {
  const writer = app(), id = await start(writer); await turn(writer, id, 'One'); await stopAll();
  const engine = await open(id, 'beforeSend'), files = folder(), ahead = await engine.history({ quiet: true });
  expect(engine.texts(ahead)).toEqual(['One']); expect(engine.updates).toEqual([]); expect(await engine.loaded()).toEqual([]); expect(folder()).toEqual(expect.arrayContaining(files));
  const opened = await engine.history(); expect(opened).toEqual({ ...ahead, thinkingLevel: opened.thinkingLevel }); expect(await engine.loaded()).toEqual([]);
  // Nothing was loaded, so another process can go on with it at once.
  const other = app(); await other.request('thread/resume', { threadId: id, excludeTurns: true }); await turn(other, id, 'Two'); const running = await turn(other, id, 'HANG');
  const page = await engine.history(); expect(engine.texts(page)).toEqual(['One', 'Two', 'HANG']); expect(page).not.toHaveProperty('incomplete');
  hanging.splice(0).forEach(send => send()); await running.ended;
  const phone = await open(id); expect(phone.texts(await phone.history())).toEqual(['One', 'Two', 'HANG']);
  await expect.poll(() => phone.updates.filter(update => update.type === 'session_info_update').at(-1)?.session.continuationBlockedReason, { timeout: 10_000 }).toBe('in_use');
  expect(basename(await pathOf(other, id))).toContain(id);
}, 120_000);

it('says of a conversation this process writes itself what it then answers', async () => {
  const engine = await open('', 'beforeSend'), ended = () => engine.updates.filter(update => update.type === 'run_finished').length;
  const { key } = await engine.request('sessions.create', { title: 'New' }), history = (more: object = {}) => engine.request('chat.history', { sessionKey: key, ...more });
  const send = (text: string) => engine.request('chat.send', { sessionKey: key, text, idempotencyKey: randomUUID() });
  await send('HANG'); await expect.poll(() => hanging.length, { timeout: 10_000 }).toBeGreaterThan(0);
  let page = await history(); expect(engine.texts(page)).toEqual(['HANG']); expect(page).not.toHaveProperty('incomplete');
  await expect(history({ quiet: true })).rejects.toThrow('cannot be read ahead now');
  hanging.splice(0).forEach(answer => answer()); await expect.poll(ended, { timeout: 10_000 }).toBe(1);
  await send('One'); await expect.poll(ended, { timeout: 10_000 }).toBe(2);
  // Still loaded, and nothing runs: it can be read ahead.
  page = await history(); expect(engine.texts(page)).toEqual(['HANG', 'One']); expect(page).not.toHaveProperty('incomplete');
  expect(await engine.loaded()).toHaveLength(1); expect(await history({ quiet: true })).toEqual(page);
  // Its only file is the whole conversation, whatever the index says.
  await withoutSqlite(async () => { page = await history(); expect(engine.texts(page)).toEqual(['HANG', 'One']); expect(page).not.toHaveProperty('incomplete'); });
  // A branch starts with its source, in a file of its own.
  const branch = await engine.request('sessions.create', { fromSession: key }), branched = await engine.request('chat.history', { sessionKey: branch.key });
  expect(engine.texts(branched)).toEqual(['HANG', 'One']); expect(branched).not.toHaveProperty('incomplete');
}, 60_000);
