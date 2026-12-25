import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { address, Identity, Line, numbered, startRelay, wait } from './relay';

let relay: Awaited<ReturnType<typeof startRelay>>;
/** Everything that must never be found in the log. */
const secrets = new Set<string>();

beforeAll(async () => {
  relay = await startRelay();
});
afterAll(async () => {
  await relay?.stop();
});

function dial(side: 'computer' | 'device', room: string, headers = address()): Line {
  const line = new Line(`${relay.url}/v1/${side}/${room}`, headers);
  secrets.add(room).add(headers['cf-connecting-ip']!);
  return line;
}

async function connect(identity = new Identity(), headers = address()): Promise<{ identity: Identity; computer: Line }> {
  const computer = dial('computer', identity.room, headers);
  const { nonce } = await computer.word('who') as unknown as { nonce: string };
  const proof = identity.proof(relay.host, nonce);
  secrets.add(nonce).add(proof.key).add(proof.sig);
  computer.send(proof);
  await computer.word('ok');
  return { identity, computer };
}

/** Joins as a device, says one frame, and returns the number the computer sees it under. */
async function join(room: string, computer: Line, keep = true): Promise<{ device: Line; id: number }> {
  const device = dial('device', room);
  await device.word('here');
  const hello = randomBytes(12);
  device.send(hello);
  const frame = await computer.until('hello', () => computer.frames.find((sent) => sent.subarray(4).equals(hello)));
  const id = frame.readUInt32BE(0);
  if (keep) computer.send({ t: 'keep', id });
  return { device, id };
}

const act = (room: string, kid: Buffer, headers = address(), rest = randomBytes(40)) => {
  secrets.add(room).add(kid.toString('base64url'));
  return fetch(`${relay.url}/v1/act/${room}`, { method: 'POST', headers, body: Buffer.concat([kid, rest]) });
};

describe('routes', () => {
  it('answers health, and everything it does not know with an empty 404', async () => {
    const health = await fetch(`${relay.url}/v1/health`);
    expect(await health.json()).toEqual({ ok: true, v: 1, push: { ios: false, android: false } });
    const { room } = new Identity();
    const asked: [string, string][] = [
      ['GET', '/'], ['GET', '/v1/'], ['GET', '/v1/computer'], ['GET', `/v1/computer/${room}`], ['GET', `/v1/device/${room}`],
      ['GET', `/v1/act/${room}`], ['GET', `/v1/device/${room}x`], ['GET', `/v1/device/${room.slice(1)}`], ['GET', `/v1/device/${room}/`],
      ['GET', `/v2/device/${room}`], ['POST', '/v1/health'], ['POST', `/v1/device/${room}`], ['OPTIONS', `/v1/act/${room}`], ['GET', '/index.html'],
    ];
    for (const [method, path] of asked) {
      const answer = await fetch(relay.url + path, { method });
      expect([method, path, answer.status, await answer.text()]).toEqual([method, path, 404, '']);
    }
  });
});

describe('a room', () => {
  it('passes frames both ways, each to the one it is for, and unchanged', async () => {
    const { identity, computer } = await connect();
    const one = await join(identity.room, computer);
    const two = await join(identity.room, computer);
    expect(one.id).not.toBe(two.id);
    const big = randomBytes(65_536);
    computer.send(numbered(two.id, big));
    computer.send(numbered(one.id, Buffer.from('for one')));
    expect((await two.device.until('frame', () => two.device.frames[0])).equals(big)).toBe(true);
    expect((await one.device.until('frame', () => one.device.frames[0])).toString()).toBe('for one');
    one.device.send(big);
    await computer.until('big frame', () => computer.frames.some((frame) => frame.equals(numbered(one.id, big))));
    expect([one.device.frames.length, two.device.frames.length]).toEqual([1, 1]);

    computer.send({ t: 'again', id: one.id });
    computer.send({ t: 'version', id: one.id, min: 1, max: 2, more: 'not passed on' });
    await one.device.word('version');
    expect(one.device.words).toEqual([{ t: 'here' }, { t: 'again' }, { t: 'version', min: 1, max: 2 }]);

    one.device.close();
    expect(await computer.word('bye')).toEqual({ t: 'bye', id: one.id });
    computer.send({ t: 'drop', id: two.id });
    expect(await two.device.closed()).toBe(4003);
    // A frame for someone who is gone is answered, so that the computer forgets the line.
    computer.send(numbered(two.id, Buffer.from('late')));
    await computer.until('second bye', () => computer.words.some((word) => word.t === 'bye' && word.id === two.id));
  });

  it('tells devices when the computer goes and comes back, and answers pings', async () => {
    const identity = new Identity();
    const early = dial('device', identity.room);
    await early.word('away');
    early.send(Buffer.from('anyone?'));
    await early.until('second away', () => early.words.length === 2);
    const { computer } = await connect(identity);
    await early.word('here');
    for (const line of [computer, early]) {
      line.send('ping');
      await line.until('pong', () => line.pongs === 1);
    }
    expect(computer.frames).toEqual([]);
    computer.close();
    await early.until('away', () => early.words.at(-1)?.t === 'away');
  });

  it('gives the room to the newest connection of its computer, without telling devices it left', async () => {
    const { identity, computer: old } = await connect();
    const { device } = await join(identity.room, old);
    const { computer } = await connect(identity);
    expect(await old.closed()).toBe(4011);
    device.send(Buffer.from('to the new one'));
    await computer.until('frame', () => computer.frames.length === 1);
    expect(device.words.map(({ t }) => t)).toEqual(['here', 'here']);
  });

  it('refuses a proof for another relay, another room, another challenge or with another key', async () => {
    const mine = new Identity();
    const theirs = new Identity();
    const attempts: [string, (nonce: string) => object | string | Buffer][] = [
      ['another relay', (nonce) => mine.proof('link.example.org', nonce)],
      ['another room', (nonce) => mine.proof(relay.host, nonce, theirs.room)],
      ['another challenge', () => mine.proof(relay.host, randomBytes(32).toString('base64url'))],
      ['another key', (nonce) => theirs.proof(relay.host, nonce, mine.room)],
      ['words of a proven computer', () => ({ t: 'keys', kids: [] })],
      ['no JSON', () => 'hello'],
      ['bytes', () => Buffer.from('hello')],
    ];
    for (const [what, answer] of attempts) {
      // Nor does the room believe a caller who names the host or the room himself.
      const computer = dial('computer', mine.room, { ...address(), 'x-host': 'link.example.org', 'x-room': theirs.room });
      const { nonce } = await computer.word('who') as unknown as { nonce: string };
      computer.send(answer(nonce));
      expect([what, await computer.closed()]).toEqual([what, 4001]);
      expect(computer.words.map(({ t }) => t)).toEqual(['who']);
    }
    // Nobody can sign in this room's name, and it still belongs to its computer.
    await connect(mine);
  });

  it('lets the real computer in past 20 sockets that never prove anything', async () => {
    const identity = new Identity();
    const flood = Array.from({ length: 20 }, () => dial('computer', identity.room));
    await Promise.all(flood.map((line) => line.open));
    const { computer } = await connect(identity);
    const more = Array.from({ length: 20 }, () => dial('computer', identity.room));
    await Promise.all(more.map((line) => line.open));
    await vi.waitFor(() => expect([...flood, ...more].filter((line) => line.code === undefined)).toHaveLength(4));
    expect(new Set([...flood, ...more].map((line) => line.code))).toEqual(new Set([4008, undefined]));
    const { device } = await join(identity.room, computer);
    expect([computer.code, device.code]).toEqual([undefined, undefined]);
  });

  it('keeps strangers out of the places of devices the computer knows', async () => {
    const { identity, computer } = await connect();
    const known = [];
    for (let i = 0; i < 24; i++) known.push(await join(identity.room, computer));
    const strangers = Array.from({ length: 30 }, () => dial('device', identity.room));
    await Promise.all(strangers.map((line) => line.open));
    await vi.waitFor(() => expect(strangers.filter((line) => line.code === undefined)).toHaveLength(6));
    expect(known.filter(({ device }) => device.code !== undefined)).toEqual([]);
    expect(new Set(strangers.map((line) => line.code))).toEqual(new Set([4008, undefined]));
    // One more that the computer recognises takes the place of the quietest, never of a talking one.
    for (const { device } of known.slice(1)) device.send(Buffer.from('still here'));
    await computer.until('23 signs', () => computer.frames.filter((frame) => frame.subarray(4).toString() === 'still here').length === 23);
    const { device: newest } = await join(identity.room, computer);
    expect(await known[0]!.device.closed()).toBe(4008);
    expect(newest.code).toBeUndefined();
  });

  it('closes what is too big', async () => {
    const { identity, computer } = await connect();
    const { device } = await join(identity.room, computer);
    device.send(randomBytes(65_537));
    expect(await device.closed()).toBe(1009);
    computer.send(numbered(1, randomBytes(65_537)));
    expect(await computer.closed()).toBe(1009);
  });

  it('opens ten new rooms an hour for one address, and never refuses a known one', async () => {
    const headers = { 'cf-connecting-ip': '2001:db8:7:7::1' };
    const known = await connect(new Identity(), headers);
    for (let i = 0; i < 9; i++) await connect(new Identity(), { 'cf-connecting-ip': `2001:db8:7:7::${i + 2}` });
    const refused = new Identity();
    const computer = dial('computer', refused.room, headers);
    const { nonce } = await computer.word('who') as unknown as { nonce: string };
    computer.send(refused.proof(relay.host, nonce));
    expect(await computer.closed()).toBe(4008);
    known.computer.close();
    await connect(known.identity, headers);
    await connect(refused, { 'cf-connecting-ip': '2001:db8:7:8::1' });
  });
});

describe('actions', () => {
  it('reach the computer only for a key it registered, and come back sealed', async () => {
    const { identity, computer } = await connect();
    const [mine, foreign] = [randomBytes(8), randomBytes(8)];
    expect((await act(identity.room, mine)).status).toBe(503);
    computer.send({ t: 'keys', kids: [mine.toString('base64url')] });
    await computer.settled();

    expect((await act(identity.room, foreign)).status).toBe(404);
    expect((await act(identity.room, mine, address(), randomBytes(5))).status).toBe(400);
    expect((await act(identity.room, mine, address(), randomBytes(16 * 1024))).status).toBe(413);
    expect(computer.words.some(({ t }) => t === 'act')).toBe(false);

    const rest = randomBytes(300);
    const asked = act(identity.room, mine, address(), rest);
    const word = await computer.word('act');
    expect(Buffer.from(word.b as string, 'base64url').equals(Buffer.concat([mine, rest]))).toBe(true);
    const answer = randomBytes(64);
    secrets.add(answer.toString('base64url')).add(word.b as string);
    computer.send({ t: 'acted', n: (word.n as number) + 1, b: 'AAAA' });
    computer.send({ t: 'acted', n: word.n, b: answer.toString('base64url') });
    const response = await asked;
    expect([response.status, Buffer.from(await response.arrayBuffer()).equals(answer)]).toEqual([200, true]);

    // A list replaces the one before.
    computer.send({ t: 'keys', kids: [foreign.toString('base64url')] });
    await computer.settled();
    expect((await act(identity.room, mine)).status).toBe(404);
  });

  it('are limited for each key and for each address', async () => {
    const { identity, computer } = await connect();
    const keys = Array.from({ length: 4 }, () => randomBytes(8));
    computer.send({ t: 'keys', kids: keys.map((key) => key.toString('base64url')) });
    await computer.settled();
    const headers = { 'cf-connecting-ip': '198.51.100.7' };
    let answered = 0;
    const serve = setInterval(() => {
      for (const word of computer.words.filter(({ t }) => t === 'act').slice(answered)) {
        answered += 1;
        computer.send({ t: 'acted', n: word.n, b: 'AAAA' });
      }
    }, 10);
    const results: number[] = [];
    for (let i = 0; i < 11; i++) results.push((await act(identity.room, keys[0]!, headers)).status);
    expect(results).toEqual([...Array<number>(10).fill(200), 429]);
    results.length = 0;
    for (let i = 0; i < 20; i++) results.push((await act(identity.room, keys[1 + (i % 2)]!, headers)).status);
    clearInterval(serve);
    // The address has had 11 of its 30.
    expect(results).toEqual([...Array<number>(19).fill(200), 429]);
    expect(answered).toBe(29);
  });

  it('answers a notification it cannot deliver', async () => {
    const { computer } = await connect();
    const token = randomBytes(32).toString('hex');
    secrets.add(token);
    computer.send({ t: 'push', n: 7, p: { platform: 'ios', token, c: 'AAAA' } });
    expect(await computer.word('pushed')).toEqual({ t: 'pushed', n: 7, to: 'refused' });
  });
});

describe.concurrent('time', () => {
  it('survives a hibernation with its sockets, and with what was already spent', async () => {
    const { identity, computer } = await connect();
    const { device, id } = await join(identity.room, computer);
    const born = async () => (await fetch(`${relay.url}/born/${identity.room}`)).text();
    const frame = randomBytes(65_536);
    // 60 MB of the 64 MB, faster than a second gives any back.
    const frames = 960;
    for (let i = 0; i < frames; i++) computer.send(numbered(id, frame));
    await device.until('60 MB', () => device.frames.length === frames, 30_000);
    const before = await born();
    // The room sleeps 10 s after its last alarm, which is due 20 s after the device joined.
    await wait(36_000);
    expect(await born()).not.toBe(before);

    // The same sockets still work. About 40 MB fit now. A fresh budget would take 64.
    device.send(Buffer.from('awake'));
    await computer.until('frame', () => computer.frames.some((sent) => sent.equals(numbered(id, Buffer.from('awake')))));
    computer.send(numbered(id, frame));
    await device.until('one more', () => device.frames.length === frames + 1);
    for (let i = 0; i < 1_400; i++) computer.send(numbered(id, frame));
    expect(await device.closed(30_000)).toBe(4008);
    expect(device.frames.length - frames).toBeGreaterThan(400);
    expect(device.frames.length - frames).toBeLessThan(960);
    await computer.until('bye', () => computer.words.some((word) => word.t === 'bye' && word.id === id));
  }, 90_000);

  it('closes a computer without proof after 10 s and a device nobody recognised after 20 s', async () => {
    const { identity, computer } = await connect();
    const kept = await join(identity.room, computer);
    const lonely = new Identity();
    const waiting = dial('device', lonely.room);
    const began = Date.now();
    const silent = dial('computer', lonely.room);
    const stranger = dial('device', identity.room);
    expect(await silent.closed(15_000)).toBe(4012);
    expect(Date.now() - began).toBeGreaterThan(9_500);
    expect(await stranger.closed(15_000)).toBe(4012);
    expect(Date.now() - began).toBeGreaterThan(19_500);
    // Without a computer there is nobody to recognise a device, so it may wait.
    expect([kept.device.code, computer.code, waiting.code]).toEqual([undefined, undefined, undefined]);
  }, 60_000);

  it('gives an action up after 20 s', async () => {
    const { identity, computer } = await connect();
    const kid = randomBytes(8);
    computer.send({ t: 'keys', kids: [kid.toString('base64url')] });
    await computer.settled();
    expect((await act(identity.room, kid)).status).toBe(504);
  }, 40_000);
});

describe('the log', () => {
  it('holds counted words and nothing that names a room, a key, an address or a token', () => {
    // Wrangler prints each request itself. In production that line is the invocation log, which the templates turn off.
    const written = relay.output().split('\n').filter((line) => !/\[wrangler:info\] (GET|POST|OPTIONS) \S+ \d{3}/.test(line)).join('\n');
    const counted = written.match(/^\{"link":.*\}$/gm) ?? [];
    const words = new Set(counted.map((line) => (JSON.parse(line) as { link: string }).link));
    console.log(`Checked ${counted.length} log lines with ${words.size} different words against ${secrets.size} values`);
    expect(secrets.size).toBeGreaterThan(200);
    expect([...words]).toEqual(expect.arrayContaining([
      'room.new', 'room.refused', 'computer.proven', 'computer.left', 'computer.stranger', 'computer.limited', 'computer.replaced', 'computer.slow',
      'device.joined', 'device.kept', 'device.left', 'device.removed', 'device.limited', 'device.slow',
      'act.answered', 'act.unknown', 'act.limited', 'act.away', 'act.bad', 'act.late',
    ]));
    expect(words.has('failed')).toBe(false);
    for (const line of counted) expect(line).toMatch(/^\{"link":"[a-z]+(\.[a-z]+)?"(,"traffic":"(under (1|16|64) MB|more)")?\}$/);
    expect([...secrets].filter((secret) => written.includes(secret))).toEqual([]);
  });
});
