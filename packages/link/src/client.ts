import { fromBase64Url } from './bytes';
import type { Channel, ChannelEvent, Reply } from './channel';
import { askKey, type StaticKey } from './dh';
import { LinkError } from './errors';
import { VERSIONS, sayHello } from './hello';
import { RETRY } from './limits';
import { Road, type RoadUse, type RoadWhy, type Socket } from './road';
import { farUrl, nearUrls, readNear, readReach, type Reach } from './routes';
import { readFields, type Claim, type Way } from './wire';

export interface ChannelOptions {
  /**
   * The computer: its public key and its room, base64url, and where to find it. `invited` is the
   * relay of its invitation. It never changes, so that a computer can always return to it.
   */
  link: { pub: string; room: string; invited: string } & Reach;
  /** This device's own key for that computer. */
  self: StaticKey;
  /** Opens a WebSocket. It may throw, where a page is not allowed to reach that address. */
  dial(url: string): Socket;
  /** The relay of this build, as an origin. */
  official: string;
  app: string;
  lang: string;
  /** Only for a first connection. Whether the code was good shows as `up`, or as `down` with `stranger`. */
  claim?: Claim;
}

/** The channel of the contract, and the one thing a computer may change about its link. */
export interface DeviceChannel extends Channel {
  /** Takes the `reach` a computer announced in its `Host`. Returns what to save, if it changed anything. */
  learn(reach: unknown): Reach | undefined;
}

type Down = Extract<ChannelEvent, { t: 'down' }>['why'];

const TICK_MS = 1000;
/** A tick this much later than it should be means that the app was frozen or the clock was set. */
const LATE_MS = 2000;
/** Two wake-ups within this time are one. */
const TOGETHER_MS = 1000;
/** A channel that has held for so many ticks was no accident, and the next loss starts over with short waits. */
const STEADY = 20;
/** In the room, the local addresses are tried again: soon after the start, then once a minute. */
const HOME = { first: 10, every: 60 } as const;
/** How long a local channel waits for a moment with nothing in flight. */
const SPARE = { ticks: 10, events: 1000 } as const;
/** Patience after coming back to the screen or to another network, in ticks. A radio needs a few seconds itself. */
const WOKEN = 5;

export const createChannel = (options: ChannelOptions): DeviceChannel => new DeviceLink(options);

/**
 * Local addresses and the room are tried together, and the first channel on which the computer
 * accepts this device is used. The rest is about losing it: noticing, trying again, and moving
 * from the room to the local network without disturbing a request.
 */
class DeviceLink implements DeviceChannel {
  readonly #options: ChannelOptions;
  readonly #self: StaticKey;
  readonly #listeners = new Set<(e: ChannelEvent) => void>();
  readonly #use: RoadUse;
  #reach: Reach;

  #on = false;
  /** The computer has said that it does not know this device, or no longer. */
  #refused?: 'stranger' | 'removed';
  #said?: Exclude<ChannelEvent, { t: 'event' }>;

  readonly #roads = new Set<Road>();
  #live?: Road;
  #liveTicks = 0;
  /** A local channel that is ready while the room is still in use, with what it has received. */
  #spare?: { road: Road; events: Record<string, unknown>[]; left: number };
  #whys: [way: Way, why: RoadWhy][] = [];

  #tries = 0;
  #retry?: ReturnType<typeof setTimeout>;
  #ticker?: ReturnType<typeof setTimeout>;
  #tickedAt = 0;
  #dialledAt = 0;

  /** Tells this channel from that of another tab with the same key. It protects nothing. */
  readonly #id = Math.random().toString(36).slice(2);
  /** Roads that are tried together share it. */
  #attempt = 0;
  #asked = 0;
  #view?: { key?: string };
  #front?: boolean;
  #claim?: Claim;
  /** What the computer said before it had seen the code. */
  #verdict?: 'stranger' | 'removed';

  constructor(options: ChannelOptions) {
    const { link, self, dial } = options;
    const computer = fromBase64Url(link.pub);
    if (computer?.length !== 32 || fromBase64Url(link.room)?.length !== 16) throw new LinkError('bad_key');
    this.#options = options;
    this.#self = askOnce(self, computer);
    this.#reach = { relay: link.relay, near: readNear(link.near) };
    this.#claim = options.claim;
    this.#use = {
      versions: VERSIONS,
      dial,
      greet: (version) => sayHello({ self: this.#self, computer, room: link.room, version }),
      met: (road, version) => this.#met(road, version),
      event: (road, name, body) => this.#event(road, name, body),
      idle: () => this.#move(),
      lost: (road) => this.#lost(road),
    };
  }

  connect(): void {
    if (this.#on && !this.#refused) return;
    this.#stop();
    this.#on = true;
    this.#refused = undefined;
    this.#said = undefined;
    this.#tries = 0;
    this.#tickedAt = Date.now();
    this.#ticker = setTimeout(() => this.#tick(), TICK_MS);
    this.#say({ t: 'down', why: 'starting' });
    if (this.#on) this.#dial();
  }

  close(): void {
    this.#on = false;
    this.#stop();
  }

  wake(): void {
    if (!this.#on || this.#refused === 'removed') return;
    if (this.#refused) return this.connect();
    if (this.#live) {
      this.#live.ping(WOKEN);
      return this.#home();
    }
    this.#tries = 0;
    // Coming back to the screen and to a network are often told one after the other. Only the
    // clock knows how old an attempt is, because an app that was frozen has counted nothing.
    const age = Date.now() - this.#dialledAt;
    if (this.#retry !== undefined || age < 0 || age > TOGETHER_MS) this.#dial();
  }

  async request(name: string, params: unknown): Promise<Reply> {
    if (!this.#live) return { ok: false, written: false, code: 'offline' };
    return this.#live.request((this.#asked += 1), name, params);
  }

  view(key?: string): void {
    this.#view = key === undefined ? {} : { key };
    this.#share('view', this.#view);
  }

  front(on: boolean): void {
    this.#front = on;
    this.#share('front', { on });
  }

  on(event: (e: ChannelEvent) => void): () => void {
    const listener = (e: ChannelEvent) => event(e);
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  learn(said: unknown): Reach | undefined {
    const before = this.#reach;
    const reach = readReach(said, before, [this.#options.link.invited, this.#options.official]);
    if (!reach) return undefined;
    this.#reach = reach;
    if (JSON.stringify(reach.near) !== JSON.stringify(before.near)) this.#home();
    return { relay: reach.relay, near: reach.near.map((one) => ({ ...one })) };
  }

  #stop(): void {
    clearTimeout(this.#retry);
    clearTimeout(this.#ticker);
    this.#retry = undefined;
    this.#live = undefined;
    this.#keepOnly();
  }

  #keepOnly(...kept: readonly Road[]): void {
    this.#spare = undefined;
    for (const road of [...this.#roads]) if (!kept.includes(road)) this.#forget(road);
  }

  #dial(): void {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#keepOnly();
    this.#whys = [];
    this.#dialledAt = Date.now();
    const far = farUrl(this.#reach, this.#options.link.room);
    this.#open([...this.#near(), ...(far ? [new Road('far', far, this.#use)] : [])]);
    if (this.#roads.size === 0) this.#settle();
  }

  #near(): Road[] {
    return nearUrls(this.#reach).map((url) => new Road('near', url, this.#use));
  }

  #open(roads: readonly Road[]): void {
    this.#attempt += 1;
    for (const road of roads) this.#roads.add(road);
    for (const road of roads) road.open();
  }

  /** Looks for the computer on the local network while the room is in use. */
  #home(): void {
    if (this.#live?.way === 'far' && this.#roads.size === 1 && !this.#claim) this.#open(this.#near());
  }

  /** The computer has proved itself. The device says who it is, and what it wants to see. */
  #met(road: Road, version: number): void {
    if (road === this.#live) this.#lose(road, 'starting');
    if (!this.#roads.has(road)) return;
    const { app, lang } = this.#options;
    road.send('open', { v: version, caps: [], app, lang, id: this.#id, n: this.#attempt });
    if (!this.#claim) return this.#tell(road);
    // A code works once, so it goes to the computer on one road only.
    this.#keepOnly(road);
    this.#verdict = undefined;
    road.send('claim', this.#claim);
  }

  #tell(road: Road): void {
    if (this.#view) road.send('view', this.#view);
    if (this.#front !== undefined) road.send('front', { on: this.#front });
  }

  /** To every road on which the computer may accept this device, or the one it takes would show something old. */
  #share(name: 'view' | 'front', fields: object): void {
    for (const road of [...this.#roads]) road.send(name, fields);
  }

  #event(road: Road, name: string, body: Uint8Array): void {
    if (name === 'stranger' || name === 'removed') {
      if (!this.#claim) return this.#refuse(road, name);
      this.#verdict = name;
      return;
    }
    if (name === 'claim') return this.#claimed(road, readFields(body).ok === true);
    // Only this side knows whether there is a channel.
    if (name === 'up' || name === 'down') return;
    if (!road.ready && name !== 'hello') return;
    const event = { ...readFields(body), t: name };
    if (road === this.#live) return this.#emit({ t: 'event', event });
    if (road === this.#spare?.road) {
      this.#spare.events.push(event);
      if (this.#spare.events.length > SPARE.events) this.#forget(road);
      return;
    }
    road.accept();
    if (!this.#live) return this.#adopt(road, [event]);
    this.#keepOnly(this.#live, road);
    this.#spare = { road, events: [event], left: SPARE.ticks };
    this.#move();
  }

  #claimed(road: Road, ok: boolean): void {
    if (!this.#claim) return;
    this.#claim = undefined;
    if (ok) this.#tell(road);
    else this.#refuse(road, this.#verdict ?? 'stranger');
  }

  #refuse(road: Road, why: 'stranger' | 'removed'): void {
    if (why === 'stranger' && this.#live && road !== this.#live) return this.#forget(road);
    this.#refused = why;
    this.#stop();
    this.#say({ t: 'down', why });
  }

  #forget(road: Road): void {
    if (this.#spare?.road === road) this.#spare = undefined;
    this.#roads.delete(road);
    road.close();
  }

  #adopt(road: Road, events: readonly Record<string, unknown>[]): void {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#live = road;
    this.#liveTicks = 0;
    this.#keepOnly(road);
    // Before any request: from here on the computer takes nothing that was written on an earlier road.
    road.send('use');
    if (this.#live !== road) return; // A socket can fail while it takes this.
    this.#say({ t: 'up', way: road.way });
    for (const event of events) if (this.#live === road) this.#emit({ t: 'event', event });
  }

  /** To the local network, once no request is in flight that would lose its answer. */
  #move(): void {
    const spare = this.#spare;
    if (!spare || !this.#live || this.#live.busy) return;
    this.#adopt(spare.road, spare.events);
  }

  #lost(road: Road): void {
    if (!road.away) this.#roads.delete(road);
    if (road === this.#spare?.road) this.#spare = undefined;
    if (road === this.#live) return this.#lose(road, road.away ? 'away' : 'starting');
    if (this.#live) return;
    if (road.why) this.#whys.push([road.way, road.why]);
    this.#settle();
  }

  /** The channel in use is over. Its road may go on, with a new channel or waiting for the computer. */
  #lose(road: Road, why: Down): void {
    this.#live = undefined;
    const spare = this.#spare;
    if (spare) return this.#adopt(spare.road, spare.events);
    this.#keepOnly(road);
    this.#dialLater();
    this.#say({ t: 'down', why });
  }

  /** An attempt has failed when nothing is under way any more. */
  #settle(): void {
    if (!this.#on || this.#refused || this.#retry !== undefined || this.#trying) return;
    this.#dialLater();
    this.#say({ t: 'down', why: this.#why() });
  }

  get #trying(): boolean {
    return [...this.#roads].some((road) => !road.away);
  }

  /** `starting` comes from the computer itself, once it has proved who it is. The room knows more than a local address, where another computer may live by now. */
  #why(): Down {
    const said = (way: Way) => this.#whys.find(([from]) => from === way)?.[1];
    if (this.#whys.some(([, why]) => why === 'starting')) return 'starting';
    return said('far') ?? said('near') ?? (farUrl(this.#reach, this.#options.link.room) ? 'net' : 'away');
  }

  #dialLater(): void {
    clearTimeout(this.#retry);
    const wait = Math.min(RETRY.max, RETRY.min * 2 ** Math.min(this.#tries, 10));
    this.#tries += 1;
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      // A road that waited for the computer may have got further meanwhile.
      if (!this.#trying) this.#dial();
    }, Math.max(RETRY.min, wait * (0.5 + Math.random() / 2)));
  }

  #tick(): void {
    this.#ticker = setTimeout(() => this.#tick(), TICK_MS);
    const now = Date.now();
    const late = now - this.#tickedAt > TICK_MS + LATE_MS;
    this.#tickedAt = now;
    if (late) return this.#roads.forEach((road) => road.thaw());
    const front = this.#front !== false;
    for (const road of [...this.#roads]) road.tick(front);
    if (this.#spare && (this.#spare.left -= 1) <= 0) this.#forget(this.#spare.road);
    if (!this.#live) return;
    this.#liveTicks += 1;
    if (this.#liveTicks === STEADY) this.#tries = 0;
    if (front && (this.#liveTicks === HOME.first || this.#liveTicks % HOME.every === 0)) this.#home();
  }

  #say(state: Exclude<ChannelEvent, { t: 'event' }>): void {
    const { t, how } = 'way' in state ? { t: state.t, how: state.way } : { t: state.t, how: state.why };
    const said = this.#said;
    if (said?.t === t && how === ('way' in said ? said.way : said.why)) return;
    this.#said = state;
    this.#emit(state);
  }

  #emit(e: ChannelEvent): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(e);
      } catch (error) {
        // A mistake in the page must not look like one of the computer. The host reports it as uncaught.
        setTimeout(() => { throw error; }, 0);
      }
    }
  }
}

/** The secret of the two long-term keys never changes, and a shell answers only thirty questions a minute. */
function askOnce(self: StaticKey, computer: Uint8Array): StaticKey {
  let shared: Promise<Uint8Array> | undefined;
  return {
    pub: self.pub,
    dh: (pub) => {
      if (!pub.every((byte, index) => byte === computer[index])) return self.dh(pub);
      return (shared ??= askKey(self, computer).catch((error: unknown) => {
        shared = undefined;
        throw error;
      }));
    },
  };
}
