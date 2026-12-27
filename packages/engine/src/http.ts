import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Bytes, SourceEvent } from '@clawket/inbox';
import { TO_ENGINE_BYTES } from '@clawket/link/limits';
import WebSocket, { WebSocketServer } from 'ws';
import { answerBytes } from './byte-answer';
import type { Gate } from './gate';
import { refuse } from './lan';
import { turnedAway } from './loopback-policy';
import { listen, type Info } from './owner/endpoint';
import { inTime } from './patience';
import { readUpgrade, type Upgrade } from './upgrade';
import { isJson, type Json } from './store/files';

export interface LoopbackOptions {
  info: Info;
  token: string;
  bridge?: { token: string; upgrade(request: Upgrade): Promise<unknown> };
  /** For whoever has shown the token. Without `send` it only asks. */
  owner(send?: (event: SourceEvent) => void): Gate;
  leave(gate: Gate): void;
  isClosing(): boolean;
}

/** Programs of one user on one computer. */
const MOST_CONNECTIONS = 128;
/** A window that takes nothing for so long is lost. It comes back and gets everything anew. */
const MOST_WAITING = 64 * 1024 * 1024;
/** What a window says: what it looks at. */
const LARGEST_WORD = 16 * 1024;
const HEAD_WITHIN = 10_000;
/** The hub has given its answers by then, so this is only for their way out. */
const LAST_ANSWERS = 1_000;
/** No web page and no program that keeps files gets anything out of an answer. */
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" };

/** What the gate says instead of the bytes. */
class Unread extends Error {
  constructor(readonly said: object) {
    super('Not read');
  }
}

/**
 * The engine for the programs of this computer: the desktop app, the CLI and the Bridges. Whoever shows the owner token
 * is the owner. It serves no page, and there is nothing here that answers without the token.
 */
export class Loopback {
  private readonly server: Server;
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: LARGEST_WORD, perMessageDeflate: false });
  /** Asks and reads. Whoever listens has a gate of its own. */
  private readonly gate: Gate;
  private readonly gates = new Set<Gate>();
  /** Answers under way. */
  private readonly open = new Set<Promise<void>>();
  port = 0;

  constructor(private readonly options: LoopbackOptions) {
    this.gate = options.owner();
    this.gates.add(this.gate);
    this.server = createServer({ headersTimeout: HEAD_WITHIN }, (request, response) => this.answered(request, response));
    this.server.maxConnections = MOST_CONNECTIONS;
    this.server.on('upgrade', (request, socket, head) => this.upgrade(request, socket, head));
    this.server.on('clientError', (_, socket) => socket.destroy());
  }

  async listen(): Promise<number> {
    this.port = await listen(this.server);
    return this.port;
  }

  /** Resolves when the answers under way are out and nothing listens any more. */
  async close(): Promise<void> {
    const ended = new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.server.closeIdleConnections();
    await inTime(LAST_ANSWERS, Promise.allSettled([...this.open])).catch(() => {});
    for (const socket of this.sockets.clients) socket.terminate();
    this.server.closeAllConnections();
    for (const gate of [...this.gates]) this.leave(gate);
    await ended;
  }

  private leave(gate: Gate): void {
    if (this.gates.delete(gate)) this.options.leave(gate);
  }

  private answered(request: IncomingMessage, response: ServerResponse): void {
    // Whatever goes wrong here says nothing about the command, so the answer is one that proves nothing.
    const work = this.answer(request, response).catch(() => { if (response.headersSent) response.destroy(); else this.refuse(request, response, 500); });
    const out = work.then(() => new Promise<void>((resolve) => {
      if (response.writableFinished || response.destroyed) return resolve();
      response.once('close', resolve);
    }));
    this.open.add(out);
    void out.finally(() => this.open.delete(out));
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const bridge = request.url === '/internal/link/offer' || request.url === '/internal/link/join' ? this.options.bridge : undefined;
    const status = turnedAway(request, { port: this.port, token: bridge?.token ?? this.options.token });
    if (status) return this.refuse(request, response, status);
    if (bridge && request.method === 'POST') {
      if (this.options.isClosing()) return say(response, 503, { ok: false, reason: 'not_ready' });
      if (Number(request.headers['content-length']) > 8192) return this.refuse(request, response, 413);
      const text = await bodyOf(request);
      const upgrade = text && text.length <= 8192 && readUpgrade(read(text), request.url === '/internal/link/join');
      if (!upgrade) return say(response, 400, { ok: false, reason: 'unavailable' });
      return say(response, 200, await bridge.upgrade(upgrade));
    }
    // Compared as it was sent: nothing is decoded and no `..` is followed.
    const [path, query = ''] = request.url!.split(/\?(.*)/s);
    switch (`${request.method} ${path}`) {
      case 'GET /v1/info':
        return query ? this.refuse(request, response, 404) : say(response, 200, { v: 1, ...this.options.info });
      case 'POST /v1/ask':
        return query ? this.refuse(request, response, 404) : this.ask(request, response);
      case 'GET /v1/bytes':
        return this.bytes(request, response, new URLSearchParams(query));
      default:
        return this.refuse(request, response, 404);
    }
  }

  private refuse(request: IncomingMessage, response: ServerResponse, status: number): void {
    // What is still coming is not read, so this connection carries nothing else.
    response.writeHead(status, { ...HEADERS, connection: 'close', 'content-length': 0 }).end();
    if (!request.complete) response.once('finish', () => request.destroy());
  }

  private async ask(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const text = Number(request.headers['content-length'] ?? 0) > TO_ENGINE_BYTES ? undefined : await bodyOf(request);
    if (text === undefined) return this.refuse(request, response, 413);
    const { c, p } = read(text) ?? {};
    // `bytes` has an answer of its own.
    if (typeof c !== 'string' || c === 'bytes') return say(response, 400, { code: 'unsupported', error: { say: 'error.unsupported' } });
    const answer = await this.gate.request(c, p);
    if (!answer.ok) return say(response, 400, { code: answer.code, error: answer.error });
    return say(response, 200, answer.json ?? {});
  }

  private async bytes(request: IncomingMessage, response: ServerResponse, query: URLSearchParams): Promise<void> {
    if ([...query.keys()].some((name) => name !== 'ref' && name !== 'small')) return this.refuse(request, response, 404);
    const ref = query.get('ref') ?? '';
    const read = async (part: { at: number; n: number } | 'small'): Promise<Bytes> => {
      const { ok, ...said } = await this.gate.request('bytes', { ref, ...(part === 'small' ? { small: true } : part) });
      if (!ok || !('data' in said) || !said.data) throw new Unread(said);
      return { ...said, data: said.data };
    };
    const answer = await answerBytes(request.headers.range, query.get('small') === '1', read).catch((error: unknown) => {
      if (error instanceof Unread) say(response, 404, error.said);
      else throw error;
    });
    if (!answer) return;
    response.writeHead(answer.status, answer.headers);
    for await (const piece of answer.body) if (!(await write(response, piece))) return;
    response.end();
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const status = turnedAway(request, { port: this.port, token: this.options.token })
      ?? (request.url !== '/v1/events' ? 404 : this.options.isClosing() ? 503 : undefined);
    if (status) return refuse(socket, status);
    this.sockets.handleUpgrade(request, socket, head, (client) => {
      try {
        this.listener(client);
      } catch {
        // What an Agent has said can break a `hello`. The window comes back, and the other Agents go on.
        client.terminate();
      }
    });
  }

  private listener(client: WebSocket): void {
    client.on('error', () => client.terminate());
    const gate = this.options.owner((event) => {
      if (client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > MOST_WAITING) client.terminate();
      else client.send(JSON.stringify(event));
    });
    this.gates.add(gate);
    client.on('message', (data, isBinary) => {
      const said = isBinary ? undefined : read(String(data));
      if (said?.t === 'view' && (said.key === undefined || typeof said.key === 'string')) gate.view(said.key);
      if (said?.t === 'front' && typeof said.on === 'boolean') gate.front(said.on);
    });
    client.on('close', () => this.leave(gate));
  }
}

function say(response: ServerResponse, status: number, data: unknown): void {
  const text = JSON.stringify(data);
  response.writeHead(status, { ...HEADERS, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }).end(text);
}

/** Undefined when it is too much. Rejects when it breaks off, and nothing has begun then. */
async function bodyOf(request: IncomingMessage): Promise<string | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > TO_ENGINE_BYTES) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

function read(text: string): Json | undefined {
  try {
    const data: unknown = JSON.parse(text);
    return isJson(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

/** False when nobody takes it any more. */
async function write(response: ServerResponse, data: Uint8Array): Promise<boolean> {
  if (!response.write(data) && !response.destroyed) {
    await new Promise<void>((resolve) => {
      const done = () => { response.off('drain', done).off('close', done); resolve(); };
      response.once('drain', done).once('close', done);
    });
  }
  return !response.destroyed;
}
