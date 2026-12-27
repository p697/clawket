import { randomBytes } from 'node:crypto';
import { FRAME_BYTES } from '@clawket/link/limits';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Limiter } from '../src/limiter';
import { BURST_BYTES, FRAME_COST, ROOM_SOCKETS } from '../src/limits';
import { Room } from '../src/room';
import { FakeSocket, FakeState, pass } from './fake';
import { Identity, numbered } from './relay';

const SECOND = 1_000;
const DAY = 86_400 * SECOND;
const MB = 1024 * 1024;
const HOST = 'relay.example.com';

let identity: Identity;
let state: FakeState;
let room: Room;
let limiters: Map<string, Limiter>;
let log: string[];

/** The object as after a hibernation: storage and sockets stay, its memory is new. */
function wake(): void {
  const getByName = (name: string) => {
    if (!limiters.has(name)) limiters.set(name, new Limiter(new FakeState() as never, {}));
    return limiters.get(name)!;
  };
  const COUNTS = { writeDataPoint: ({ indexes }: { indexes: string[] }) => void log.push(indexes[0]!) };
  room = new Room(state as never, { LIMITS: { getByName }, COUNTS } as never);
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 25, 12) });
  vi.stubGlobal('WebSocketPair', class { 0 = new FakeSocket(); 1 = new FakeSocket(); });
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
  // Node refuses the status that only a runtime with sockets can send.
  vi.stubGlobal('Response', class { constructor(readonly body: unknown, readonly init: { status: number }) {} });
  log = [];
  identity = new Identity();
  state = new FakeState();
  limiters = new Map();
  wake();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const time = (ms: number) => pass(ms, state, () => room);
const words = (socket: FakeSocket) => socket.said.map(({ t }) => t);
const say = (socket: FakeSocket, message: object | Uint8Array) => room.webSocketMessage(
  socket as never,
  message instanceof Uint8Array ? new Uint8Array(message).buffer : JSON.stringify(message),
);
const leave = (socket: FakeSocket) => room.webSocketClose(socket as never, 1000, '', true);

async function dial(side: 'computer' | 'device', address = '192.0.2.1'): Promise<FakeSocket> {
  const known = new Set(state.getWebSockets());
  await room.fetch(new Request(`https://room/${side}`, { headers: { 'x-room': identity.room, 'x-host': HOST, 'x-address': address } }));
  return state.getWebSockets().find((socket) => !known.has(socket))!;
}

/** One whose pings never stop. */
const pinging = (socket: FakeSocket) => Object.defineProperty(socket, 'lastPing', { get: () => new Date() });

const prove = (socket: FakeSocket) => say(socket, identity.proof(HOST, socket.said[0]!.nonce as string));

async function computerIn(address?: string): Promise<FakeSocket> {
  const socket = await dial('computer', address);
  await prove(socket);
  expect(words(socket)).toEqual(['who', 'ok']);
  return socket;
}

async function deviceIn(computer: FakeSocket, keep = true): Promise<{ device: FakeSocket; id: number }> {
  const device = await dial('device');
  await say(device, Buffer.from('hello'));
  const id = Buffer.from(computer.got.at(-1)!).readUInt32BE();
  if (keep) await say(computer, { t: 'keep', id });
  return { device, id };
}

describe('who takes part', () => {
  it('gives a computer 10 s, and the oldest without a proof makes way for a fifth', async () => {
    const waiting: FakeSocket[] = [];
    for (let i = 0; i < 4; i++) {
      waiting.push(await dial('computer'));
      await time(SECOND);
    }
    expect(waiting.map(({ closed }) => closed)).toEqual([undefined, undefined, undefined, undefined]);
    waiting.push(await dial('computer'));
    expect(waiting.map(({ closed }) => closed)).toEqual([4008, undefined, undefined, undefined, undefined]);
    await time(7 * SECOND);
    expect(waiting[1]!.closed).toBe(4012);
    expect(waiting[2]!.closed).toBeUndefined();
    await prove(waiting[4]!);
    await time(60 * SECOND);
    expect(waiting.map(({ closed }) => closed)).toEqual([4008, 4012, 4012, 4012, undefined]);
  });

  it('keeps its short deadlines while the next alarm is months away', async () => {
    pinging(await computerIn());
    await time(3_600 * SECOND);
    const [silent, stranger] = [await dial('computer'), await dial('device')];
    await time(10 * SECOND);
    expect([silent.closed, stranger.closed]).toEqual([4012, undefined]);
    await time(10 * SECOND);
    expect(stranger.closed).toBe(4012);
  });

  it('lets only the proof decide while it is being checked', async () => {
    let answer = (_: boolean) => {};
    const take = vi.spyOn(Limiter.prototype, 'take').mockImplementation(() => new Promise((done) => (answer = done)));
    const checking = async () => {
      const socket = await dial('computer');
      const calls = take.mock.calls.length;
      const proved = prove(socket);
      await vi.waitFor(() => expect(take.mock.calls.length).toBe(calls + 1));
      return { socket, async done() { answer(true); await proved; } };
    };
    // Something else said meanwhile ends the attempt, and so does being put out.
    const talks = await checking();
    await say(talks.socket, { t: 'keys', kids: [] });
    await talks.done();
    expect([talks.socket.closed, words(talks.socket)]).toEqual([4001, ['who']]);
    const pushed = await checking();
    for (let i = 0; i < 4; i++) await dial('computer');
    await pushed.done();
    expect([pushed.socket.closed, words(pushed.socket), state.values.size]).toEqual([4008, ['who'], 0]);
    const fine = await checking();
    await fine.done();
    expect([fine.socket.closed, words(fine.socket), state.values.size]).toEqual([undefined, ['who', 'ok'], 1]);
  });

  it('counts the time to be recognised only while the computer is there', async () => {
    const early = await dial('device');
    await time(3_600 * SECOND);
    expect([early.closed, words(early)]).toEqual([undefined, ['away']]);
    const computer = await computerIn();
    await time(19 * SECOND);
    expect([early.closed, words(early)]).toEqual([undefined, ['away', 'here']]);
    computer.lastPing = new Date();
    await time(SECOND);
    expect(early.closed).toBe(4012);
  });

  it('puts out the oldest unrecognised device, and the quietest recognised one', async () => {
    const computer = await computerIn();
    const first = await deviceIn(computer);
    const strangers: FakeSocket[] = [];
    for (let i = 0; i < 7; i++) {
      await time(10);
      strangers.push(await dial('device'));
    }
    expect(strangers.map(({ closed }) => closed)).toEqual([4008, ...Array<undefined>(6).fill(undefined)]);
    expect(first.device.closed).toBeUndefined();
    const known = [first];
    for (let i = 1; i < 24; i++) known.push(await deviceIn(computer));
    await time(SECOND);
    // The first is heard by its ping alone, the third by a frame it gets.
    first.device.lastPing = new Date();
    await say(known[1]!.device, Buffer.from('talks'));
    await say(computer, numbered(known[2]!.id, Buffer.from('hears')));
    const last = await deviceIn(computer);
    expect(known.map(({ device }) => device.closed)).toEqual([undefined, undefined, undefined, 4008, ...Array<undefined>(20).fill(undefined)]);
    expect(last.device.closed).toBeUndefined();
    expect(computer.said.at(-1)).toEqual({ t: 'bye', id: known[3]!.id });
  });

  it('counts a silent computer as away after 75 s, and lets it in again', async () => {
    const computer = await computerIn();
    const { device } = await deviceIn(computer);
    await time(60 * SECOND);
    computer.lastPing = new Date();
    wake();
    await time(75 * SECOND);
    await say(device, Buffer.from('there?'));
    expect([computer.closed, words(device)]).toEqual([undefined, ['here']]);
    await time(1);
    await say(device, Buffer.from('there?'));
    expect([computer.closed, words(device)]).toEqual([4012, ['here', 'away', 'away']]);
    await computerIn();
    expect(words(device)).toEqual(['here', 'away', 'away', 'here']);
  });

  it('acknowledges a peer close once after sleep and keeps the reason private', async () => {
    const computer = await computerIn();
    const { device } = await deviceIn(computer);
    const close = vi.spyOn(device, 'close');
    wake();
    room.webSocketClose(device as never, 1000, 'private detail', true);
    leave(device);
    expect(close.mock.calls).toEqual([[1000]]);
    expect(words(computer)).toEqual(['who', 'ok', 'bye']);
    const ended = vi.spyOn(computer, 'close');
    room.webSocketClose(computer as never, 1006, '', false);
    expect(ended).not.toHaveBeenCalled();
    expect(log.filter(word => word === 'computer.left')).toHaveLength(1);
  });

  it('answers a close without a wire status and tolerates a socket already closed by the runtime', async () => {
    const empty = await dial('device');
    const close = vi.spyOn(empty, 'close');
    room.webSocketClose(empty as never, 1005, '', true);
    expect(close.mock.calls).toEqual([[]]);
    const computer = await computerIn();
    vi.spyOn(computer, 'close').mockImplementation(() => { throw new Error('Already closed'); });
    room.webSocketClose(computer as never, 1001, '', true);
    expect(words(await dial('device'))).toEqual(['away']);
  });

  it('listens to nobody it has replaced or put out', async () => {
    const old = await computerIn();
    const { device, id } = await deviceIn(old);
    const computer = await computerIn();
    expect(old.closed).toBe(4011);
    await say(old, { t: 'drop', id });
    await say(old, numbered(id, Buffer.from('late')));
    leave(old);
    expect(old.closed).toBe(4011);
    expect([device.closed, device.got.length, words(device)]).toEqual([undefined, 0, ['here', 'here']]);
    await say(computer, { t: 'drop', id });
    expect(device.closed).toBe(4003);
    const before = computer.got.length;
    await say(device, Buffer.from('late'));
    leave(device);
    expect(device.closed).toBe(4003);
    expect([computer.got.length, words(computer)]).toEqual([before, ['who', 'ok', 'bye']]);
  });
});

describe('sockets that ignore their close', () => {
  /** What the room reads to pass one frame on. */
  async function readsFor(device: FakeSocket, computer: FakeSocket): Promise<number> {
    const [before, passed] = [FakeSocket.reads, computer.got.length];
    await say(device, Buffer.from('frame'));
    expect(computer.got.length).toBe(passed + 1);
    return FakeSocket.reads - before;
  }

  it('cost a frame nothing, also after a hibernation', async () => {
    const computer = await computerIn();
    const { device } = await deviceIn(computer);
    const alone = await readsFor(device, computer);
    for (let i = 0; i < 300; i++) await dial(i % 2 ? 'computer' : 'device');
    const closed = state.getWebSockets().filter((socket) => socket.closed === 4008);
    expect(closed).toHaveLength(300 - 4 - 6);
    // Of the others only the four computers that may still prove the room is theirs are looked at.
    expect(await readsFor(device, computer)).toBe(alone + 4);
    wake();
    expect(await readsFor(device, computer)).toBe(alone + 4);
    await time(20 * SECOND);
    computer.lastPing = new Date();
    expect(await readsFor(device, computer)).toBe(alone);
  });

  it('end with a restart when there are too many, and the computer gets its room back', async () => {
    const computer = await computerIn();
    await deviceIn(computer);
    while (state.getWebSockets().length < ROOM_SOCKETS) await dial('device');
    expect([computer.closed, log.includes('room.restarted')]).toEqual([undefined, false]);
    await expect(dial('device')).rejects.toThrow('Closed sockets went on');
    expect([state.getWebSockets().length, log.at(-1)]).toEqual([0, 'room.restarted']);
    wake();
    const { device } = await deviceIn(await computerIn());
    expect([words(device), log.filter((word) => word === 'room.new').length]).toEqual([['here'], 1]);
  });

  it('may together still send as much as one device, and then the room restarts', async () => {
    const computer = await computerIn();
    const strangers = [await dial('device'), await dial('device')];
    for (const stranger of strangers) await say(stranger, Buffer.alloc(FRAME_BYTES + 1));
    expect(strangers.map(({ closed }) => closed)).toEqual([1009, 1009]);
    const fits = Math.floor(BURST_BYTES / (FRAME_BYTES + FRAME_COST));
    for (let i = 0; i < fits; i++) await say(strangers[i % 2]!, Buffer.alloc(FRAME_BYTES));
    expect([computer.got.length, computer.closed, log.includes('room.restarted')]).toEqual([0, undefined, false]);
    // A second gives 1 MB back.
    await time(SECOND);
    for (let i = 0; i < 15; i++) await say(strangers[0]!, Buffer.alloc(FRAME_BYTES));
    await expect(async () => {
      for (let i = 0; i < 3; i++) await say(strangers[1]!, Buffer.alloc(FRAME_BYTES));
    }).rejects.toThrow('Closed sockets went on');
    expect([state.getWebSockets().length, log.at(-1)]).toEqual([0, 'room.restarted']);
  });
});

describe('what a room keeps', () => {
  it('forgets a room 90 days after its computer was last there, and leaves nothing', async () => {
    const computer = pinging(await computerIn());
    await time(100 * DAY);
    leave(computer);
    await time(89 * DAY);
    const back = await computerIn();
    leave(back);
    expect(log.filter((word) => word === 'room.new')).toHaveLength(1);
    await time(90 * DAY - 1);
    expect(state.values.size).toBe(1);
    await time(1);
    expect([state.exists, state.alarmAt, log.at(-1)]).toEqual([false, null, 'room.deleted']);
    leave(await computerIn());
    expect(log.filter((word) => word === 'room.new')).toHaveLength(2);
  });

  it('keeps a room whose computer never leaves', async () => {
    const computer = pinging(await computerIn());
    await time(1_000 * DAY);
    expect([computer.closed, state.values.size, log.includes('room.deleted')]).toEqual([undefined, 1, false]);
  });

  it('stores nothing for those who prove nothing', async () => {
    await dial('device');
    expect([state.exists, state.alarmAt]).toEqual([false, null]);
    const socket = await dial('computer');
    await say(socket, { t: 'proof', key: 'no', sig: 'no' });
    await time(DAY);
    expect([socket.closed, state.exists, state.alarmAt]).toEqual([4001, false, null]);
    expect([...limiters.keys()].filter((name) => name !== 'salt')).toEqual([]);
  });

  it('counts a new room once when its computer proves itself twice', async () => {
    const take = vi.spyOn(Limiter.prototype, 'take');
    const [one, two] = [await dial('computer'), await dial('computer')];
    await prove(one);
    await prove(two);
    expect([one.closed, two.closed, take.mock.calls.length]).toEqual([4011, undefined, 1]);
  });

  it('asks the limiter once for a new room, never for a known one, and refuses the eleventh of an hour', async () => {
    const mine = identity;
    leave(await computerIn());
    const home = state;
    for (let i = 0; i < 10; i++) {
      identity = new Identity();
      state = new FakeState();
      wake();
      const socket = await dial('computer');
      await prove(socket);
      expect([i, socket.closed]).toEqual([i, i < 9 ? undefined : 4008]);
    }
    expect([state.values.size, log.at(-1)]).toEqual([0, 'computer.limited']);
    limiters = new Map([['salt', { salt: () => Promise.reject(new Error('down')) } as unknown as Limiter]]);
    identity = mine;
    state = home;
    wake();
    await computerIn();
  });
});

describe('what may be sent', () => {
  it('counts each direction by itself, and a hibernation gives nothing back', async () => {
    const computer = await computerIn();
    const { device, id } = await deviceIn(computer);
    const frame = randomBytes(65_536);
    const each = 65_536 + 256;
    const fits = Math.floor((64 * MB) / each);
    for (let i = 0; i < fits; i++) await say(computer, numbered(id, frame));
    expect([device.closed, device.got.length]).toEqual([undefined, fits]);
    wake();
    for (let i = 0; i < fits - 1; i++) await say(device, frame);
    expect(device.closed).toBeUndefined();
    wake();
    await time(100);
    await say(computer, numbered(id, frame));
    expect([device.closed, device.got.length]).toEqual([undefined, fits + 1]);
    wake();
    await say(computer, numbered(id, frame));
    expect([device.closed, device.got.length, computer.closed]).toEqual([4008, fits + 1, undefined]);
    expect(computer.said.at(-1)).toEqual({ t: 'bye', id });
  });

  it('takes 64 KB in all from a device the computer has not recognised', async () => {
    const computer = await computerIn();
    const { device } = await deviceIn(computer, false);
    await say(device, randomBytes(60_000));
    wake();
    await time(15 * SECOND);
    expect(device.closed).toBeUndefined();
    await say(device, randomBytes(6_000));
    expect([device.closed, computer.got.length]).toEqual([4008, 2]);
  });

  it('gives a device its budget once, however often it is recognised', async () => {
    const computer = await computerIn();
    const { device, id } = await deviceIn(computer);
    await say(device, randomBytes(60_000));
    const before = device.deserializeAttachment();
    await say(computer, { t: 'keep', id });
    expect(device.deserializeAttachment()).toEqual(before);
  });

  it('counts what a computer says to the room itself', async () => {
    const computer = await computerIn();
    const { device, id } = await deviceIn(computer);
    leave(device);
    let frames = 0;
    for (; frames < 2_000 && computer.closed === undefined; frames++) await say(computer, numbered(id, randomBytes(65_536)));
    expect(computer.closed).toBe(4008);
    expect(frames).toBe(Math.floor((64 * MB) / (65_536 + 256)) + 1);
  });
});

describe('actions', () => {
  const body = (kid: Uint8Array) => new Uint8Array(Buffer.concat([kid, randomBytes(40)]));

  it('fit a socket with every key in use, and their limit outlives a hibernation', async () => {
    const computer = await computerIn();
    const kids = Array.from({ length: 300 }, () => randomBytes(8));
    await say(computer, { t: 'keys', kids: kids.map((kid) => kid.toString('base64url')) });
    const all = kids.slice(0, 256).map((kid) => room.act(body(kid)));
    expect(computer.said.filter(({ t }) => t === 'act')).toHaveLength(256);
    expect((await room.act(body(kids[256]!))).status).toBe(404);
    for (let i = 0; i < 9; i++) all.push(room.act(body(kids[0]!)));
    for (const word of computer.said.filter(({ t }) => t === 'act')) await say(computer, { t: 'acted', n: word.n, b: 'AAAA' });
    expect(new Set((await Promise.all(all)).map(({ status }) => status))).toEqual(new Set([200]));
    wake();
    expect((await room.act(body(kids[0]!))).status).toBe(429);
    await time(60 * SECOND);
    computer.lastPing = new Date();
    const again = room.act(body(kids[0]!));
    await say(computer, { t: 'acted', n: computer.said.at(-1)!.n, b: '' });
    expect(await again).toMatchObject({ status: 200 });
  });

  it('end when the computer leaves, or when it does not answer in 20 s', async () => {
    const kid = randomBytes(8);
    const keys = { t: 'keys', kids: [kid.toString('base64url')] };
    expect((await room.act(body(kid))).status).toBe(503);
    const computer = await computerIn();
    expect((await room.act(body(kid))).status).toBe(503);
    await say(computer, keys);
    const left = room.act(body(kid));
    leave(computer);
    expect((await left).status).toBe(504);

    const next = await computerIn();
    await say(next, keys);
    const late = room.act(body(kid));
    const { n } = next.said.at(-1)!;
    await time(20 * SECOND);
    expect((await late).status).toBe(504);
    await say(next, { t: 'acted', n, b: 'AAAA' });
    expect(next.closed).toBeUndefined();
  });
});

describe('an error', () => {
  it('ends the socket and leaves nothing but its word', async () => {
    const computer = await computerIn();
    const { device } = await deviceIn(computer);
    vi.spyOn(state, 'getWebSocketAutoResponseTimestamp').mockImplementationOnce(() => {
      throw new Error(`what was sent: ${identity.room}`);
    });
    await say(device, Buffer.from('hello'));
    expect([device.closed, log.at(-1)]).toEqual([1011, 'device.failed']);
  });
});
