import { Refused, type SourceEvent } from '@clawket/inbox';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { temporaryHome } from '../test/home';
import { hurried } from '../test/hurried';
import { fake } from '../test/serve';
import { SilentEngine, attach, attachOrStart, type Client } from './client';
import { announceHandover } from './owner/handover';
import { newOwner, takeLock } from './owner/lock';
import { startEngine, type Engine } from './start';

const open: (Engine | Client)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const one of open.splice(0)) await ('stop' in one ? one.stop() : one.close());
});

async function engine(home = temporaryHome(), version = '1.0.0') {
  const played = fake();
  const started = (await startEngine({ home, version, by: 'terminal', serve: played.serve }))!;
  open.push(started);
  return { home, played, engine: started };
}
async function attached() {
  const all = await engine();
  const client = (await attach(all.home))!;
  open.push(client);
  return { ...all, client };
}
const why = (work: Promise<unknown>) => work.then((value) => value, (error) => (error instanceof Refused ? error.why.say : `${error}`));
const send = (client: Client, nonce = 'nonce-of-a-message') => client.ask('send', { key: 'codex:a', text: 'hi', nonce });
const heard = (client: Client) => {
  const events: SourceEvent[] = [];
  client.on((event) => events.push(event));
  return { events, kinds: () => events.map(({ t }) => t) };
};

describe('asking', () => {
  it('sends the command as JSON with the token, and never an Origin', async () => {
    const { client, played, engine: { info } } = await attached();
    expect(client.info).toEqual(info);
    expect(await send(client)).toEqual({ to: 'sent' });
    const [{ path, headers, body }] = played.asked as [(typeof played.asked)[number]];
    expect([path, body]).toEqual(['/v1/ask', { c: 'send', p: { key: 'codex:a', text: 'hi', nonce: 'nonce-of-a-message' } }]);
    expect(headers).toMatchObject({ 'content-type': 'application/json', 'x-clawket': expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(headers.host).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(headers).not.toHaveProperty('origin');
  });

  it('takes only an answer that proves it for a refusal', async () => {
    const { client, played } = await attached();
    const outcomes = async (status: number, body: string) => {
      played.answer = (_, response) => {
        response.writeHead(status).end(body);
        return true;
      };
      return [await why(send(client)), await why(client.ask('stop', { key: 'codex:a' })), await why(client.ask('conv', { key: 'codex:a' }))];
    };
    const all = (say: string) => [say, say, say];
    const unknown = [{ to: 'unsure' }, 'error.uncertain', 'error.offline'];
    expect(await outcomes(400, '{"code":"refused","error":{"say":"route.busyInClawket"}}')).toEqual(all('route.busyInClawket'));
    expect(await outcomes(400, '{"code":"offline"}')).toEqual(all('error.offline'));
    expect(await outcomes(400, '{"code":"unsupported"}')).toEqual(all('error.unsupported'));
    expect(await outcomes(413, 'too large')).toEqual(all('error.other'));
    // `failed`, a code nobody knows, a crash and half an answer prove nothing.
    expect(await outcomes(400, '{"code":"failed","error":{"say":"error.other"}}')).toEqual(unknown);
    expect(await outcomes(400, '{"code":"new"}')).toEqual(unknown);
    expect(await outcomes(500, '')).toEqual(unknown);
    expect(await outcomes(200, '{"to":"se')).toEqual(unknown);
  });

  it('knows nothing once the connection is lost after the command was written, and does not repeat it', async () => {
    const { client, played } = await attached();
    let taken = 0;
    played.answer = (request) => {
      taken += 1;
      request.socket.destroy();
      return true;
    };
    expect([await why(send(client)), await why(client.ask('remove', { key: 'codex:a' }))]).toEqual([{ to: 'unsure' }, 'error.uncertain']);
    expect(taken).toBe(2);
    played.answer = (_, response) => {
      taken += 1;
      response.writeHead(200, { 'content-length': 100 });
      response.write('{"to":');
      setTimeout(() => response.destroy(), 50);
      return true;
    };
    expect(await why(send(client))).toEqual({ to: 'unsure' });
    expect(taken).toBe(3);
  });

  it('refuses at once while no engine is there, and finds the next one', async () => {
    const { home, client, engine: first } = await attached();
    await first.stop();
    expect([await why(send(client)), await why(client.ask('stop', { key: 'codex:a' }))]).toEqual(['error.offline', 'error.offline']);
    const next = await engine(home);
    expect(await send(client)).toEqual({ to: 'sent' });
    expect(client.info.nonce).toBe(next.engine.info.nonce);
    client.close();
    expect(await why(send(client))).toBe('error.offline');
    expect(next.played.asked).toHaveLength(1);
  });

  it('reads the token again when it is not taken', async () => {
    const { home, client, engine: first } = await attached();
    await first.stop();
    writeFileSync(join(home, 'owner.token'), 'f'.repeat(64));
    const next = await engine(home);
    expect(await send(client)).toEqual({ to: 'sent' });
    expect(next.played.asked[0]!.headers['x-clawket']).toBe('f'.repeat(64));
  });

  it('never talks to the port of an engine whose process has ended', async () => {
    let visitors = 0;
    const stranger = createServer((socket) => { visitors += 1; socket.destroy(); }).listen(0, '127.0.0.1');
    await once(stranger, 'listening');
    const { client, played } = await attached();
    const ended = () => Object.assign((client as unknown as { reached: object }).reached, { pid: 2 ** 31 - 1, port: (stranger.address() as AddressInfo).port });
    ended();
    // The folder still names a running owner, so it looks again and goes there.
    expect(await send(client)).toEqual({ to: 'sent' });
    ended();
    const { kinds } = heard(client);
    await vi.waitFor(() => expect(kinds()).toEqual(['up', 'hello']));
    stranger.close();
    expect([played.asked.map(({ path }) => path), visitors]).toEqual([['/v1/ask', '/v1/events'], 0]);
  });
});

describe('files', () => {
  it('come whole, in part or small, with their name and size', async () => {
    const { client, played } = await attached();
    played.answer = (request, response) => {
      const part = /bytes=(\d+)-(\d+)/.exec(request.headers.range ?? '');
      const data = Buffer.from('0123456789');
      const headers = { 'content-type': 'image/png', 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent('\u732b \u54aa.png')}` };
      if (part) response.writeHead(206, { ...headers, 'content-range': `bytes ${part[1]}-${part[2]}/10` }).end(data.subarray(Number(part[1]), Number(part[2]) + 1));
      else response.writeHead(200, headers).end(data);
      return true;
    };
    const { data, ...about } = await client.bytes('codex:a/1 & 2');
    expect([Buffer.from(data).toString(), about]).toEqual(['0123456789', { mime: 'image/png', name: '\u732b \u54aa.png', size: 10 }]);
    const part = await client.bytes('r', { at: 2, n: 3 });
    expect([Buffer.from(part.data).toString(), part.size]).toEqual(['234', 10]);
    await client.bytes('r', 'small');
    expect(played.asked.map(({ path }) => path)).toEqual(['/v1/bytes?ref=codex%3Aa%2F1+%26+2', '/v1/bytes?ref=r', '/v1/bytes?ref=r&small=1']);
  });

  it('are refused with the code of the engine, else as failed', async () => {
    const { client, played, engine: running } = await attached();
    played.answer = (_, response) => Boolean(response.writeHead(404).end('{"code":"gone","error":{"say":"file.secret"}}'));
    expect(await why(client.bytes('r'))).toBe('file.secret');
    played.answer = (_, response) => Boolean(response.writeHead(404).end());
    expect(await why(client.bytes('r'))).toBe('file.failed');
    played.answer = (request) => Boolean(request.socket.destroy());
    expect(await why(client.bytes('r'))).toBe('file.failed');
    await running.stop();
    expect(await why(client.bytes('r'))).toBe('error.offline');
  });
});

describe('events', () => {
  it('begin with `up` and `hello`, and pass on what this version does not know', async () => {
    const { client, played } = await attached();
    client.view('codex:a');
    client.front(true);
    const { events, kinds } = heard(client);
    await vi.waitFor(() => expect(kinds()).toEqual(['up', 'hello']));
    expect(events[0]).toEqual({ t: 'up', way: 'here' });
    // Said before the stream was open, and again whenever it opens.
    await vi.waitFor(() => expect(played.told).toEqual([{ t: 'front', on: true }, { t: 'view', key: 'codex:a' }]));
    client.view();
    await vi.waitFor(() => expect(played.told.at(-1)).toEqual({ t: 'view' }));
    for (const event of ['no json', '[1]', '{"t":7}', { t: 'later', x: 1 }]) played.emit(event);
    await vi.waitFor(() => expect(events.slice(2)).toEqual([{ t: 'later', x: 1 }]));
  });

  it('begin anew for the next listener, and nobody listens in between', async () => {
    const { client, played } = await attached();
    const kinds: string[] = [];
    const listen = () => client.on(({ t }) => kinds.push(t));
    const leave = listen();
    expect(listen).toThrow('one listener');
    await vi.waitFor(() => expect(kinds).toEqual(['up', 'hello']));
    leave();
    await vi.waitFor(() => expect(played.streams()).toBe(0));
    client.view('codex:a');
    const again = listen();
    // One that has left already must not end the stream of the next.
    leave();
    await vi.waitFor(() => expect(kinds).toEqual(['up', 'hello', 'up', 'hello']));
    await vi.waitFor(() => expect(played.told).toEqual([{ t: 'view', key: 'codex:a' }]));
    // Gone before the stream is open.
    again();
    listen()();
    await vi.waitFor(() => expect(played.streams()).toBe(0));
    expect(kinds).toHaveLength(4);
  });

  it('come from the engine there is by then, for a listener that comes late', async () => {
    const { home, client, engine: first } = await attached();
    await first.stop();
    const next = await engine(home);
    const { kinds } = heard(client);
    await vi.waitFor(() => expect(kinds()).toEqual(['up', 'hello']), 5000);
    expect(client.info.nonce).toBe(next.engine.info.nonce);
  });

  it('say when the engine is gone, and begin again with `hello` at the next one', async () => {
    const { home, client, engine: first } = await attached();
    client.view('codex:a');
    const { events, kinds } = heard(client);
    await vi.waitFor(() => expect(kinds()).toEqual(['up', 'hello']));
    await first.stop();
    await vi.waitFor(() => expect(kinds()).toEqual(['up', 'hello', 'down']));
    expect(events[2]).toEqual({ t: 'down', why: 'starting' });
    const next = await engine(home);
    await vi.waitFor(() => expect(kinds()).toEqual(['up', 'hello', 'down', 'up', 'hello']), 5000);
    expect(client.info.nonce).toBe(next.engine.info.nonce);
    await vi.waitFor(() => expect(next.played.told).toEqual([{ t: 'view', key: 'codex:a' }]));
    client.close();
    next.played.emit({ t: 'later' });
    await next.engine.stop();
    expect(kinds()).toHaveLength(5);
  });
});

describe('attaching', () => {
  it('gives nothing where no engine runs, also when one was killed there', async () => {
    const home = temporaryHome();
    expect(await attach(home)).toBeUndefined();
    await takeLock(home, { ...(await newOwner('service', '1.0.0')), pid: 2 ** 31 - 1 });
    expect(await attach(home)).toBeUndefined();
    // The number of the dead owner belongs to another process by now: this one.
    const later = temporaryHome();
    await takeLock(later, { ...(await newOwner('service', '1.0.0')), startedAt: 'another time' });
    expect(await attach(later)).toBeUndefined();
  });

  it('waits for an engine that comes up', async () => {
    const home = temporaryHome();
    const played = fake();
    let client: Promise<Client | undefined> | undefined;
    const running = (await startEngine({ home, by: 'service', serve: async (opened) => {
      client = attach(home);
      await new Promise((resolve) => setTimeout(resolve, 500));
      return played.serve(opened);
    } }))!;
    open.push(running, (await client)!);
    expect((await client)!.info).toEqual(running.info);
  });

  it('waits for the engine a handover has promised, but no longer than that', async () => {
    const home = temporaryHome();
    announceHandover(home, '1'.repeat(32));
    const coming = attach(home);
    const next = await startEngine({ home, by: 'service', after: '1'.repeat(32), serve: fake().serve });
    open.push(next!, (await coming)!);
    expect((await coming)!.info).toEqual(next!.info);
    const other = temporaryHome();
    announceHandover(other, '1'.repeat(32));
    const start = Date.now();
    const [nobody, took] = await hurried(async () => [await attach(other), Date.now() - start]);
    expect([nobody, (took as number) >= 14_000]).toEqual([undefined, true]);
  });

  it('reports an owner that stays silent for 20 seconds, and leaves it alone', async () => {
    const home = temporaryHome();
    const owner = await newOwner('desktop', '1.0.0');
    await takeLock(home, owner);
    const start = Date.now();
    const [error, took] = await hurried(async () => [await attach(home).catch((reason: unknown) => reason), Date.now() - start]);
    expect(error).toBeInstanceOf(SilentEngine);
    expect((error as SilentEngine).owner).toMatchObject({ pid: process.pid, by: 'desktop' });
    expect(took).toBeGreaterThanOrEqual(20_000);
    let started = 0;
    const second = await hurried(() => attachOrStart({ home, version: '9.0.0', start: () => { started += 1; } }).catch((reason: unknown) => reason));
    expect([second instanceof SilentEngine, started]).toEqual([true, 0]);
  });

  it('starts an engine only where none runs, and says when it does not come up', async () => {
    const home = temporaryHome();
    let started = 0;
    const client = await attachOrStart({ home, version: '1.0.0', start: async () => {
      started += 1;
      void engine(home);
    } });
    open.push(client);
    open.push(await attachOrStart({ home, version: '1.0.0', start: () => { started += 1; } }));
    // An older starter leaves the newer engine alone.
    open.push(await attachOrStart({ home, version: '0.9.0', start: () => { started += 1; } }));
    expect(started).toBe(1);
    const error = await hurried(() => attachOrStart({ home: temporaryHome(), version: '1.0.0', start: () => {} }).catch((reason: unknown) => reason));
    expect(error).toMatchObject({ name: 'SilentEngine', owner: undefined });
  });
});
