import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CodexRpc } from './rpc.js';
import { DesktopIpc } from './desktop-ipc.js';
import { CodexService } from './service.js';

/** Two installed App Servers sharing only a disposable home and a local mock Responses endpoint. */
it('queues once through the Bridge while another native process holds and runs the very same thread', async () => {
  const command = process.env.CLAWKET_QUEUE_CODEX;
  if (!command) throw new Error('Set CLAWKET_QUEUE_CODEX to a queue-capable installed Codex executable');
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'ckq-')));
  const env = { HOME: project, CODEX_HOME: project, TMPDIR: project, PATH: process.env.PATH, TOKIO_WORKER_THREADS: '1',
    RAYON_NUM_THREADS: '1', HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost' };
  const calls: boolean[] = [];
  let release!: () => void;
  const firstTurn = new Promise<void>(resolve => { release = resolve; });
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    const n = calls.push(body.includes('CK_SECOND'));
    if (n === 1) await firstTurn;
    const events = [
      { type: 'response.created', response: { id: 'response' + n } },
      { type: 'response.output_item.done', item: { type: 'message', id: 'message' + n, role: 'assistant',
        content: [{ type: 'output_text', text: 'OK' + n }] } },
      { type: 'response.completed', response: { id: 'response' + n, status: 'completed', output: [] } },
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(events.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''));
  });
  let owner: CodexRpc | undefined, service: CodexService | undefined;
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address !== 'object') throw new Error('No local model endpoint');
    writeFileSync(join(project, 'config.toml'), [
      'model_provider="fixture"', 'model="gpt-5.2"', 'sandbox_mode="read-only"', 'approval_policy="never"',
      'check_for_update_on_startup=false', '[analytics]', 'enabled=false', '[model_providers.fixture]', 'name="fixture"',
      `base_url="http://127.0.0.1:${address.port}/v1"`, 'wire_api="responses"',
    ].join('\n'));
    owner = new CodexRpc(process.env.CLAWKET_QUEUE_OWNER ?? command, project, env);
    const { thread } = await owner.request('thread/start', { cwd: project, model: 'gpt-5.2', modelProvider: 'fixture',
      sandbox: 'read-only', approvalPolicy: 'never' });
    const threadId = thread.id, sessionKey = 'native:' + threadId;
    const completed: string[] = [];
    owner.on('notification', event => {
      if (event.method === 'turn/completed' && event.params.threadId === threadId) completed.push(event.params.turn.status);
    });
    await owner.request('turn/start', { threadId, input: [{ type: 'text', text: 'CK_FIRST', text_elements: [] }] });
    await vi.waitFor(() => expect(calls).toEqual([false]), { timeout: 10_000 });
    // Empty broker paths disable all Desktop IPC, including discovery of the operator's real desktop.
    service = new CodexService({ command, env, project, directory: join(project, 'bridge'), device: true, desktop: new DesktopIpc([]) });
    const request = (method: string, params: Record<string, unknown> = {}) => service!.request({ type: 'req', id: randomUUID(), method, params }) as Promise<any>;
    let available = false;
    service.on('update', e => {
      if (e.type === 'session_info_update' && e.session.key === sessionKey) available = e.session.canQueue === true;
    });
    expect(await request('health')).toMatchObject({ sessionQueue: 1 });
    await vi.waitFor(async () => {
      expect((await request('sessions.list')).some((row: any) => row.key === sessionKey)).toBe(true);
    }, { timeout: 5_000, interval: 250 });
    await request('chat.history', { sessionKey });
    await vi.waitFor(() => expect(available).toBe(true), { timeout: 10_000 });
    const idempotencyKey = randomUUID(), params = { sessionKey, message: 'CK_SECOND', idempotencyKey };
    expect(await Promise.all([request('chat.queue', params), request('chat.queue', params)])).toEqual([{ status: 'queued' }, { status: 'queued' }]);
    expect((await owner.request('thread/queue/list', { threadId })).data).toHaveLength(1);
    expect(calls).toEqual([false]);
    release();
    await vi.waitFor(() => expect(completed).toEqual(['completed', 'completed']), { timeout: 25_000 });
    expect(calls).toEqual([false, true]);
    expect((await owner.request('thread/queue/list', { threadId })).data).toHaveLength(0);
    expect(await request('chat.queueReceipt', { sessionKey, idempotencyKey })).toEqual({ status: 'queued' });
    const history = await request('chat.history', { sessionKey });
    expect(history.messages.filter((row: any) => row.role === 'user' && row.text === 'CK_SECOND')).toHaveLength(1);
    expect(history.messages.some((row: any) => row.role === 'assistant' && row.text === 'OK2')).toBe(true);
  } finally {
    release();
    await service?.stop();
    await owner?.stop();
    server.closeAllConnections();
    server.close();
    rmSync(project, { recursive: true, force: true });
  }
}, 75_000);
