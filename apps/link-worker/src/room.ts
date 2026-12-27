import { DurableObject } from 'cloudflare:workers';
import { FRAME_BYTES } from '@clawket/link/limits';
import { fullBudget, oneMore, spend } from './budget';
import { readControl, type Control } from './control';
import type { Env } from './env';
import { addressKey } from './limiter';
import {
  ACTS_PER_KEY, ACT_MS, AWAY_MS, ENDS, KEPT_SOCKETS, KEY_ID_BYTES, NEW_ROOMS, ROOM_SOCKETS, ROOM_UNUSED_MS, UNKEPT,
  UNPROVEN, type End,
} from './limits';
import { count, trafficOf } from './observe';
import { provesRoom } from './proof';
import { deliverable, isLoopback, push } from './push';
import { membersOf, say, send, setTag, tagOf, type Member, type Tag } from './sockets';
import { fromBase64Url, randomText, toBase64Url, type Bytes } from './text';

type Computer = Member<'proven'>;
type Device = Member<'device'>;

/** The number of a device in front of its frame, between computer and room. */
const ID_BYTES = 4;
/** When this room last had its computer. Beside it a room stores only what it may still send, see `push.ts`. */
const USED = 'used';

const sizeOf = (message: string | ArrayBuffer): number => (typeof message === 'string' ? message.length : message.byteLength);

/** The time to be recognised runs only while the computer is there: a phone may wait for one that sleeps. */
const keepBy = (device: Device, computer: Computer): number => Math.max(device.tag.at, computer.tag.at) + UNKEPT.ms;

/**
 * One computer and its devices. The room passes on frames that it cannot open, and decides only who
 * may take part and how much. It trusts no computer before the proof that it holds the key the room
 * is named after, and no device before that computer says so.
 */
export class Room extends DurableObject<Env> {
  /** When the computer last sent something. After a sleep its last ping, which the runtime keeps, has to do. */
  readonly #heard = new WeakMap<WebSocket, number>();
  /** Actions that wait for the computer's answer. Their timers keep the room awake. */
  readonly #acts = new Map<number, (answer?: Bytes) => void>();
  /**
   * The sockets that take part. A client that ignores its close stays in the runtime's own list, so
   * that list is read once after each sleep and for nothing that happens often.
   */
  readonly #computers = new Set<WebSocket>();
  readonly #devices = new Set<WebSocket>();
  /** What the sockets that this room closed may still send, all together: as much as one device. */
  #late = fullBudget(Date.now());
  readonly #count = count.bind(null, this.env.COUNTS);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime, without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    for (const { socket, tag } of membersOf(ctx.getWebSockets(), 'asked', 'checking', 'proven', 'device')) {
      (tag.k === 'device' ? this.#devices : this.#computers).add(socket);
    }
  }

  /** Takes a socket in. Only this Worker's own `fetch` calls it, after it checked the route. */
  override async fetch(request: Request): Promise<Response> {
    if (this.ctx.getWebSockets().length >= ROOM_SOCKETS) this.#restart();
    const { 0: theirs, 1: ours } = new WebSocketPair();
    if (new URL(request.url).pathname === '/computer') await this.#ask(ours, request.headers);
    else await this.#admit(ours);
    return new Response(null, { status: 101, webSocket: theirs });
  }

  /** Hands a sealed lock-screen action to the computer and returns its sealed answer. */
  async act(body: Bytes): Promise<{ status: number; answer?: Bytes }> {
    const now = Date.now();
    const computer = this.#computer(now);
    // A computer names its keys right after it is let in. Until then "unknown" would be wrong.
    if (!computer?.tag.kids) return this.#refuse('act.away', 503);
    const { socket, tag } = computer;
    const kid = toBase64Url(body.subarray(0, KEY_ID_BYTES));
    if (!tag.kids?.includes(kid)) return this.#refuse('act.unknown', 404);
    const span = oneMore(tag.acts.get(kid), ACTS_PER_KEY, now);
    if (!span) return this.#refuse('act.limited', 429);
    setTag(socket, { ...tag, acts: new Map([...tag.acts].filter(([, { until }]) => until > now)).set(kid, span) });
    // Random, not counted up: after a restart an old answer would fit a new action.
    const n = crypto.getRandomValues(new Uint32Array(1))[0]!;
    const answer = await new Promise<Bytes | undefined>((done) => {
      const timer = setTimeout(done, ACT_MS);
      this.#acts.set(n, (sealed) => {
        clearTimeout(timer);
        done(sealed);
      });
      say(socket, { t: 'act', n, b: toBase64Url(body) });
    });
    this.#acts.delete(n);
    if (!answer) return this.#refuse('act.late', 504);
    this.#count('act.answered');
    return { status: 200, answer };
  }

  #refuse(what: 'act.away' | 'act.late' | 'act.limited' | 'act.unknown', status: number): { status: number } {
    this.#count(what);
    return { status };
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const tag = tagOf(socket);
    if (tag.k === 'gone') {
      const late = spend(this.#late, sizeOf(message), Date.now());
      if (!late) this.#restart();
      else this.#late = late;
      return;
    }
    try {
      if (tag.k === 'device') this.#fromDevice({ socket, tag }, message);
      else if (tag.k === 'proven') await this.#fromComputer({ socket, tag }, message);
      else if (tag.k === 'asked') await this.#prove({ socket, tag }, message);
      else if (tag.k === 'checking') this.#close(socket, 'stranger');
    } catch {
      // Left alone, the runtime would log the error with a text that can quote what was sent.
      this.#close(socket, 'failed');
    }
  }

  override webSocketClose(socket: WebSocket, code: number, _reason: string, _wasClean: boolean): void {
    const tag = tagOf(socket);
    if (tag.k === 'gone') return;
    this.#end(socket, 'left', tag);
    // Hibernating sockets need a reply to a peer close. A lost connection sent no frame.
    if (code === 1006) return;
    try {
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1015].includes(code)) socket.close(code);
      else socket.close();
    } catch {
      // The runtime may already have closed it.
    }
  }

  override webSocketError(socket: WebSocket): void {
    this.#end(socket, 'left');
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    for (const { socket, tag } of this.#unproven()) if (tag.at + UNPROVEN.ms <= now) this.#close(socket, 'slow');
    const computer = this.#computer(now);
    if (computer) {
      for (const device of this.#unkept()) if (keepBy(device, computer) <= now) this.#close(device.socket, 'slow');
    }
    const used = this.#used();
    if (used !== undefined && used + ROOM_UNUSED_MS <= now) {
      if (computer) this.ctx.storage.kv.put(USED, now);
      else {
        this.ctx.storage.kv.delete(USED);
        this.#count('room.deleted');
      }
    }
    // With nothing ahead there is nothing to remember, not even that this alarm was once set.
    if (!(await this.#plan())) await this.ctx.storage.deleteAll();
  }

  // Who takes part

  async #ask(socket: WebSocket, given: Headers): Promise<void> {
    const [room = '', host = '', address = ''] = ['x-room', 'x-host', 'x-address'].map((name) => given.get(name) ?? '');
    // Only the first proof of a room is counted, so a known computer never depends on the counter.
    const counted = this.#used() === undefined ? { address: await addressKey(this.env.LIMITS, address) } : {};
    this.#makeRoom(this.#unproven(), UNPROVEN.sockets);
    const nonce = randomText(32);
    this.ctx.acceptWebSocket(socket);
    this.#computers.add(socket);
    setTag(socket, { k: 'asked', at: Date.now(), room, host, nonce, ...counted });
    say(socket, { t: 'who', nonce });
    await this.#plan();
  }

  async #prove({ socket, tag }: Member<'asked'>, message: string | ArrayBuffer): Promise<void> {
    // One attempt for each challenge, also while this one is being checked.
    setTag(socket, { k: 'checking', at: tag.at });
    if (typeof message !== 'string' || !(await provesRoom(tag, message))) return this.#close(socket, 'stranger');
    if (tag.address !== undefined && this.#used() === undefined) {
      if (!(await this.env.LIMITS.getByName(`room|${tag.address}`).take(NEW_ROOMS))) {
        this.#count('room.refused');
        return this.#close(socket, 'limited');
      }
      this.#count('room.new');
    }
    // It may have left, run out of time or been put out while this waited.
    if (tagOf(socket).k !== 'checking') return;
    for (const old of membersOf(this.#computers, 'proven')) this.#close(old.socket, 'replaced');
    const now = Date.now();
    this.ctx.storage.kv.put(USED, now);
    setTag(socket, { k: 'proven', at: now, acts: new Map(), said: fullBudget(now), ...(isLoopback(tag.host) ? { local: true } : {}) });
    this.#count('computer.proven');
    say(socket, { t: 'ok', push: deliverable(this.env) });
    this.#tellDevices('here');
    await this.#plan();
  }

  async #admit(socket: WebSocket): Promise<void> {
    this.#makeRoom(this.#unkept(), UNKEPT.sockets);
    const now = Date.now();
    const id = this.#freeId();
    this.ctx.acceptWebSocket(socket, [`d${id}`]);
    this.#devices.add(socket);
    const up = { left: UNKEPT.bytes, at: now };
    setTag(socket, { k: 'device', at: now, id, kept: false, up, down: fullBudget(now), bytes: 0 });
    this.#count('device.joined');
    say(socket, { t: this.#computer(now) ? 'here' : 'away' });
    await this.#plan();
  }

  #keep({ socket, tag }: Device, now: number): void {
    if (tag.kept) return;
    const kept = membersOf(this.#devices, 'device').filter((device) => device.tag.kept);
    // A phone that lost its network leaves a socket behind that nobody closes. The quietest is most likely one.
    const lastSign = (device: Device) => Math.max(device.tag.up.at, device.tag.down.at, this.#lastPing(device.socket));
    kept.sort((a, b) => lastSign(a) - lastSign(b));
    for (const quiet of kept.slice(0, Math.max(0, kept.length + 1 - KEPT_SOCKETS))) this.#close(quiet.socket, 'limited');
    setTag(socket, { ...tag, kept: true, up: fullBudget(now) });
    this.#count('device.kept');
  }

  /** The oldest of `members` go until one more fits. */
  #makeRoom(members: (Member<'asked' | 'checking'> | Device)[], limit: number): void {
    members.sort((a, b) => a.tag.at - b.tag.at);
    for (const { socket } of members.slice(0, Math.max(0, members.length + 1 - limit))) this.#close(socket, 'limited');
  }

  /** Cuts off every socket. Nothing less ends one whose other side ignores its close. Clients connect again. */
  #restart(): void {
    this.#count('room.restarted');
    this.ctx.abort('Closed sockets went on');
  }

  #close(socket: WebSocket, why: End): void {
    // Marked first, so that a frame or a close event still under way finds nobody.
    this.#end(socket, why);
    try {
      socket.close(ENDS[why]);
    } catch {
      // Already closed.
    }
  }

  /** What follows for the others when a socket ends, whoever ended it. */
  #end(socket: WebSocket, why: End | 'left', tag: Tag = tagOf(socket)): void {
    if (tag.k === 'gone') return;
    setTag(socket, { k: 'gone' });
    this.#computers.delete(socket);
    this.#devices.delete(socket);
    if (tag.k === 'device') {
      this.#count(`device.${why}`, trafficOf(tag.bytes));
      const computer = this.#computer(Date.now());
      if (computer) say(computer.socket, { t: 'bye', id: tag.id });
      return;
    }
    if (tag.k === 'proven' || why !== 'left') this.#count(`computer.${why}`);
    if (tag.k !== 'proven') return;
    this.ctx.storage.kv.put(USED, Date.now());
    for (const done of this.#acts.values()) done();
    if (why !== 'replaced') this.#tellDevices('away');
  }

  // What they send

  #fromDevice({ socket, tag }: Device, message: string | ArrayBuffer): void {
    const now = Date.now();
    const size = sizeOf(message);
    if (size > FRAME_BYTES) return this.#close(socket, 'big');
    const up = spend(tag.up, size, now, tag.kept);
    if (!up) return this.#close(socket, 'limited');
    setTag(socket, { ...tag, up, bytes: tag.bytes + size });
    // A device has nothing to say to the room itself.
    if (typeof message === 'string') return;
    const computer = this.#computer(now);
    if (!computer) return say(socket, { t: 'away' });
    const frame = new Uint8Array(ID_BYTES + size);
    new DataView(frame.buffer).setUint32(0, tag.id);
    frame.set(new Uint8Array(message), ID_BYTES);
    send(computer.socket, frame);
  }

  async #fromComputer({ socket, tag }: Computer, message: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    this.#heard.set(socket, now);
    const size = sizeOf(message) - (typeof message === 'string' ? 0 : ID_BYTES);
    if (size < 0 || size > FRAME_BYTES) return this.#close(socket, 'big');
    if (typeof message !== 'string') {
      const id = new DataView(message).getUint32(0);
      const device = this.#device(id);
      if (device) return this.#toDevice(device, new Uint8Array(message, ID_BYTES), now);
      say(socket, { t: 'bye', id });
    }
    // A frame for a device is counted there. This is for everything else.
    const said = spend(tag.said, size, now);
    if (!said) return this.#close(socket, 'limited');
    setTag(socket, { ...tag, said });
    const control = typeof message === 'string' ? readControl(message) : undefined;
    if (control) await this.#obey({ socket, tag: { ...tag, said } }, control, now);
  }

  #toDevice({ socket, tag }: Device, frame: Uint8Array, now: number): void {
    const down = spend(tag.down, frame.length, now);
    if (!down) return this.#close(socket, 'limited');
    setTag(socket, { ...tag, down, bytes: tag.bytes + frame.length });
    send(socket, frame);
  }

  async #obey({ socket, tag }: Computer, control: Control, now: number): Promise<void> {
    if (control.t === 'keys') return setTag(socket, { ...tag, kids: control.kids });
    if (control.t === 'acted') return this.#acts.get(control.n)?.(fromBase64Url(control.b));
    if (control.t === 'push') {
      const { what, ...result } = await push(this.env, this.ctx.storage.kv, tag, control.p);
      this.#count(what);
      return say(socket, { t: 'pushed', n: control.n, ...result });
    }
    const device = this.#device(control.id);
    if (!device) return;
    if (control.t === 'version') say(device.socket, { t: 'version', min: control.min, max: control.max });
    else if (control.t === 'keep') this.#keep(device, now);
    else if (control.t === 'drop') this.#close(device.socket, 'removed');
    else say(device.socket, { t: 'again' });
  }

  // Who is there

  /** The proven computer. One that stopped pinging is closed here, so that it connects again when it wakes. */
  #computer(now: number): Computer | undefined {
    const [computer] = membersOf(this.#computers, 'proven');
    if (!computer) return undefined;
    const { socket, tag } = computer;
    if (now - Math.max(tag.at, this.#heard.get(socket) ?? 0, this.#lastPing(socket)) <= AWAY_MS) return computer;
    this.#close(socket, 'slow');
    return undefined;
  }

  #unproven(): Member<'asked' | 'checking'>[] {
    return membersOf(this.#computers, 'asked', 'checking');
  }

  #unkept(): Device[] {
    return membersOf(this.#devices, 'device').filter(({ tag }) => !tag.kept);
  }

  #device(id: number): Device | undefined {
    return membersOf(this.ctx.getWebSockets(`d${id}`), 'device')[0];
  }

  #freeId(): number {
    for (;;) {
      const id = crypto.getRandomValues(new Uint32Array(1))[0]!;
      if (!this.ctx.getWebSockets(`d${id}`).length) return id;
    }
  }

  #tellDevices(t: 'here' | 'away'): void {
    for (const socket of this.#devices) say(socket, { t });
  }

  #lastPing(socket: WebSocket): number {
    return this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0;
  }

  #used(): number | undefined {
    return this.ctx.storage.kv.get<number>(USED);
  }

  /** Sets the one alarm to the next thing that is due. False when there is none. */
  async #plan(): Promise<boolean> {
    const set = await this.ctx.storage.getAlarm();
    const computer = this.#computer(Date.now());
    const used = this.#used();
    const next = Math.min(
      ...this.#unproven().map(({ tag }) => tag.at + UNPROVEN.ms),
      ...(computer ? this.#unkept().map((device) => keepBy(device, computer)) : []),
      ...(used === undefined ? [] : [used + ROOM_UNUSED_MS]),
    );
    if (next === Infinity) return false;
    if (set === null || set > next) await this.ctx.storage.setAlarm(next);
    return true;
  }
}
