import { STATUS_CODES, createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Near } from '@clawket/inbox';
import type { Door, Line } from '@clawket/link';
import { ADDRESSES, FRAME_BYTES } from '@clawket/link/limits';
import WebSocket, { WebSocketServer } from 'ws';
import { codeOf } from './store/files';

export const LINK_PATH = '/v1/link';
const SOCKETS = { all: 32, each: 6 } as const;
/** Beside the loopback API's. The last one used comes first, because devices keep the address. */
const PORTS = Array.from({ length: 20 }, (_, at) => 4437 + at);
/** The system asks a silent device after this time and ends the socket when nothing answers. */
const KEEP_ALIVE = 30_000;

export interface LanOptions {
  open(door: Door): Line;
  addresses(): Promise<string[]>;
  /** Where it listened last. */
  port?: number;
  /** `near` is different now. */
  changed(): void;
}

/**
 * The local listener. It knows one path and nothing about anybody: who may talk is decided inside the encryption.
 * It listens on the private addresses alone, never on all of them, because one could lead to the internet.
 */
export class Lan {
  private readonly servers = new Map<string, Server>();
  /** Each with the address it arrived at and the one it came from. */
  private readonly sockets = new Map<WebSocket, { at: string; from: string }>();
  private readonly upgrades = new WebSocketServer({ noServer: true, maxPayload: FRAME_BYTES, perMessageDeflate: false, clientTracking: false });
  private at: number | undefined;
  private isOn = false;
  /** One look at the network after the other. */
  private work: Promise<void> = Promise.resolve();
  private order: string[] = [];

  constructor(private readonly options: LanOptions) {
    this.at = options.port;
    // Without this, a request that is not quite an upgrade would get words for an answer.
    this.upgrades.on('wsClientError', (_error: Error, socket: Duplex) => refuse(socket));
  }

  /** The likeliest address first. */
  get near(): Near[] {
    return this.at === undefined ? [] : this.order.filter((address) => this.servers.has(address)).slice(0, ADDRESSES).map((host) => ({ host, port: this.at! }));
  }

  turn(on: boolean): Promise<void> {
    this.isOn = on;
    return this.follow();
  }

  /** Listens where the computer is now. Called again whenever its networks change. */
  follow(): Promise<void> {
    this.work = this.work.then(() => this.settle()).catch(() => {});
    return this.work;
  }

  private async settle(): Promise<void> {
    const before = JSON.stringify(this.near);
    const wanted = this.isOn ? await this.options.addresses() : [];
    this.order = wanted;
    for (const address of [...this.servers.keys()]) if (!wanted.includes(address)) this.leave(address);
    const missing = wanted.filter((address) => !this.servers.has(address));
    if (missing.length > 0) await this.listen(missing);
    if (JSON.stringify(this.near) !== before) this.options.changed();
  }

  /** All addresses have one port. The one in use stays while something listens on it. */
  private async listen(addresses: string[]): Promise<void> {
    const inUse = this.servers.size > 0;
    const ports = inUse ? [this.at!] : [...new Set([...(this.at === undefined ? [] : [this.at]), ...PORTS, 0])];
    for (const wanted of ports) {
      let port = wanted;
      const made = new Map<string, Server>();
      let isTaken = false;
      for (const address of addresses) {
        const server = await this.serve(address, port).catch((error: unknown) => codeOf(error));
        if (typeof server !== 'string') {
          made.set(address, server);
          port = (server.address() as AddressInfo).port;
        } else if (server === 'EADDRINUSE' || server === 'EACCES') isTaken = true;
        // Any other failure is about the address, which may have just gone.
      }
      if (isTaken && !inUse) {
        for (const server of made.values()) server.close();
        continue;
      }
      for (const [address, server] of made) this.servers.set(address, server);
      if (made.size > 0) this.at = port;
      return;
    }
  }

  private serve(address: string, port: number): Promise<Server> {
    const server = createServer({ headersTimeout: 5000, requestTimeout: 5000, connectionsCheckingInterval: 2000, maxHeaderSize: 8192 });
    // Room for the sockets, and for as many that have not said yet what they want.
    server.maxConnections = SOCKETS.all * 2;
    server.on('request', (_request, response) => {
      response.writeHead(404, { 'content-length': 0, connection: 'close' });
      response.end();
    });
    server.on('upgrade', (request: IncomingMessage, socket: Socket, head: Buffer) => this.upgrade(address, request, socket, head));
    server.on('clientError', (_error, socket) => socket.destroy());
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: address, port, exclusive: true }, () => {
        server.off('error', reject);
        server.on('error', () => {});
        resolve(server);
      });
    });
  }

  private leave(address: string): void {
    this.servers.get(address)?.close();
    this.servers.delete(address);
    for (const [socket, { at }] of this.sockets) if (at === address) socket.terminate();
  }

  private upgrade(at: string, request: IncomingMessage, socket: Socket, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const from = socket.remoteAddress ?? '';
    const fits = this.sockets.size < SOCKETS.all && [...this.sockets.values()].filter((one) => one.from === from).length < SOCKETS.each;
    if (!this.isOn || !fits || request.method !== 'GET' || request.url !== LINK_PATH || !isApp(request.headers.origin)) return refuse(socket);
    // A phone that lost its network never says so.
    socket.setKeepAlive(true, KEEP_ALIVE);
    socket.setNoDelay(true);
    this.upgrades.handleUpgrade(request, socket, head, (opened) => this.connect(opened, { at, from }));
  }

  private connect(socket: WebSocket, way: { at: string; from: string }): void {
    this.sockets.set(socket, way);
    const line = this.options.open(doorOf(socket));
    socket.on('message', (data, isBinary) => {
      // Words outside the encryption only go to the device.
      if (isBinary) line.frame(data as Buffer);
      else socket.terminate();
    });
    // `ws` has just said why, for example that a frame is too large. An end at once would lose that on Windows.
    socket.on('error', () => end(socket));
    socket.on('close', () => {
      this.sockets.delete(socket);
      line.close();
    });
  }
}

const doorOf = (socket: WebSocket): Door => ({
  way: 'near',
  send: (frame) => socket.send(frame),
  waiting: () => socket.bufferedAmount,
  hint: (hint) => socket.send(JSON.stringify(hint)),
  keep: () => {},
  close: () => end(socket),
});

/** A device that is there gets the last words before the end. One that is not cannot hold the socket. */
export function end(socket: WebSocket, patience = 2000): void {
  socket.close();
  setTimeout(() => socket.terminate(), patience).unref();
}

/** After an upgrade the server no longer watches the socket, and the other side could keep its half open for ever. */
export function refuse(socket: Duplex, status = 404): void {
  socket.once('finish', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
}

/**
 * Apps send no origin, `null`, `file://` or their own scheme, web pages the address they are from. Only a first
 * hurdle for pages that knock at every address: a page can get `null` as well, and then the encryption decides.
 */
function isApp(origin: string | undefined): boolean {
  if (origin === undefined || origin === 'null') return true;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(origin)?.[1]?.toLowerCase();
  return scheme !== undefined && scheme !== 'http' && scheme !== 'https';
}
