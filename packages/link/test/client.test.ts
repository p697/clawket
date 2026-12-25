import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TO_ENGINE_BYTES } from '../src/limits';
import { bytes } from './kit';
import { CODE, World, fakeTime, follow, pass, turns } from './world';

beforeEach(() => void fakeTime());
afterEach(() => vi.useRealTimers());

const claim = { code: CODE, name: 'Phone', kind: 'phone' };

test('a new device gets in with its code, once, and later without one', async () => {
  const world = new World();
  world.desk.devices.clear();
  const first = world.device({ claim });
  first.view('codex:1');
  first.front(true);
  first.connect();
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);
  expect(world.desk.log).toEqual(['claim Phone phone', 'join near', 'view codex:1', 'front true']);
  expect(world.desk.peers[0]!.about).toEqual({ v: 1, caps: [], app: '4.0.0', lang: 'en' });
  first.close();

  await turns();
  world.desk.log.length = 0;
  world.room = 'down';
  const second = world.device();
  second.connect();
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);
  expect(world.desk.log).toEqual(['join near']);
});

test('a code is sent again when its answer was lost, and a wrong one leaves the link as it is', async () => {
  const world = new World();
  world.desk.devices.clear();
  world.room = 'down';
  const channel = world.device({ claim });
  // The computer takes the code, and the network goes before it can say so.
  const take = world.desk.claim.bind(world.desk);
  world.desk.claim = async (...args) => {
    const ok = await take(...args);
    if (ok) world.live.cut();
    return ok;
  };
  channel.connect();
  await pass(3000);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);
  expect(world.desk.log.filter((line) => line.startsWith('claim'))).toHaveLength(2);
  channel.close();

  // The same when the computer reads its Agents before it says `hello`, so that the answer to the code comes first.
  const slow = new World();
  slow.desk.devices.clear();
  slow.desk.late = 300;
  const accept = slow.desk.claim.bind(slow.desk);
  slow.desk.claim = async (...args) => {
    const ok = await accept(...args);
    if (ok) slow.live.cut();
    return ok;
  };
  const patient = slow.device({ claim });
  patient.view('one');
  patient.connect();
  await pass(5000);
  expect(slow.take()).toEqual(['down starting', 'up near', 'hello']);
  expect(slow.desk.log).toEqual(['claim Phone phone', 'join near', 'claim Phone phone', 'view one']);
  patient.close();

  const other = new World();
  other.desk.devices.clear();
  other.desk.code = 'another';
  other.device({ claim }).connect();
  await pass(60_000);
  expect(other.take()).toEqual(['down starting', 'down stranger']);
  expect(other.wires).toHaveLength(2);
});

test('local addresses and the room are tried together, the first to be accepted is used and the other closed', async () => {
  const world = new World();
  world.device({ link: { pub: Buffer.from(world.keys.pub).toString('base64url'), room: 'AAECAwQFBgcICQoLDA0ODw', invited: 'https://link.clawket.ai', relay: 'https://link.clawket.ai', near: [{ host: '10.0.0.1', port: 1 }, { host: 'fd00::1', port: 2 }, { host: '8.8.8.8', port: 3 }] } }).connect();
  expect(world.wires.map(({ url }) => url)).toEqual(['ws://10.0.0.1:1/v1/link', 'ws://[fd00::1]:2/v1/link', 'wss://link.clawket.ai/v1/device/AAECAwQFBgcICQoLDA0ODw']);
  await pass(500);
  expect(world.wires.map(({ readyState }) => readyState).sort()).toEqual([1, 3, 3]);
  expect(world.desk.peers).toHaveLength(1);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);
});

test('where a page may not open a local address, the room is used, and later looks at home change nothing', async () => {
  const world = new World();
  const dial = (url: string) => {
    if (url.startsWith('ws:')) throw new Error('mixed content');
    return world.dial(url);
  };
  world.device({ dial }).connect();
  await pass(130_000);
  expect([world.take(), world.wires.length]).toEqual([['down starting', 'up far', 'hello'], 1]);

  const nowhere = new World();
  let tried = 0;
  nowhere.device({ dial: () => { tried += 1; throw new Error('no'); } }).connect();
  await pass(60_000);
  expect(nowhere.take()).toEqual(['down starting', 'down net']);
  expect(tried).toBeGreaterThan(4);
  expect(tried).toBeLessThan(30);
});

test('requests are answered with JSON, with bytes, or with the code of a refusal', async () => {
  const world = new World();
  const channel = world.device();
  channel.connect();
  await pass(500);
  expect(await channel.request('conv', { key: 'a' })).toEqual({ ok: true, json: { name: 'conv', params: { key: 'a' } } });
  world.desk.answer = () => ({ ok: true });
  expect(await channel.request('leave', undefined)).toEqual({ ok: true });
  world.desk.answer = () => ({ ok: true, data: bytes('png'), mime: 'image/png', name: 'a.png', size: 900 });
  expect(await channel.request('bytes', { ref: 'x' })).toEqual({ ok: true, data: bytes('png'), mime: 'image/png', name: 'a.png', size: 900 });
  world.desk.answer = () => ({ ok: false, code: 'refused', error: { say: 'error.locked' } });
  expect(await channel.request('send', {})).toEqual({ ok: false, written: true, code: 'refused', error: { say: 'error.locked' } });
  world.desk.answer = () => Promise.reject(new Error('secret'));
  expect(await channel.request('send', {})).toEqual({ ok: false, written: true, code: 'failed' });
  expect(world.desk.asked.at(-1)).toEqual({ name: 'send', params: {} });
  const big = 'x'.repeat(200_000);
  world.desk.answer = () => ({ ok: true, json: big });
  const reply = follow(channel.request('conv', {}));
  await vi.waitFor(async () => { await turns(); expect(reply.reply).toEqual({ ok: true, json: big }); });
});

test('a request says whether it left, is never repeated, and never waits for a connection', async () => {
  const world = new World();
  world.near = 'down';
  const channel = world.device();
  expect(await channel.request('send', { nonce: 1 })).toEqual({ ok: false, written: false, code: 'offline' });
  channel.connect();
  expect(await channel.request('send', { nonce: 2 })).toEqual({ ok: false, written: false, code: 'offline' });
  await pass(500);
  expect(await channel.request('upload', { data: 'x'.repeat(TO_ENGINE_BYTES) })).toEqual({ ok: false, written: false, code: 'too_large' });
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  expect(await channel.request('send', loop)).toEqual({ ok: false, written: false, code: 'failed' });

  // One is with the computer, and one is still behind a socket that takes no more.
  world.desk.answer = () => new Promise(() => undefined);
  const out = follow(channel.request('send', { nonce: 3 }));
  await turns();
  world.live.held = true;
  const half = follow(channel.request('upload', { data: 'x'.repeat(2_000_000) }));
  const waiting = follow(channel.request('send', { nonce: 4 }));
  world.live.cut();
  await turns();
  expect(out.reply).toEqual({ ok: false, written: true, code: 'failed' });
  expect(half.reply).toEqual({ ok: false, written: false, code: 'offline' });
  expect(waiting.reply).toEqual({ ok: false, written: false, code: 'offline' });
  await pass(5000);
  expect(world.take().slice(-2)).toEqual(['up far', 'hello']);
  expect(world.desk.asked).toEqual([{ name: 'send', params: { nonce: 3 } }]);

  // The page repeats it with the same nonce, and only then the computer sees it again.
  world.desk.answer = () => ({ ok: true, json: { to: 'sent' } });
  expect(await channel.request('send', { nonce: 3 })).toEqual({ ok: true, json: { to: 'sent' } });
  expect(world.desk.asked).toHaveLength(2);
});

test('a request without an answer ends after a minute, and a late answer is nothing', async () => {
  const world = new World();
  world.room = 'down';
  const channel = world.device();
  channel.connect();
  await pass(500);
  let late: (answer: { ok: true; json: string }) => void = () => undefined;
  world.desk.answer = () => new Promise((done) => { late = done; });
  const one = follow(channel.request('conv', {}));
  await pass(58_000);
  expect(one.reply).toBeUndefined();
  await pass(3000);
  expect(one.reply).toEqual({ ok: false, written: true, code: 'failed' });
  late({ ok: true, json: 'late' });
  world.desk.answer = () => ({ ok: true, json: 'next' });
  expect(await channel.request('conv', {})).toEqual({ ok: true, json: 'next' });
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);
});

test('from the room to the local network it moves only with nothing in flight', async () => {
  const world = new World();
  world.near = 'down';
  const channel = world.device();
  channel.view('codex:1');
  channel.connect();
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'up far', 'hello']);
  let finish: (answer: { ok: true; json: number }) => void = () => undefined;
  world.desk.answer = () => new Promise((done) => { finish = done; });
  const long = follow(channel.request('conv', {}));
  world.near = 'up';
  await pass(10_500);
  // The local channel stands, and what it hears waits with it.
  expect(world.desk.peers.map(({ way }) => way)).toEqual(['far', 'near']);
  world.desk.peers[1]!.send({ t: 'item' });
  channel.view('codex:2');
  await turns();
  expect(world.take()).toEqual([]);
  finish({ ok: true, json: 1 });
  await turns();
  expect(long.reply).toEqual({ ok: true, json: 1 });
  expect(world.take()).toEqual(['up near', 'hello', 'item']);
  expect(world.desk.peers.map(({ way }) => way)).toEqual(['near']);
  expect(world.desk.log.filter((line) => line.startsWith('view'))).toEqual(['view codex:1', 'view codex:1', 'view codex:2', 'view codex:2']);
  world.desk.answer = () => ({ ok: true, json: 2 });
  expect(await channel.request('conv', {})).toEqual({ ok: true, json: 2 });

  // And back, when the local network goes with a request under way.
  world.desk.answer = () => new Promise(() => undefined);
  const lost = follow(channel.request('send', {}));
  await turns();
  world.near = 'down';
  world.live.cut();
  await pass(2000);
  expect(lost.reply).toEqual({ ok: false, written: true, code: 'failed' });
  expect(world.take()).toEqual(['down starting', 'up far', 'hello']);
});

test('what the page shows reaches a computer that takes its time to say hello', async () => {
  const world = new World();
  world.room = 'down';
  world.desk.late = 300;
  const channel = world.device();
  channel.view('one');
  channel.front(false);
  channel.connect();
  await pass(100);
  expect(world.take()).toEqual(['down starting']);
  expect(world.desk.log).toEqual(['join near', 'view one']);
  channel.view('two');
  channel.front(true);
  await pass(1000);
  expect(world.take()).toEqual(['up near', 'hello']);
  expect(world.desk.log).toEqual(['join near', 'view one', 'view two', 'front true']);
  channel.close();

  // And one that waits at home while the room is still in use knows the same, also when it has to take over at once.
  const other = new World();
  other.near = 'down';
  other.desk.late = 300;
  const moving = other.device();
  moving.view('one');
  moving.front(true);
  moving.connect();
  await pass(1000);
  other.desk.answer = () => new Promise(() => undefined);
  void moving.request('conv', {});
  other.near = 'up';
  other.desk.late = 1000;
  for (let turn = 0; turn < 60 && other.desk.peers.length < 2; turn += 1) await pass(250);
  expect(other.desk.peers.map(({ way }) => way)).toEqual(['far', 'near']);
  const seen: Record<string, unknown> = {};
  other.desk.view = (peer, key) => void (seen[peer.way] = key);
  other.desk.front = (peer, on) => void (seen[`${peer.way} front`] = on);
  moving.view('two');
  moving.front(false);
  await pass(1500);
  expect(other.take()).toEqual(['down starting', 'up far', 'hello']);
  other.wires.find(({ way }) => way === 'far')!.cut();
  await turns();
  expect(other.take()).toEqual(['up near', 'hello']);
  expect(seen).toMatchObject({ near: 'two', 'near front': false });
});

test('a local channel that finds no quiet moment is given up, and takes over when the room goes', async () => {
  const world = new World();
  world.near = 'down';
  const channel = world.device();
  channel.connect();
  await pass(500);
  world.desk.answer = () => new Promise(() => undefined);
  void channel.request('conv', {});
  world.near = 'up';
  await pass(10_500);
  expect(world.desk.peers).toHaveLength(2);
  await pass(11_000);
  expect(world.desk.peers.map(({ way }) => way)).toEqual(['far']);
  world.take();
  channel.learn({ near: [{ host: '192.168.1.9', port: 5 }] });
  await pass(500);
  expect(world.desk.peers).toHaveLength(2);
  world.wires.find(({ way }) => way === 'far')!.cut();
  await turns();
  expect(world.take()).toEqual(['up near', 'hello']);
});

test('a local channel that hears too much before it is used is given up', async () => {
  const world = new World();
  world.near = 'down';
  const channel = world.device();
  channel.connect();
  await pass(500);
  world.desk.answer = () => new Promise(() => undefined);
  void channel.request('conv', {});
  world.near = 'up';
  await pass(10_500);
  const spare = world.live;
  expect(spare.way).toBe('near');
  for (let turn = 0; turn < 999; turn += 1) world.desk.peers[1]!.send({ t: 'live' });
  await turns(200);
  expect(spare.readyState).toBe(1);
  world.desk.peers[1]!.send({ t: 'live' });
  await turns();
  expect(spare.readyState).toBe(3);
});

test('only `hello` opens the channel, and what only this side can know is not taken from the computer', async () => {
  const world = new World();
  world.room = 'down';
  const join = world.desk.join.bind(world.desk);
  world.desk.join = (peer) => {
    peer.send({ t: 'items' });
    join(peer);
    for (const t of ['up', 'down', 'items']) peer.send({ t, why: 'removed', way: 'far' } as { t: string });
  };
  world.device().connect();
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello', 'items']);
});

test('a socket that fails in the moment it is chosen was never up', async () => {
  const world = new World();
  world.room = 'down';
  let sent = 0;
  const channel = world.device({
    dial: (url) => {
      const wire = world.dial(url);
      const send = wire.send.bind(wire);
      // After the hello and `open` comes `use`.
      wire.send = (frame) => { if ((sent += 1) === 3) throw new Error('gone'); send(frame); };
      return wire;
    },
  });
  channel.connect();
  await pass(250);
  expect([sent, world.take()]).toEqual([3, ['down starting']]);
  expect(await channel.request('conv', {})).toEqual({ ok: false, written: false, code: 'offline' });
  await pass(2000);
  expect(world.take()).toEqual(['up near', 'hello']);
});

test('a stranger keeps its link and stops, and a removed device stops for good', async () => {
  const world = new World();
  world.desk.devices.clear();
  const channel = world.device();
  channel.connect();
  await pass(120_000);
  expect(world.take()).toEqual(['down starting', 'down stranger']);
  expect(world.wires).toHaveLength(2);
  world.desk.devices.add(world.key);
  channel.wake();
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);

  world.desk.answer = () => new Promise(() => undefined);
  const asked = follow(channel.request('send', {}));
  await turns();
  world.desk.devices.clear();
  world.desk.removed.add(world.key);
  world.lines.remove(world.key);
  await pass(60_000);
  expect(world.take()).toEqual(['down removed']);
  expect(asked.reply).toEqual({ ok: false, written: true, code: 'failed' });
  const dialled = world.wires.length;
  channel.wake();
  await pass(60_000);
  expect(world.wires).toHaveLength(dialled);
  expect(await channel.request('send', {})).toEqual({ ok: false, written: false, code: 'offline' });

  // One that was away when it was removed hears it when it comes back.
  world.events.length = 0;
  world.device().connect();
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'down removed']);
});

test('a removed device that scans a new code is let in again', async () => {
  const world = new World();
  world.desk.devices.clear();
  world.desk.removed.add(world.key);
  world.device({ claim }).connect();
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);
});

test('the key is asked for its two secrets, and for one of them only once', async () => {
  const world = new World();
  world.room = 'down';
  const channel = world.device();
  channel.connect();
  await pass(500);
  expect(world.dhs).toBe(2);
  for (let turn = 0; turn < 3; turn += 1) {
    world.live.cut();
    await pass(5000);
  }
  expect(world.dhs).toBe(5);
  channel.close();

  // A shell that does not answer, or answers nonsense, is asked again later.
  const other = new World();
  let bad = 0;
  other.device({ self: { pub: other.self.pub, dh: (pub) => ((bad += 1) < 3 ? Promise.reject(new Error('busy')) : bad < 5 ? Promise.resolve(new Uint8Array(32)) : other.self.dh(pub)) } }).connect();
  await pass(10_000);
  expect(other.take().slice(-2)).toEqual(['up near', 'hello']);
});

test('an announcement changes only what a link may follow, and says what to save', async () => {
  const world = new World();
  world.near = 'down';
  const channel = world.device({ link: { pub: Buffer.from(world.keys.pub).toString('base64url'), room: 'AAECAwQFBgcICQoLDA0ODw', invited: 'https://mine.example:8443', relay: 'https://mine.example:8443', near: [] } });
  channel.connect();
  await pass(500);
  expect(world.live.url).toBe('wss://mine.example:8443/v1/device/AAECAwQFBgcICQoLDA0ODw');
  for (const nothing of [undefined, null, 7, [], {}, { relay: 'https://evil.example' }, { relay: 'https://mine.example:8443', near: [] }, { near: [{ host: '8.8.8.8', port: 1 }, { host: 'printer.local', port: 1 }, { host: '10.0.0.1', port: 0 }, 5] }]) {
    expect(channel.learn(nothing), JSON.stringify(nothing)).toBeUndefined();
  }
  const near = [{ host: '10.0.0.7', port: 4417 }];
  world.near = 'up';
  expect(channel.learn({ relay: 'https://evil.example', near: [...near, ...near, { host: '1.1.1.1', port: 1 }] })).toEqual({ relay: 'https://mine.example:8443', near });
  await pass(500);
  expect(world.live.url).toBe('ws://10.0.0.7:4417/v1/link');
  expect(channel.learn({ relay: 'https://link.clawket.ai', near })).toEqual({ relay: 'https://link.clawket.ai', near });
  expect(channel.learn({ relay: 'https://evil.example', near })).toBeUndefined();
  // The computer may return to the relay of its invitation, and the device finds it there.
  world.near = 'down';
  expect(channel.learn({ relay: 'https://mine.example:8443', near })).toEqual({ relay: 'https://mine.example:8443', near });
  world.live.cut();
  await pass(2000);
  expect(world.live.url).toBe('wss://mine.example:8443/v1/device/AAECAwQFBgcICQoLDA0ODw');
});

test('a listener that fails disturbs neither the others nor the channel, and one that closes is obeyed', async () => {
  const world = new World();
  const channel = world.device();
  const off = channel.on(() => { throw new Error('page'); });
  const errors: unknown[] = [];
  const thrown = (error: unknown) => errors.push(error);
  world.near = 'down';
  channel.connect();
  await turns();
  off();
  const caught = () => { try { vi.advanceTimersByTime(1); } catch (error) { thrown(error); } };
  for (let turn = 0; turn < 5; turn += 1) caught();
  expect(errors.map((error) => (error as Error).message)).toContain('page');
  await pass(500);
  expect(world.take()).toEqual(['down starting', 'up far', 'hello']);
  channel.close();
  channel.on((e) => { if (e.t === 'up') channel.close(); });
  channel.connect();
  await pass(60_000);
  expect(world.take()).toEqual(['down starting', 'up far']);
  expect(world.wires.every(({ readyState }) => readyState === 3)).toBe(true);
});

test('a link without a usable key, room or relay is refused or goes without', async () => {
  const world = new World();
  const good = { pub: Buffer.from(world.keys.pub).toString('base64url'), room: 'AAECAwQFBgcICQoLDA0ODw', invited: 'https://link.clawket.ai', relay: 'https://link.clawket.ai', near: [] };
  for (const bad of [{ pub: '' }, { pub: 'AAAA' }, { room: '../x' }, { room: '' }]) expect(() => world.device({ link: { ...good, ...bad } }), JSON.stringify(bad)).toThrow('bad_key');
  for (const relay of ['', 'http://link.clawket.ai', 'https://a/b', 'wss://a', 'https://user@a']) {
    world.events.length = 0;
    const channel = world.device({ link: { ...good, relay } });
    channel.connect();
    await pass(1000);
    expect([world.wires.length, world.take()], relay).toEqual([0, ['down starting', 'down away']]);
    channel.close();
  }
});
