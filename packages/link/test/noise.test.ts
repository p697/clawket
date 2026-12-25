import { diffieHellman, createPrivateKey, createPublicKey } from 'node:crypto';
import { expect, test } from 'vitest';
import { KeyPair } from '../src/dh';
import { Cipher, initiate, respond } from '../src/noise';
import { bytes, codeFrom, hex, toHex, vectors, zeros } from './kit';

interface Vector {
  protocol_name: string;
  init_prologue: string;
  init_static: string;
  init_ephemeral: string;
  init_remote_static: string;
  resp_prologue: string;
  resp_static: string;
  resp_ephemeral: string;
  handshake_hash: string;
  messages: { payload: string; ciphertext: string }[];
}

test('the handshake and the messages after it match the published vectors', async () => {
  const list = vectors<Vector[]>('noise-ik');
  let messages = 0;
  for (const vector of list) {
    expect(vector.protocol_name).toBe('Noise_IK_25519_ChaChaPoly_SHA256');
    const device = new KeyPair(hex(vector.init_static));
    const computer = new KeyPair(hex(vector.resp_static));
    expect(toHex(computer.pub)).toBe(vector.init_remote_static);
    const [one, two, ...rest] = vector.messages;

    const first = await initiate(device, computer.pub, hex(vector.init_prologue), new KeyPair(hex(vector.init_ephemeral)), hex(one!.payload));
    expect(toHex(first.message)).toBe(one!.ciphertext);
    const read = await respond(computer, hex(vector.resp_prologue), first.message);
    expect(toHex(read.payload)).toBe(one!.payload);
    expect(toHex(read.initiator)).toBe(toHex(device.pub));
    const answer = read.answer(new KeyPair(hex(vector.resp_ephemeral)), hex(two!.payload));
    expect(toHex(answer.message)).toBe(two!.ciphertext);
    const done = await first.finish(answer.message);
    expect(toHex(done.payload)).toBe(two!.payload);
    expect(toHex(done.hash)).toBe(vector.handshake_hash);
    expect(toHex(answer.hash)).toBe(vector.handshake_hash);

    expect(rest.length).toBeGreaterThan(1);
    rest.forEach(({ payload, ciphertext }, index) => {
      const [from, to] = index % 2 ? [answer, done] : [done, answer];
      expect(toHex(from.tx.seal(hex(payload)))).toBe(ciphertext);
      expect(toHex(to.rx.open(hex(ciphertext)))).toBe(payload);
    });
    messages += vector.messages.length;
  }
  console.info(`verified ${list.length} published handshake(s) with ${messages} messages`);
});

test('a shared secret is the one another implementation computes', () => {
  const [ours, theirs] = [KeyPair.create(), KeyPair.create()];
  const privateKey = createPrivateKey({ key: Buffer.concat([hex('302e020100300506032b656e04220420'), ours.secret()]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey({ key: Buffer.concat([hex('302a300506032b656e032100'), theirs.pub]), format: 'der', type: 'spki' });
  expect(toHex(ours.shared(theirs.pub))).toBe(diffieHellman({ privateKey, publicKey }).toString('hex'));
});

const P = 2n ** 255n - 19n;
const little = (value: bigint) => hex(value.toString(16).padStart(64, '0')).reverse();
/** Every encoding of a point of small order: the ones on the curve and its twist, unreduced, and with the ignored top bit set. */
const LOW_ORDER = [
  0n, 1n, P - 1n, P, P + 1n,
  325606250916557431795983626356110631294008115727848805560023387167927233504n,
  39382357235489614581723060781553021112529911719440698176882885853963445705823n,
].flatMap((value) => [little(value), little(value + 2n ** 255n)]);

test('low-order points are refused wherever a key comes in', async () => {
  const computer = KeyPair.create();
  const device = KeyPair.create();
  const start = () => initiate(device, computer.pub, zeros(0), KeyPair.create(), zeros(0));
  for (const point of LOW_ORDER) {
    expect(await codeFrom(() => device.shared(point))).toBe('bad_key');
    // As the computer of an invitation, as the fresh key of a hello, and as the fresh key of an answer.
    expect(await codeFrom(() => initiate(device, point, zeros(0), KeyPair.create(), zeros(0)))).toBe('bad_key');
    const message = (await start()).message.slice();
    message.set(point);
    expect(await codeFrom(() => respond(computer, zeros(0), message))).toBe('bad_key');
    const { finish } = await start();
    const answer = zeros(80);
    answer.set(point);
    expect(await codeFrom(() => finish(answer))).toBe('bad_key');
    // As the device's own key, sealed by someone who knows how to make the rest.
    const liar = { pub: point, dh: async () => bytes('x'.repeat(32)) };
    const lie = await initiate(liar, computer.pub, zeros(0), KeyPair.create(), zeros(0));
    expect(await codeFrom(() => respond(computer, zeros(0), lie.message))).toBe('bad_key');
  }
  console.info(`verified ${LOW_ORDER.length} encodings of low-order points in five places`);
});

test('a key held elsewhere is checked like one of our own', async () => {
  const computer = KeyPair.create();
  const device = KeyPair.create();
  const from = (dh: (pub: Uint8Array) => Promise<Uint8Array>) => initiate({ pub: device.pub, dh }, computer.pub, zeros(0), KeyPair.create(), zeros(0));
  expect(await codeFrom(() => from(async () => zeros(32)))).toBe('bad_key');
  expect(await codeFrom(() => from(async () => new Uint8Array(31).fill(1)))).toBe('bad_key');
  expect(await codeFrom(() => from(async () => undefined as never))).toBe('bad_key');
  expect(await codeFrom(() => from(() => Promise.reject(new Error('secret 0102'))))).toBe('no_key');
  const asked: string[] = [];
  const far = await from((pub) => { asked.push(toHex(pub)); return device.dh(pub); });
  const read = await respond(computer, zeros(0), far.message);
  const answer = read.answer(KeyPair.create(), zeros(0));
  await far.finish(answer.message);
  // Once for `ss` and once for `se`. The fresh key never leaves.
  expect(asked).toEqual([toHex(computer.pub), toHex(answer.message.subarray(0, 32))]);
});

test('each half of a handshake is used once', async () => {
  const computer = KeyPair.create();
  const first = await initiate(KeyPair.create(), computer.pub, zeros(0), KeyPair.create(), zeros(0));
  const read = await respond(computer, zeros(0), first.message);
  const answer = read.answer(KeyPair.create(), zeros(0));
  expect(await codeFrom(() => read.answer(KeyPair.create(), zeros(0)))).toBe('bad_handshake');
  const [one, two] = await Promise.allSettled([first.finish(answer.message), first.finish(answer.message)]);
  expect([one.status, two.status]).toEqual(['fulfilled', 'rejected']);
  expect(await codeFrom(() => first.finish(answer.message))).toBe('bad_handshake');
});

test('a cipher never uses a number twice and accepts only the next message', async () => {
  const key = new Uint8Array(32).fill(7);
  const from = new Cipher(key);
  const to = new Cipher(key);
  const sealed = Array.from({ length: 300 }, () => from.seal(bytes('same')));
  expect(new Set(sealed.map(toHex)).size).toBe(300);
  expect(await codeFrom(() => to.open(sealed[1]!))).toBe('bad_frame');
  for (const [index, message] of sealed.entries()) {
    expect(toHex(to.open(message))).toBe(toHex(bytes('same')));
    if (index === 0) expect(await codeFrom(() => to.open(message))).toBe('bad_frame');
  }
});
