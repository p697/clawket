import { EMPTY, join, view } from './bytes';
import { LinkError, codeOf, type LinkErrorCode } from './errors';
import { gunzip } from './gunzip';
import {
  FRAME_BYTES, PARTIAL_BYTES, PARTIAL_MESSAGES, PIECE_BYTES, STRANGER, TO_DEVICE_BYTES, TO_ENGINE_BYTES, UNPACK_TIMES,
} from './limits';
import type { Cipher } from './noise';
import { FRAME, packMessage, readMessage, type Head, type Message } from './wire';

/** Above this many bytes in the socket, frames wait here, where a small message can still pass a large one. */
const SOCKET_BYTES = 400_000;
const SOCKET_POLL_MS = 12;
/** A message with a new number and `u8 last | u32be id` in front of every piece. */
const PIECE_HEAD = 5;

/** The socket under a stream. */
export interface Pipe {
  send(frame: Uint8Array): void;
  /** Bytes the socket took and has not sent yet. */
  waiting(): number;
}

/** `written` turns true with the last piece. Until then the other side cannot have acted on the message. */
export interface Sending {
  readonly written: boolean;
}

export interface StreamOptions {
  /** Which end this is. Only a computer waits for proof and for recognition; the limits differ by direction. */
  side: 'device' | 'computer';
  pipe: Pipe;
  tx: Cipher;
  rx: Cipher;
  onMessage(message: Message): void;
  /** Called once when the stream ends itself. After `close()` it is not called. */
  onEnd(why: LinkErrorCode): void;
}

interface Outgoing {
  id: number;
  data: Uint8Array;
  at: number;
  event: boolean;
  written: boolean;
}

/**
 * Messages over one finished handshake. Large ones are cut into pieces that take turns, so a
 * picture never holds up a reply. What needs more than one frame can therefore be passed by
 * anything sent later, also an answer by a newer event. The rest keeps its order, and events
 * always keep theirs. Every violation ends the stream: there is no state to go on from.
 */
export class Stream {
  readonly #options: StreamOptions;
  readonly #receiveLimit: number;
  readonly #sendLimit: number;
  /** One frame has opened, so the other side is there now. */
  #confirmed = false;
  #recognised: boolean;
  #ended = false;

  #turns: Outgoing[] = [];
  /** The event of which a part is out. The events after it wait, or a short one would pass a long one. */
  #event?: Outgoing;
  #nextId = 1;
  #queuedBytes = 0;
  #openCount = 0;
  #openBytes = 0;
  #timer?: ReturnType<typeof setTimeout>;

  #partials = new Map<number, Incoming>();
  #partialBytes = 0;
  #strangerBytes = 0;
  #undelivered = 0;
  #delivery: Promise<void> = Promise.resolve();

  constructor(options: StreamOptions) {
    const device = options.side === 'device';
    this.#options = options;
    this.#recognised = device;
    this.#receiveLimit = device ? TO_DEVICE_BYTES : TO_ENGINE_BYTES;
    this.#sendLimit = device ? TO_ENGINE_BYTES : TO_DEVICE_BYTES;
  }

  get ended(): boolean {
    return this.#ended;
  }

  /**
   * `yes` when `frame` is this stream's first one. To a computer that proves that the device is
   * there now and its hello was no replay. `no` leaves everything as it was: a computer offers the
   * frame to the channel still in use, a device drops what was sent on the channel before.
   * `ended` when the frame is this stream's and broke a rule: `onEnd` has been called, and the
   * channel in use stays.
   */
  confirm(frame: Uint8Array): 'yes' | 'no' | 'ended' {
    if (this.#ended || this.#confirmed) return 'no';
    const plain = this.#open(frame);
    if (!plain) return 'no';
    this.#confirmed = true;
    this.#count(frame);
    this.#accept(plain);
    return this.#ended ? 'ended' : 'yes';
  }

  /** Computer only, after `confirm`: the key is a stored device, or it has claimed a valid code. */
  recognise(): void {
    if (!this.#confirmed) throw new LinkError('unconfirmed');
    this.#recognised = true;
  }

  /** Takes one data frame as it came from the socket. */
  take(frame: Uint8Array): void {
    if (this.#ended) return;
    if (!this.#confirmed) {
      if (this.confirm(frame) === 'no') this.#end('bad_frame');
      return;
    }
    this.#count(frame);
    if (this.#ended) return;
    const plain = this.#open(frame);
    if (plain) this.#accept(plain);
    else this.#end('bad_frame');
  }

  /** Throws `too_large` for a message the other side would refuse. After the end nothing is written. */
  send(head: Head, body: Uint8Array = EMPTY): Sending {
    if (!this.#confirmed && this.#options.side === 'computer') throw new LinkError('unconfirmed');
    const data = packMessage(head, body);
    if (data.length > this.#sendLimit) throw new LinkError('too_large');
    const item: Outgoing = { id: this.#nextId, data, at: 0, event: 't' in head, written: false };
    if (this.#ended) return item;
    if (this.#queuedBytes + data.length > PARTIAL_BYTES) {
      this.#end('slow');
      return item;
    }
    this.#nextId = (this.#nextId + 1) >>> 0;
    this.#queuedBytes += data.length;
    this.#turns.push(item);
    this.#pump();
    return item;
  }

  /** When everything that has arrived so far was handed on. */
  delivered(): Promise<void> {
    return this.#delivery;
  }

  /** Sends this at once in place of everything that still waits, and ends the stream. */
  last(head: Head): void {
    if (this.#ended || !this.#confirmed) return this.close();
    this.#write({ id: this.#nextId, data: packMessage(head, EMPTY), at: 0, event: true, written: false });
    this.close();
  }

  close(): void {
    if (this.#ended) return;
    this.#ended = true;
    clearTimeout(this.#timer);
    this.#turns = [];
    this.#event = undefined;
    this.#partials.clear();
  }

  #end(why: LinkErrorCode): void {
    if (this.#ended) return;
    this.close();
    this.#options.onEnd(why);
  }

  #pump(): void {
    while (!this.#ended && this.#timer === undefined) {
      const index = this.#next();
      if (index < 0) return;
      if (this.#options.pipe.waiting() > SOCKET_BYTES) {
        this.#timer = setTimeout(() => {
          this.#timer = undefined;
          this.#pump();
        }, SOCKET_POLL_MS);
        return;
      }
      this.#write(this.#turns.splice(index, 1)[0]!);
    }
  }

  /** The first message that may send a frame now. What has begun goes to the back, the rest stands in its order. */
  #next(): number {
    let event = this.#event;
    return this.#turns.findIndex((item) => {
      if (item.event) event ??= item;
      if (item.event && item !== event) return false;
      // The receiver refuses a 17th partial message and more than 64 MB of them, so no more are begun.
      return item.at > 0 || item.data.length <= PIECE_BYTES
        || (this.#openCount < PARTIAL_MESSAGES && this.#openBytes + item.data.length <= PARTIAL_BYTES);
    });
  }

  #write(item: Outgoing): void {
    const end = Math.min(item.data.length, item.at + PIECE_BYTES);
    const last = end === item.data.length;
    const plain = new Uint8Array(PIECE_HEAD + end - item.at);
    plain[0] = last ? 1 : 0;
    view(plain).setUint32(1, item.id);
    plain.set(item.data.subarray(item.at, end), PIECE_HEAD);
    this.#queuedBytes -= end - item.at;
    if (item.at === 0 && !last) {
      this.#openCount += 1;
      this.#openBytes += item.data.length;
    }
    if (item.at > 0 && last) {
      this.#openCount -= 1;
      this.#openBytes -= item.data.length;
    }
    item.at = end;
    if (!last) this.#turns.push(item);
    if (item.event) this.#event = last ? undefined : item;
    const frame = join([new Uint8Array([FRAME.data]), this.#options.tx.seal(plain)]);
    try {
      this.#options.pipe.send(frame);
    } catch {
      this.#end('broken');
      return;
    }
    item.written = last;
  }

  #open(frame: Uint8Array): Uint8Array | undefined {
    if (frame[0] !== FRAME.data || frame.length > FRAME_BYTES) return undefined;
    try {
      return this.#options.rx.open(frame.subarray(1));
    } catch {
      return undefined;
    }
  }

  #count(frame: Uint8Array): void {
    if (this.#recognised) return;
    this.#strangerBytes += frame.length;
    if (this.#strangerBytes > STRANGER.bytes) this.#end('limited');
  }

  #accept(plain: Uint8Array): void {
    if (this.#ended) return;
    const last = plain[0] === 1;
    const piece = plain.subarray(PIECE_HEAD);
    // An empty piece that is not the last would cost nothing and could go on for ever.
    if (plain.length < PIECE_HEAD || plain[0]! > 1 || piece.length > PIECE_BYTES || (!last && piece.length === 0)) {
      return this.#end('bad_frame');
    }
    const id = view(plain).getUint32(1);
    const begun = this.#partials.get(id);
    if ((begun?.size ?? 0) + piece.length > this.#receiveLimit) return this.#end('too_large');
    if (last) {
      if (!begun) return this.#deliver(piece);
      this.#partials.delete(id);
      this.#partialBytes -= begun.size;
      begun.add(piece);
      return this.#deliver(begun.bytes());
    }
    if (!begun && this.#partials.size >= PARTIAL_MESSAGES) return this.#end('limited');
    if (this.#partialBytes + piece.length > PARTIAL_BYTES) return this.#end('limited');
    this.#partialBytes += piece.length;
    const partial = begun ?? new Incoming();
    partial.add(piece);
    this.#partials.set(id, partial);
  }

  /** One after the other, because unpacking takes time and an event must not pass the one before it. */
  #deliver(data: Uint8Array): void {
    let message: Message;
    try {
      message = readMessage(data);
    } catch (error) {
      return this.#end(codeOf(error, 'bad_message'));
    }
    this.#undelivered += data.length;
    if (this.#undelivered > PARTIAL_BYTES) return this.#end('limited');
    this.#delivery = this.#delivery.then(async () => {
      if (this.#ended) return;
      const { head } = message;
      const packed = 'z' in head && head.z === 1;
      const limit = (this.#recognised ? this.#receiveLimit : STRANGER.bytes) * UNPACK_TIMES;
      const body = packed ? await gunzip(message.body, limit) : message.body;
      this.#undelivered -= data.length;
      // The stream may have ended while the body was unpacked.
      if (!this.#ended) this.#options.onMessage({ head, body });
    }).catch((error: unknown) => this.#end(codeOf(error, 'broken')));
  }
}

/**
 * A message on its way in. Its pieces fill blocks of one size, so tiny pieces cost no more than
 * large ones, and what is held is what arrived, not the double of it.
 */
class Incoming {
  readonly #blocks: Uint8Array[] = [];
  size = 0;

  add(piece: Uint8Array): void {
    for (let from = 0; from < piece.length;) {
      const at = this.size % PIECE_BYTES;
      if (at === 0) this.#blocks.push(new Uint8Array(PIECE_BYTES));
      const part = piece.subarray(from, from + PIECE_BYTES - at);
      this.#blocks[this.#blocks.length - 1]!.set(part, at);
      this.size += part.length;
      from += part.length;
    }
  }

  bytes(): Uint8Array {
    const whole = new Uint8Array(this.size);
    this.#blocks.forEach((block, index) => {
      const at = index * PIECE_BYTES;
      whole.set(block.subarray(0, this.size - at), at);
    });
    return whole;
  }
}
