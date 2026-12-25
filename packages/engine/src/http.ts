import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { SourceEvent } from '@clawket/inbox';
import { RANGE_BYTES, TO_ENGINE_BYTES } from '@clawket/link/limits';
import WebSocket, { WebSocketServer } from 'ws';
import type { Gate } from './gate';
import { rangeOf, turnedAway } from './loopback-policy';
import { listen, type Info } from './owner/endpoint';
import { inTime } from './patience';
import { isJson, type Json } from './store/files';

export interface LoopbackOptions {
  info: Info;
  token: string;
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
/** A reader that takes nothing holds the end of the engine up no longer than this. */
const LAST_ANSWERS = 3_000;
/** No web page and no program that keeps files gets anything out of an answer. */
const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" };

type Piece = { data: Uint8Array; mime?: string; name?: string; size?: number };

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
    const status = turnedAway(request, { port: this.port, token: this.options.token });
    if (status) return this.refuse(request, response, status);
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
    const read = async (params: Json): Promise<Piece | undefined> => {
      const answer = await this.gate.request('bytes', { ref, ...params });
      if (answer.ok && answer.data) return { data: answer.data, mime: answer.mime, name: answer.name, size: answer.size };
      if (!response.headersSent) say(response, 404, answer.ok ? {} : { code: answer.code, error: answer.error });
      return undefined;
    };
    if (query.get('small') === '1') {
      const small = await read({ small: true });
      if (small) response.writeHead(200, { ...about(small), 'content-length': small.data.length }).end(small.data);
      return;
    }
    const range = rangeOf(request.headers.range);
    const asked = range && 'from' in range ? range : { from: 0 };
    const limit = asked.to === undefined ? RANGE_BYTES : asked.to - asked.from + 1;
    const first = await read({ at: asked.from, n: range && 'last' in range ? 0 : Math.min(limit, RANGE_BYTES) });
    if (!first) return;
    const size = first.size ?? first.data.length;
    const from = range && 'last' in range ? Math.max(0, size - range.last) : asked.from;
    const to = Math.min(asked.to ?? size - 1, size - 1);
    if (range && from > to) {
      response.writeHead(416, { ...HEADERS, 'content-range': `bytes */${size}`, 'content-length': 0 }).end();
      return;
    }
    response.writeHead(range ? 206 : 200, {
      ...about(first), 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}),
    });
    // Piece by piece, so that each one is decided about and a long film fills no memory.
    for (let at = from, piece: Piece | undefined = from === asked.from ? first : undefined; at <= to; piece = undefined) {
      const next = piece?.data.length ? piece : await read({ at, n: Math.min(to - at + 1, RANGE_BYTES) });
      // The rest is not there any more. A cut answer says so, and a short one would look whole.
      if (!next?.data.length) return void response.destroy();
      if (!(await write(response, next.data))) return;
      at += next.data.length;
    }
    response.end();
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const status = turnedAway(request, { port: this.port, token: this.options.token })
      ?? (request.url !== '/v1/events' ? 404 : this.options.isClosing() ? 503 : undefined);
    if (status) return void socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    this.sockets.handleUpgrade(request, socket, head, (client) => this.listener(client));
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

function about({ mime = '', name = '' }: Piece): Record<string, string> {
  // Names and kinds come from files and Agents. Half a character in a name would throw.
  const written = encodeURIComponent(Buffer.from(name).toString()).replace(/['()*!]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);
  return {
    ...HEADERS,
    'content-type': /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(mime) ? mime : 'application/octet-stream',
    'content-disposition': `attachment; filename*=UTF-8''${written}`,
  };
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
