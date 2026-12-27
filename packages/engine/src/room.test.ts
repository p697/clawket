import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Door, Line } from '@clawket/link';
import { ROOM_CLOSE } from '@clawket/link/limits';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import { WebSocketServer } from 'ws';
import { temporaryHome } from '../test/home';
import { Identity } from './identity';
import { Room } from './room';

type Word = Record<string, unknown> & { t: string };

/** The sockets are real, the timers of this side are the test's. */
const until = async (what: () => unknown): Promise<void> => {
  const end = performance.now() + 5000;
  while (!what()) {
    if (performance.now() > end) throw new Error(`Never: ${what.toString()}`);
    await new Promise((done) => setImmediate(done));
  }
};
/** Long enough for everything that is under way on this computer. */
const quiet = async (): Promise<void> => { for (let turn = 0; turn < 200; turn += 1) await new Promise((done) => setImmediate(done)); };

/** A relay that does what the test tells it and writes down what it heard. */
class Relay {
  readonly server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  readonly sockets: WebSocket[] = [];
  readonly paths: string[] = [];
  readonly words: Word[] = [];
  readonly frames: Buffer[] = [];
  pings = 0;
  isSilent = false;
  ios = false;
  /** Refuses the proof of a computer, as a room does that is not its own. */
  isClosed = false;

  constructor() {
    this.server.on('connection', (socket, request) => {
      this.sockets.push(socket);
      this.paths.push(request.url!);
      if (this.isClosed) return socket.close(ROOM_CLOSE.stranger);
      socket.on('message', (data: Buffer, isBinary) => this.hear(socket, data, isBinary));
      if (!this.isSilent) this.say({ t: 'who', nonce: `nonce-${this.sockets.length}` });
    });
  }

  get url(): string { return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`; }
  get socket(): WebSocket { return this.sockets.at(-1)!; }
  say(word: Word): void { this.socket.send(JSON.stringify(word)); }
  frame(id: number, ...bytes: number[]): void { this.socket.send(Buffer.from([0, 0, 0, id, ...bytes])); }
  proofs(): Word[] { return this.words.filter(({ t }) => t === 'proof'); }

  private hear(socket: WebSocket, data: Buffer, isBinary: boolean): void {
    if (isBinary) this.frames.push(data);
    else if (data.toString() === 'ping') {
      this.pings += 1;
      if (!this.isSilent) socket.send('pong');
    } else {
      const word = JSON.parse(data.toString()) as Word;
      this.words.push(word);
      if (word.t === 'proof') socket.send(JSON.stringify({ t: 'ok', push: { ios: this.ios, android: false } }));
    }
  }
}

let relay: Relay;
const rooms: Room[] = [];
beforeEach(async () => {
  relay = new Relay();
  await once(relay.server, 'listening');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  for (const room of rooms.splice(0)) room.close();
  for (const socket of relay.sockets) socket.terminate();
  relay.server.close();
  vi.useRealTimers();
});

function computer(options: { notices?: import('./room').RoomOptions['notices']; relay?: string; proxy?: (host: string) => Promise<string | undefined> } = {}) {
  const keys = new Identity(temporaryHome(), false).need();
  const doors: Door[] = [];
  const log: string[] = [];
  const changes: string[] = [];
  const room: Room = new Room({
    notices: options.notices,
    relay: options.relay ?? relay.url,
    keys,
    open: (door) => {
      const n = doors.push(door);
      return { frame: (frame: Uint8Array) => log.push(`${n}: ${[...frame]}`), close: () => log.push(`${n} closed`) } as unknown as Line;
    },
    changed: () => changes.push(`${room.isOk ? 'ok' : 'away'}${room.isCopied ? ' copied' : ''}`),
    proxy: options.proxy ?? (async () => undefined),
  });
  rooms.push(room);
  return { room, doors, log, changes, keys };
}
async function connected(options?: Parameters<typeof computer>[0]) {
  const all = computer(options);
  all.room.turn(true);
  await until(() => all.room.isOk && relay.words.some(({ t }) => t === 'keys'));
  return all;
}

describe('the computer in its room', () => {
  it('proves itself to the host it dialled and names its push keys', async () => {
    const { keys, changes } = await connected();
    expect(relay.paths).toEqual([`/v1/computer/${keys.room}`]);
    const said = keys.proof(`clawket-room/1|${new URL(relay.url).host}|${keys.room}|nonce-1`);
    expect(relay.words).toEqual([{ t: 'proof', ...said }, { t: 'keys', kids: [] }]);
    expect(relay.pings).toBe(1);
    expect(changes).toEqual(['ok']);
  });

  it('advertises push keys only after proof, routes receipts and acts on sealed data', async () => {
    relay.ios = true;
    const { room } = await connected({ notices: { kids: () => ['key'], act: async b => b === 'sealed' ? 'reply' : undefined } });
    expect(relay.words.at(-1)).toEqual({ t: 'keys', kids: ['key'] });
    expect(room.supports('ios')).toBe(true);
    expect(room.supports('android')).toBe(false);
    const msg = { token: 'token', platform: 'ios' as const, kid: 'key', c: 'sealed', env: 'sandbox' as const,
      keep: 60, tidy: false, badge: 1, sound: true, loud: true, thread: 'a', same: 'b' };
    const result = room.notify(msg);
    await until(() => relay.words.some(w => w.t === 'push'));
    const n = relay.words.find(w => w.t === 'push')!.n;
    relay.say({ t: 'pushed', n, to: 'retry', after: 20 });
    await expect(result).resolves.toEqual({ to: 'retry', after: 20 });
    relay.say({ t: 'act', n: 222, b: 'sealed' });
    await until(() => relay.words.some(w => w.t === 'acted'));
    expect(relay.words.at(-1)).toEqual({ t: 'acted', n: 222, b: 'reply' });
    const waiting = room.notify(msg);
    room.turn(false);
    await expect(waiting).resolves.toEqual({ to: 'retry' });
  });

  it('dials nothing before it is turned on, and nothing but https or this computer', async () => {
    const { room } = computer();
    room.wake();
    vi.advanceTimersByTime(120_000);
    await quiet();
    expect(relay.sockets).toHaveLength(0);
    for (const wrong of ['http://relay.example.com', 'ws://127.0.0.1:1', 'https://relay.example.com/path', 'relay.example.com', 'http://127.0.0.1.example.com:80']) {
      expect(() => computer({ relay: wrong }), wrong).toThrow();
    }
  });

  it('gives every device a line of its own and passes on what belongs to it', async () => {
    const { doors, log, room } = await connected();
    relay.frame(1, 7, 8);
    relay.frame(2, 9);
    relay.frame(1, 5);
    relay.socket.send(Buffer.from([0, 0, 0, 1]));
    await until(() => log.length === 3);
    expect(log).toEqual(['1: 7,8', '2: 9', '1: 5']);
    const [one, two] = doors as [Door, Door];
    expect(one.way).toBe('far');
    one.send(new Uint8Array([4, 2]));
    one.keep();
    one.hint({ t: 'again' });
    one.hint({ t: 'here' });
    two.hint({ t: 'version', min: 1, max: 1 });
    two.close();
    await until(() => relay.words.length === 6);
    expect(relay.frames.map((frame) => [...frame])).toEqual([[0, 0, 0, 1, 4, 2]]);
    expect(relay.words.slice(2)).toEqual([{ t: 'keep', id: 1 }, { t: 'again', id: 1 }, { t: 'version', id: 2, min: 1, max: 1 }, { t: 'drop', id: 2 }]);
    relay.say({ t: 'bye', id: 1 });
    relay.say({ t: 'bye', id: 1 });
    await until(() => log.includes('1 closed'));
    room.turn(false);
    expect(log.slice(3)).toEqual(['1 closed']);
  });

  it('ignores a relay that talks nonsense', async () => {
    const { log, doors } = await connected();
    for (const text of ['', '{', 'null', '[]', '{}', '{"t":"bye"}', '{"t":"bye","id":"1"}', '{"t":"who","nonce":"again"}', '{"t":"act","n":1,"b":"x"}', '{"t":"later"}']) relay.socket.send(text);
    relay.frame(3, 1);
    await until(() => log.length === 1);
    expect(relay.proofs()).toHaveLength(1);
    expect(doors).toHaveLength(1);
  });

  it('takes no frame before the relay has accepted it', async () => {
    relay.isSilent = true;
    const { room, log } = computer();
    room.turn(true);
    await until(() => relay.pings === 1);
    relay.frame(1, 1);
    await quiet();
    expect(log).toEqual([]);
    expect(room.isOk).toBe(false);
  });

  it('pings every 25 seconds and starts over when nothing answers', async () => {
    const { room, log, changes } = await connected();
    relay.frame(1, 1);
    await until(() => log.length === 1);
    for (let ping = 2; ping < 5; ping += 1) {
      vi.advanceTimersByTime(25_000);
      await until(() => relay.pings === ping);
      await quiet();
    }
    expect(relay.sockets).toHaveLength(1);
    relay.isSilent = true;
    vi.advanceTimersByTime(25_000);
    await until(() => relay.pings === 5);
    vi.advanceTimersByTime(10_000);
    expect(room.isOk).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(room.isOk).toBe(false);
    expect(log).toEqual(['1: 1', '1 closed']);
    // The old connection was only slow. What it still says is about nobody any more.
    relay.say({ t: 'ok', push: { ios: false, android: false } });
    relay.frame(1, 1);
    await quiet();
    expect(room.isOk).toBe(false);
    expect(log).toHaveLength(2);
    relay.isSilent = false;
    vi.advanceTimersByTime(1000);
    await until(() => room.isOk);
    expect(changes).toEqual(['ok', 'away', 'ok']);
  });

  it('asks at once whether its connection is alive after the computer slept', async () => {
    await connected();
    await quiet();
    vi.setSystemTime(Date.now() + 60 * 60_000);
    vi.advanceTimersByTime(5000);
    await until(() => relay.pings === 2);
  });

  it('waits longer after every failure, up to 30 seconds, and not at all when the network changed', async () => {
    relay.isClosed = true;
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const { room } = computer();
    room.turn(true);
    const waits: number[] = [];
    for (let attempt = 1; attempt < 10; attempt += 1) {
      await until(() => relay.sockets.length === attempt);
      await until(() => vi.getTimerCount() > 1);
      await quiet();
      let waited = 0;
      while (relay.sockets.length === attempt) {
        vi.advanceTimersByTime(500);
        waited += 500;
        await quiet();
      }
      waits.push(waited);
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
    const before = relay.sockets.length;
    await quiet();
    room.wake();
    await until(() => relay.sockets.length === before + 1);
    await quiet();
    room.turn(true);
    await until(() => relay.sockets.length === before + 2);
  }, 20_000);

  it('stops after another copy of this computer has taken the room three times', async () => {
    const { room, changes } = await connected();
    for (const attempt of [1, 2, 3]) {
      await until(() => relay.sockets.length === attempt && room.isOk);
      relay.socket.close(ROOM_CLOSE.replaced);
      await until(() => !room.isOk);
      if (attempt < 3) vi.advanceTimersByTime(1000);
    }
    expect(room.isCopied).toBe(true);
    expect(changes.at(-1)).toBe('away copied');
    vi.advanceTimersByTime(60 * 60_000);
    room.wake();
    await quiet();
    expect(relay.sockets).toHaveLength(3);
    room.turn(true);
    // Said at once: the relay may be out of reach by now, and then nothing else would take the reason back.
    expect(changes.at(-1)).toBe('away');
    await until(() => room.isOk);
    expect(room.isCopied).toBe(false);
  });

  it('goes on when that is spread over a longer time', async () => {
    const { room } = await connected();
    for (let attempt = 1; attempt < 6; attempt += 1) {
      await until(() => relay.sockets.length === attempt && room.isOk);
      // Long enough to count as steady, so that the next attempt comes at once.
      vi.advanceTimersByTime(20_000);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      relay.socket.close(ROOM_CLOSE.replaced);
      await until(() => !room.isOk);
      vi.advanceTimersByTime(1000);
    }
    await until(() => room.isOk);
    expect(room.isCopied).toBe(false);
  });

  it('ends all lines and stays away when it is turned off', async () => {
    const { room, log } = await connected();
    relay.frame(1, 1);
    await until(() => log.length === 1);
    room.turn(false);
    expect(log).toEqual(['1: 1', '1 closed']);
    expect(room.isOk).toBe(false);
    vi.advanceTimersByTime(120_000);
    await quiet();
    expect(relay.sockets).toHaveLength(1);
  });
});

describe('a proxy', () => {
  /** Takes CONNECT and leads every host to the test's relay, without encryption of its own. */
  async function proxy() {
    const asked: string[] = [];
    const open: Socket[] = [];
    const server = createServer().listen(0, '127.0.0.1');
    server.on('connect', (request, socket) => {
      asked.push(request.url!);
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      open.push(socket as Socket);
    });
    await once(server, 'listening');
    return { asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { open.forEach((socket) => socket.destroy()); server.close(); } };
  }

  it('is used for the relay, and left out every other time when it does not work', async () => {
    const between = await proxy();
    const closed = createServer().listen(0, '127.0.0.1');
    await once(closed, 'listening');
    const direct: number[] = [];
    closed.on('connection', (socket) => { direct.push(between.asked.length); socket.destroy(); });
    const { port } = closed.address() as AddressInfo;
    const hosts: string[] = [];
    // Nobody speaks TLS at that port, so both ways fail and the order shows.
    const { room } = computer({ relay: `https://localhost:${port}`, proxy: async (host) => { hosts.push(host); return between.url; } });
    room.turn(true);
    await until(() => between.asked.length === 1);
    for (const [asked, met] of [[1, 1], [2, 1], [2, 2]] as const) {
      await until(() => { vi.advanceTimersByTime(1000); return between.asked.length >= asked && direct.length >= met; });
      await quiet();
    }
    expect(between.asked[0]).toBe(`localhost:${port}`);
    expect(direct).toEqual([1, 2]);
    expect(new Set(hosts)).toEqual(new Set(['localhost']));
    between.close();
    closed.close();
  });

  it('is never asked for a relay on this computer', async () => {
    const lookup = vi.fn(async () => 'http://127.0.0.1:1');
    await connected({ proxy: lookup });
    expect(lookup).not.toHaveBeenCalled();
  });
});
