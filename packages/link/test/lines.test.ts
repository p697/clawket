import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { KeyPair } from '../src/dh';
import { sayHello } from '../src/hello';
import { HANDSHAKES, LINES, STRANGER } from '../src/limits';
import { Stream } from '../src/stream';
import { ROOM, bytes } from './kit';
import { Phone, computer, known, setup } from './phone';
import { CODE, fakeTime, pass, turns } from './world';

beforeEach(() => void fakeTime());
afterEach(() => vi.useRealTimers());

test('a stored device is let in by its first frame, and leaves once', async () => {
  const setting = setup();
  const phone = await known(setting);
  expect([phone.names, phone.said, setting.desk.log]).toEqual([['hello'], ['keep'], ['join far']]);
  expect(setting.desk.peers[0]).toMatchObject({ key: phone.key, way: 'far', about: { v: 1, caps: ['x'], app: '4', lang: 'zh-Hans' } });
  phone.line.close();
  phone.line.close();
  phone.line.frame(phone.made[0]!);
  await pass(60_000);
  expect(setting.desk.log).toEqual(['join far', 'leave far']);
  expect(phone.closed).toBe(false);
});

test('nothing is told or stored before the device has proved that it is there', async () => {
  const setting = setup();
  const phone = await known(setting);
  const { frame } = await phone.hello();
  const asked = vi.spyOn(setting.desk, 'standing');
  // Someone on the way repeats a hello and the first frame of the real device on a line of its own.
  const thief = new Phone(setting.lines);
  thief.line.frame(frame);
  await turns();
  expect(thief.frames).toHaveLength(1);
  for (const one of phone.made) thief.line.frame(one);
  await turns();
  expect([asked.mock.calls.length, setting.desk.log, thief.frames.length]).toEqual([0, ['join far'], 1]);
  await pass(STRANGER.ms);
  expect([thief.closed, phone.closed]).toEqual([true, false]);
});

test('repeated, broken and too many hellos do not disturb a device in use', async () => {
  const setting = setup();
  const phone = await known(setting);
  const { frame } = await phone.hello();
  const broken = frame.slice();
  broken[40]! ^= 1;
  let sent = 0;
  for (const hello of [frame, broken, frame.slice(0, 50), frame, frame, new Uint8Array([1]), new Uint8Array([1, 9, 9])]) {
    phone.line.frame(hello);
    phone.say('view', { key: `${sent}` });
    await turns();
    sent += 1;
  }
  expect(setting.desk.log.filter((line) => line.startsWith('view'))).toHaveLength(sent);
  await pass(STRANGER.ms);
  phone.say('view', { key: 'after' });
  await turns();
  expect(setting.desk.log.at(-1)).toBe('view after');
  expect([phone.closed, setting.desk.peers.length]).toEqual([false, 1]);
  // Only three are computed in ten seconds, and then three more.
  expect(phone.frames.filter((one) => one[0] === 2).length).toBeLessThanOrEqual(STRANGER.hellos);
  phone.frames.length = 0;
  phone.line.frame(frame);
  await turns();
  expect(phone.frames.filter((one) => one[0] === 2)).toHaveLength(1);
  console.info(`verified ${sent} hellos on a line in use`);
});

test('the same device starts over on its line, and only then the old channel is over', async () => {
  const setting = setup();
  const phone = await known(setting);
  const old = phone.stream;
  await phone.shake();
  old.send({ t: 'view' }, bytes('{"key":"old"}'));
  await turns();
  expect(setting.desk.log).toEqual(['join far', 'view old']);
  await phone.open();
  expect(setting.desk.log).toEqual(['join far', 'view old', 'leave far', 'join far']);
  expect(setting.desk.peers).toHaveLength(1);
});

test('a new channel that is not used within ten seconds is forgotten', async () => {
  const setting = setup();
  const phone = await known(setting);
  await phone.shake();
  await pass(STRANGER.ms);
  expect(phone.closed).toBe(false);
  phone.say('open', { v: 1 });
  await turns();
  expect([phone.closed, setting.desk.log]).toEqual([true, ['join far', 'leave far']]);
});

test('somebody else cannot take over the line of a device in use', async () => {
  const setting = setup();
  const phone = await known(setting);
  const stranger = KeyPair.create();
  const hello = await sayHello({ self: stranger, computer: computer.pub, room: ROOM });
  phone.frames.length = 0;
  phone.line.frame(hello.frame);
  await turns();
  const { tx } = await hello.finish(phone.frames.shift()!);
  const own: Uint8Array[] = [];
  new Stream({ side: 'device', tx, rx: tx, onMessage: () => undefined, onEnd: () => undefined, pipe: { send: (frame) => void own.push(frame), waiting: () => 0 } }).send({ t: 'open' });
  phone.line.frame(own[0]!);
  phone.say('view', { key: 'mine' });
  await turns();
  expect([setting.desk.log, phone.closed]).toEqual([['join far', 'view mine'], false]);
});

test('a stranger hears one word, gets 4 KB, one channel, three hellos and ten seconds', async () => {
  const setting = setup();
  const stranger = await new Phone(setting.lines).open();
  expect([stranger.names, stranger.said]).toEqual([['stranger'], []]);
  stranger.stream.send({ q: 1, c: 'conv' });
  for (const t of ['view', 'front', 'ping']) stranger.say(t);
  await stranger.read();
  expect([stranger.names, setting.desk.log, setting.desk.asked]).toEqual([['stranger'], [], []]);
  await pass(STRANGER.ms - 1000);
  expect(stranger.closed).toBe(false);
  await pass(1000);
  expect(stranger.closed).toBe(true);

  const loud = await new Phone(setting.lines).open();
  loud.say('x', { x: 'x'.repeat(STRANGER.bytes) });
  expect(loud.closed).toBe(true);

  // A second channel would start the count of bytes again.
  const again = await new Phone(setting.lines).open();
  again.line.frame((await again.hello()).frame);
  expect(again.closed).toBe(true);

  const greedy = new Phone(setting.lines);
  for (let turn = 0; turn < STRANGER.hellos; turn += 1) greedy.line.frame((await greedy.hello()).frame);
  await turns();
  expect([greedy.closed, greedy.frames.length]).toEqual([false, STRANGER.hellos]);
  greedy.line.frame((await greedy.hello()).frame);
  expect(greedy.closed).toBe(true);

  for (const junk of [new Uint8Array([9, 1]), new Uint8Array(0), new Uint8Array([2, 2, 2]), new Uint8Array(randomBytes(98)).fill(1, 0, 1)]) {
    const line = new Phone(setting.lines);
    line.line.frame(junk);
    await turns();
    expect([line.closed || line.said.includes('version'), setting.desk.log], `${junk[0]}`).toEqual([true, []]);
  }
  // What does not open costs work too, so it counts like the rest.
  const noisy = new Phone(setting.lines);
  noisy.line.frame((await noisy.hello()).frame);
  await turns();
  for (let turn = 0; turn < 4; turn += 1) noisy.line.frame(new Uint8Array([3, ...randomBytes(1023)]));
  expect(noisy.closed).toBe(false);
  noisy.line.frame(new Uint8Array([3, 0]));
  expect(noisy.closed).toBe(true);

  // Data for a channel this computer does not have, as after its restart, is answered once.
  const lost = new Phone(setting.lines);
  for (let turn = 0; turn < 5; turn += 1) lost.line.frame(new Uint8Array([3, ...randomBytes(40)]));
  expect(lost.said).toEqual(['again']);
});

test('eight strangers keep nobody out, and the room never costs the local network its places', async () => {
  const setting = setup();
  const strangers = Array.from({ length: LINES.unrecognised }, () => new Phone(setting.lines));
  const phone = await known(setting);
  expect(phone.names).toEqual(['hello']);
  expect(strangers.map(({ closed }) => closed)).toEqual([true, ...new Array(LINES.unrecognised - 1).fill(false)]);

  const near = new Phone(setting.lines, { way: 'near' });
  setting.desk.devices.add(near.key);
  for (let turn = 0; turn < 50; turn += 1) new Phone(setting.lines);
  expect(near.closed).toBe(false);
  await near.open();
  expect([near.names, phone.closed]).toEqual([['hello'], false]);
});

test('over 32 recognised lines the device with the most gives up its quietest one', async () => {
  const setting = setup();
  const others: Phone[] = [];
  const newer: Phone[] = [];
  for (let turn = 0; turn < LINES.recognised - 3; turn += 1) others.push(await known(setting));
  const keys = KeyPair.create();
  const own = [await known(setting, { keys }), await known(setting, { keys }), await known(setting, { keys })];
  expect(setting.desk.peers).toHaveLength(LINES.recognised);
  own[0]!.say('ping');
  others[1]!.say('ping');
  await turns();
  const next = await known(setting);
  newer.push(next);
  expect(next.names).toEqual(['hello']);
  expect(own.map(({ closed }) => closed)).toEqual([false, true, false]);
  expect(others.some(({ closed }) => closed)).toBe(false);
  // Between devices with one line each, the one that has been quiet for longest.
  own[2]!.line.close();
  newer.push(await known(setting), await known(setting));
  expect(others.map(({ closed }, index) => (closed ? index : -1)).filter((index) => index >= 0)).toEqual([0]);
  expect(setting.desk.peers).toHaveLength(LINES.recognised);

  // The newcomer opened its line before all the others spoke, and still it is not the one to go.
  const early = await new Phone(setting.lines).shake();
  setting.desk.devices.add(early.key);
  for (const phone of [...others, ...newer, own[0]!]) if (!phone.closed) phone.say('ping');
  await turns();
  early.say('open', { v: 1 });
  await early.read();
  expect([early.closed, early.names]).toEqual([false, ['hello']]);
}, 60_000);

test('a line that is taken into use ends the other ones of the same tab, and no newer one', async () => {
  const setting = setup();
  const keys = KeyPair.create();
  const line = async (place: object, own = keys) => {
    const phone = new Phone(setting.lines, { keys: own });
    setting.desk.devices.add(phone.key);
    return phone.open(place);
  };
  const lines = {
    first: await line({ id: 'tab', n: 1 }),
    beside: await line({ id: 'tab', n: 2 }),
    second: await line({ id: 'tab', n: 2 }),
    third: await line({ id: 'tab', n: 3 }),
    otherTab: await line({ id: 'other', n: 1 }),
    otherDevice: await line({ id: 'tab', n: 1 }, KeyPair.create()),
    unnamed: await line({}),
    odd: await line({ id: 'tab', n: 0.5 }),
  };
  const closed = () => Object.entries(lines).filter(([, phone]) => phone.closed).map(([name]) => name);
  expect(setting.desk.peers).toHaveLength(8);
  for (const quiet of [lines.unnamed, lines.odd, lines.first]) quiet.say('use');
  await turns();
  expect(closed()).toEqual([]);
  // One that comes late, because the way was slow, leaves the newer line alone.
  lines.second.say('use');
  await turns();
  expect(closed()).toEqual(['first', 'beside']);
  lines.third.say('use');
  await turns();
  expect(closed()).toEqual(['first', 'beside', 'second']);
  expect(setting.desk.peers).toHaveLength(5);

  // A stranger cannot say it.
  const stranger = await new Phone(setting.lines).open({ id: 'tab', n: 9 });
  stranger.say('use');
  await turns();
  expect(closed()).toEqual(['first', 'beside', 'second']);
});

test('a removed device hears that, and nothing that was still waiting for it', async () => {
  const setting = setup();
  const phone = await known(setting);
  const other = await known(setting);
  let finish: (answer: { ok: true }) => void = () => undefined;
  setting.desk.answer = () => new Promise((done) => { finish = done; });
  phone.stream.send({ q: 1, c: 'conv' });
  await turns();
  const peer = setting.desk.peers[0]!;
  setting.desk.devices.delete(phone.key);
  setting.desk.removed.add(phone.key);
  setting.lines.remove(phone.key);
  peer.send({ t: 'secret' });
  finish({ ok: true });
  phone.say('view', { key: 'x' });
  await phone.read();
  expect([phone.names, phone.closed, other.closed]).toEqual([['hello', 'removed'], true, false]);
  expect(setting.desk.log).toEqual(['join far', 'join far', 'leave far']);

  const back = await new Phone(setting.lines, { keys: phone.keys }).open();
  expect(back.names).toEqual(['removed']);
  back.say('claim', { code: CODE, name: 'n', kind: 'k' });
  await back.read();
  expect(back.names).toEqual(['removed', 'claim', 'hello']);
});

test('what still waits behind a full socket is dropped for a removed device', async () => {
  const setting = setup();
  const phone = new Phone(setting.lines);
  setting.desk.devices.add(phone.key);
  let full = false;
  // The same line, with a socket that can be full.
  const frames: Uint8Array[] = [];
  const line = setting.lines.open({ way: 'far', send: (frame) => void frames.push(new Uint8Array(frame)), waiting: () => (full ? 1e9 : 0), hint: () => undefined, keep: () => undefined, close: () => undefined });
  const hello = await phone.hello();
  line.frame(hello.frame);
  await turns();
  const { tx, rx } = await hello.finish(frames.shift()!);
  const heard: string[] = [];
  const stream = new Stream({ side: 'device', tx, rx, onMessage: ({ head }) => void heard.push('t' in head ? head.t : ''), onEnd: () => undefined, pipe: { send: (frame) => line.frame(frame), waiting: () => 0 } });
  stream.send({ t: 'open' });
  await turns();
  full = true;
  for (let turn = 0; turn < 3; turn += 1) setting.desk.peers[0]!.send({ t: 'conv', text: 'x'.repeat(200_000) } as { t: string });
  expect(frames).toHaveLength(1);
  setting.lines.remove(phone.key);
  for (const frame of frames) stream.take(frame);
  await turns();
  expect(heard).toEqual(['hello', 'removed']);
});

test('a device that breaks a rule loses its line, and no other one', async () => {
  const setting = setup();
  const other = await known(setting);
  const breaks: Record<string, (phone: Phone) => void> = {
    'a frame twice': (phone) => { phone.say('view'); phone.line.frame(phone.made.at(-1)!); },
    'junk with the type of data': (phone) => phone.line.frame(new Uint8Array([3, ...randomBytes(60)])),
    'an answer to a computer': (phone) => void phone.stream.send({ a: 1, ok: 1 }),
    'fields that are none': (phone) => void phone.stream.send({ t: 'view' }, bytes('[1]')),
  };
  for (const [name, run] of Object.entries(breaks)) {
    const phone = await known(setting);
    run(phone);
    await turns();
    expect([phone.closed, other.closed, setting.desk.peers.length], name).toEqual([true, false, 1]);
  }
  // The first message is `open`, for a stored device too.
  const rude = await new Phone(setting.lines, { keys: other.keys }).shake();
  rude.say('view', { key: 'x' });
  await turns();
  expect([rude.closed, setting.desk.log.includes('view x')]).toEqual([true, false]);
  // What a computer does not know yet is no broken rule, and neither is a frame that means nothing to it.
  other.say('later', { x: 1 });
  other.line.frame(new Uint8Array([2, 1, 2, 3]));
  await turns();
  expect(other.closed).toBe(false);
  console.info(`verified ${Object.keys(breaks).length} broken rules`);
});

test('four handshakes are computed at once, and the others wait for their turn', async () => {
  let running = 0;
  let most = 0;
  let total = 0;
  const go: (() => void)[] = [];
  const self = {
    pub: computer.pub,
    dh: async (pub: Uint8Array) => {
      total += 1;
      most = Math.max(most, (running += 1));
      await new Promise<void>((done) => go.push(done));
      running -= 1;
      return computer.dh(pub);
    },
  };
  const setting = setup({ self });
  const phones = Array.from({ length: LINES.unrecognised }, () => new Phone(setting.lines));
  for (const phone of phones) phone.line.frame((await phone.hello()).frame);
  await turns();
  expect([running, total]).toEqual([HANDSHAKES, HANDSHAKES]);
  // A line that is gone meanwhile gets no answer and holds up nobody.
  phones[0]!.line.close();
  phones.at(-1)!.line.close();
  while (go.length > 0) {
    go.shift()!();
    await turns(5);
  }
  expect([most, phones.map(({ frames }) => frames.length)]).toEqual([HANDSHAKES, [0, ...new Array(LINES.unrecognised - 2).fill(1), 0]]);
  // Two questions to the key for each, and none for the line that went while it was waiting.
  expect(total).toBe(2 * (LINES.unrecognised - 1));
});

test('closing the computer ends every line', async () => {
  const setting = setup();
  const phones = [await known(setting), new Phone(setting.lines), await new Phone(setting.lines).open()];
  setting.lines.close();
  expect([phones.map(({ closed }) => closed), setting.desk.peers]).toEqual([[true, true, true], []]);
});
