import { createHash, createPublicKey, verify } from 'node:crypto';
import { createServer as createPlainServer, type RequestListener, type Server } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { BackendEvent } from '../src/backend';
import { OpenClaw } from '../src/openclaw/backend';
import type { Gateway, Local } from '../src/openclaw/local';
import type { Json } from '../src/store/files';
import { selfSigned } from './certificate';
import { temporaryHome } from './home';

/** An invented secret. No error, event or file may hold it. */
export const TOKEN = 'example-token-of-a-test';
export const KEY = 'agent:main:dashboard:trip';
export const NOW = 1_790_000_000_000;

const METHODS = [
  'agents.list', 'artifacts.download', 'chat.abort', 'chat.history', 'chat.send', 'cron.list', 'device.pair.list', 'exec.approval.list',
  'exec.approval.resolve', 'models.list', 'node.pair.list', 'plugin.approval.list', 'plugin.approval.resolve', 'question.list', 'question.resolve',
  'sessions.create', 'sessions.delete', 'sessions.describe', 'sessions.list', 'sessions.patch', 'sessions.reset', 'sessions.search', 'sessions.subscribe',
];

/** How a Gateway says no. The sentence is what no client may pass on. */
export class No extends Error {
  constructor(readonly code: string, readonly more: Json = {}) {
    super('Something private');
  }
}

type Handler = (params: Json) => unknown;

/**
 * Plays a Gateway of OpenClaw 2026.10.2 on a loopback port: its frames have the shapes of that release, the words are
 * invented. `on` replaces what a method answers.
 */
export class FakeGateway {
  readonly asked: { method: string; params: Json }[] = [];
  readonly rows = new Map<string, Json>();
  readonly history = new Map<string, Json[]>();
  readonly on: Record<string, Handler> = {};
  agents: Json = { defaultId: 'main', mainKey: 'main', scope: 'per-sender', agents: [{ id: 'main', name: 'Molly' }, { id: 'work', identity: { name: 'Otto' } }] };
  methods = METHODS;
  policy: Json = { tickIntervalMs: 30_000, maxPayload: 26_214_400 };
  hello: Json = { server: { version: '2026.10.2' } };
  private readonly sockets = new Set<WebSocket>();
  private seq = 0;
  private server?: WebSocketServer;
  private http?: Server;
  /** With one it speaks TLS. */
  certificate?: ReturnType<typeof selfSigned>;
  /** Answers whoever asks for a file by its address. */
  serve: RequestListener = (_, response) => void response.writeHead(404).end();
  port = 0;

  async listen(): Promise<void> {
    const listener: RequestListener = (request, response) => this.serve(request, response);
    const http = this.http = this.certificate ? createServer(this.certificate, listener) : createPlainServer(listener);
    const server = this.server = new WebSocketServer({ server: http });
    await new Promise<void>((resolve) => http.listen(this.port, '127.0.0.1', resolve));
    this.port = (http.address() as { port: number }).port;
    server.on('connection', (socket) => this.greet(socket));
  }

  private greet(socket: WebSocket): void {
    const nonce = `nonce-${this.asked.length}`;
    const send = (frame: Json) => socket.send(JSON.stringify(frame));
    send({ type: 'event', event: 'connect.challenge', payload: { nonce, ts: NOW } });
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('message', async (data) => {
      const { id, method, params } = JSON.parse(String(data)) as { id: string; method: string; params: Json };
      this.asked.push({ method, params });
      try {
        if (method === 'connect') proveDevice(params, nonce);
        const payload = await (this.on[method] ?? this.usual[method] ?? missing)(params);
        if (method === 'connect') this.sockets.add(socket);
        send({ type: 'res', id, ok: true, payload });
      } catch (error) {
        const { code, more } = error instanceof No ? error : new No('INVALID_REQUEST');
        send({ type: 'res', id, ok: false, error: { code, message: 'Something private', ...more } });
        if (method === 'connect') socket.close(1008);
      }
    });
  }

  /** As the settings of OpenClaw lead to it. */
  get address(): Gateway {
    const { certificate, port } = this;
    return { url: `${certificate ? 'wss' : 'ws'}://127.0.0.1:${port}`, auth: { token: TOKEN }, ...(certificate ? { certificate: certificate.fingerprint } : {}) };
  }

  private readonly usual: Record<string, Handler> = {
    connect: () => ({ type: 'hello-ok', protocol: 4, ...this.hello, features: { methods: this.methods, events: [] }, policy: this.policy }),
    'agents.list': () => this.agents,
    'sessions.subscribe': () => ({ subscribed: true }),
    'sessions.list': ({ archived, limit, offset }) => {
      const rows = [...this.rows.values()].filter((row) => archived === 'all' || (row.archived === true) === (archived === true));
      const from = Number(offset ?? 0);
      const sessions = rows.slice(from, from + Number(limit ?? 100));
      const hasMore = from + sessions.length < rows.length;
      return { count: sessions.length, totalCount: rows.length, hasMore, ...(hasMore ? { nextOffset: from + sessions.length } : {}), sessions };
    },
    'sessions.describe': ({ key }) => ({ session: this.rows.get(String(key)) ?? null }),
    'sessions.create': ({ agentId, key }) => {
      this.row(String(key), { createdAt: NOW, parentSessionKey: `agent:${String(agentId)}:main` });
      return { ok: true, key, sessionId: `transcript of ${String(key)}`, entry: {} };
    },
    'sessions.patch': ({ key, ...patch }) => {
      Object.assign(this.rows.get(String(key))!, patch);
      return { ok: true, key };
    },
    'sessions.delete': ({ key }) => ({ ok: true, deleted: this.rows.delete(String(key)) }),
    'sessions.reset': ({ key }) => ({ ok: true, key }),
    'chat.history': ({ limit, offset, sessionKey }) => {
      const rows = this.history.get(String(sessionKey)) ?? [];
      const end = rows.length - Number(offset ?? 0);
      const from = Math.max(0, end - Number(limit ?? 200));
      const row = this.rows.get(String(sessionKey)) ?? {};
      return {
        sessionKey, sessionId: row.sessionId, messages: rows.slice(from, end), hasMore: from > 0, ...(from > 0 ? { nextOffset: rows.length - from } : {}),
        sessionInfo: { ...row, hasActiveRun: row.hasActiveRun === true, ...(row.hasActiveRun === true ? {} : { activeRunIds: [] }) },
        pendingInputs: { items: [], total: 0 },
      };
    },
    'chat.send': ({ idempotencyKey }) => ({ runId: idempotencyKey, status: 'started' }),
    'chat.abort': ({ runId }) => ({ ok: true, aborted: true, runIds: [runId] }),
    'exec.approval.list': () => [],
    'plugin.approval.list': () => [],
    'question.list': () => ({ questions: [] }),
    'exec.approval.resolve': () => ({ ok: true }),
    'plugin.approval.resolve': () => ({ ok: true }),
    'question.resolve': () => ({ ok: true }),
    'device.pair.list': () => ({ pending: [], paired: [] }),
    'node.pair.list': () => ({ pending: [], paired: [] }),
    'cron.list': () => ({ jobs: [] }),
    'models.list': () => ({ models: [] }),
    'sessions.search': () => ({ results: [] }),
  };

  row(key: string, more: Json = {}): Json {
    const row = { key, kind: 'direct', sessionId: `transcript of ${key}`, updatedAt: NOW, lastInteractionAt: NOW, hasActiveRun: false, archived: false, ...more };
    this.rows.set(key, row);
    return row;
  }

  /** One row of a history. */
  write(key: string, role: string, content: unknown, more: Json = {}): string {
    const rows = this.history.get(key) ?? [];
    const { __openclaw, ...rest } = more;
    const id = `message-${rows.length + 1}`;
    rows.push({ role, content, timestamp: NOW + rows.length * 1_000, __openclaw: { id, seq: rows.length + 1, ...(__openclaw as Json) }, ...rest });
    this.history.set(key, rows);
    return id;
  }

  event(event: string, payload: Json): void {
    this.seq += 1;
    for (const socket of this.sockets) socket.send(JSON.stringify({ type: 'event', event, payload, seq: this.seq }));
  }

  /** The words of a reply so far, as an older Gateway sends them each time. */
  says(runId: string, text: string, sessionKey = KEY): void {
    this.event('chat', { runId, sessionKey, seq: 1, state: 'delta', message: { role: 'assistant', content: [{ type: 'text', text }], timestamp: NOW } });
  }

  ends(runId: string, text = '', sessionKey = KEY): void {
    this.event('chat', { runId, sessionKey, seq: 9, state: 'final', ...(text ? { message: { role: 'assistant', content: [{ type: 'text', text }], timestamp: NOW } } : {}) });
  }

  of(method: string): Json[] {
    return this.asked.filter((one) => one.method === method).map(({ params }) => params);
  }

  /** The connections end, as with a restart. */
  drop(): void {
    this.seq = 0;
    for (const socket of this.sockets) socket.terminate();
  }

  async close(): Promise<void> {
    for (const client of this.server?.clients ?? []) client.terminate();
    this.server?.close();
    this.http?.closeAllConnections();
    await new Promise<void>((resolve) => (this.http ? this.http.close(() => resolve()) : resolve()));
  }
}

const missing = (): never => {
  throw new No('INVALID_REQUEST');
};

/** The Gateway knows a device by its key, and by nothing else. */
function proveDevice({ auth, client, device, role, scopes }: Json, nonce: string): void {
  const { deviceFamily, id, mode, platform } = client as Record<string, string>;
  const { id: name, publicKey, signature, signedAt } = device as { id: string; publicKey: string; signature: string; signedAt: number };
  const raw = Buffer.from(publicKey, 'base64url');
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), type: 'spki', format: 'der' });
  const { token = '' } = auth as { token?: string };
  const text = ['v3', name, id, mode, role, (scopes as string[]).join(','), signedAt, token, nonce, platform, deviceFamily!.toLowerCase()].join('|');
  const isOwn = createHash('sha256').update(raw).digest('hex') === name;
  if (!isOwn || !verify(null, Buffer.from(text), key, Buffer.from(signature, 'base64url'))) throw new No('DEVICE_AUTH_SIGNATURE_INVALID');
}

export interface Started {
  gateway: FakeGateway;
  claw: OpenClaw;
  events: BackendEvent[];
  folder: string;
  of<T extends BackendEvent['type']>(type: T): Extract<BackendEvent, { type: T }>[];
}

const open: { claw: OpenClaw; gateway: FakeGateway }[] = [];
afterEach(async () => {
  for (const { claw, gateway } of open.splice(0)) {
    await claw.stop();
    await gateway.close();
  }
});

/** A Gateway and its backend, which nobody has started yet. `before` sets the Gateway up. */
export async function makeClaw(before: (gateway: FakeGateway) => void = () => {}, local: Partial<Local> = {}): Promise<Pick<Started, 'gateway' | 'claw' | 'folder'>> {
  const gateway = new FakeGateway();
  before(gateway);
  await gateway.listen();
  const folder = temporaryHome();
  const claw = new OpenClaw({
    folder,
    version: '4.0.0',
    local: { gateway: () => gateway.address, media: join(folder, 'media'), state: join(folder, 'state'), ...local },
  });
  open.push({ claw, gateway });
  return { gateway, claw, folder };
}

export async function startClaw(...set: Parameters<typeof makeClaw>): Promise<Started> {
  const made = await makeClaw(...set);
  const events: BackendEvent[] = [];
  await made.claw.start((event) => events.push(event));
  return {
    ...made, events,
    of: <T extends BackendEvent['type']>(type: T) => events.filter((event): event is Extract<BackendEvent, { type: T }> => event.type === type),
  };
}
