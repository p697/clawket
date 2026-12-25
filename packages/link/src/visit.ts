import { EMPTY, fromJson, toJson } from './bytes';
import type { Reply, WireCode } from './channel';
import { toBase64Url } from './dh';
import { LinkError, codeOf } from './errors';
import type { Greeting } from './hello';
import { FRONT_MS } from './limits';
import { Stream, type Pipe } from './stream';
import { readFields, type Claim, type Message, type Way } from './wire';

export type Answer = Extract<Reply, { ok: true }> | { ok: false; code: WireCode; error?: unknown };

/** What a device said about itself. For diagnosis only. */
export interface About {
  v: number;
  caps: string[];
  app: string;
  lang: string;
}

/** `id` belongs to one tab or one run of an app. `n` rises whenever that connects, and what it tries together shares it. */
export interface Place {
  id: string;
  n: number;
}

/** One channel of a recognised device. A device can have several at once, on both ways. */
export interface Peer {
  /** The device's public key, base64url. */
  readonly key: string;
  readonly way: Way;
  readonly about: About;
  /** Does nothing after `leave`. Throws `too_large` for an event the device would refuse. */
  send(event: { t: string }): void;
}

/** What the engine does for its devices. Nothing is called before a device has proved that it is there now. */
export interface Desk {
  standing(key: string): 'device' | 'removed' | 'unknown';
  /** True once the code was good and `key` is stored, so that `standing` says `device`. */
  claim(key: string, claim: Claim): Promise<boolean>;
  /** The device waits for a `hello`, as the first event. */
  join(peer: Peer): void;
  leave(peer: Peer): void;
  view(peer: Peer, key?: string): void;
  /** Whether the device is on screen. Turns false by itself when its pings stop. */
  front(peer: Peer, on: boolean): void;
  /**
   * A rejection is answered with `failed`, which means that nobody knows what happened. It has to
   * settle: until then it takes one of the places of its device, on whatever line that comes back.
   */
  request(peer: Peer, name: string, params: unknown): Promise<Answer>;
}

export interface VisitUse {
  readonly desk: Desk;
  readonly way: Way;
  readonly pipe: Pipe;
  /** Gzip. Without it nothing is packed. */
  pack?(body: Uint8Array): Uint8Array;
  recognised(): void;
  /** The device has changed over to this channel. */
  used(): void;
  /** Takes a place for one more request of this device. Returns what frees it, or nothing when all are taken. */
  begin(): (() => void) | undefined;
  wrongCode(): void;
  ended(): void;
}

/** Below this, packing costs more than it saves. */
const PACK_BYTES = 2000;
const text = (value: unknown, most: number): string => (typeof value === 'string' ? value.trim().slice(0, most) : '');

/** One finished handshake with a device, seen from the computer: stranger at first, then perhaps a peer. */
export class Visit implements Peer {
  readonly key: string;
  readonly way: Way;
  readonly stream: Stream;
  readonly #use: VisitUse;
  #about?: About;
  #place?: Place;
  #recognised = false;
  #joined = false;
  #claiming = false;
  /** What the device last said, and what the desk was told. */
  #wantsFront = false;
  #inFront = false;
  #frontTimer?: ReturnType<typeof setTimeout>;

  constructor({ device, tx, rx }: Greeting, use: VisitUse) {
    this.key = toBase64Url(device);
    this.way = use.way;
    this.#use = use;
    this.stream = new Stream({
      side: 'computer', pipe: use.pipe, tx, rx, onMessage: (message) => this.#message(message), onEnd: () => use.ended(),
    });
  }

  get recognised(): boolean {
    return this.#recognised;
  }

  get about(): About {
    return this.#about ?? { v: 0, caps: [], app: '', lang: '' };
  }

  get place(): Place | undefined {
    return this.#place;
  }

  /** Right after the first frame: a stored device is no longer held to the limits of a stranger. */
  recognise(): boolean {
    if (!this.#recognised && !this.stream.ended && this.#use.desk.standing(this.key) === 'device') {
      this.stream.recognise();
      this.#recognised = true;
      this.#use.recognised();
    }
    return this.#recognised;
  }

  send({ t, ...fields }: { t: string }): void {
    this.#say(t, fields);
  }

  #say(t: string, fields: object): void {
    if (this.stream.ended) return;
    const { packed, body } = this.#pack(toJson(fields));
    this.stream.send({ t, ...packed }, body);
  }

  /** The owner removed this device. Nothing that still waits for it may go out. */
  dismiss(): void {
    this.stream.last({ t: 'removed' });
  }

  leave(): void {
    clearTimeout(this.#frontTimer);
    this.stream.close();
    if (!this.#joined) return;
    this.#joined = false;
    this.#use.desk.leave(this);
  }

  #message({ head, body }: Message): void {
    if (!this.#about) {
      if (!('t' in head) || head.t !== 'open') throw new LinkError('bad_message');
      const fields = readFields(body);
      this.#about = readAbout(fields);
      this.#place = readPlace(fields);
      return this.#received();
    }
    if ('a' in head) throw new LinkError('bad_message');
    if ('t' in head && head.t === 'claim') {
      return void this.#claim(readClaim(body)).catch(() => this.#use.ended());
    }
    if (!this.#recognised) return;
    if ('q' in head) return void this.#work(head.q, head.c, body);
    if (head.t === 'ping') {
      const { n } = readFields(body);
      this.#say('pong', typeof n === 'number' ? { n } : {});
      this.#seen();
    } else if (head.t === 'view') {
      const { key } = readFields(body);
      this.#use.desk.view(this, typeof key === 'string' ? key : undefined);
    } else if (head.t === 'front') {
      this.#wantsFront = readFields(body).on === true;
      this.#seen();
    } else if (head.t === 'use') this.#use.used();
  }

  /** The device has said who it is. One that has a code sends it now, whatever it hears. */
  #received(): void {
    if (this.recognise()) return this.#join();
    this.#say(this.#use.desk.standing(this.key) === 'removed' ? 'removed' : 'stranger', {});
  }

  #join(): void {
    if (this.#joined || this.stream.ended) return;
    this.#joined = true;
    this.#use.desk.join(this);
  }

  async #claim(claim: Claim | undefined): Promise<void> {
    if (this.#claiming) return this.#use.ended();
    this.#claiming = true;
    let good = false;
    try {
      good = claim !== undefined && await this.#use.desk.claim(this.key, claim);
    } catch {
      // The code was not accepted, and the reason is not for the device.
    }
    this.#claiming = false;
    if (this.stream.ended) return;
    // What counts is that the device is stored now. A code works once, and when its answer was lost
    // the device shows it again, on a line where it is known or while another line lets it in.
    const ok = this.recognise();
    this.#say('claim', { ok });
    if (ok) this.#join();
    if (!good) this.#use.wrongCode();
  }

  async #work(q: number, name: string, body: Uint8Array): Promise<void> {
    const done = this.#use.begin();
    if (!done) return this.#answer(q, { ok: false, code: 'busy' });
    let params: unknown;
    try {
      params = body.length > 0 ? fromJson(body) : undefined;
    } catch {
      done();
      return this.#use.ended();
    }
    let answer: Answer;
    try {
      answer = await this.#use.desk.request(this, name, params);
    } catch {
      answer = { ok: false, code: 'failed' };
    }
    done();
    this.#answer(q, answer);
  }

  #answer(a: number, answer: Answer): void {
    if (this.stream.ended) return;
    try {
      if (!answer.ok) {
        this.stream.send({ a, ok: 0 }, toJson({ code: answer.code, error: answer.error }));
      } else if (answer.data) {
        const { data, mime: m, name: n, size: s } = answer;
        this.stream.send({ a, ok: 1, m, n, s }, data);
      } else {
        const { packed, body } = this.#pack(answer.json === undefined ? EMPTY : toJson(answer.json));
        this.stream.send({ a, ok: 1, ...packed }, body);
      }
    } catch (error) {
      this.stream.send({ a, ok: 0 }, toJson({ code: codeOf(error, 'broken') === 'too_large' ? 'too_large' : 'failed' }));
    }
  }

  #pack(body: Uint8Array): { packed: { z?: 1 }; body: Uint8Array } {
    if (!this.#use.pack || body.length < PACK_BYTES) return { packed: {}, body };
    return { packed: { z: 1 }, body: this.#use.pack(body) };
  }

  /** A sign of the device itself. A phone in a pocket is frozen and sends none, and then wants its notifications. */
  #seen(): void {
    clearTimeout(this.#frontTimer);
    if (this.#wantsFront) this.#frontTimer = setTimeout(() => this.#show(false), FRONT_MS);
    this.#show(this.#wantsFront);
  }

  #show(on: boolean): void {
    if (on === this.#inFront) return;
    this.#inFront = on;
    this.#use.desk.front(this, on);
  }
}

function readAbout({ v, caps, app, lang }: Record<string, unknown>): About {
  return {
    v: Number.isSafeInteger(v) ? (v as number) : 0,
    caps: Array.isArray(caps) ? caps.filter((cap): cap is string => typeof cap === 'string').slice(0, 32) : [],
    app: text(app, 64),
    lang: text(lang, 32),
  };
}

function readPlace({ id, n }: Record<string, unknown>): Place | undefined {
  const known = text(id, 64);
  return known && Number.isSafeInteger(n) ? { id: known, n: n as number } : undefined;
}

function readClaim(body: Uint8Array): Claim | undefined {
  const fields = readFields(body);
  const [code, name, kind] = [text(fields.code, 64), text(fields.name, 64), text(fields.kind, 16)];
  return code && name && kind ? { code, name, kind } : undefined;
}
