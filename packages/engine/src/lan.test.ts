import { once } from 'node:events';
import { request } from 'node:http';
import { Socket, connect, createServer, type AddressInfo } from 'node:net';
import type { Door, Line } from '@clawket/link';
import { FRAME_BYTES } from '@clawket/link/limits';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { LINK_PATH, Lan } from './lan';

const lans: Lan[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(lans.splice(0).map((lan) => lan.turn(false)));
});

/** A listener on this computer alone, and what its lines were given. */
async function listener(options: { port?: number; addresses?: () => string[] } = {}) {
  const doors: Door[] = [];
  const frames: Uint8Array[] = [];
  let closed = 0;
  const changed = vi.fn();
  const lan = new Lan({
    open: (door) => {
      doors.push(door);
      return { frame: (frame: Uint8Array) => frames.push(new Uint8Array(frame)), close: () => { closed += 1; } } as unknown as Line;
    },
    addresses: async () => options.addresses?.() ?? ['127.0.0.1'],
    ...(options.port !== undefined && { port: options.port }),
    changed,
  });
  lans.push(lan);
  await lan.turn(true);
  return { lan, doors, frames, changed, closed: () => closed, port: lan.near[0]?.port ?? 0 };
}

const dial = (port: number, headers: Record<string, string> = {}, path = LINK_PATH): WebSocket => new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
/** `open`, or the status that refused the upgrade. */
const outcome = (socket: WebSocket): Promise<'open' | number | 'error'> => new Promise((done) => {
  socket.on('open', () => done('open'));
  socket.on('unexpected-response', (_request, response) => done(response.statusCode!));
  socket.on('error', () => done('error'));
});
const ask = (port: number, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: string[] }> =>
  new Promise((done, fail) => {
    const sent = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (answer) => {
      let body = '';
      answer.on('data', (data: Buffer) => { body += data.toString(); });
      answer.on('end', () => done({ status: answer.statusCode!, body, headers: Object.keys(answer.headers).sort() }));
    });
    sent.on('error', fail);
    sent.end();
  });

describe('the local listener', () => {
  it('answers everything but the upgrade with an empty 404 that says nothing about it', async () => {
    const { port, doors } = await listener();
    let asked = 0;
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH']) {
      for (const path of ['/', '/v1/link', '/v1/info', '/v1/ask', '/v1/events', '/index.html', '/../..']) {
        const answer = await ask(port, method, path);
        expect(answer, `${method} ${path}`).toEqual({ status: 404, body: '', headers: ['connection', 'content-length', 'date'] });
        asked += 1;
      }
    }
    expect((await ask(port, 'HEAD', '/')).status).toBe(404);
    for (const path of ['/', '/v1/link/', '/v1/link?x=1', '/V1/LINK', '//v1/link', '/v1/events']) {
      expect(await outcome(dial(port, {}, path)), path).toBe(404);
    }
    const broken = await ask(port, 'GET', LINK_PATH, { connection: 'upgrade', upgrade: 'websocket', 'sec-websocket-version': '13' });
    expect(broken).toMatchObject({ status: 404, body: '' });
    expect(doors).toHaveLength(0);
    console.log(`lan: ${asked} requests, all 404 without a word`);
  });

  it('takes apps and refuses web pages', async () => {
    const { port, doors } = await listener();
    const pages = ['http://localhost', 'https://web.clawket.ai', 'HTTPS://example.com', 'http://192.168.1.5:4437', '', 'example.com', 'null, https://example.com'];
    for (const origin of pages) expect(await outcome(dial(port, { origin })), origin).toBe(404);
    expect(doors).toHaveLength(0);
    const apps = [undefined, 'null', 'file://', 'capacitor://localhost', 'clawket://app'];
    for (const origin of apps) {
      const socket = dial(port, origin === undefined ? {} : { origin });
      expect(await outcome(socket), String(origin)).toBe('open');
      socket.close();
    }
    expect(doors).toHaveLength(apps.length);
  });

  it('carries frames, says words outside of them, and ends a socket that says any itself', async () => {
    const { port, doors, frames, closed } = await listener();
    const keepAlive = vi.spyOn(Socket.prototype, 'setKeepAlive');
    const socket = dial(port);
    const heard: { data: Buffer; isBinary: boolean }[] = [];
    socket.on('message', (data: Buffer, isBinary) => heard.push({ data, isBinary }));
    expect(await outcome(socket)).toBe('open');
    expect(keepAlive).toHaveBeenCalledWith(true, 30_000);
    const door = doors[0]!;
    expect(door.way).toBe('near');
    door.hint({ t: 'here' });
    door.send(new Uint8Array([3, 1, 2]));
    socket.send(new Uint8Array(FRAME_BYTES).fill(7));
    await vi.waitFor(() => expect([heard.length, frames.length]).toEqual([2, 1]));
    expect(heard.map(({ data, isBinary }) => (isBinary ? [...data] : data.toString()))).toEqual(['{"t":"here"}', [3, 1, 2]]);
    expect(frames[0]).toHaveLength(FRAME_BYTES);
    socket.send('{"t":"away"}');
    await once(socket, 'close');
    await vi.waitFor(() => expect(closed()).toBe(1));
    const large = dial(port);
    large.on('error', () => {});
    await once(large, 'open');
    large.send(new Uint8Array(FRAME_BYTES + 1));
    expect((await once(large, 'close'))[0]).toBe(1009);
    await vi.waitFor(() => expect(closed()).toBe(2));
    expect(frames).toHaveLength(1);
  });

  it('ends a socket for good when its line is over, also one that does not answer', async () => {
    const { port, doors, closed } = await listener();
    const polite = dial(port);
    await once(polite, 'open');
    doors[0]!.close();
    await once(polite, 'close');
    const silent = connect(port, '127.0.0.1');
    silent.write(`GET ${LINK_PATH} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n\r\n`);
    await once(silent, 'data');
    doors[1]!.close();
    await once(silent, 'close');
    await vi.waitFor(() => expect(closed()).toBe(2));
  });

  it('lets go of a refused socket whose other side does not hang up', async () => {
    const { port, doors } = await listener();
    const held: Socket[] = [];
    // As many as the server takes at once, refused by us and by the WebSocket library.
    for (const reason of ['Origin: https://example.com', 'Sec-WebSocket-Protocol: ,']) {
      for (let time = 0; time < 64; time += 1) {
        const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
        socket.on('error', () => {});
        socket.write(`GET ${LINK_PATH} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n${reason}\r\n\r\n`);
        held.push(socket);
        expect((await once(socket, 'data')).toString()).toMatch(/^HTTP\/1\.1 404 /);
      }
      const app = dial(port);
      expect(await outcome(app), reason).toBe('open');
      app.close();
    }
    expect(doors).toHaveLength(2);
    console.log(`lan: ${held.length} refused sockets held open, none of them takes a place`);
    for (const socket of held) socket.destroy();
  });

  it('has room for 6 sockets of one address and 32 in all, and for new ones when some end', async () => {
    let from = '192.168.1.1';
    // Behind `remoteAddress`, which cannot be replaced. This computer has only a few addresses of its own.
    vi.spyOn(Socket.prototype as unknown as { _getpeername(): object }, '_getpeername').mockImplementation(() => ({ address: from }));
    const { port, closed } = await listener();
    const sockets: WebSocket[] = [];
    const knock = async (): Promise<string | number> => {
      const socket = dial(port);
      const said = await outcome(socket);
      if (said === 'open') sockets.push(socket);
      return said;
    };
    for (let time = 0; time < 6; time += 1) expect(await knock()).toBe('open');
    expect(await knock()).toBe(404);
    for (let host = 2; sockets.length < 32; host += 1) {
      from = `192.168.1.${host}`;
      for (let time = 0; time < 6 && sockets.length < 32; time += 1) expect(await knock()).toBe('open');
    }
    from = '192.168.1.99';
    expect(await knock()).toBe(404);
    sockets.pop()!.close();
    await vi.waitFor(() => expect(closed()).toBe(1));
    expect(await knock()).toBe('open');
  });

  it('takes the port of last time, or the next one that is free', async () => {
    const taken = createServer().listen(0, '127.0.0.1');
    await once(taken, 'listening');
    const { port } = taken.address() as AddressInfo;
    try {
      const other = await listener({ port });
      expect(other.port).toBeGreaterThan(0);
      expect(other.port).not.toBe(port);
    } finally {
      taken.close();
    }
    await once(taken, 'close');
    expect((await listener({ port })).port).toBe(port);
  });

  it('follows the computer to another network, at the same port', async () => {
    let addresses = ['127.0.0.1'];
    const { lan, port, changed, closed } = await listener({ addresses: () => addresses });
    expect(changed).toHaveBeenCalledTimes(1);
    const socket = dial(port);
    await once(socket, 'open');
    await lan.follow();
    expect(changed).toHaveBeenCalledTimes(1);
    // An address that is not of this computer any more when it is tried.
    addresses = ['192.0.2.1'];
    await lan.follow();
    expect(lan.near).toEqual([]);
    await once(socket, 'close');
    await vi.waitFor(() => expect(closed()).toBe(1));
    expect(await outcome(dial(port))).toBe('error');
    addresses = ['127.0.0.1'];
    await lan.follow();
    expect(lan.near).toEqual([{ host: '127.0.0.1', port }]);
    expect(changed).toHaveBeenCalledTimes(3);
    await lan.turn(false);
    expect(lan.near).toEqual([]);
    expect(await outcome(dial(port))).toBe('error');
  });
});
