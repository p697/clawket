import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { World, fakeTime, follow, pass, turns, until } from './world';

// Losing a connection, noticing it, and coming back. Time that passes while the app is frozen,
// and a clock that is set, must never look like a lost one.

beforeEach(() => void fakeTime());
afterEach(() => vi.useRealTimers());

test('a computer that lets go again at once is not dialled ever faster', async () => {
  const world = new World();
  world.room = 'down';
  const join = world.desk.join.bind(world.desk);
  world.desk.join = (peer) => { join(peer); setTimeout(() => world.live?.cut(), 1000); };
  world.device().connect();
  await pass(120_000);
  const dialled = world.wires.filter(({ way }) => way === 'near').length;
  expect(dialled).toBeGreaterThan(4);
  expect(dialled).toBeLessThan(14);
});

test('what is wrong is said once, and again only when it changes', async () => {
  const cases: [near: World['near'], room: World['room'], says: string][] = [
    ['down', 'down', 'down net'], ['silent', 'silent', 'down away'], ['down', 'away', 'down away'], ['silent', 'down', 'down net'],
  ];
  for (const [near, room, says] of cases) {
    const world = new World();
    Object.assign(world, { near, room });
    const channel = world.device();
    channel.connect();
    await pass(60_000);
    expect(world.take(), `${near} ${room}`).toEqual(['down starting', says]);
    world.near = 'up';
    channel.wake();
    await pass(500);
    expect(world.take(), `${near} ${room}`).toEqual(['up near', 'hello']);
    channel.close();
  }
  console.info(`verified ${cases.length} ways of not being there`);
});

test('a computer that comes back into the room is taken at once, on the waiting connection', async () => {
  const world = new World();
  Object.assign(world, { near: 'down', room: 'away' });
  world.device().connect();
  await pass(20_000);
  const waiting = world.live;
  const dialled = world.wires.length;
  world.reach(waiting);
  await turns();
  expect(world.take()).toEqual(['down starting', 'down away', 'up far', 'hello']);
  await pass(5000);
  expect([world.live === waiting, world.wires.filter(({ way }) => way === 'far').length <= dialled]).toEqual([true, true]);

  // It leaves and comes back, and what was asked before gets no answer.
  waiting.line!.close();
  waiting.give('{"t":"away"}');
  await turns();
  expect(world.take()).toEqual(['down away']);
  world.reach(waiting);
  await turns();
  expect(world.take()).toEqual(['up far', 'hello']);
});

test('it dials again after half a second to thirty seconds, never in step, and at once when woken', async () => {
  const world = new World();
  Object.assign(world, { near: 'down', room: 'down' });
  const channel = world.device();
  const at: number[] = [];
  const dial = world.dial.bind(world);
  world.dial = (url) => { if (url.startsWith('wss')) at.push(Date.now()); return dial(url); };
  channel.connect();
  await pass(300_000);
  const waits = at.slice(1).map((time, index) => time - at[index]!);
  expect(waits.length).toBeGreaterThan(12);
  expect(Math.min(...waits)).toBeGreaterThanOrEqual(500);
  expect(Math.max(...waits)).toBeLessThanOrEqual(30_250);
  expect(waits[0]).toBeLessThan(1000);
  expect(new Set(waits.slice(-6)).size).toBeGreaterThan(1);
  const before = at.length;
  channel.wake();
  channel.wake();
  expect(at.length).toBe(before + 1);
  channel.close();
  await pass(60_000);
  expect(at.length).toBe(before + 1);
});

test('an attempt the app was frozen in is not taken for a new one', async () => {
  for (const [before, jump] of [[300, 600_000], [1300, 600_000], [300, -600_000]] as const) {
    const world = new World();
    Object.assign(world, { near: 'silent', room: 'silent' });
    const channel = world.device();
    channel.connect();
    await pass(before);
    for (const wire of world.wires) wire.dead = true;
    vi.setSystemTime(Date.now() + jump);
    Object.assign(world, { near: 'up', room: 'up' });
    channel.wake();
    channel.wake();
    expect(world.wires).toHaveLength(4);
    await pass(1000);
    expect(world.take(), `${before} ${jump}`).toEqual(['down starting', 'up near', 'hello']);
    channel.close();
  }
});

test('a dead line is noticed by its silence, and a slow one is not taken for dead', async () => {
  const world = new World();
  const channel = world.device();
  channel.front(true);
  channel.connect();
  await pass(500);
  world.take();
  world.live.dead = true;
  await pass(18_000);
  expect(world.take()).toEqual([]);
  await pass(14_000);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);

  // A request makes it look sooner.
  world.live.dead = true;
  const asked = follow(channel.request('send', {}));
  await pass(16_500);
  expect(asked.reply).toEqual({ ok: false, written: true, code: 'failed' });
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);

  // One frame of a large upload leaves every six seconds, and the ping waits behind it.
  const wire = world.live;
  wire.held = true;
  world.desk.answer = () => ({ ok: true });
  const upload = follow(channel.request('upload', { data: 'x'.repeat(2_000_000) }));
  for (let turn = 0; turn < 20; turn += 1) {
    await pass(6000);
    wire.release(1);
  }
  expect([upload.reply, world.take(), wire.readyState]).toEqual([undefined, [], 1]);
  wire.held = false;
  wire.release();
  await pass(1000);
  expect(upload.reply?.ok).toBe(true);
});

test('a line that swallows everything is noticed however busy the user is', async () => {
  const world = new World();
  const channel = world.device();
  channel.connect();
  await pass(500);
  world.take();
  const dead = world.live;
  dead.dead = true;
  const asked: ReturnType<typeof follow>[] = [];
  while (world.live === dead && asked.length < 60) {
    asked.push(follow(channel.request('conv', {})));
    channel.view(`${asked.length}`);
    await pass(1000);
  }
  expect(asked.length).toBeGreaterThan(8);
  expect(asked.length).toBeLessThan(18);
  await pass(1000);
  expect(asked.every(({ reply }) => reply?.ok === false && reply.written)).toBe(true);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);
});

test('an upload the system has taken and sends slowly is waited for', async () => {
  const world = new World();
  world.room = 'down';
  const channel = world.device();
  channel.front(true);
  channel.connect();
  await pass(500);
  world.take();
  const wire = world.live;
  // Everything leaves the socket at once and arrives forty seconds later.
  const slow: Uint8Array[] = [];
  wire.toComputer = (frame) => { slow.push(frame); return []; };
  const upload = follow(channel.request('upload', { data: 'x'.repeat(1_000_000) }));
  await pass(40_000);
  wire.toComputer = (frame) => [frame];
  for (const frame of slow) wire.line!.frame(frame);
  await pass(1000);
  await until(() => upload.reply);
  expect([upload.reply?.ok, wire.readyState, world.take()]).toEqual([true, 1, []]);
});

test('in the background it sends no pings, and on waking it asks and starts over', async () => {
  const world = new World();
  const channel = world.device();
  channel.front(false);
  channel.connect();
  await pass(500);
  world.take();
  const sent = world.live.up.length;
  await pass(120_000);
  expect(world.live.up).toHaveLength(sent);
  world.live.dead = true;
  channel.wake();
  await pass(4000);
  expect(world.take()).toEqual([]);
  await pass(4000);
  expect(world.take()).toEqual(['down starting', 'up near', 'hello']);
});

test('a frozen app that gets everything at once has lost nothing', async () => {
  // Frozen at every moment around a ping and its answer, for ten minutes.
  let moments = 0;
  for (const from of [500, 19_500, 20_500, 24_000, 27_900]) {
    const world = new World();
    world.room = 'down';
    const channel = world.device();
    channel.front(true);
    channel.connect();
    await pass(500);
    world.take();
    const wire = world.live;
    let finish: (answer: { ok: true; json: number }) => void = () => undefined;
    world.desk.answer = () => new Promise((done) => { finish = done; });
    // The network is gone some seconds before the system freezes the app.
    wire.frozen = from > 20_000;
    await pass(from - 500);
    const asked = follow(channel.request('send', {}));
    await turns();
    wire.frozen = true;
    finish({ ok: true, json: 7 });
    for (let turn = 0; turn < 50; turn += 1) world.desk.peers[0]!.send({ t: 'live' });
    await turns();
    vi.setSystemTime(Date.now() + 600_000);
    // The timers that are due run first, and only then the socket is read.
    vi.advanceTimersByTime(1000);
    wire.thaw();
    await pass(5000);
    expect(asked.reply, `${from}`).toEqual({ ok: true, json: 7 });
    expect(world.take(), `${from}`).toEqual(new Array(50).fill('live'));
    expect([wire.readyState, world.wires.length], `${from}`).toEqual([1, 2]);
    channel.close();
    moments += 1;
  }
  console.info(`verified ${moments} moments of freezing`);
});

test('a deadline that was a second away when the app froze leaves time for what comes in afterwards', async () => {
  const freeze = async (wire: { frozen: boolean; thaw(): void }) => {
    wire.frozen = true;
    vi.setSystemTime(Date.now() + 600_000);
    // The radio needs a few seconds before anything arrives.
    await pass(3500);
    wire.thaw();
    await pass(500);
  };
  const connected = async () => {
    const world = new World();
    world.room = 'down';
    const channel = world.device();
    channel.front(true);
    channel.connect();
    await pass(500);
    world.take();
    return { world, channel, wire: world.live };
  };

  // The answer to a ping.
  const ping = await connected();
  ping.wire.frozen = true;
  await pass(27_000);
  await freeze(ping.wire);
  expect([ping.world.take(), ping.wire.readyState]).toEqual([[], 1]);

  // The answer to a request.
  const reply = await connected();
  let finish: (answer: { ok: true }) => void = () => undefined;
  reply.world.desk.answer = () => new Promise((done) => { finish = done; });
  const asked = follow(reply.channel.request('conv', {}));
  await pass(59_000);
  expect(asked.reply).toBeUndefined();
  reply.wire.frozen = true;
  finish({ ok: true });
  await freeze(reply.wire);
  expect(asked.reply).toEqual({ ok: true });

  // The answer to a hello.
  const hello = new World();
  hello.room = 'down';
  hello.device().connect();
  hello.wires[0]!.frozen = true;
  await pass(3000);
  await freeze(hello.wires[0]!);
  expect(hello.take()).toEqual(['down starting', 'up near', 'hello']);
  console.info('verified 3 deadlines across a freeze');
});

test('a line that ended while the app was frozen is replaced after what had arrived was read', async () => {
  const world = new World();
  const channel = world.device();
  channel.connect();
  await pass(500);
  world.take();
  const wire = world.live;
  const big = 'x'.repeat(100_000);
  world.desk.answer = () => ({ ok: true, json: big });
  const asked = follow(channel.request('conv', {}));
  wire.frozen = true;
  await turns();
  world.desk.peers[0]!.send({ t: 'done' });
  await turns();
  wire.cut();
  // The system may know that the socket is closing before the page has read what came first.
  wire.readyState = 2;
  await turns();
  vi.setSystemTime(Date.now() + 600_000);
  vi.advanceTimersByTime(1000);
  wire.thaw();
  channel.wake();
  expect(await channel.request('conv', {})).toEqual({ ok: false, written: false, code: 'offline' });
  // The answer was packed, and the end of the line did not wait for it.
  await vi.waitFor(async () => { await turns(); expect(asked.reply).toEqual({ ok: true, json: big }); });
  await pass(2000);
  expect(world.take()).toEqual(['done', 'down starting', 'up near', 'hello']);
});

test('a clock that is set changes nothing', async () => {
  const world = new World();
  const channel = world.device();
  channel.front(true);
  channel.connect();
  await pass(500);
  world.take();
  for (const jump of [86_400_000, -86_400_000, -31_536_000_000, 5000, 63_072_000_000]) {
    vi.setSystemTime(Date.now() + jump);
    await pass(40_000);
    expect(await channel.request('conv', {}), `${jump}`).toMatchObject({ ok: true });
  }
  expect([world.take(), world.wires.length]).toEqual([[], 2]);
});
