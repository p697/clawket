import { expect, test } from 'vitest';
import { KeyPair } from '../src/dh';
import { answerHello, commonVersion, sayHello } from '../src/hello';
import { respond } from '../src/noise';
import { ROOM, bytes, codeFrom, shake, toHex } from './kit';

const device = KeyPair.create();
const computer = KeyPair.create();
const say = (room = ROOM, to = computer.pub) => sayHello({ self: device, computer: to, room });
const answer = (frame: Uint8Array, room = ROOM, self = computer) => answerHello(frame, { self, room, caps: ['one'] });

test('both sides end with the same keys and know each other', async () => {
  const hello = await say();
  expect([hello.frame.length, hello.frame[0], hello.frame[1]]).toEqual([98, 1, 1]);
  const greeting = await answer(hello.frame);
  expect(toHex(greeting.device)).toBe(toHex(device.pub));
  expect(greeting.frame[0]).toBe(2);
  const welcome = await hello.finish(greeting.frame);
  expect(welcome.caps).toEqual(['one']);
  expect(welcome.newer).toBeUndefined();
  expect(toHex(greeting.rx.open(welcome.tx.seal(bytes('up'))))).toBe(toHex(bytes('up')));
  expect(toHex(welcome.rx.open(greeting.tx.seal(bytes('down'))))).toBe(toHex(bytes('down')));
  // Nobody on the way learns who the device is.
  expect(toHex(hello.frame)).not.toContain(toHex(device.pub));
});

test('another room, another computer and a changed byte do not get through', async () => {
  const { frame, finish } = await say();
  expect(await codeFrom(() => answer(frame, 'AAECAwQFBgcICQoLDA0ODA'))).toBe('bad_handshake');
  expect(await codeFrom(() => answer(frame, ROOM, KeyPair.create()))).toBe('bad_handshake');
  let changed = 0;
  for (let at = 2; at < frame.length; at += 1) {
    const other = frame.slice();
    other[at]! ^= 1;
    expect(await codeFrom(() => answer(other))).toBe('bad_handshake');
    changed += 1;
  }
  const { frame: reply } = await answer(frame);
  reply[reply.length - 1]! ^= 1;
  expect(await codeFrom(() => finish(reply))).toBe('bad_handshake');
  console.info(`verified ${changed} changed bytes of a hello`);
});

test('a hello of any other shape is refused', async () => {
  const { frame } = await say();
  for (const other of [frame.slice(0, 97), new Uint8Array([...frame, 0]), new Uint8Array([3, ...frame.slice(1)]), frame.slice(0, 1), new Uint8Array(0)]) {
    expect(await codeFrom(() => answer(other))).toBe('bad_handshake');
  }
  const { finish } = await say();
  expect(await codeFrom(() => finish(new Uint8Array([2])))).toBe('bad_handshake');
  const { finish: again } = await say();
  expect(await codeFrom(() => again(new Uint8Array(70_000).fill(2)))).toBe('bad_handshake');
});

test('a version nobody here speaks is named as such, and a changed version byte fails', async () => {
  const { frame } = await say();
  for (const version of [0, 2, 255]) {
    const other = frame.slice();
    other[1] = version;
    expect(await codeFrom(() => answer(other))).toBe('bad_version');
  }
  // Both sides speak 1 and 2, and someone on the way turns the 2 into a 1.
  const versions = { min: 1, max: 2 };
  const newer = await sayHello({ self: device, computer: computer.pub, room: ROOM, versions });
  expect(newer.frame[1]).toBe(2);
  newer.frame[1] = 1;
  expect(await codeFrom(() => answerHello(newer.frame, { self: computer, room: ROOM, caps: [], versions }))).toBe('bad_handshake');
});

test('a device led to an old version finds out inside the encryption', async () => {
  const versions = { min: 1, max: 3 };
  const forced = async (version: number, theirs: { min: number; max: number }) => {
    const hello = await sayHello({ self: device, computer: computer.pub, room: ROOM, version, versions });
    const greeting = await answerHello(hello.frame, { self: computer, room: ROOM, caps: [], versions: theirs });
    return (await hello.finish(greeting.frame)).newer;
  };
  expect(await forced(1, { min: 1, max: 2 })).toBe(2);
  expect(await forced(1, { min: 1, max: 9 })).toBe(3);
  expect(await forced(2, { min: 1, max: 2 })).toBeUndefined();
  expect(await forced(1, { min: 1, max: 1 })).toBeUndefined();
  expect(commonVersion({ min: 4, max: 9 }, versions)).toBeUndefined();
  expect(commonVersion({ min: 1, max: 1 }, { min: 2, max: 3 })).toBeUndefined();
});

test('terms that make no sense end the handshake, although the computer is the right one', async () => {
  const good = { v: 1, min: 1, max: 1, caps: [] };
  const answers: [unknown, string][] = [
    [good, 'accepted'], [{ ...good, v: 2, max: 2 }, 'bad_handshake'], [{ ...good, min: 2, max: 3 }, 'bad_handshake'], [{ ...good, max: 256 }, 'bad_handshake'],
    [{ ...good, min: '1' }, 'bad_handshake'], [{ ...good, caps: [1] }, 'bad_handshake'], [{ v: 1, min: 1, max: 1 }, 'bad_handshake'], [[], 'bad_handshake'], ['x', 'bad_handshake'],
  ];
  for (const [terms, expected] of answers) {
    const { frame, finish } = await say();
    const read = await respond(computer, bytes(`clawket-link/1|${ROOM}`), frame.subarray(2));
    const { message } = read.answer(KeyPair.create(), bytes(JSON.stringify(terms)));
    const result = finish(new Uint8Array([2, ...message]));
    expect(expected === 'accepted' ? (await result) && expected : await codeFrom(() => result), JSON.stringify(terms)).toBe(expected);
  }
});

test('no two handshakes share a key, even between the same two sides', async () => {
  const [one, two] = [await shake(device, computer), await shake(device, computer)];
  expect(toHex(one.hello.frame)).not.toBe(toHex(two.hello.frame));
  expect(toHex(one.welcome.tx.seal(bytes('x')))).not.toBe(toHex(two.welcome.tx.seal(bytes('x'))));
  // A replayed hello is answered, but gives its sender keys it cannot compute.
  const replay = await answerHello(one.hello.frame, { self: computer, room: ROOM, caps: [] });
  expect(await codeFrom(() => replay.rx.open(one.welcome.tx.seal(bytes('y'))))).toBe('bad_frame');
});
