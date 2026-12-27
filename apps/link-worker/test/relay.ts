import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import NodeSocket from 'ws';
import { CompatWranglerDevProcess } from '../../../tests/compat/live-harness';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');

/** The committed production template on loopback, with `secrets`. Only its route is left out: Wrangler would report that host. */
export async function startRelay(secrets: Record<string, string> = {}): Promise<{ url: string; host: string; output(): string; stop(): Promise<void> }> {
  const template = readFileSync(path.join(here, '../wrangler.example.toml'), 'utf8');
  const config = template
    .replace(/^main = .*$/m, `main = ${JSON.stringify(path.join(here, 'fixture.ts'))}`)
    .replace(/^routes = .*$/m, '')
    .replace(/^\[dev\][^[]*/m, '');
  if (/^(routes|\[dev\])/m.test(config) || !config.includes('fixture.ts')) throw new Error('The template changed its form');
  const folder = mkdtempSync(path.join(tmpdir(), 'clawket-link-relay-'));
  writeFileSync(path.join(folder, 'wrangler.toml'), config);
  const running = await CompatWranglerDevProcess.start({ cwd: root, configPath: path.join(folder, 'wrangler.toml'), envVars: secrets });
  return {
    url: running.baseUrl,
    host: new URL(running.baseUrl).host,
    output: () => running.output,
    async stop() {
      await running.stop();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

type Words = Record<string, unknown> & { t: string };

/** Not in the types yet. */
type SocketOptions = NodeSocket.ClientOptions & { closeTimeout: number };

/** A raw socket that remembers everything it was told. */
export class Line {
  readonly words: Words[] = [];
  readonly frames: Buffer[] = [];
  pongs = 0;
  code?: number;
  readonly open: Promise<void>;
  readonly #socket: NodeSocket;
  readonly #waiting = new Set<() => void>();

  constructor(url: string, headers: Record<string, string> = {}) {
    // The runtime sends a close at once, but keeps the connection of a socket that never spoke.
    // `ws` would report the end only when it gives up waiting for that, after 30 s.
    const options: SocketOptions = { headers, perMessageDeflate: false, closeTimeout: 300 };
    this.#socket = new NodeSocket(url.replace(/^http/, 'ws'), options);
    this.open = new Promise((resolve, reject) => {
      this.#socket.once('open', resolve);
      this.#socket.once('error', reject);
    });
    this.open.catch(() => undefined);
    this.#socket.on('message', (data: Buffer, binary: boolean) => {
      if (binary) this.frames.push(data);
      else if (data.toString() === 'pong') this.pongs += 1;
      else this.words.push(JSON.parse(data.toString()) as Words);
      this.#wake();
    });
    this.#socket.on('close', (code) => {
      this.code = code;
      this.#wake();
    });
  }

  #wake(): void {
    for (const look of [...this.#waiting]) look();
  }

  send(data: string | Uint8Array | object): void {
    this.#socket.send(typeof data === 'string' || data instanceof Uint8Array ? data : JSON.stringify(data));
  }

  /** Returns when the room has handled everything this side sent before. */
  async settled(): Promise<void> {
    // Pings are answered by the runtime and could overtake a frame. A device nobody has is answered by the room.
    const before = this.words.length;
    this.send(numbered(0, new Uint8Array(1)));
    await this.until('answer', () => this.words.slice(before).some((word) => word.t === 'bye' && word.id === 0));
  }

  close(): void {
    this.#socket.close(1000);
  }

  /** Waits until `look` finds something in what this side has received. */
  async until<T>(what: string, look: () => T | undefined | false, ms = 5_000): Promise<T> {
    const found = look();
    if (found !== undefined && found !== false) return found;
    return new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        this.#waiting.delete(check);
      };
      const timer = setTimeout(() => {
        stop();
        reject(new Error(`No ${what} after ${ms} ms; code ${this.code}, words ${JSON.stringify(this.words)}, ${this.frames.length} frames`));
      }, ms);
      const check = () => {
        const value = look();
        if (value === undefined || value === false) return;
        stop();
        resolve(value);
      };
      this.#waiting.add(check);
    });
  }

  word(t: string, ms?: number): Promise<Words> {
    return this.until(`"${t}"`, () => this.words.find((word) => word.t === t), ms);
  }

  closed(ms?: number): Promise<number> {
    return this.until('close', () => this.code, ms);
  }
}

/** A client that asks for a socket and then never answers a close, which every real client does. */
export class Mute {
  closed = false;
  ended = false;
  readonly open: Promise<void>;
  readonly #socket: Socket;

  constructor(url: string, headers: Record<string, string>) {
    const { host, hostname, port, pathname } = new URL(url);
    this.#socket = connect(Number(port), hostname);
    let got = Buffer.alloc(0);
    this.open = new Promise((resolve, reject) => {
      this.#socket.on('data', (data) => {
        got = Buffer.concat([got, data]);
        if (got.includes(' 101 ') && got.includes('\r\n\r\n')) resolve();
        // The first byte of a close frame, its length and the 4 of every code above 4000.
        this.closed ||= got.includes(Buffer.from([0x88, 0x02, 0x0f]));
      });
      this.#socket.once('error', reject);
    });
    for (const event of ['end', 'close', 'error']) this.#socket.on(event, () => (this.ended = true));
    const all = { host, upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-version': '13', ...headers };
    this.#socket.write(`GET ${pathname} HTTP/1.1\r\n${Object.entries(all).map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`);
  }

  /** Sends so many binary frames of 64,000 bytes, as fast as the other side takes them. */
  send(frames: number): void {
    const frame = Buffer.concat([Buffer.from([0x82, 0xfe, 64_000 >> 8, 64_000 & 255, 0, 0, 0, 0]), randomBytes(64_000)]);
    for (let i = 0; i < frames; i++) this.#socket.write(frame);
  }

  end(): void {
    this.#socket.destroy();
  }
}

/** A computer's identity, made for one test. */
export class Identity {
  readonly key: string;
  readonly room: string;
  readonly #secret: KeyObject;

  constructor() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    this.#secret = privateKey;
    this.key = (publicKey.export({ format: 'jwk' }) as { x: string }).x;
    this.room = createHash('sha256').update(Buffer.from(this.key, 'base64url')).digest().subarray(0, 16).toString('base64url');
  }

  proof(host: string, nonce: string, room = this.room): { t: 'proof'; key: string; sig: string } {
    const sig = sign(null, Buffer.from(`clawket-room/1|${host}|${room}|${nonce}`), this.#secret).toString('base64url');
    return { t: 'proof', key: this.key, sig };
  }
}

/** Each test has its own address, because one address may open only ten new rooms an hour. */
export const address = (): Record<string, string> => ({ 'cf-connecting-ip': `203.0.113.${randomBytes(1)[0]}`, 'x-test': 'relay' });

export const numbered = (id: number, frame: Uint8Array): Buffer => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(id);
  return Buffer.concat([head, frame]);
};

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
