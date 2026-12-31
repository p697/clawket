import type { Door, Hint, Line } from '@clawket/link';
import { FRAME_BYTES, RETRY, ROOM_CLOSE } from '@clawket/link/limits';
import { HttpsProxyAgent } from 'https-proxy-agent';
import WebSocket from 'ws';
import type { Parcel, Result } from './letter';
import type { Keys } from './identity';
import { end } from './lan';
import { isJson, type Json } from './store/files';

const TICK = 5000;
/** In ticks. The relay counts a computer as away after 75 seconds without a ping. */
const PING = 5;
const SILENT = 2;
/** A connection that held for as long was no accident, and the next loss starts over with short waits. */
const STEADY = 4;
const HANDSHAKE = 15_000;
/** Another engine with the same keys takes the room, this one takes it back, and so on. */
const COPIES = { times: 3, within: 10 * 60_000 } as const;
const NUMBER = 4;

export interface RoomOptions {
  /** The relay, as an origin. */
  relay: string;
  keys: Keys;
  open(door: Door): Line;
  /** `isOk` or `isCopied` is different now. */
  changed(): void;
  notices?: { kids(): string[]; act(body: string): Promise<string | undefined> };
  proxy(host: string): Promise<string | undefined>;
}

/**
 * The computer's own connection to the relay, as long as it may be reached from anywhere. All devices come through
 * this one socket, each frame with the number the relay gave its device. Nothing the relay says is believed beyond
 * what it can do anyway, which is to pass frames on or not.
 */
export class Room {
  private sequence = 0;
  private readonly replies = new Map<number, (result: Result) => void>();
  private platforms: { ios?: boolean; sandbox?: boolean; android?: boolean } = {};
  private socket: WebSocket | undefined;
  private readonly lines = new Map<number, Line>();
  private isOn = false;
  private isProven = false;
  private copied = false;
  /** When another connection took the place of this one. */
  private replaced: number[] = [];
  private retry: NodeJS.Timeout | undefined;
  private failures = 0;
  /** Rises with every attempt and every end, so an older attempt knows that it is over. */
  private dialled = 0;
  /** A proxy that is set but broken must not cut the computer off, nor a network that needs it. */
  private isDirect = false;
  private readonly beat: NodeJS.Timeout;
  private lastTick = Date.now();
  private sincePing = 0;
  private steady = 0;
  /** Ticks since a ping that has no answer yet. */
  private unanswered: number | undefined;

  constructor(private readonly options: RoomOptions) {
    if (!isRelay(options.relay)) throw new Error('A relay has an https address');
    this.beat = setInterval(() => this.tick(), TICK);
    this.beat.unref();
  }

  /** Without a platform: any phone. A development build of the iPhone app belongs to Apple's other host, which has a key of its own. */
  supports(platform?: 'ios' | 'android', env?: 'production' | 'sandbox'): boolean {
    const { android, ios, sandbox } = this.platforms;
    if (!platform) return this.isProven && !!(ios || sandbox || android);
    return this.isProven && (platform === 'android' ? android : env === 'sandbox' ? sandbox : ios) === true;
  }

  register(): void {
    if (this.isProven) this.say({ t: 'keys', kids: this.options.notices?.kids() ?? [] });
  }

  async notify(p: Parcel): Promise<Result> {
    if (!this.supports(p.platform) || this.replies.size >= 128) return { to: 'retry' };
    const n = ++this.sequence;
    return new Promise<Result>(resolve => {
      const timeout = setTimeout(() => done({ to: 'retry' }), 20_000).unref();
      const done = (result: Result) => {
        clearTimeout(timeout);
        this.replies.delete(n);
        resolve(result);
      };
      this.replies.set(n, done);
      try { this.say({ t: 'push', n, p }); }
      catch { done({ to: 'retry' }); }
    });
  }

  get isOk(): boolean {
    return this.isProven;
  }

  /** Another computer runs with the keys of this one. Turning the room on again tries once more. */
  get isCopied(): boolean {
    return this.copied;
  }

  turn(on: boolean): void {
    this.isOn = on;
    this.replaced = [];
    if (this.copied) {
      this.copied = false;
      this.options.changed();
    }
    if (!on) this.drop();
    else if (!this.socket) {
      this.failures = 0;
      this.dial();
    }
  }

  /** The computer woke up or changed its network. What was open may be dead, and waiting makes no sense any more. */
  wake(): void {
    if (this.isProven) this.ping();
    else if (this.retry) {
      this.failures = 0;
      this.dial();
    }
  }

  close(): void {
    this.isOn = false;
    clearInterval(this.beat);
    this.drop();
  }

  private dial(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    void this.connect().catch(() => this.again());
  }

  private async connect(): Promise<void> {
    const { relay, keys } = this.options;
    const url = new URL(`/v1/computer/${keys.room}`, relay);
    // Holds the place while the proxy is looked up, so that nobody dials beside it.
    const turn = (this.dialled += 1);
    const proxy = this.isDirect || url.protocol === 'http:' ? undefined : await this.options.proxy(url.hostname);
    if (turn !== this.dialled || !this.isOn) return;
    const socket = new WebSocket(url, {
      handshakeTimeout: HANDSHAKE, maxPayload: FRAME_BYTES + NUMBER, perMessageDeflate: false,
      ...(proxy && { agent: new HttpsProxyAgent(proxy) }),
    });
    this.socket = socket;
    const isCurrent = (): boolean => this.socket === socket;
    // The runtime of the relay ends a connection only when its other side has spoken.
    socket.on('open', () => { if (isCurrent()) this.ping(); });
    socket.on('message', (data, isBinary) => {
      if (!isCurrent()) return;
      this.unanswered = undefined;
      if (isBinary) this.frame(data as Buffer);
      else this.word(data.toString());
    });
    socket.on('error', () => {});
    socket.on('close', (code) => {
      if (!isCurrent()) return;
      if (!this.isProven && proxy !== undefined) this.isDirect = true;
      else if (!this.isProven) this.isDirect = false;
      this.lost(code);
    });
  }

  /** The socket is over, by itself or because it stopped answering. */
  private lost(code?: number): void {
    this.leave();
    if (code === ROOM_CLOSE.replaced) {
      const since = Date.now() - COPIES.within;
      this.replaced = [...this.replaced.filter((time) => time > since), Date.now()];
      if (this.replaced.length >= COPIES.times) {
        this.copied = true;
        this.options.changed();
        return;
      }
    }
    this.again();
  }

  private again(): void {
    if (!this.isOn || this.retry || this.copied) return;
    const wait = Math.min(RETRY.max, RETRY.min * 2 ** this.failures);
    this.failures += 1;
    this.retry = setTimeout(() => this.dial(), wait * (0.5 + Math.random() / 2));
    this.retry.unref();
  }

  /** Ends everything that hangs on the socket. */
  private leave(): void {
    const { socket } = this;
    this.socket = undefined;
    this.dialled += 1;
    this.unanswered = undefined;
    if (socket) {
      if (socket.readyState === WebSocket.OPEN) end(socket);
      else socket.terminate();
    }
    const lines = [...this.lines.values()];
    this.lines.clear();
    for (const line of lines) line.close();
    if (!this.isProven) return;
    this.isProven = false;
    for (const done of this.replies.values()) done({ to: 'retry' });
    this.options.changed();
  }

  private drop(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    this.failures = 0;
    this.leave();
  }

  private tick(): void {
    const now = Date.now();
    const slept = now - this.lastTick > 3 * TICK;
    this.lastTick = now;
    if (slept) return this.wake();
    if (!this.socket) return;
    if (this.isProven && (this.steady += 1) >= STEADY) this.failures = 0;
    if (this.unanswered !== undefined && (this.unanswered += 1) > SILENT) return this.lost();
    if ((this.sincePing += 1) >= PING) this.ping();
  }

  private ping(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.sincePing = 0;
    this.unanswered ??= 0;
    this.socket.send('ping');
  }

  // What the relay says

  private word(text: string): void {
    if (text === 'pong') return;
    const said = parse(text);
    if (said?.t === 'who' && typeof said.nonce === 'string' && !this.isProven) {
      // The host is the one dialled here. A proof for another relay would be of use to nobody.
      const { host } = new URL(this.options.relay);
      const { room, proof } = this.options.keys;
      this.say({ t: 'proof', ...proof(`clawket-room/1|${host}|${room}|${said.nonce}`) });
    } else if (said?.t === 'ok') {
      this.isProven = true;
      this.steady = 0;
      // The relay answers no lock-screen action before it has heard this. An older one has one key for both of Apple's hosts.
      const push = isJson(said.push) ? said.push : {};
      this.platforms = { ios: push.ios === true, sandbox: (push.sandbox ?? push.ios) === true, android: push.android === true };
      this.register();
      this.options.changed();
    } else if (this.isProven && said?.t === 'act' && typeof said.n === 'number' && typeof said.b === 'string' && said.b.length <= 22_000) {
      const { socket } = this;
      void this.options.notices?.act(said.b).then(b => {
        if (b && socket === this.socket) this.say({ t: 'acted', n: said.n, b });
      }).catch(() => {});
    } else if (this.isProven && said?.t === 'pushed' && typeof said.n === 'number') {
      const { to, after } = said;
      if (to === 'sent' || to === 'gone' || to === 'refused' || to === 'retry') {
        this.replies.get(said.n)?.({ to, ...(typeof after === 'number' && after >= 1 && { after }) });
      }
    } else if (said?.t === 'bye' && typeof said.id === 'number') {
      const line = this.lines.get(said.id);
      this.lines.delete(said.id);
      line?.close();
    }
  }

  private frame(data: Buffer): void {
    if (!this.isProven || data.length <= NUMBER) return;
    const id = data.readUInt32BE(0);
    let line = this.lines.get(id);
    if (!line) {
      line = this.options.open(this.doorOf(id));
      this.lines.set(id, line);
    }
    line.frame(data.subarray(NUMBER));
  }

  private doorOf(id: number): Door {
    const { socket } = this;
    const say = (word: Json): void => { if (this.socket === socket) this.say(word); };
    return {
      way: 'far',
      send: (frame) => {
        const whole = Buffer.allocUnsafe(NUMBER + frame.length);
        whole.writeUInt32BE(id, 0);
        whole.set(frame, NUMBER);
        socket?.send(whole);
      },
      waiting: () => socket?.bufferedAmount ?? 0,
      // `here` and `away` are the relay's to say.
      hint: ({ t, ...rest }: Hint) => { if (t === 'again' || t === 'version') say({ t, id, ...rest }); },
      keep: () => say({ t: 'keep', id }),
      close: () => {
        this.lines.delete(id);
        say({ t: 'drop', id });
      },
    };
  }

  private say(word: Json): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(word));
  }
}

/** Without encryption of its own only on this computer, for tests. */
const isRelay = (origin: string): boolean => /^https:\/\/[^/]+$/.test(origin) || /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin);

function parse(text: string): Json | undefined {
  try {
    const said: unknown = JSON.parse(text);
    return isJson(said) ? said : undefined;
  } catch {
    return undefined;
  }
}
