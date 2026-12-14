// Shared by Clawket on the phone, desktop and web. No backend credentials
// or API selectors travel in a pairing ticket. The rendezvous only sees a
// domain-separated digest, ephemeral socket roles and opaque binary frames.
import nacl from 'tweetnacl';
import { deviceOrigin, webOrigin } from './origins';

export { webOrigin };
export const authWindow = 90_000;
export const visitWindow = 30 * 60_000;
export const phoneWindow = 12 * 60 * 60_000;
export const payloadLimit = 8 * 1024 * 1024;
export type Lane = 'computer' | 'visit' | 'enroll' | 'phone';
type Side = 'desk' | 'guest';
export type Packet = Record<string, unknown>;
const symbols = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const encoder = new TextEncoder();

const other = (side: Side): Side => (side === 'desk' ? 'guest' : 'desk');

function random(length: number) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}
export function newKey(): string {
  return Array.from(random(32), (byte) => symbols[byte & 31]).join('');
}
export const isKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-HJ-NP-Z2-9]{32}$/.test(value);

export function ticket(lane: 'visit' | 'enroll', key: string) {
  if (!isKey(key)) throw Error('invalid_key');
  return (lane === 'visit' ? 'CKW1-' : 'CKP1-') + key.match(/.{4}/g)!.join('-');
}
export function parseTicket(value: string) {
  if (value.length > 64) return;
  const match = /^(CKW1|CKP1)-((?:[A-HJ-NP-Z2-9]{4}-){7}[A-HJ-NP-Z2-9]{4})$/.exec(value.trim().toUpperCase());
  if (!match) return;
  return {
    lane: match[1] === 'CKW1' ? ('visit' as const) : ('enroll' as const),
    key: match[2].replace(/-/g, ''),
  };
}
function derive(label: string, key: string, ...inputs: Uint8Array[]) {
  if (!isKey(key)) throw Error('invalid_key');
  const context = encoder.encode('clawket/web/1/' + label + '/' + key);
  const data = new Uint8Array(inputs.reduce((length, input) => length + input.length, context.length));
  data.set(context);
  let i = context.length;
  for (const input of inputs) {
    data.set(input, i);
    i += input.length;
  }
  return nacl.hash(data).slice(0, 32);
}
export function checkDigits(key: string): string {
  const n = new DataView(derive('compare', key).buffer).getUint32(0);
  return String(n % 1_000_000).padStart(6, '0');
}
export function address(key: string, lane: Lane) {
  return Array.from(derive(lane + '/address', key), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const isPacket = (value: unknown): value is Packet =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function counter(n: number) {
  if (!Number.isSafeInteger(n) || n <= 0 || n > 0xffffffff) throw Error('exhausted');
  const nonce = new Uint8Array(24);
  new DataView(nonce.buffer).setUint32(20, n);
  return nonce;
}

// Authenticate each ephemeral public key with the out-of-band 160-bit
// capability. Bind both fresh keys, the lane and direction to the traffic
// keys. A frame from an older connection cannot resume this one. Reliable,
// ordered WebSockets allow implicit, strictly increasing per-side nonces.
export class Cipher {
  private pair = nacl.box.keyPair.fromSecretKey(random(32));
  private outKey?: Uint8Array;
  private inKey?: Uint8Array;
  private written = 0;
  private read = 0;
  private started = false;

  constructor(
    private key: string,
    private lane: Lane,
    private side: Side,
  ) {}

  hello() {
    if (this.started) throw Error('already_started');
    this.started = true;
    const nonce = random(24);
    const box = nacl.secretbox(
      this.pair.publicKey,
      nonce,
      derive(this.lane + '/hello/' + this.side, this.key),
    );
    const frame = new Uint8Array(24 + box.length);
    frame.set(nonce);
    frame.set(box, 24);
    return frame;
  }

  accept(frame: Uint8Array) {
    const peer = other(this.side);
    if (!this.started || this.inKey || frame.length !== 72) throw Error('invalid_hello');
    const remote = nacl.secretbox.open(
      frame.subarray(24),
      frame.subarray(0, 24),
      derive(this.lane + '/hello/' + peer, this.key),
    );
    if (!remote) throw Error('bad_hello');
    const shared = nacl.scalarMult(this.pair.secretKey, remote);
    this.pair.secretKey.fill(0);
    if (nacl.verify(shared, new Uint8Array(32))) throw Error('invalid_public_key');
    const own = this.pair.publicKey;
    this.inKey = derive(this.lane + '/data/' + peer, this.key, shared, remote, own);
    this.outKey = derive(this.lane + '/data/' + this.side, this.key, shared, own, remote);
    shared.fill(0);
    this.key = '';
  }

  seal(packet: Packet) {
    if (!this.outKey) throw Error('not_ready');
    const data = encoder.encode(JSON.stringify(packet));
    if (data.length > payloadLimit) throw Error('frame_too_large');
    return nacl.secretbox(data, counter(++this.written), this.outKey);
  }

  open(frame: Uint8Array): Packet {
    if (!this.inKey || frame.length > payloadLimit + 16) throw Error('invalid_data');
    const plain = nacl.secretbox.open(frame, counter(++this.read), this.inKey);
    if (!plain) throw Error('invalid_data');
    const packet: unknown = JSON.parse(new TextDecoder().decode(plain));
    if (!isPacket(packet)) throw Error('invalid_payload');
    return packet;
  }

  clear() {
    this.pair.secretKey.fill(0);
    this.key = '';
    this.inKey?.fill(0);
    this.outKey?.fill(0);
    this.inKey = this.outKey = undefined;
  }
}

export type Link = { send(packet: Packet): void; close(): void };
type Callbacks = {
  waiting?(): void;
  ready(link: Link): void;
  message(packet: Packet): void;
  closed(reason: 'offline' | 'expired' | 'ended'): void;
};

// The endpoint is never taken from a QR code or an inbound message.
// A factory is injected by isolated tests. Normal callers use the published
// WebSocket origin. No outgoing operation is buffered or retried.
export function connectLink(
  key: string,
  lane: Lane,
  side: Side,
  callbacks: Callbacks,
  socketFactory: (path: string) => WebSocket = (path) =>
    new WebSocket(
      ((lane === 'visit' || lane === 'computer') && side === 'guest' ? webOrigin : deviceOrigin).replace(/^https:/, 'wss:') + path,
    ),
): Link {
  const cipher = new Cipher(key, lane, side);
  const path = '/wire/1/' + lane + '/' + side + '/' + address(key, lane);
  const socket = socketFactory(path);
  socket.binaryType = 'arraybuffer';
  let phase: 'wait' | 'handshake' | 'open' | 'closed' = 'wait';
  let keepalive: ReturnType<typeof setInterval> | undefined;
  let seen = Date.now();
  let timeout = setTimeout(() => end('offline'), 15_000);
  function end(reason: Parameters<Callbacks['closed']>[0]) {
    if (phase === 'closed') return;
    phase = 'closed';
    clearTimeout(timeout);
    clearInterval(keepalive);
    cipher.clear();
    try {
      socket.close();
    } catch {
      /* platform has already disposed the socket */
    }
    callbacks.closed(reason);
  }
  const link = {
    send(packet: Packet) {
      if (phase !== 'open' || socket.readyState !== 1) throw Error('disconnected');
      const data = cipher.seal(packet);
      try {
        socket.send(data);
      } catch {
        end('offline');
        throw Error('disconnected');
      }
    },
    close() {
      end('ended');
    },
  };
  socket.onopen = () => {
    // On native platforms the Upgrade may complete after close(). Never
    // let the retired socket occupy the next scan's room.
    if (phase === 'closed') {
      socket.onopen = null;
      try {
        socket.close();
      } catch {
        // Already closed by the native transport.
      }
      return;
    }
    if (phase !== 'wait') return;
    clearTimeout(timeout);
    seen = Date.now();
    timeout = setTimeout(
      () => end('expired'),
      (lane === 'phone' || lane === 'computer') && side === 'desk'
        ? phoneWindow
        : (lane === 'visit' && side === 'guest') || (lane === 'enroll' && side === 'desk')
          ? authWindow
          : 20_000,
    );
    keepalive = setInterval(() => {
      if (socket.readyState !== 1 || Date.now() - seen > 120_000) return end('offline');
      try {
        socket.send('ping');
      } catch {
        end('offline');
      }
    }, 35_000);
    callbacks.waiting?.();
  };
  socket.onclose = (event) => end(event.code === 4001 ? 'expired' : phase === 'open' ? 'ended' : 'offline');
  socket.onerror = () => end('offline');
  socket.onmessage = (event) => {
    if (phase === 'closed') return;
    seen = Date.now();
    if (event.data === 'pong') return;
    try {
      if (phase === 'wait' && event.data === 'joined') {
        phase = 'handshake';
        clearTimeout(timeout);
        timeout = setTimeout(() => end('offline'), 12_000);
        socket.send(cipher.hello());
        return;
      }
      if (!(event.data instanceof ArrayBuffer)) throw Error('invalid_frame');
      const frame = new Uint8Array(event.data);
      if (phase === 'handshake') {
        cipher.accept(frame);
        clearTimeout(timeout);
        phase = 'open';
        callbacks.ready(link);
      } else if (phase === 'open') {
        callbacks.message(cipher.open(frame));
      } else throw Error('unexpected_frame');
    } catch {
      end('offline');
    }
  };
  return link;
}
