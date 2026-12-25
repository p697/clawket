import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FRONT_MS, REQUESTS, STRANGER, TO_DEVICE_BYTES, WRONG_CODES } from '../src/limits';
import { bytes, codeFrom, text, zeros } from './kit';
import { Phone, known, setup } from './phone';
import { CODE, fakeTime, pass, turns } from './world';

beforeEach(() => void fakeTime());
afterEach(() => vi.useRealTimers());

test('a code lets a stranger in, and the third wrong one closes the line', async () => {
  const setting = setup();
  const phone = await new Phone(setting.lines).open();
  phone.say('claim', { code: CODE, name: `  ${'N'.repeat(80)}`, kind: 'phone' });
  await phone.read();
  expect(phone.names).toEqual(['stranger', 'claim', 'hello']);
  expect(text(phone.messages[1]!.body)).toBe('{"ok":true}');
  expect(setting.desk.log).toEqual([`claim ${'N'.repeat(64)} phone`, 'join far']);
  await pass(STRANGER.ms);
  expect(phone.closed).toBe(false);

  const garbled = await new Phone(setting.lines).open();
  garbled.stream.send({ t: 'claim' }, bytes('[1]'));
  await garbled.read();
  expect([garbled.closed, garbled.names]).toEqual([true, ['stranger']]);

  const guesses: object[] = [{ code: 'x', name: 'n', kind: 'k' }, {}, { code: CODE, name: 7, kind: 'phone' }];
  expect(guesses).toHaveLength(WRONG_CODES);
  const thief = await new Phone(setting.lines).open();
  for (const guess of guesses) {
    expect(thief.closed).toBe(false);
    thief.say('claim', guess);
    await thief.read();
  }
  expect([thief.closed, thief.names.slice(0, 3)]).toEqual([true, ['stranger', 'claim', 'claim']]);

  // Several at once would hide how many were wrong.
  setting.desk.claim = () => new Promise(() => undefined);
  const fast = await new Phone(setting.lines).open();
  fast.say('claim', { code: 'x', name: 'n', kind: 'k' });
  fast.say('claim', { code: 'y', name: 'n', kind: 'k' });
  await turns();
  expect(fast.closed).toBe(true);
});

test('a device that was let in on another line meanwhile is let in here, and a failing store lets nobody in', async () => {
  const setting = setup();
  const phone = await new Phone(setting.lines).open();
  setting.desk.claim = async () => { setting.desk.devices.add(phone.key); return false; };
  phone.say('claim', { code: CODE, name: 'n', kind: 'k' });
  await phone.read();
  expect([phone.names, text(phone.messages[1]!.body)]).toEqual([['stranger', 'claim', 'hello'], '{"ok":true}']);

  for (const claim of [() => Promise.reject(new Error('disk')), () => Promise.resolve(true)]) {
    const other = await new Phone(setting.lines).open();
    setting.desk.claim = claim;
    other.say('claim', { code: CODE, name: 'n', kind: 'k' });
    await other.read();
    expect([other.names, text(other.messages[1]!.body)]).toEqual([['stranger', 'claim'], '{"ok":false}']);
  }
  // The engine's own mistake costs this line, and not the engine.
  const unlucky = await new Phone(setting.lines).open();
  setting.desk.claim = async () => { setting.desk.devices.add(unlucky.key); return true; };
  setting.desk.join = () => { throw new Error('engine'); };
  unlucky.say('claim', { code: CODE, name: 'n', kind: 'k' });
  await turns();
  expect(unlucky.closed).toBe(true);
  // A known device may show a code again, hears that it is known, and guesses no more often than a stranger.
  const known = phone;
  setting.desk.claim = async () => false;
  known.say('claim', { code: 'x', name: 'n', kind: 'k' });
  await known.read();
  expect([known.closed, text(known.messages.at(-1)!.body)]).toEqual([false, '{"ok":true}']);
  expect(setting.desk.log.filter((line) => line.startsWith('join'))).toHaveLength(1);
  // The one that came too late, above, was the first.
  for (let turn = 2; turn < WRONG_CODES; turn += 1) {
    expect(known.closed).toBe(false);
    known.say('claim', { code: 'x', name: 'n', kind: 'k' });
    await known.read();
  }
  expect(known.closed).toBe(true);
});

test('a request gets one answer, whatever the engine does', async () => {
  const setting = setup({ pack: (body) => new Uint8Array(body) });
  const phone = await known(setting);
  const answers: [make: () => any, head: object, body: string][] = [
    [() => ({ ok: true, json: { a: 1 } }), { a: 1, ok: 1 }, '{"a":1}'],
    [() => ({ ok: true }), { a: 1, ok: 1 }, ''],
    [() => ({ ok: true, data: bytes('raw'), mime: 'x/y', name: 'n', size: 9 }), { a: 1, ok: 1, m: 'x/y', n: 'n', s: 9 }, 'raw'],
    [() => ({ ok: true, data: zeros(0) }), { a: 1, ok: 1 }, ''],
    [() => ({ ok: false, code: 'gone', error: { say: 'x' } }), { a: 1, ok: 0 }, '{"code":"gone","error":{"say":"x"}}'],
    [() => Promise.reject(new Error('secret')), { a: 1, ok: 0 }, '{"code":"failed"}'],
    [() => { throw new Error('secret'); }, { a: 1, ok: 0 }, '{"code":"failed"}'],
    [() => undefined, { a: 1, ok: 0 }, '{"code":"failed"}'],
    [() => ({ ok: true, json: 1n }), { a: 1, ok: 0 }, '{"code":"failed"}'],
    [() => ({ ok: true, data: zeros(TO_DEVICE_BYTES) }), { a: 1, ok: 0 }, '{"code":"too_large"}'],
  ];
  for (const [make, head, body] of answers) {
    setting.desk.answer = make;
    phone.messages.length = 0;
    phone.stream.send({ q: 1, c: 'conv' }, bytes('{}'));
    await phone.read();
    expect(phone.messages.map((one) => [one.head, text(one.body)]), make.toString()).toEqual([[head, body]]);
  }
  expect(phone.closed).toBe(false);
  console.info(`verified ${answers.length} answers`);

  phone.stream.send({ q: 2, c: 'conv' }, bytes('{'));
  await turns();
  expect(phone.closed).toBe(true);
});

test('one device has 128 requests under way at most', async () => {
  const setting = setup();
  const phone = await known(setting);
  const waiting: (() => void)[] = [];
  setting.desk.answer = () => new Promise((done) => waiting.push(() => done({ ok: true })));
  for (let q = 0; q <= REQUESTS; q += 1) phone.stream.send({ q, c: 'conv' });
  phone.messages.length = 0;
  await phone.read();
  expect(waiting).toHaveLength(REQUESTS);
  expect(phone.messages.map((one) => [one.head, text(one.body)])).toEqual([[{ a: REQUESTS, ok: 0 }, '{"code":"busy"}']]);
  waiting[0]!();
  await turns();
  phone.stream.send({ q: 999, c: 'conv' });
  await turns();
  expect(waiting).toHaveLength(REQUESTS + 1);

  // Neither a new channel on its line, nor another line, nor the end of the first one gives it more.
  const codes = (one: Phone) => one.messages.filter(({ head }) => 'a' in head).map(({ body }) => text(body));
  await phone.open();
  phone.messages.length = 0;
  phone.stream.send({ q: 1, c: 'conv' });
  await phone.read();
  expect(codes(phone)).toEqual(['{"code":"busy"}']);
  phone.line.close();
  const second = await known(setting, { keys: phone.keys });
  second.stream.send({ q: 1, c: 'conv' });
  await second.read();
  expect(codes(second)).toEqual(['{"code":"busy"}']);
  // Another device has its own, and an answer that nobody hears any more makes room.
  const other = await known(setting);
  other.stream.send({ q: 1, c: 'conv' });
  await turns();
  expect(waiting).toHaveLength(REQUESTS + 2);
  waiting[1]!();
  await turns();
  for (const q of [2, 3]) second.stream.send({ q, c: 'conv' });
  second.messages.length = 0;
  await second.read();
  expect([waiting.length, codes(second)]).toEqual([REQUESTS + 3, ['{"code":"busy"}']]);
  // Nor does one that cannot be read keep a place.
  waiting[2]!();
  await turns();
  second.stream.send({ q: 4, c: 'conv' }, bytes('{'));
  await turns();
  expect(second.closed).toBe(true);
  const third = await known(setting, { keys: phone.keys });
  third.stream.send({ q: 1, c: 'conv' });
  await turns();
  expect(waiting).toHaveLength(REQUESTS + 4);
});

test('a device counts as in front until 45 seconds after its last ping', async () => {
  const setting = setup();
  const phone = await known(setting);
  const fronts = () => setting.desk.log.filter((line) => line.startsWith('front'));
  phone.say('ping', { n: 4 });
  await phone.read();
  expect([fronts(), text(phone.messages.at(-1)!.body)]).toEqual([[], '{"n":4}']);
  phone.say('front', { on: true });
  await pass(FRONT_MS - 1000);
  phone.say('ping');
  await pass(FRONT_MS - 1000);
  expect(fronts()).toEqual(['front true']);
  // The clock of the computer is set, which changes nothing.
  vi.setSystemTime(Date.now() - 86_400_000);
  await pass(2000);
  expect(fronts()).toEqual(['front true', 'front false']);
  phone.say('ping');
  await turns();
  expect(fronts()).toEqual(['front true', 'front false', 'front true']);
  phone.say('front', { on: false });
  phone.say('ping');
  await turns();
  expect(fronts().at(-1)).toBe('front false');
  phone.say('front', { on: true });
  await turns();
  phone.line.close();
  await pass(FRONT_MS * 2);
  expect(fronts().at(-1)).toBe('front true');
});

test('large events are packed, and one over the limit is the engine\'s mistake', async () => {
  const packed: number[] = [];
  const setting = setup({ pack: (body) => { packed.push(body.length); return new Uint8Array(body); } });
  const phone = await known(setting);
  const peer = setting.desk.peers[0]!;
  peer.send({ t: 'item', text: 'x'.repeat(1900) } as { t: string });
  expect(packed).toEqual([]);
  peer.send({ t: 'item', text: 'x'.repeat(3000) } as { t: string });
  expect(packed).toHaveLength(1);
  expect(await codeFrom(() => peer.send({ t: 'item', text: 'x'.repeat(TO_DEVICE_BYTES) } as { t: string }))).toBe('too_large');
  expect(phone.closed).toBe(false);
});
