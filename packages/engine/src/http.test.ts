import { once } from 'node:events';
import { request as send, type IncomingHttpHeaders } from 'node:http';
import { connect, type Socket } from 'node:net';
import { Refused, type SourceEvent } from '@clawket/inbox';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { FakeHub } from '../test/hub';
import { Gate, type LinkSide } from './gate';
import { Loopback } from './http';
import { OWNER } from './permissions';

const token = 'f'.repeat(64);
const info = { nonce: '0'.repeat(32), api: 1, version: '4.0.0', by: 'desktop' as const };
const LINK: LinkSide = { host: () => ({ devices: [] }), cameFrom: () => [], ask: () => undefined, waiting: () => [] };

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const one of open.splice(0).reverse()) await one.close();
  vi.unstubAllEnvs();
});

async function world() {
  vi.stubEnv('CLAWKET_ENGINE_PORT', '0');
  const hub = new FakeHub();
  const left: Gate[] = [];
  const loopback = new Loopback({
    info, token,
    owner: (on) => {
      const gate = new Gate({ hub, link: LINK, who: () => OWNER, send: on ?? (() => {}) });
      if (on) gate.open();
      return gate;
    },
    leave: (gate) => { left.push(gate); gate.close(); },
    isClosing: () => hub.isClosing,
  });
  const port = await loopback.listen();
  open.push(loopback);
  type Asked = { method?: string; headers?: Record<string, string>; body?: string | Buffer };
  const call = (path: string, { body, headers = {}, method = body === undefined ? 'GET' : 'POST' }: Asked = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> =>
    new Promise((resolve, reject) => {
      const sent = send({ host: '127.0.0.1', port, path, method, agent: false, headers: { 'x-clawket': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } }, (answer) => {
        const parts: Buffer[] = [];
        answer.on('data', (part: Buffer) => parts.push(part)).on('error', reject)
          .on('end', () => (answer.complete ? resolve({ status: answer.statusCode!, headers: answer.headers, body: Buffer.concat(parts) }) : reject(new Error('cut'))));
      });
      sent.on('error', reject);
      sent.end(body);
    });
  const ask = async (c: unknown, p: unknown = {}) => {
    const { body, status } = await call('/v1/ask', { body: JSON.stringify({ c, p }) });
    return { status, data: JSON.parse(body.toString()) };
  };
  const listen = async (headers: Record<string, string> = { 'x-clawket': token }, path = '/v1/events') => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    const heard: SourceEvent[] = [];
    socket.on('message', (data) => heard.push(JSON.parse(String(data))));
    const status = await new Promise<number>((resolve) => {
      socket.on('open', () => resolve(101));
      socket.on('unexpected-response', (_, answer) => { resolve(answer.statusCode!); answer.destroy(); });
      socket.on('error', () => resolve(0));
    });
    open.push({ close: () => socket.terminate() });
    return { socket, heard, status };
  };
  return { hub, loopback, port, call, ask, listen, left };
}

describe('the loopback server', () => {
  it('answers nobody without the token, and says nothing about what exists', async () => {
    const { call, port } = await world();
    for (const path of ['/', '/v1/info', '/v1/ask', '/v1/events', '/v1/bytes?ref=x', '/nothing']) {
      const none = await call(path, { headers: { 'x-clawket': 'wrong' } });
      expect([none.status, none.body.length, none.headers['access-control-allow-origin']], path).toEqual([401, 0, undefined]);
    }
    for (const path of ['/', '/index.html', '/v1', '/v1/info/', '/v1/info?token=x', '/v1//info', '/v1/%69nfo', '/v1/x/../info', '/v1/ask', '/v1/events', '/internal/link/join', `/v1/bytes?ref=x@codex:app&token=${token}`]) {
      expect((await call(path)).status, path).toBe(404);
    }
    expect((await call(`/v1/info?x-clawket=${token}`, { headers: { 'x-clawket': '' } })).status).toBe(401);
    expect((await call('/v1/info', { headers: { host: 'evil.example' } })).status).toBe(421);
    expect((await call('/v1/info', { headers: { origin: `http://127.0.0.1:${port}` } })).status).toBe(403);
    expect((await call('/v1/ask', { method: 'OPTIONS' })).status).toBe(405);
    expect((await call('/v1/ask', { body: '{"c":"stop"}', headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    const { body, headers, status } = await call('/v1/info');
    expect([status, JSON.parse(body.toString())]).toEqual([200, { v: 1, ...info }]);
    expect(headers).toMatchObject({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  });

  it('listens on this computer alone', async () => {
    const { port } = await world();
    const elsewhere = connect({ host: '::1', port });
    expect(await new Promise((resolve) => elsewhere.on('error', () => resolve('refused')).on('connect', () => resolve('open')))).toBe('refused');
  });

  it('carries a command out as the owner, and hands on what the hub says', async () => {
    const { ask, call, hub } = await world();
    expect(await ask('conv', { key: 'codex:secret' })).toMatchObject({ status: 200, data: { key: 'codex:secret' } });
    expect(hub.asked).toEqual([{ by: 'here', name: 'conv', params: { key: 'codex:secret' } }]);
    hub.answer = () => { throw new Refused({ say: 'error.finishFirst' }); };
    expect(await ask('stop', { key: 'codex:app' })).toEqual({ status: 400, data: { code: 'refused', error: { say: 'error.finishFirst' } } });
    hub.answer = () => { throw new Error('private words'); };
    expect(await ask('stop', { key: 'codex:app' })).toEqual({ status: 400, data: { code: 'failed', error: { say: 'error.uncertain' } } });
    for (const name of ['nothing', 'bytes', 'constructor', undefined, 7]) expect((await ask(name)).data.code, String(name)).toBe('unsupported');
    for (const body of ['', 'x', '[]', 'null', '"c"']) expect((await call('/v1/ask', { body })).status, body).toBe(400);
    expect((await call('/v1/ask', { body: Buffer.alloc(33 * 1024 * 1024, 32) }).catch(() => ({ status: 413 }))).status).toBe(413);
    // A command that names itself in the address reaches nobody.
    const asked = hub.asked.length;
    expect((await call('/v1/ask?c=stop', { body: '{}' })).status).toBe(404);
    expect(hub.asked).toHaveLength(asked);
  });

  it('gives a file whole, in ranges and small, and says why not', async () => {
    const { call, hub } = await world();
    const path = '/v1/bytes?ref=x%40codex%3Aapp';
    const whole = await call(path);
    expect([whole.status, whole.body.length]).toEqual([200, 1_000_000]);
    expect(whole.headers).toMatchObject({ 'content-type': 'image/png', 'accept-ranges': 'bytes', 'content-disposition': "inline; filename*=UTF-8''picture.png", 'content-security-policy': expect.stringContaining('sandbox') });
    expect(hub.asked.length).toBeGreaterThan(2);
    const cases: [string, number, number, string | undefined][] = [
      ['bytes=0-9', 206, 10, 'bytes 0-9/1000000'], ['bytes=999990-', 206, 10, 'bytes 999990-999999/1000000'], ['bytes=-7', 206, 7, 'bytes 999993-999999/1000000'],
      ['bytes=10-2000000', 206, 999_990, 'bytes 10-999999/1000000'], ['bytes=1000000-', 416, 0, 'bytes */1000000'], ['bytes=0-1,4-5', 200, 1_000_000, undefined],
    ];
    for (const [range, status, length, of] of cases) {
      const part = await call(path, { headers: { range } });
      expect([part.status, part.body.length, part.headers['content-range']], range).toEqual([status, length, of]);
    }
    hub.asked.length = 0;
    expect((await call(`${path}&small=1`)).status).toBe(200);
    expect(hub.asked).toMatchObject([{ params: { part: 'small' } }]);
    const missing = await call('/v1/bytes?ref=missing@codex:app');
    expect([missing.status, JSON.parse(missing.body.toString())]).toEqual([404, { code: 'refused', error: { say: 'file.gone' } }]);
  });

  it('writes no name and no kind of a file into a head as it stands', async () => {
    const { call, hub } = await world();
    hub.bytes = async () => ({ data: Buffer.from('x'), size: 1, mime: 'text/html\r\nset-cookie: a=b', name: 'a"\r\nx: y;é\ud800\'(1).png' });
    const { headers } = await call('/v1/bytes?ref=x@codex:app');
    expect(headers).toMatchObject({ 'content-type': 'application/octet-stream' });
    expect(headers['content-disposition']).toBe("attachment; filename*=UTF-8''a%22%0D%0Ax%3A%20y%3B%C3%A9%EF%BF%BD%27%281%29.png");
    expect(headers).not.toHaveProperty('set-cookie');
  });

  it('cuts an answer that cannot be finished, so that it never looks whole', async () => {
    const { call, hub } = await world();
    const bytes = hub.bytes.bind(hub);
    let pieces = 0;
    hub.bytes = async (ref, part) => {
      if (++pieces > 1) throw new Refused({ say: 'file.changed' });
      return bytes(ref, part);
    };
    await expect(call('/v1/bytes?ref=x@codex:app')).rejects.toThrow();
  });
});

describe('a window that listens', () => {
  it('gets in with the token alone, never from a page', async () => {
    const { listen, port, hub } = await world();
    expect((await listen({})).status).toBe(401);
    expect((await listen({ 'x-clawket': token, origin: `http://127.0.0.1:${port}` })).status).toBe(403);
    expect((await listen({ 'x-clawket': token, host: `localhost:${port}` })).status).toBe(421);
    expect((await listen({ 'x-clawket': token }, '/v1/events?a')).status).toBe(404);
    expect((await listen({ 'x-clawket': token }, '/v1/info')).status).toBe(404);
    expect(hub.open.size).toBe(0);
    hub.isClosing = true;
    expect((await listen()).status).toBe(503);
  });

  it('hears everything the owner may, says where it looks, and leaves nothing behind', async () => {
    const { hub, left, listen } = await world();
    const { heard, socket } = await listen();
    await vi.waitFor(() => expect(heard).toMatchObject([{ t: 'hello', me: { id: 'here', owner: true } }]));
    socket.send(JSON.stringify({ t: 'view', key: 'codex:app' }));
    socket.send(JSON.stringify({ t: 'front', on: true }));
    for (const odd of ['x', '[]', '{"t":"view","key":7}', '{"t":"front","on":"yes"}', '{"t":"ask","c":"stop"}', Buffer.from('{"t":"front","on":false}')]) socket.send(odd);
    socket.send(JSON.stringify({ t: 'view' }));
    await vi.waitFor(() => expect(hub.log).toEqual(['attach here', 'view here codex:app', 'front here true', 'view here -']));
    hub.tell({ t: 'touch', key: 'codex:app' });
    await vi.waitFor(() => expect(heard.at(-1)).toEqual({ t: 'touch', key: 'codex:app' }));
    socket.close();
    await vi.waitFor(() => expect(hub.open.size).toBe(0));
    expect(left).toHaveLength(1);
  });

  it('ends alone when its first event cannot be made', async () => {
    const { ask, hub, listen } = await world();
    const attach = hub.attach.bind(hub);
    hub.attach = () => { throw new Error('An odd row'); };
    const { socket } = await listen();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    hub.attach = attach;
    expect((await ask('conv', { key: 'codex:app' })).status).toBe(200);
    expect((await listen()).status).toBe(101);
  });

  it('is not listened to when it says too much at once', async () => {
    const { hub, listen } = await world();
    const { socket } = await listen();
    socket.send(JSON.stringify({ t: 'view', key: 'x'.repeat(20_000) }));
    await vi.waitFor(() => expect(hub.open.size).toBe(0));
  });
});

describe('the end', () => {
  it('waits for nobody who was turned away and does not hang up', async () => {
    const { call, hub, loopback, port } = await world();
    const held: Socket[] = [];
    const knock = async (headers: string): Promise<string> => {
      const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
      socket.on('error', () => {});
      held.push(socket);
      socket.write(`GET /v1/events HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${headers}\r\n`);
      return String((await once(socket, 'data'))[0]).split('\r\n')[0]!;
    };
    // More than the server takes at once.
    for (let time = 0; time < 130; time += 1) expect(await knock('')).toBe('HTTP/1.1 401 Unauthorized');
    expect((await call('/v1/info')).status).toBe(200);
    hub.isClosing = true;
    expect(await knock(`X-Clawket: ${token}\r\n`)).toBe('HTTP/1.1 503 Service Unavailable');
    await loopback.close();
    console.log(`loopback: ${held.length} refused sockets held open, and the end waits for none`);
    for (const socket of held) socket.destroy();
  });

  it('waits for the answers under way and leaves no connection open', async () => {
    const { ask, call, hub, listen, loopback } = await world();
    const { socket } = await listen();
    let finish = () => {};
    hub.answer = () => new Promise((resolve) => { finish = () => resolve({ done: true }); });
    const under = ask('stop', { key: 'codex:app' });
    await vi.waitFor(() => expect(hub.asked).toHaveLength(1));
    const closed = loopback.close();
    let isClosed = false;
    void closed.then(() => { isClosed = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(isClosed).toBe(false);
    finish();
    expect(await under).toEqual({ status: 200, data: { done: true } });
    await closed;
    expect(hub.open.size).toBe(0);
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    await expect(call('/v1/info')).rejects.toThrow(/ECONNREFUSED/);
  });
});
