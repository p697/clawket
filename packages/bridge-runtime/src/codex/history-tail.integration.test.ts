import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { expect, it } from 'vitest';
import { DesktopIpc } from './desktop-ipc.js';
import { codexHistoryHead, codexHistoryIndexed } from './history-tail.js';
import { CodexRpc } from './rpc.js';
import { CodexService } from './service.js';

/**
 * An installed Codex, a disposable home and a local mock model: records a conversation, then compares what is read from
 * its files with native's own answers. Run it before adding an index layout to `history-tail.ts`:
 *   CLAWKET_HISTORY_CODEX=/path/to/codex npm run test:codex-history-integration
 * CLAWKET_HISTORY_FIXTURE=<file> also writes the recording the unit test uses.
 */
it('reads the newest page of a real conversation exactly as native answers it, or not at all', async () => {
  const command = process.env.CLAWKET_HISTORY_CODEX;
  if (!command) throw new Error('Set CLAWKET_HISTORY_CODEX to an installed Codex executable');
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ckh-')));
  const env = { HOME: home, CODEX_HOME: home, TMPDIR: home, PATH: process.env.PATH, HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
  let answers = 0;
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    const last = JSON.stringify(JSON.parse(body).input.at(-1)), n = ++answers;
    if (last.includes('FAIL')) { res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"Fixture refusal","type":"invalid_request_error"}}'); return; }
    if (last.includes('HANG')) return;
    const call = (name: string, input: unknown) => ({ type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name, arguments: JSON.stringify(input) });
    const items = last.includes('RUN') ? [
      { type: 'message', id: `msg_c${n}`, role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: `Looking ${n}` }] },
      { type: 'reasoning', id: `rs_${n}`, summary: [{ type: 'summary_text', text: 'A thought' }], encrypted_content: 'xx' },
      call('exec_command', { cmd: last.includes('RUN bad') ? 'echo 坏 && exit 3' : 'echo "hi 你好"' }),
    ] : [{ type: 'message', id: `msg_${n}`, role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: `Answer ${n} **好**` }] }];
    const events = [{ type: 'response.created', response: { id: `r${n}` } }, ...items.map(item => ({ type: 'response.output_item.done', item })),
      { type: 'response.completed', response: { id: `r${n}`, status: 'completed', output: [], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }];
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
  });
  let rpc: CodexRpc | undefined, service: CodexService | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    writeFileSync(join(home, 'config.toml'), ['model_provider="fixture"', 'model="gpt-5.2"', 'sandbox_mode="danger-full-access"', 'approval_policy="never"', 'check_for_update_on_startup=false',
      '[analytics]', 'enabled=false', '[model_providers.fixture]', 'name="fixture"', `base_url="http://127.0.0.1:${(server.address() as { port: number }).port}/v1"`, 'wire_api="responses"', 'request_max_retries=0', 'stream_max_retries=0'].join('\n'));
    rpc = new CodexRpc(command, home, env);
    let started = (_id: string) => {}, ended = () => {};
    rpc.on('notification', event => { if (event.method === 'turn/started') started(event.params.turn.id); if (event.method === 'turn/completed') ended(); });
    const threadId = (await rpc.request('thread/start', { cwd: home, model: 'gpt-5.2', modelProvider: 'fixture', sandbox: 'danger-full-access', approvalPolicy: 'never' })).thread.id as string;
    for (const text of ['One 你好', 'RUN good', 'Two', 'RUN bad', 'FAIL', 'Three', 'RUN again', 'HANG', 'Four', 'RUN last', 'Five', 'Six', 'Seven']) {
      const finished = new Promise<void>(resolve => { ended = resolve; }), running = new Promise<string>(resolve => { started = resolve; });
      await rpc.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }], clientUserMessageId: `client-${text}` });
      if (text === 'HANG') await rpc.request('turn/interrupt', { threadId, turnId: await running });
      await finished;
    }
    const native = async (limit: number) => {
      const thread = (await rpc!.request('thread/read', { threadId, includeTurns: false })).thread as { id: string; path: string };
      const page = await rpc!.request('thread/items/list', { threadId, limit, sortDirection: 'desc' });
      const turns = (await rpc!.request('thread/turns/list', { threadId, limit: 100, itemsView: 'notLoaded', sortDirection: 'desc' })).data as any[];
      return { thread, page, turns };
    };
    const restart = async () => { await rpc!.stop(); rpc = new CodexRpc(command, home, env); };
    let equal = 0, declined = 0;
    const compare = async (label: string, limit: number) => {
      const { thread, page, turns } = await native(limit), head = await codexHistoryHead(thread, limit, env);
      expect(await codexHistoryIndexed(thread, env), label).toBe(!!head);
      if (!head) { declined++; return false; }
      expect(head.nextCursor ?? null, label).toBe(page.nextCursor ?? null);
      // Native repeats the clocks inside the item, where nothing reads them.
      expect(head.data, label).toEqual(page.data.map(({ turnId, startedAtMs, completedAtMs, item: { startedAtMs: _, completedAtMs: __, ...item } }: any) => ({ turnId, item, startedAtMs, completedAtMs })));
      const wanted = [...new Set(page.data.map((row: any) => row.turnId))];
      expect([...head.turns.values()], label).toEqual(wanted.map(id => { const { status, error, startedAt, completedAt } = turns.find(turn => turn.id === id); return { id, status, error, startedAt, completedAt }; }));
      equal++; return true;
    };
    await restart();
    const { thread, page: all, turns } = await native(100), path = thread.path;
    expect(all.data.length).toBeGreaterThan(32); expect(new Set(turns.map(turn => turn.status))).toEqual(new Set(['completed', 'failed', 'interrupted']));
    for (let limit = 1; limit <= all.data.length + 1; limit++) expect(await compare(`${limit} rows`, limit)).toBe(true);

    if (process.env.CLAWKET_HISTORY_FIXTURE) {
      const index = new DatabaseSync(join(home, 'thread_history_1.sqlite'), { readOnly: true }), tables = ['_sqlx_migrations', 'thread_history_projection_state', 'thread_items', 'thread_turns'];
      const rows = (table: string) => index.prepare(`SELECT * FROM ${table}`).all().map(row => Object.fromEntries(Object.entries(row).filter(([, value]) => !(value instanceof Uint8Array))));
      const recording = { codex: rpc.nativeVersion, threadId, name: path.split(/[/\\]/).at(-1), tables: Object.fromEntries(tables.map(table => [table, rows(table)])), native: (({ page, turns }) => ({ page, turns }))(await native(32)) };
      index.close();
      writeFileSync(process.env.CLAWKET_HISTORY_FIXTURE, `${JSON.stringify(recording, null, 1).replaceAll(home, '/codex-home')}\n`);
    }

    service = new CodexService({ command, env, project: home, directory: join(home, 'bridge'), device: true, desktop: new DesktopIpc([]) });
    const request = (method: string, params: Record<string, unknown> = {}) => service!.request({ type: 'req', id: randomUUID(), method, params }) as Promise<any>;
    const sessionKey = `native:${threadId}`;
    expect((await request('sessions.list')).map((row: any) => row.key)).toContain(sessionKey);
    const ahead = await request('chat.history', { sessionKey, quiet: true }), opened = await request('chat.history', { sessionKey });
    expect(ahead.messages.length).toBeGreaterThan(10); expect(opened).toEqual({ ...ahead, thinkingLevel: opened.thinkingLevel });
    expect((await request('chat.history', { sessionKey, cursor: ahead.nextCursor })).messages.length).toBeGreaterThan(0);
    await service.stop(); service = undefined;

    // Another writer that keeps no index, a line still being written, and a file packed after an idle week.
    const text = readFileSync(path, 'utf8');
    appendFileSync(path, text.slice(text.lastIndexOf('\n', text.length - 2) + 1));
    await restart(); expect(await compare('a row native did not index', 32)).toBe(false);
    writeFileSync(path, `${text}{"timestamp":`); await restart(); expect(await compare('half a line', 32)).toBe(false);
    const zstd = (zlib as unknown as { zstdCompressSync?: (data: string) => Buffer }).zstdCompressSync;
    if (zstd) { writeFileSync(`${path}.zst`, zstd(text)); rmSync(path); await restart(); expect(await compare('packed', 32)).toBe(true); rmSync(`${path}.zst`); }
    writeFileSync(path, text); await rpc.stop();
    for (const suffix of ['', '-wal', '-shm']) rmSync(join(home, `thread_history_1.sqlite${suffix}`), { force: true });
    await restart(); expect((await native(32)).page.data).toEqual([]); expect(await compare('never indexed', 32)).toBe(false);
    console.log(`[codex tail] Codex ${rpc.nativeVersion}: ${equal} pages equal to native, ${declined} states left to native`);
  } finally { await service?.stop(); await rpc?.stop(); server.closeAllConnections(); server.close(); rmSync(home, { recursive: true, force: true }); }
}, 120_000);
