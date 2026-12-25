import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { afterEach, expect, test, vi } from 'vitest';
import { FRAME_BYTES, PARTIAL_BYTES, PARTIAL_MESSAGES, PIECE_BYTES, STRANGER, TO_DEVICE_BYTES, TO_ENGINE_BYTES } from '../src/limits';
import type { Cipher } from '../src/noise';
import { packMessage, type Head } from '../src/wire';
import { bytes, codeFrom, settle, streams, text, zeros, type End } from './kit';

afterEach(() => vi.useRealTimers());

const names = (end: End) => end.messages.map(({ head }) => ('t' in head ? head.t : 'q' in head ? head.q : head.a));
/** A data frame as a hostile peer with valid keys would make it. */
function frame(tx: Cipher, last: number, id: number, piece: Uint8Array): Uint8Array {
  const plain = new Uint8Array(5 + piece.length);
  plain[0] = last;
  new DataView(plain.buffer).setUint32(1, id);
  plain.set(piece, 5);
  return new Uint8Array([3, ...tx.seal(plain)]);
}

test('messages pass both ways, and every head keeps its known fields only', async () => {
  const { device, computer } = await streams();
  const heads: Head[] = [{ q: 1, c: 'push/test' }, { t: 'view' }, { a: 0, ok: 0 }, { a: 7, ok: 1, m: 'image/png', n: '图.png', s: 9 }];
  for (const head of heads) device.stream.send(Object.assign({ extra: 'x' }, head), bytes('body'));
  for (const one of device.frames) computer.stream.take(one);
  computer.stream.send({ t: 'hello' });
  device.stream.take(computer.frames[0]!);
  await settle();
  expect(computer.messages.map(({ head }) => head)).toEqual(heads);
  expect(computer.messages.map(({ body }) => text(body))).toEqual(heads.map(() => 'body'));
  expect(names(device)).toEqual(['hello']);
  expect([...device.ends, ...computer.ends]).toEqual([]);
});

test('large messages take turns, small ones pass them, and nothing is readable on the way', async () => {
  const { device, computer } = await streams();
  const big = new Uint8Array(400_000).map((_, index) => index * 7);
  device.held = 1e9;
  vi.useFakeTimers();
  const sending = device.stream.send({ q: 1, c: 'big' }, big);
  device.stream.send({ q: 2, c: 'small' }, bytes('words'));
  expect([device.frames.length, sending.written]).toEqual([0, false]);
  device.held = 0;
  vi.advanceTimersByTime(20);
  vi.useRealTimers();
  expect(sending.written).toBe(true);
  expect(device.frames).toHaveLength(8);
  expect(device.frames.every((one) => one[0] === 3 && one.length <= FRAME_BYTES)).toBe(true);
  expect(device.frames.some((one) => Buffer.from(one).includes('words'))).toBe(false);
  for (const one of device.frames) computer.stream.take(one);
  await settle();
  expect(names(computer)).toEqual([2, 1]);
  expect(Buffer.compare(computer.messages[1]!.body, big)).toBe(0);
});

test('events keep their order although a later one is shorter or not packed', async () => {
  const { device, computer } = await streams();
  const plain = randomBytes(200_000);
  computer.held = 1e9;
  vi.useFakeTimers();
  computer.stream.send({ t: 'hello', z: 1 }, gzipSync(plain));
  computer.stream.send({ t: 'item' });
  computer.stream.send({ a: 1, ok: 1 });
  computer.stream.send({ t: 'gone' });
  computer.held = 0;
  vi.advanceTimersByTime(20);
  vi.useRealTimers();
  expect(computer.frames).toHaveLength(7);
  for (const one of computer.frames) device.stream.take(one);
  await vi.waitFor(() => expect(device.messages).toHaveLength(4));
  // The answer passes the event that is still under way. The other events wait for it, and for its unpacking.
  expect(names(device)).toEqual([1, 'hello', 'item', 'gone']);
  expect(Buffer.compare(device.messages[1]!.body, plain)).toBe(0);
});

test('only what needs more than one frame is passed, so an event can arrive before an older answer', async () => {
  const { device, computer } = await streams();
  vi.useFakeTimers();
  // The socket is full after the first frame of the answer, and the event is sent then.
  computer.pipe.waiting = () => (computer.frames.length === 1 ? 1e9 : 0);
  computer.stream.send({ a: 1, ok: 1 }, zeros(200_000));
  expect(computer.frames).toHaveLength(1);
  computer.stream.send({ t: 'live' });
  computer.pipe.waiting = () => 0;
  // What fits in one frame keeps its order, whatever it is.
  device.held = 1e9;
  for (const head of [{ t: 'front' }, { t: 'view' }, { q: 1, c: 'conv' }, { t: 'ping' }]) device.stream.send(head);
  device.held = 0;
  vi.advanceTimersByTime(20);
  vi.useRealTimers();
  for (const one of computer.frames) device.stream.take(one);
  for (const one of device.frames) computer.stream.take(one);
  await settle();
  expect(names(device)).toEqual(['live', 1]);
  expect(names(computer)).toEqual(['front', 'view', 1, 'ping']);
});

test('a changed, repeated, skipped or reflected frame ends the stream for good', async () => {
  const attacks: Record<string, (own: Uint8Array[], other: Uint8Array[]) => Uint8Array[]> = {
    changed: ([one]) => { const other = one!.slice(); other[20]! ^= 1; return [other]; },
    'cut short': ([one]) => [one!.slice(0, -1)],
    'too short to hold a seal': () => [new Uint8Array([3, 1, 2])],
    empty: () => [zeros(0)],
    'of another type': ([one]) => [new Uint8Array([2, ...one!.slice(1)])],
    'over the size of a frame': () => [new Uint8Array(FRAME_BYTES + 1).fill(3)],
    repeated: ([one]) => [one!, one!],
    skipped: ([, two]) => [two!],
    reflected: (_, [one]) => [one!],
  };
  for (const [name, attack] of Object.entries(attacks)) {
    const { device, computer } = await streams();
    for (const t of ['one', 'two']) {
      device.stream.send({ t });
      computer.stream.send({ t });
    }
    for (const one of attack(device.frames, computer.frames)) computer.stream.take(one);
    expect(computer.ends, name).toEqual(['bad_frame']);
    // The right frames do not bring it back.
    const before = computer.messages.length;
    for (const one of device.frames) computer.stream.take(one);
    expect(computer.stream.send({ t: 'late' }).written, name).toBe(false);
    await settle();
    expect([computer.messages.length, computer.ends.length, computer.frames.length], name).toEqual([before, 1, 2]);
  }
  console.info(`verified ${Object.keys(attacks).length} hostile frames`);
});

test('a computer says nothing and trusts nothing before the first frame opens', async () => {
  const { device, computer, keys } = await streams({ confirmed: false });
  expect(await codeFrom(() => computer.stream.send({ t: 'hello' }))).toBe('unconfirmed');
  expect(await codeFrom(() => computer.stream.recognise())).toBe('unconfirmed');
  const other = await streams({ confirmed: false });
  other.device.stream.send({ t: 'open' });
  // Frames of the channel in use are offered to a new handshake first, and leave no trace there.
  for (let turn = 0; turn < 200; turn += 1) expect(computer.stream.confirm(other.device.frames[0]!)).toBe('no');
  expect(computer.stream.ended).toBe(false);
  device.stream.send({ t: 'open' });
  expect(computer.stream.confirm(device.frames[0]!)).toBe('yes');
  expect(computer.stream.confirm(device.frames[0]!)).toBe('no');
  await settle();
  expect(names(computer)).toEqual(['open']);
  expect(computer.stream.send({ t: 'hello' }).written).toBe(true);

  // Without a channel to fall back on, a first frame that does not open is the end.
  other.computer.stream.take(frame(keys.device.tx, 1, 9, zeros(0)));
  expect(other.computer.ends).toEqual(['bad_frame']);
});

test('a device drops what was sent on the channel before, and speaks first', async () => {
  const before = await streams();
  before.computer.stream.send({ t: 'old' });
  const { device, computer } = await streams({ confirmed: false });
  device.stream.send({ t: 'open' });
  expect(computer.stream.confirm(device.frames[0]!)).toBe('yes');
  computer.stream.send({ t: 'hello' });
  expect(device.stream.confirm(before.computer.frames[0]!)).toBe('no');
  expect(device.stream.confirm(computer.frames[0]!)).toBe('yes');
  await device.stream.delivered();
  expect([names(device), device.ends]).toEqual([['hello'], []]);
});

test('a last message goes out at once, in place of everything that waits', async () => {
  const { device, computer } = await streams();
  vi.useFakeTimers();
  computer.pipe.waiting = () => (computer.frames.length < 1 ? 0 : 1e9);
  computer.stream.send({ t: 'long' }, zeros(200_000));
  computer.stream.send({ t: 'next' });
  expect(computer.frames).toHaveLength(1);
  computer.stream.last({ t: 'removed' });
  computer.pipe.waiting = () => 0;
  vi.advanceTimersByTime(1000);
  vi.useRealTimers();
  expect([computer.frames.length, computer.stream.ended, computer.ends]).toEqual([2, true, []]);
  for (const one of computer.frames) device.stream.take(one);
  await settle();
  expect(names(device)).toEqual(['removed']);

  // Before the device has proved that it is there it hears nothing at all.
  const early = await streams({ confirmed: false });
  early.computer.stream.last({ t: 'removed' });
  expect([early.computer.frames.length, early.computer.stream.ended]).toEqual([0, true]);
});

test('a first frame that opens and breaks a rule does not pass for a channel to change to', async () => {
  const first: Record<string, [last: number, piece: Uint8Array, why: string]> = {
    'over the limit of an unrecognised device': [1, packMessage({ t: 'open' }, zeros(STRANGER.bytes)), 'limited'],
    'malformed frame': [2, zeros(1), 'bad_frame'],
    'unreadable message': [1, zeros(3), 'bad_message'],
  };
  for (const [name, [last, piece, why]] of Object.entries(first)) {
    const { computer, keys } = await streams({ confirmed: false });
    expect(computer.stream.confirm(frame(keys.device.tx, last, 1, piece)), name).toBe('ended');
    expect(computer.ends, name).toEqual([why]);
    await settle();
    expect(computer.messages, name).toEqual([]);
  }
  console.info(`verified ${Object.keys(first).length} first frames`);
});

test('an unrecognised device gets 4 KB in all, however it is cut', async () => {
  for (const size of [0, 100, 1000]) {
    const { device, computer } = await streams({ recognised: false });
    let sent = 0;
    while (computer.ends.length === 0) {
      device.stream.send({ t: 'claim' }, zeros(size));
      const one = device.frames.pop()!;
      sent += one.length;
      computer.stream.take(one);
      expect(sent).toBeLessThan(STRANGER.bytes + one.length);
    }
    expect(computer.ends).toEqual(['limited']);
  }
  const { device, computer } = await streams({ recognised: false });
  computer.stream.recognise();
  device.stream.send({ t: 'claim' }, zeros(50_000));
  computer.stream.take(device.frames[0]!);
  await settle();
  expect(names(computer)).toEqual(['claim']);
});

test('the 17th unfinished message is refused, and a sender never begins it', async () => {
  const over = await streams();
  for (let id = 1; id <= PARTIAL_MESSAGES + 1; id += 1) {
    expect(over.computer.ends).toEqual([]);
    over.computer.stream.take(frame(over.keys.device.tx, 0, id, zeros(1)));
  }
  expect(over.computer.ends).toEqual(['limited']);

  // At the limit, what goes on with a begun message or fits in one frame still passes.
  const full = await streams();
  for (let id = 1; id <= PARTIAL_MESSAGES; id += 1) full.computer.stream.take(frame(full.keys.device.tx, 0, id, zeros(1)));
  full.computer.stream.take(frame(full.keys.device.tx, 0, 1, zeros(1)));
  full.computer.stream.take(frame(full.keys.device.tx, 1, 99, packMessage({ t: 'small' }, zeros(0))));
  await settle();
  expect([names(full.computer), full.computer.ends]).toEqual([['small'], []]);

  const honest = await streams();
  honest.device.held = 1e9;
  vi.useFakeTimers();
  for (let q = 0; q < 40; q += 1) honest.device.stream.send({ q, c: 'bytes' }, zeros(3 * PIECE_BYTES));
  honest.device.stream.send({ t: 'small' });
  honest.device.held = 0;
  vi.advanceTimersByTime(20);
  vi.useRealTimers();
  for (const one of honest.device.frames) honest.computer.stream.take(one);
  await settle();
  expect(honest.computer.ends).toEqual([]);
  expect(honest.computer.messages).toHaveLength(41);
  expect(names(honest.computer)[0]).toBe('small');
});

test('pieces that cost nothing or are too large are refused', async () => {
  for (const [name, last, piece] of [['empty', 0, 0], ['no last mark', 2, 10], ['over the limit', 0, PIECE_BYTES + 1]] as const) {
    const { computer, keys } = await streams();
    computer.stream.take(frame(keys.device.tx, last, 1, zeros(piece)));
    expect(computer.ends, name).toEqual(['bad_frame']);
  }
  const { computer, keys } = await streams();
  computer.stream.take(new Uint8Array([3, ...keys.device.tx.seal(zeros(4))]));
  expect(computer.ends).toEqual(['bad_frame']);
});

test('one message and all unfinished ones together have a size limit', async () => {
  const piece = zeros(PIECE_BYTES);
  for (const [side, from, limit] of [['computer', 'device', TO_ENGINE_BYTES], ['device', 'computer', TO_DEVICE_BYTES]] as const) {
    const one = await streams();
    let sent = 0;
    while (one[side].ends.length === 0) {
      one[side].stream.take(frame(one.keys[from].tx, 0, 1, piece));
      sent += PIECE_BYTES;
      expect(sent).toBeLessThanOrEqual(limit + PIECE_BYTES);
    }
    expect(one[side].ends, side).toEqual(['too_large']);
    expect(sent, side).toBeGreaterThan(limit);
  }

  const all = await streams();
  let sent = 0;
  for (let id = 0; all.computer.ends.length === 0; id = (id + 1) % PARTIAL_MESSAGES) {
    all.computer.stream.take(frame(all.keys.device.tx, 0, id, piece));
    sent += PIECE_BYTES;
    expect(sent).toBeLessThanOrEqual(PARTIAL_BYTES + PIECE_BYTES);
  }
  expect(all.computer.ends).toEqual(['limited']);
  expect(sent).toBeGreaterThan(PARTIAL_BYTES);

  // Whole messages count as well, until their receiver has had a turn to take them.
  const whole = await streams();
  for (let turn = 0; turn < 3; turn += 1) {
    expect(whole.device.ends).toEqual([]);
    whole.device.stream.send({ q: turn, c: 'send' }, zeros(30_000_000));
    for (const one of whole.device.frames.splice(0)) whole.computer.stream.take(one);
  }
  expect(whole.computer.ends).toEqual(['limited']);
}, 60_000);

test('a line carries any amount over time, and a message holds no more memory than it needs', async () => {
  const { device, computer } = await streams();
  const size = 10_000_000;
  let carried = 0;
  while (carried < PARTIAL_BYTES + 2 * size) {
    expect(device.stream.send({ q: carried, c: 'send' }, zeros(size)).written).toBe(true);
    for (const one of device.frames.splice(0)) computer.stream.take(one);
    await settle();
    const { body } = computer.messages.pop()!;
    expect(body).toHaveLength(size);
    expect(body.buffer.byteLength).toBeLessThan(size + 100);
    carried += size;
  }
  expect([...device.ends, ...computer.ends]).toEqual([]);
  console.info(`verified ${carried / 1e6} MB over one line`);
}, 60_000);

test('a sender keeps what is under way within what the other side holds', async () => {
  const { device, computer } = await streams();
  const size = 30_000_000;
  let taken = 0;
  device.pipe.waiting = () => (device.frames.length < taken ? 0 : 1e9);
  vi.useFakeTimers();
  for (const q of [1, 2]) device.stream.send({ q, c: 'send' }, zeros(size));
  // Half of both is out. The queue has room for a third one, and the other side has not.
  taken = size / PIECE_BYTES;
  vi.advanceTimersByTime(20);
  device.stream.send({ q: 3, c: 'send' }, zeros(size));
  taken = Infinity;
  vi.advanceTimersByTime(20);
  vi.useRealTimers();
  for (const [index, one] of device.frames.entries()) {
    computer.stream.take(one);
    if (index % 100 === 0) await settle();
  }
  await settle();
  expect([...device.ends, ...computer.ends]).toEqual([]);
  expect(names(computer)).toEqual([1, 2, 3]);
}, 60_000);

test('a sender refuses what the other side would, and stops buffering for one that takes nothing', async () => {
  const { device, computer } = await streams();
  expect(await codeFrom(() => device.stream.send({ q: 1, c: 'send' }, zeros(TO_ENGINE_BYTES)))).toBe('too_large');
  expect(await codeFrom(() => computer.stream.send({ a: 1, ok: 1 }, zeros(TO_DEVICE_BYTES)))).toBe('too_large');
  expect(await codeFrom(() => device.stream.send({ q: 1, c: 'x'.repeat(17_000) }))).toBe('too_large');
  expect([...device.ends, ...computer.ends]).toEqual([]);
  device.held = 1e9;
  const kept = Array.from({ length: 6 }, () => device.stream.send({ q: 1, c: 'send' }, zeros(10_000_000)));
  expect(device.ends).toEqual([]);
  expect(device.stream.send({ q: 1, c: 'send' }, zeros(10_000_000)).written).toBe(false);
  expect(device.ends).toEqual(['slow']);
  expect(kept.some(({ written }) => written)).toBe(false);
});

test('what cannot be read as a message ends the stream without quoting it', async () => {
  const pack = (length: number, rest: Uint8Array) => {
    const out = new Uint8Array(4 + rest.length);
    new DataView(out.buffer).setUint32(0, length);
    out.set(rest, 4);
    return out;
  };
  const json = (value: string) => pack(bytes(value).length, bytes(value));
  const bad = [
    zeros(0), zeros(3), pack(9, bytes('{}')), pack(0xffffffff, bytes('{}')), pack(20_000, zeros(20_000)), json('{'), json('null'), json('[]'), json('{}'),
    json('{"q":-1,"c":"x"}'), json('{"q":1.5,"c":"x"}'), json('{"q":1,"c":""}'), json('{"a":1}'), json('{"a":1,"ok":true}'), json('{"t":5}'),
    pack(1, new Uint8Array([0xff])), json(`{"t":"${'x'.repeat(65)}"}`),
  ];
  for (const message of bad) {
    const { computer, keys } = await streams();
    computer.stream.take(frame(keys.device.tx, 1, 1, message));
    expect(computer.ends, text(message).slice(0, 40)).toEqual(['bad_message']);
  }
  console.info(`verified ${bad.length} unreadable messages`);
});

test('a packed body is unpacked within limits, and a bad one ends the stream', async () => {
  const good = await streams({ recognised: false });
  good.device.stream.send({ t: 'open', z: 1 }, gzipSync('{"v":1}'));
  good.computer.stream.take(good.device.frames[0]!);
  await vi.waitFor(() => expect(good.computer.messages).toHaveLength(1));
  expect(text(good.computer.messages[0]!.body)).toBe('{"v":1}');

  // 3 KB on the wire, 2 MB unpacked, from a device nobody knows yet.
  const bomb = gzipSync(zeros(2_000_000));
  expect(bomb.length).toBeLessThan(3000);
  for (const [body, why] of [[bomb, 'too_large'], [bytes('not gzip'), 'bad_message'], [zeros(0), 'bad_message']] as const) {
    const { device, computer } = await streams({ recognised: false });
    device.stream.send({ t: 'open', z: 1 }, body);
    device.stream.send({ t: 'next' });
    for (const one of device.frames) computer.stream.take(one);
    await vi.waitFor(() => expect(computer.ends).toEqual([why]));
    await settle();
    expect(computer.messages).toEqual([]);
  }
});

test('a socket or a receiver that throws ends the stream once, with a code', async () => {
  const { device, computer } = await streams();
  device.pipe.send = () => { throw new Error('secret 0102'); };
  expect(device.stream.send({ t: 'x' }).written).toBe(false);
  expect(device.ends).toEqual(['broken']);
  const other = await streams();
  other.computer.messages.push = () => { throw new Error('secret 0102'); };
  other.device.stream.send({ t: 'x' });
  other.computer.stream.take(other.device.frames[0]!);
  await settle();
  expect(other.computer.ends).toEqual(['broken']);
  computer.stream.close();
  computer.stream.take(zeros(5));
  expect(computer.ends).toEqual([]);
});

test('nothing is delivered after the end', async () => {
  const { device, computer } = await streams();
  device.stream.send({ t: 'x' });
  computer.stream.take(device.frames[0]!);
  computer.stream.close();
  await settle();
  expect(computer.messages).toEqual([]);

  // Also not when the end comes while a body is being unpacked.
  const other = await streams();
  other.device.stream.send({ t: 'x', z: 1 }, gzipSync('{}'));
  other.computer.stream.take(other.device.frames[0]!);
  await Promise.resolve();
  await Promise.resolve();
  other.computer.stream.close();
  await new Promise((done) => setTimeout(done, 50));
  expect(other.computer.messages).toEqual([]);
});
