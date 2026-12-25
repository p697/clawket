import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { KeyPair, toBase64Url, type StaticKey } from '../src/dh';
import { answerHello, sayHello, type Versions } from '../src/hello';
import { Road, type RoadUse } from '../src/road';
import { ROOM, bytes, toHex } from './kit';
import { World, Wire, fakeTime, follow, pass, turns } from './world';

// What someone in between can do: a relay that lies, or anybody on the same local network. They can
// always cut a line. They must never do more: read, change, repeat, or make the device forget anything.

beforeEach(() => void fakeTime());
afterEach(() => vi.useRealTimers());

async function inTheRoom() {
  const world = new World();
  world.near = 'down';
  const channel = world.device();
  channel.connect();
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'up far', 'hello']);
  return { world, channel };
}

test('whatever is done to a frame, a command runs once or not at all, and the device comes back', async () => {
  const attacks: Record<string, (frame: Uint8Array) => Uint8Array[]> = {
    'sent twice': (frame) => [frame, frame],
    'left out': () => [],
    changed: (frame) => { const other = frame.slice(); other[other.length - 1]! ^= 1; return [other]; },
    'after junk': (frame) => [new Uint8Array([3, ...randomBytes(50)]), frame],
    'as another type': (frame) => [new Uint8Array([2, ...frame.slice(1)])],
    'cut short': (frame) => [frame.slice(0, 10)],
  };
  for (const [name, attack] of Object.entries(attacks)) {
    for (const side of ['toComputer', 'toDevice'] as const) {
      const { world, channel } = await inTheRoom();
      const wire = world.live;
      let once = false;
      (wire[side] as unknown) = (frame: Uint8Array | string) => {
        if (once || typeof frame === 'string' || frame[0] !== 3) return [frame];
        once = true;
        return attack(frame);
      };
      const first = follow(channel.request('send', { nonce: 'a' }));
      await pass(500);
      const second = follow(channel.request('send', { nonce: 'b' }));
      await pass(90_000);
      const nonces = world.desk.asked.map(({ params }) => (params as { nonce: string }).nonce);
      expect(new Set(nonces).size, `${name} ${side}`).toBe(nonces.length);
      expect([first.reply, second.reply].every(Boolean), `${name} ${side}`).toBe(true);
      // `offline` promises that the computer has not seen it.
      if (first.reply?.ok === false && !first.reply.written) expect(nonces, `${name} ${side}`).not.toContain('a');
      expect(await channel.request('conv', {}), `${name} ${side}`).toMatchObject({ ok: true });
      channel.close();
    }
  }
  console.info(`verified ${2 * Object.keys(attacks).length} attacks on a frame`);
});

test('a request that somebody kept on the way is not run once the device has moved on', async () => {
  const { world, channel } = await inTheRoom();
  const wire = world.live;
  const line = wire.line!;
  const kept: Uint8Array[] = [];
  wire.toComputer = (frame) => { kept.push(frame); return []; };
  const reply = follow(channel.request('mode', { mode: 'all' }));
  await turns();
  // The relay ends the socket of the device, and does not say so to the computer.
  wire.line = undefined;
  wire.cut();
  await pass(3000);
  expect(reply.reply).toEqual({ ok: false, written: true, code: 'failed' });
  expect(world.take()).toEqual(['down starting', 'up far', 'hello']);
  expect([kept.length, world.desk.peers.length]).toEqual([1, 1]);
  await pass(60_000);
  for (const frame of kept) line.frame(frame);
  await turns();
  expect(world.desk.asked).toEqual([]);
  expect(await channel.request('conv', {})).toMatchObject({ ok: true });

  // The same when it moves to the local network and closes the socket in the room itself.
  const room = world.live;
  const left = room.line!;
  room.line = undefined;
  room.toComputer = (frame) => { left.frame(frame); return []; };
  world.near = 'up';
  await pass(61_000);
  expect(world.take()).toEqual(['up near', 'hello']);
  expect([room.readyState, left.recognised, world.desk.peers.map(({ way }) => way)]).toEqual([3, true, ['near']]);
});

test('a phone that left the local network without a word is not heard there any more', async () => {
  const world = new World();
  const channel = world.device();
  channel.connect();
  await pass(500);
  expect(world.desk.peers.map(({ way }) => way)).toEqual(['near']);
  const gone = world.live;
  gone.close = () => { gone.readyState = 3; };
  gone.dead = true;
  world.near = 'down';
  channel.front(true);
  channel.wake();
  await pass(10_000);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello', 'down starting', 'up far', 'hello']);
  expect(world.desk.peers.map(({ way }) => way)).toEqual(['far']);
});

test('two frames in the wrong order end the channel, and neither is taken for the other', async () => {
  const { world, channel } = await inTheRoom();
  const held: Uint8Array[] = [];
  world.live.toComputer = (frame) => {
    held.push(frame);
    return held.length === 2 ? held.reverse() : [];
  };
  channel.view('a');
  channel.view('b');
  await turns();
  expect(world.desk.log.filter((line) => line.startsWith('view'))).toEqual([]);
  await pass(3000);
  expect(world.take()).toEqual(['down starting', 'up far', 'hello']);
});

test('hints out of nowhere never end a link, and never more than its channel', async () => {
  const hints = [
    '{"t":"here"}', '{"t":"again"}', '{"t":"version","min":2,"max":9}', '{"t":"version","min":1,"max":1}', '{"t":"version","min":0,"max":0}',
    '{"t":"removed"}', '{"t":"stranger"}', '{"t":"hello"}', '{"t":"down","why":"removed"}', 'null', '', '{', 'x'.repeat(100_000), '{"t":"away"}',
  ];
  for (const hint of hints) {
    const { world, channel } = await inTheRoom();
    for (let turn = 0; turn < 20; turn += 1) world.live?.give(hint);
    await pass(40_000);
    const heard = world.take().filter((e) => e.startsWith('down'));
    expect(heard.filter((e) => e !== 'down starting' && e !== 'down away'), hint.slice(0, 40)).toEqual([]);
    expect(await channel.request('conv', {}), hint.slice(0, 40)).toMatchObject({ ok: true });
    channel.close();
  }
  console.info(`verified ${hints.length} hints`);
});

test('before the computer has proved itself a version hint is only the reason that is shown', async () => {
  for (const [hint, says] of [['{"t":"version","min":2,"max":9}', 'down old-app'], ['{"t":"version","min":0,"max":0}', 'down old-computer']] as const) {
    const world = new World();
    Object.assign(world, { near: 'down', room: 'silent' });
    const channel = world.device();
    channel.connect();
    await turns();
    // Without a hello of ours there is nothing it could be the answer to.
    world.live.give(hint);
    await turns();
    expect(world.take()).toEqual(['down starting']);
    world.live.give('{"t":"here"}');
    await turns();
    world.live.give(hint);
    await turns();
    expect(world.take()).toEqual([says]);
    world.room = 'up';
    await pass(3000);
    expect(world.take()).toEqual(['up far', 'hello']);
    channel.close();
  }
});

test('a relay that asks for hello after hello uses up neither the key nor the way at home', async () => {
  const world = new World();
  Object.assign(world, { near: 'down', room: 'silent' });
  const channel = world.device();
  const dial = world.dial.bind(world);
  world.dial = (url) => {
    const wire = dial(url);
    // It answers every hello with junk of the right shape, and asks for the next.
    if (wire.way === 'far') {
      const open = wire.open.bind(wire);
      wire.open = () => { open(); wire.give('{"t":"here"}'); };
      wire.toComputer = () => { wire.give(new Uint8Array([2, ...randomBytes(80)])); wire.give('{"t":"here"}'); return []; };
    }
    return wire;
  };
  channel.connect();
  await pass(60_000);
  expect(world.take()).toEqual(['down starting', 'down away']);
  // The shell answers thirty questions a minute.
  expect(world.dhs).toBeGreaterThan(3);
  expect(world.dhs).toBeLessThan(30);
  world.near = 'up';
  await pass(31_000);
  expect(world.take()).toEqual(['up near', 'hello']);
});

test('another computer at a known address gets nothing and is no reason to stop', async () => {
  const world = new World();
  const other = new World();
  world.near = 'down';
  const dial = world.dial.bind(world);
  world.dial = (url) => {
    if (url.startsWith('wss')) return dial(url);
    const wire = other.dial(url);
    world.wires.push(wire);
    return wire;
  };
  const channel = world.device();
  channel.connect();
  await pass(1000);
  expect(world.take()).toEqual(['down starting', 'up far', 'hello']);
  expect(other.desk.log).toEqual([]);
  // What it could read is the shape of a hello: no name, no key.
  const seen = other.wires.flatMap(({ up }) => up).map(toHex).join();
  expect(seen).not.toBe('');
  for (const key of [world.self.pub, world.keys.pub]) expect(seen).not.toContain(toHex(key));
});

test('a thief with a recording of everything gets nowhere, from any line', async () => {
  const { world, channel } = await inTheRoom();
  await channel.request('send', { nonce: 'a' });
  const seen = world.live;
  const [asked, log] = [world.desk.asked.length, world.desk.log.length];
  for (const way of ['wss://room', 'ws://home']) {
    const thief = new Wire(way);
    thief.open();
    world.reach(thief);
    for (const frame of [...seen.up, ...seen.up]) thief.line!.frame(frame);
    for (const frame of seen.down) if (typeof frame !== 'string') thief.line!.frame(frame);
    await turns();
  }
  expect([world.desk.asked.length, world.desk.log.length]).toEqual([asked, log]);
  // The same to the device: an old answer and old events on a new connection.
  world.room = 'silent';
  seen.cut();
  await pass(1000);
  world.take();
  world.live.give('{"t":"here"}');
  await turns();
  const fresh = world.live;
  for (const frame of seen.down) fresh.give(frame);
  await turns();
  // Never `up`, and no old event: at most the reason that the computer does not answer.
  expect(seen.down.length).toBeGreaterThan(2);
  expect(world.take()).toEqual(['down away']);
});

test('a flood of junk from every side throws nothing, and the device is back when it ends', async () => {
  const { world, channel } = await inTheRoom();
  let sent = 0;
  for (let turn = 0; turn < 60; turn += 1) {
    const type = turn % 5;
    const junk = new Uint8Array([type, ...randomBytes((turn * 37) % 400)]);
    world.live?.give(junk);
    world.live?.line?.frame(junk);
    const line = world.lines.open({ way: turn % 2 ? 'near' : 'far', send: () => undefined, waiting: () => 0, hint: () => undefined, keep: () => undefined, close: () => undefined });
    for (let more = 0; more < 5; more += 1) line.frame(new Uint8Array([(type + more) % 5, ...randomBytes(97)]));
    sent += 7;
    await pass(250);
  }
  await pass(31_000);
  expect(await channel.request('conv', {})).toMatchObject({ ok: true });
  expect(world.desk.peers).toHaveLength(1);
  console.info(`verified ${sent} frames of junk`);
});

/** One road of a device that speaks several versions, and the computer at its end, by hand. */
async function road(versions: Versions, theirs: Versions, self: StaticKey = KeyPair.create()) {
  const computer = KeyPair.create();
  const wire = new Wire('wss://room');
  const met: number[] = [];
  let lost = 0;
  const use: RoadUse = {
    versions, dial: () => wire, met: (_, version) => void met.push(version), event: () => undefined, idle: () => undefined, lost: () => { lost += 1; },
    greet: (version) => sayHello({ self, computer: computer.pub, room: ROOM, version, versions }),
  };
  const one = new Road('far', '', use);
  one.open();
  wire.open();
  wire.give('{"t":"here"}');
  await turns();
  const answer = async () => {
    wire.give((await answerHello(wire.up.at(-1)!, { self: computer, room: ROOM, caps: [], versions: theirs })).frame);
    await turns();
  };
  return { wire, met, answer, spoken: () => wire.up.filter((frame) => frame[0] === 1).map((frame) => frame[1]), lost: () => lost };
}

test('nobody in between can keep two sides on an old version', async () => {
  const forced = await road({ min: 1, max: 3 }, { min: 1, max: 2 });
  forced.wire.give('{"t":"version","min":1,"max":1}');
  await turns();
  expect(forced.spoken()).toEqual([3, 1]);
  // The answer to version 1 says inside the encryption that this computer speaks 2 as well.
  await forced.answer();
  expect([forced.spoken(), forced.met]).toEqual([[3, 1, 2], []]);
  await forced.answer();
  expect([forced.met, forced.lost()]).toEqual([[2], 0]);

  // An honest hint costs one more hello, and one that never ends costs the connection.
  const stubborn = await road({ min: 1, max: 3 }, { min: 1, max: 3 });
  for (let turn = 0; turn < 4; turn += 1) {
    stubborn.wire.give(`{"t":"version","min":1,"max":${1 + (turn % 2)}}`);
    await turns();
  }
  expect([stubborn.spoken().length, stubborn.met, stubborn.lost()]).toEqual([3, [], 1]);
});

test('an answer that is overtaken while the key is being asked changes nothing', async () => {
  // A shell takes a moment for each question.
  const pair = KeyPair.create();
  const slow: StaticKey = { pub: pair.pub, dh: async (pub) => { await turns(5); return pair.dh(pub); } };
  const one = { min: 1, max: 1 };
  for (const hint of ['{"t":"away"}', 'junk']) {
    const it = await road(one, one, slow);
    await turns();
    const answered = it.answer();
    await turns(2);
    it.wire.give(hint);
    await answered;
    expect(it.met, hint).toEqual(hint.includes('away') ? [] : [1]);
  }
});

test('nothing private leaves the device or the computer in the open', async () => {
  const { world, channel } = await inTheRoom();
  channel.view('codex:private-key');
  world.desk.peers[0]!.send({ t: 'item', title: 'private title' } as { t: string });
  await channel.request('send', { text: 'private text' });
  const wire = world.live;
  const all = Buffer.concat([...wire.up, ...wire.down.map((one) => (typeof one === 'string' ? bytes(one) : one))]).toString('latin1');
  expect(all.length).toBeGreaterThan(400);
  for (const word of ['private', 'codex', 'send', 'item', '4.0.0', toBase64Url(world.self.pub)]) expect(all).not.toContain(word);
});
