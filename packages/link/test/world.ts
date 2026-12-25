import { gzipSync } from 'node:zlib';
import { expect, vi } from 'vitest';
import type { Reply } from '../src/channel';
import { createChannel, type ChannelOptions } from '../src/client';
import { KeyPair, toBase64Url } from '../src/dh';
import { Lines, type Door, type Line } from '../src/lines';
import type { Socket } from '../src/road';
import type { Answer, Desk, Peer } from '../src/visit';
import type { Claim, Hint, Way } from '../src/wire';
import { ROOM } from './kit';

export const CODE = 'AAECAwQFBgcICQoLDA0ODw';
export const RELAY = 'https://link.clawket.ai';
export const HOME = { host: '192.168.1.5', port: 4417 };

/** Timers and the clock are the test's. Promises, compression and the turns of the event loop stay real. */
export const fakeTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1_800_000_000_000 });
export const turns = async (count = 40) => { for (let turn = 0; turn < count; turn += 1) await new Promise<void>((done) => setImmediate(done)); };

/** Lets time pass while everything is awake. */
export async function pass(ms: number): Promise<void> {
  await turns();
  for (let left = ms; left > 0; left -= 250) {
    vi.advanceTimersByTime(Math.min(left, 250));
    await turns(12);
  }
  await turns();
}

/** The engine of these tests: remembers devices and writes down what it was asked. */
export class FakeDesk implements Desk {
  readonly devices = new Set<string>();
  readonly removed = new Set<string>();
  readonly peers: Peer[] = [];
  readonly log: string[] = [];
  readonly asked: { name: string; params: unknown }[] = [];
  code = CODE;
  /** How long this engine reads its Agents before it says `hello`. */
  late = 0;
  answer: (name: string, params: any) => Promise<Answer> | Answer = (name, params) => ({ ok: true, json: { name, params } });

  standing(key: string) { return this.devices.has(key) ? 'device' as const : this.removed.has(key) ? 'removed' as const : 'unknown' as const; }
  async claim(key: string, claim: Claim) {
    this.log.push(`claim ${claim.name} ${claim.kind}`);
    if (claim.code !== this.code) return false;
    this.code = '';
    this.removed.delete(key);
    this.devices.add(key);
    return true;
  }
  join(peer: Peer) {
    this.log.push(`join ${peer.way}`);
    this.peers.push(peer);
    const hello = () => peer.send({ t: 'hello', host: { name: 'Mac' } } as { t: string });
    if (this.late) setTimeout(hello, this.late);
    else hello();
  }
  leave(peer: Peer) {
    this.log.push(`leave ${peer.way}`);
    this.peers.splice(this.peers.indexOf(peer), 1);
  }
  view(_: Peer, key?: string) { this.log.push(`view ${key}`); }
  front(_: Peer, on: boolean) { this.log.push(`front ${on}`); }
  async request(_: Peer, name: string, params: unknown) {
    this.asked.push({ name, params });
    return this.answer(name, params);
  }
}

/** One WebSocket of the device and what stands behind it, seen from the network. */
export class Wire implements Socket {
  binaryType = '';
  readyState = 0;
  /** Bytes the device's socket has not sent. While it is held back they add up. */
  held = false;
  readonly #kept: Uint8Array[] = [];
  readonly #heard: Record<string, ((event: { data?: unknown }) => void)[]> = {};
  readonly way: Way;
  line?: Line;
  /** What passed, for an attacker to use. */
  readonly up: Uint8Array[] = [];
  readonly down: (Uint8Array | string)[] = [];
  /** A phone that is frozen: what arrives waits in the system. */
  frozen = false;
  /** Takes everything and passes nothing on, like a network that went away without a word. */
  dead = false;
  /** Changes, drops or repeats what is on its way. */
  toComputer: (frame: Uint8Array) => Uint8Array[] = (frame) => [frame];
  toDevice: (data: Uint8Array | string) => (Uint8Array | string)[] = (data) => [data];
  readonly #arrived: (() => void)[] = [];

  constructor(readonly url: string) { this.way = url.startsWith('wss:') ? 'far' : 'near'; }

  get bufferedAmount() { return this.#kept.reduce((sum, frame) => sum + frame.length, 0); }
  addEventListener(type: string, heard: (event: { data?: any }) => void) { (this.#heard[type] ??= []).push(heard); }
  send(frame: Uint8Array) {
    expect(this.readyState).toBe(1);
    this.#kept.push(new Uint8Array(frame));
    if (!this.held) this.release();
  }
  release(count = Infinity) {
    for (const frame of this.#kept.splice(0, count)) {
      this.up.push(frame);
      setImmediate(() => { if (!this.dead) for (const one of this.toComputer(frame)) this.line?.frame(one); });
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.line?.close();
  }

  open() {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    this.#tell('open');
  }
  /** Something for the device, in the order it was sent. */
  give(data: Uint8Array | string) {
    this.down.push(data);
    if (this.dead) return;
    for (const one of this.toDevice(data)) {
      this.#arrive(() => this.#tell('message', typeof one === 'string' ? one : new Uint8Array(one).buffer));
    }
  }
  /** The network or the other side ends it. */
  cut() {
    this.#arrive(() => {
      this.readyState = 3;
      this.#tell('close');
    });
    this.line?.close();
  }
  thaw() {
    this.frozen = false;
    for (const one of this.#arrived.splice(0)) one();
  }
  #arrive(run: () => void) {
    if (this.frozen) this.#arrived.push(run);
    else setImmediate(run);
  }
  #tell(type: string, data?: unknown) {
    if (this.readyState === 3 && type !== 'close') return;
    for (const heard of this.#heard[type] ?? []) heard({ data });
  }
}

/** A computer, its local network, a room, and one device. */
export class World {
  readonly keys = KeyPair.create();
  readonly self = KeyPair.create();
  readonly desk = new FakeDesk();
  lines = this.#computer();
  readonly wires: Wire[] = [];
  /** `away`: the room answers without the computer. `silent`: it takes the connection and says nothing. */
  near: 'up' | 'down' | 'silent' = 'up';
  room: 'up' | 'away' | 'down' | 'silent' = 'up';
  readonly events: any[] = [];
  /** Asked of the device's own key. */
  dhs = 0;

  constructor() { this.desk.devices.add(this.key); }

  get key() { return toBase64Url(this.self.pub); }

  #computer() { return new Lines({ self: this.keys, room: ROOM, desk: this.desk, pack: (body) => gzipSync(body) }); }

  /** The engine starts again, with what is on disk. */
  restart() {
    this.lines.close();
    this.lines = this.#computer();
  }

  device(options: Partial<ChannelOptions> = {}) {
    const channel = createChannel({
      link: { pub: toBase64Url(this.keys.pub), room: ROOM, invited: RELAY, relay: RELAY, near: [HOME] },
      self: { pub: this.self.pub, dh: (pub) => { this.dhs += 1; return this.self.dh(pub); } },
      dial: (url) => this.dial(url), official: RELAY, app: '4.0.0', lang: 'en', ...options,
    });
    channel.on((e) => this.events.push(e.t === 'up' ? `up ${e.way}` : e.t === 'down' ? `down ${e.why}` : (e.event as { t: string }).t));
    return channel;
  }

  dial(url: string): Wire {
    const wire = new Wire(url);
    this.wires.push(wire);
    const state = wire.way === 'near' ? this.near : this.room;
    if (state === 'down') wire.cut();
    else setImmediate(() => {
      wire.open();
      if (state === 'up') this.reach(wire);
      if (state === 'away') wire.give('{"t":"away"}');
    });
    return wire;
  }

  /** The computer is behind this wire now. */
  reach(wire: Wire) {
    wire.line = this.lines.open(door(wire));
    if (wire.way === 'far') wire.give('{"t":"here"}');
  }

  /** The wire in use. */
  get live(): Wire { return this.wires.filter((wire) => wire.readyState === 1).at(-1)!; }
  /** What was heard since the last look. */
  take(): any[] { return this.events.splice(0); }
}

export const door = (wire: Wire, log?: string[]): Door => ({
  way: wire.way,
  send: (frame) => wire.give(new Uint8Array(frame)),
  waiting: () => 0,
  hint: (hint: Hint) => wire.give(JSON.stringify(hint)),
  keep: () => void log?.push('keep'),
  close: () => wire.cut(),
});

/** Follows a promise without waiting for it. */
/** Lets real work outside the fake clock finish, such as compression, which a busy computer does slowly. */
export async function until(done: () => unknown): Promise<void> {
  for (let left = 2000; left > 0 && !done(); left -= 1) await turns();
}

export function follow(promise: Promise<Reply>): { reply?: Reply } {
  const seen: { reply?: Reply } = {};
  void promise.then((reply) => { seen.reply = reply; });
  return seen;
}
