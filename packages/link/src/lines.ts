import type { StaticKey } from './dh';
import { LinkError, codeOf } from './errors';
import { VERSIONS, answerHello, type Greeting } from './hello';
import { HANDSHAKES, LINES, REQUESTS, STRANGER, WRONG_CODES } from './limits';
import type { Pipe } from './stream';
import { Visit, type Desk, type Place } from './visit';
import { FRAME, type Hint, type Way } from './wire';

/**
 * One connection of a device as the engine holds it: a socket on the local network, or a number in
 * the room. Whoever holds it finds out when it is dead and calls `Line.close`: the relay in the
 * room, and on the local network the engine with TCP keep-alive, which the system of a frozen
 * phone still answers. A WebSocket ping would need the app.
 */
export interface Door extends Pipe {
  readonly way: Way;
  /** To the device, outside the encryption. */
  hint(hint: Hint): void;
  /** The device is recognised, so the room gives it a lasting place. May be said again. */
  keep(): void;
  /** Ends the connection. Called at most once, and never after `Line.close`. */
  close(): void;
}

export interface LinesOptions {
  self: StaticKey;
  room: string;
  desk: Desk;
  /** Gzip, for what is worth packing. */
  pack?(body: Uint8Array): Uint8Array;
}

/**
 * Every line of a computer, on both ways. Strangers have places of their own, so however many
 * knock, a device in use never notices, and one that comes back finds a place.
 */
export class Lines {
  readonly #options: LinesOptions;
  /** In the order in which they came. */
  readonly #lines = new Set<Line>();
  #heard = 0;
  #computing = 0;
  readonly #queue: (() => void)[] = [];
  /** Requests under way, by device. One goes on when its line has ended. */
  readonly #working = new Map<string, number>();

  constructor(options: LinesOptions) {
    this.#options = options;
  }

  open(door: Door): Line {
    const line: Line = new Line(door, this.#options, {
      heard: () => (this.#heard += 1),
      recognised: () => this.#trim(true, LINES.recognised, (one) => one.key),
      used: () => this.#used(line),
      begin: (key) => this.#begin(key),
      closed: () => void this.#lines.delete(line),
      compute: (run) => this.#compute(run),
    });
    this.#lines.add(line);
    this.#trim(false, LINES.unrecognised, (one) => one.way);
    // In the room the relay says this, which knows when a computer is there.
    if (door.way === 'near') door.hint({ t: 'here' });
    return line;
  }

  /** After the engine has forgotten `key`: tells the device, on every line it has, and ends them. */
  remove(key: string): void {
    for (const line of [...this.#lines]) if (line.key === key) line.dismiss();
  }

  close(): void {
    for (const line of [...this.#lines]) line.end();
  }

  /**
   * Over the limit, whoever holds the most places gives one up: the device with the most lines,
   * or the way with the most strangers. There it is the one that has been quiet for longest.
   */
  #trim(recognised: boolean, most: number, holder: (line: Line) => string | undefined): void {
    const lines = [...this.#lines].filter((line) => line.recognised === recognised);
    if (lines.length <= most) return;
    const held = new Map<string | undefined, number>();
    for (const line of lines) held.set(holder(line), (held.get(holder(line)) ?? 0) + 1);
    const largest = Math.max(...held.values());
    lines.filter((line) => held.get(holder(line)) === largest).reduce((one, other) => (other.heard < one.heard ? other : one)).end();
  }

  /**
   * A device uses one line at a time. It has left those it opened earlier or together with this
   * one, but whoever carries the bytes need not say so, and could deliver a day later what the
   * device wrote there and has given up. A newer one stays, because `line` may only have been slow.
   */
  #used(line: Line): void {
    const { key, place } = line;
    if (!place) return;
    for (const one of [...this.#lines]) {
      if (one !== line && one.key === key && one.place?.id === place.id && one.place.n <= place.n) one.end();
    }
  }

  #begin(key: string): (() => void) | undefined {
    const working = this.#working.get(key) ?? 0;
    if (working >= REQUESTS) return undefined;
    this.#working.set(key, working + 1);
    return () => {
      const left = this.#working.get(key)! - 1;
      if (left > 0) this.#working.set(key, left);
      else this.#working.delete(key);
    };
  }

  async #compute<T>(run: () => Promise<T>): Promise<T> {
    if (this.#computing >= HANDSHAKES) await new Promise<void>((turn) => this.#queue.push(turn));
    else this.#computing += 1;
    try {
      return await run();
    } finally {
      // The place goes straight to the next one, or is free.
      const next = this.#queue.shift();
      if (next) next();
      else this.#computing -= 1;
    }
  }
}

interface LineUse {
  heard(): number;
  recognised(): void;
  used(): void;
  begin(key: string): (() => void) | undefined;
  closed(): void;
  compute<T>(run: () => Promise<T>): Promise<T>;
}

/** One connection. It carries a channel in use, and beside it at most one new handshake. */
export class Line {
  readonly way: Way;
  /** Larger is later. No clock, because clocks are set. */
  heard: number;
  readonly #door: Door;
  readonly #options: LinesOptions;
  readonly #use: LineUse;
  #closed = false;
  #visit?: Visit;
  #next?: Visit;
  #hellos = 0;
  /** Data from somebody who is not recognised, whether or not it opens. */
  #strange = 0;
  #wrongCodes = 0;
  /** One hello after the other, so that the last one wins. */
  #greeting: Promise<void> = Promise.resolve();
  /** Asked for a new hello, and none has come yet. */
  #asked = false;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(door: Door, options: LinesOptions, use: LineUse) {
    this.way = door.way;
    this.#door = door;
    this.#options = options;
    this.#use = use;
    this.heard = use.heard();
    this.#later(() => { if (!this.recognised) this.end(); });
  }

  get recognised(): boolean {
    return this.#visit?.recognised === true;
  }

  /** The device of the channel in use. */
  get key(): string | undefined {
    return this.#visit?.key;
  }

  get place(): Place | undefined {
    return this.#visit?.place;
  }

  /** Takes one binary frame as it came. */
  frame(frame: Uint8Array): void {
    if (this.#closed) return;
    if (frame[0] === FRAME.hello) this.#hello(new Uint8Array(frame));
    else if (frame[0] === FRAME.data) this.#data(frame);
    else if (!this.recognised) this.end();
  }

  /** The connection is gone. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#use.closed();
    this.#next?.leave();
    this.#visit?.leave();
  }

  end(): void {
    if (this.#closed) return;
    this.close();
    this.#door.close();
  }

  dismiss(): void {
    this.#visit?.dismiss();
    this.end();
  }

  /**
   * A hello can be a replay, and anybody may send one here. So it only ever adds a handshake
   * beside the channel in use, and too many of them end a line only when it has no such channel.
   */
  #hello(frame: Uint8Array): void {
    // The bytes of a stranger count for its line, and a second channel would start the count again.
    if (this.#visit && !this.recognised) return this.end();
    if (this.#hellos >= STRANGER.hellos) return this.recognised ? undefined : this.end();
    this.#hellos += 1;
    this.#asked = false;
    this.#later(() => { this.#hellos -= 1; });
    this.#greeting = this.#greeting.then(() => this.#greet(frame)).catch(() => this.end());
  }

  async #greet(frame: Uint8Array): Promise<void> {
    if (this.#closed) return;
    const { self, room, desk, pack } = this.#options;
    let greeting: Greeting;
    try {
      greeting = await this.#use.compute(() => {
        // Lines that are gone by the time it is their turn must not hold up the others.
        if (this.#closed) throw new LinkError('broken');
        return answerHello(frame, { self, room, caps: [] });
      });
    } catch (error) {
      if (this.#closed) return;
      if (codeOf(error, 'broken') === 'bad_version') this.#door.hint({ t: 'version', ...VERSIONS });
      else if (!this.recognised) this.end();
      return;
    }
    if (this.#closed) return;
    const visit: Visit = new Visit(greeting, {
      desk, way: this.way, pipe: this.#door, ...(pack ? { pack } : {}),
      recognised: () => {
        // First, or the newest line could be the quietest one.
        this.heard = this.#use.heard();
        this.#door.keep();
        this.#use.recognised();
      },
      used: () => this.#use.used(),
      begin: () => this.#use.begin(visit.key),
      wrongCode: () => { if ((this.#wrongCodes += 1) >= WRONG_CODES) this.end(); },
      ended: () => this.#ended(visit),
    });
    this.#next?.leave();
    this.#next = visit;
    this.#later(() => { if (this.#next === visit) this.#forgetNext(); });
    this.#door.send(greeting.frame);
  }

  #data(frame: Uint8Array): void {
    if (!this.recognised && (this.#strange += frame.length) > STRANGER.bytes) return this.end();
    const next = this.#next;
    const met = next?.stream.confirm(frame) ?? 'no';
    if (next && met === 'yes') return this.#change(next);
    if (met === 'ended') return;
    if (this.#visit) {
      this.#visit.stream.take(frame);
      if (this.recognised) this.heard = this.#use.heard();
    } else if (!next && !this.#asked) {
      // This side has no channel here, perhaps because it has just started.
      this.#asked = true;
      this.#door.hint({ t: 'again' });
    }
  }

  /** The new channel has proved that its device is there now, and takes the place of the old one. */
  #change(next: Visit): void {
    this.#next = undefined;
    const before = this.#visit;
    const was = this.recognised;
    this.#visit = next;
    if (!next.recognise() && was) {
      // Somebody else, on the line of a device in use.
      this.#visit = before;
      return next.leave();
    }
    before?.leave();
  }

  #forgetNext(): void {
    this.#next?.leave();
    this.#next = undefined;
  }

  /** A channel broke a rule. The device starts over on a new connection. */
  #ended(visit: Visit): void {
    if (visit === this.#next) {
      this.#forgetNext();
      if (!this.recognised) this.end();
    } else if (visit === this.#visit) this.end();
  }

  #later(run: () => void): void {
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      run();
    }, STRANGER.ms);
    this.#timers.add(timer);
  }
}
