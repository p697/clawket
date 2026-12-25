import { EMPTY, fromJson, toJson } from './bytes';
import { readFailure, type Reply } from './channel';
import { LinkError, codeOf } from './errors';
import { commonVersion, type Versions, type sayHello } from './hello';
import { Pulse } from './pulse';
import { Stream, type Sending } from './stream';
import { FRAME, readHint, type Head, type Message, type Way } from './wire';

/** The part of a WebSocket a device uses. A browser's own fits. */
export interface Socket {
  binaryType: string;
  readonly readyState: number;
  /** Bytes it took and has not sent yet. */
  readonly bufferedAmount: number;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', heard: (event: { data?: any }) => void): void;
  send(frame: Uint8Array<ArrayBuffer>): void;
  close(): void;
}
const OPEN = 1;

/**
 * Every limit here counts ticks, and a tick is a second in which the app was awake. Android
 * freezes an app after a minute in the background and delivers everything at once when it comes
 * back, so what a clock says about the time in between proves nothing about the connection.
 */
const TICKS = {
  /** From dialling, or from a new hello, to the answer. */
  answer: { near: 4, far: 12 },
  /** The same when the computer has just come back and may never have seen the hello. */
  answerAgain: 3,
  /** From the answer to the first event. The computer may have to read its Agents first. */
  accept: 20,
  /** From the last byte of a request to its answer. */
  reply: 60,
  /** Silence after a ping that ends the channel. */
  silence: 8,
  /** After being frozen, whatever has arrived meanwhile gets this long to be handled. */
  thawed: 5,
} as const;
/** Hellos in a row on one socket, and the ticks after which one more is allowed. */
const HELLOS = { most: 3, ticks: 10 } as const;

type Hand = Awaited<ReturnType<typeof sayHello>>;
/** Why nothing came of an attempt, as far as it shows. */
export type RoadWhy = 'starting' | 'away' | 'old-app' | 'old-computer';

/** What a road needs from the link it belongs to. */
export interface RoadUse {
  readonly versions: Versions;
  dial(url: string): Socket;
  greet(version: number): Promise<Hand>;
  /** A channel stands, in place of any earlier one, and the computer has not accepted the device yet. */
  met(road: Road, version: number): void;
  event(road: Road, name: string, body: Uint8Array): void;
  /** Nothing is in flight any more. */
  idle(road: Road): void;
  /** The computer has left the room (`road.away`), or this road is over. */
  lost(road: Road): void;
}

interface Waiting {
  sending: Sending;
  raw: boolean;
  age: number;
  done(reply: Reply): void;
}

/** One socket to a computer, and at most one channel on it that can be used. */
export class Road {
  readonly way: Way;
  /** The room answers and the computer is not there. The road waits for it. */
  away = false;
  why?: RoadWhy;
  readonly #url: string;
  readonly #use: RoadUse;
  #socket?: Socket;
  #closed = false;
  /** The socket has ended, and what arrived before is still being read. */
  #shut = false;

  /** A handshake is on its way. Its turn tells what belongs to it from what comes too late. */
  #shaking = false;
  #turn = 0;
  #hand?: Hand & { version: number };
  #hellos = 0;

  #stream?: Stream;
  #met = false;
  #ready = false;
  readonly #waiting = new Map<number, Waiting>();

  #ticks = 0;
  #left?: number;
  readonly #pulse = new Pulse();

  constructor(way: Way, url: string, use: RoadUse) {
    this.way = way;
    this.#url = url;
    this.#use = use;
  }

  /** The computer accepted this device here. */
  get ready(): boolean {
    return this.#ready;
  }

  get busy(): boolean {
    return this.#waiting.size > 0;
  }

  open(): void {
    if (this.#closed) return;
    let socket: Socket;
    try {
      socket = this.#use.dial(this.#url);
      socket.binaryType = 'arraybuffer';
    } catch {
      return this.#end();
    }
    this.#socket = socket;
    this.#left = TICKS.answer[this.way];
    socket.addEventListener('open', () => { if (this.way === 'far') this.why ??= 'away'; });
    socket.addEventListener('close', () => this.#shutDown());
    socket.addEventListener('error', () => this.#shutDown());
    socket.addEventListener('message', ({ data }) => {
      if (this.#closed) return;
      if (typeof data === 'string') this.#hint(data);
      else this.#frame(new Uint8Array(data as ArrayBuffer));
    });
  }

  /** Marks the road as accepted by the computer. */
  accept(): void {
    this.#ready = true;
    if (!this.#shaking) this.#left = undefined;
  }

  send(name: string, fields?: object): void {
    if (!this.#shut) this.#stream?.send({ t: name }, fields ? toJson(fields) : EMPTY);
  }

  request(q: number, name: string, params: unknown): Promise<Reply> {
    return new Promise((done) => {
      let sending: Sending = { written: false };
      try {
        const body = params === undefined ? EMPTY : toJson(params);
        if (this.#stream && !this.#shut) sending = this.#stream.send({ q, c: name }, body);
      } catch (error) {
        return done({ ok: false, written: false, code: codeOf(error, 'broken') === 'too_large' ? 'too_large' : 'failed' });
      }
      if (this.#closed || this.#shut || !this.#stream) return done(lost(sending));
      this.#waiting.set(q, { sending, raw: name === 'bytes', age: 0, done });
    });
  }

  /** Asks whether the computer is there. Without any sign of life for `patience` ticks the road ends. */
  ping(patience: number = TICKS.silence): void {
    if (!this.#ready) return;
    this.#pulse.asked(patience);
    this.send('ping', { n: this.#ticks });
  }

  tick(front: boolean): void {
    this.#ticks += 1;
    if (this.#ticks % HELLOS.ticks === 0 && this.#hellos > 0) this.#hellos -= 1;
    if (this.#left !== undefined && (this.#left -= 1) <= 0) {
      this.#unmet();
      if (this.#closed) return;
    }
    for (const [q, one] of this.#waiting) {
      if (one.sending.written && (one.age += 1) >= TICKS.reply) this.#settle(q, one, lost(one.sending));
    }
    if (!this.#ready) return;
    const next = this.#pulse.tick(this.#socket?.bufferedAmount ?? 0, { front, busy: this.busy });
    if (next === 'ask') this.ping();
    else if (next === 'gone') this.#end();
  }

  /** The app was frozen. Nothing that ran meanwhile counts, and the computer is asked again. */
  thaw(): void {
    if (this.#left !== undefined) this.#left = Math.max(this.#left, TICKS.thawed);
    for (const one of this.#waiting.values()) one.age = Math.min(one.age, TICKS.reply - TICKS.thawed);
    this.#pulse.thaw();
    this.ping();
  }

  /** Says nothing to the link, which does this itself. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#turn += 1;
    this.#hand = undefined;
    this.#drop();
    this.#socket?.close();
  }

  #end(): void {
    if (this.#closed) return;
    this.close();
    this.#use.lost(this);
  }

  /** An answer can arrive together with the end, above all after the app was frozen, and unpacking takes a moment. */
  #shutDown(): void {
    if (this.#closed || this.#shut) return;
    if (!this.#stream) return this.#end();
    this.#shut = true;
    void this.#stream.delivered().then(() => this.#end());
  }

  /** The channel is over: what was asked on it gets no answer any more. */
  #drop(): void {
    this.#stream?.close();
    this.#stream = undefined;
    this.#ready = false;
    // A ping on that channel gets no answer either.
    this.#pulse.heard();
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const one of waiting) one.done(lost(one.sending));
  }

  /** Outside the encryption, so anyone on the way can say it. It starts an attempt, or ends what the way carries anyhow. */
  #hint(text: string): void {
    const hint = readHint(text);
    if (hint?.t === 'here' || hint?.t === 'again') {
      this.away = false;
      if (!this.#shaking) void this.#greet(this.#use.versions.max);
      else if (hint.t === 'here') this.#left = Math.min(this.#left ?? TICKS.answerAgain, TICKS.answerAgain);
    } else if (hint?.t === 'away') {
      if (this.way === 'near') return this.#end();
      this.#turn += 1;
      this.#shaking = false;
      this.#hand = undefined;
      this.#left = undefined;
      this.#drop();
      this.away = true;
      this.why = 'away';
      this.#use.lost(this);
    } else if (hint?.t === 'version' && this.#hand) {
      const { versions } = this.#use;
      const version = commonVersion(hint, versions);
      if (version === undefined) {
        this.why = hint.min > versions.max ? 'old-app' : 'old-computer';
        this.#unmet();
      } else if (version !== this.#hand.version) void this.#greet(version);
    }
  }

  #frame(frame: Uint8Array): void {
    if (frame[0] === FRAME.answer) return void this.#answered(frame);
    const stream = this.#stream;
    if (!stream) return; // Nobody has proved anything yet, and the time for it runs.
    if (this.#met) stream.take(frame);
    // Frames of the channel before can still arrive, and do not open.
    else if (stream.confirm(frame) === 'yes') this.#met = true;
    else return;
    if (stream.ended) return;
    this.#pulse.heard();
  }

  /** A handshake beside a channel in use. That one stays until the right computer has answered. */
  async #greet(version: number): Promise<void> {
    if (this.#hellos >= HELLOS.most) return this.#unmet();
    this.#hellos += 1;
    const turn = (this.#turn += 1);
    this.#shaking = true;
    this.#hand = undefined;
    this.#left = TICKS.answer[this.way];
    try {
      const hand = await this.#use.greet(version);
      if (turn !== this.#turn) return;
      this.#hand = { ...hand, version };
      this.#write(hand.frame);
    } catch {
      if (turn === this.#turn) this.#unmet();
    }
  }

  async #answered(frame: Uint8Array): Promise<void> {
    const hand = this.#hand;
    if (!hand) return;
    const turn = this.#turn;
    this.#hand = undefined;
    let welcome: Awaited<ReturnType<Hand['finish']>>;
    try {
      welcome = await hand.finish(frame);
    } catch {
      if (turn === this.#turn) this.#unmet();
      return;
    }
    if (turn !== this.#turn) return;
    this.#shaking = false;
    if (welcome.newer !== undefined) return this.#greet(welcome.newer);
    // The computer changes to the new channel with our first frame, so nothing may follow on the old one.
    this.#drop();
    this.#met = false;
    this.why = 'starting';
    this.#left = TICKS.accept;
    this.#stream = new Stream({
      side: 'device',
      pipe: { send: (one) => this.#write(one), waiting: () => this.#behind() },
      tx: welcome.tx,
      rx: welcome.rx,
      onMessage: (message) => this.#message(message),
      onEnd: () => this.#end(),
    });
    this.#use.met(this, hand.version);
  }

  /** Nothing came of a handshake, or of waiting to be accepted. A channel in use does not notice. */
  #unmet(): void {
    this.#turn += 1;
    this.#shaking = false;
    this.#hand = undefined;
    this.#left = undefined;
    if (!this.#ready) this.#end();
  }

  /**
   * A socket that is closing takes a frame and drops it, and the message would count as written.
   * So everything waits, for the end, which comes after what had already arrived.
   */
  #behind(): number {
    const socket = this.#socket;
    return socket && !this.#shut && socket.readyState === OPEN ? socket.bufferedAmount : Infinity;
  }

  #write(frame: Uint8Array): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== OPEN) throw new LinkError('broken');
    this.#pulse.put(frame.length);
    socket.send(frame as Uint8Array<ArrayBuffer>);
  }

  #message({ head, body }: Message): void {
    if ('a' in head) return this.#reply(head, body);
    if ('q' in head) throw new LinkError('bad_message');
    if (head.t !== 'pong') this.#use.event(this, head.t, body);
  }

  #reply(head: Extract<Head, { a: number }>, body: Uint8Array): void {
    const one = this.#waiting.get(head.a);
    if (!one) return; // It came too late.
    // Read before it is settled: a body that cannot be read ends the channel, and that settles it.
    if (head.ok === 0) return this.#settle(head.a, one, { ok: false, written: true, ...readFailure(body) });
    if (!one.raw) return this.#settle(head.a, one, { ok: true, ...(body.length > 0 ? { json: fromJson(body) } : {}) });
    const { m: mime, n: name, s: size } = head;
    this.#settle(head.a, one, {
      ok: true, data: body, ...(mime === undefined ? {} : { mime }), ...(name === undefined ? {} : { name }), ...(size === undefined ? {} : { size }),
    });
  }

  #settle(q: number, one: Waiting, reply: Reply): void {
    this.#waiting.delete(q);
    one.done(reply);
    if (this.#waiting.size === 0) this.#use.idle(this);
  }
}

/** Once written, nobody here can tell what became of it. */
const lost = ({ written }: Sending): Reply => ({ ok: false, written, code: written ? 'failed' : 'offline' });
