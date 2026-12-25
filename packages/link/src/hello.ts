import { EMPTY, fromJson, isObject, join, toJson, utf8 } from './bytes';
import { KeyPair, type StaticKey } from './dh';
import { LinkError } from './errors';
import { FRAME_BYTES } from './limits';
import { initiate, respond, type Cipher } from './noise';
import { FRAME } from './wire';

export interface Versions {
  min: number;
  max: number;
}

/**
 * What this build speaks. The version byte of the hello, the `/v1/` in the address and the
 * prologue change together, and an old version is answered as long as a released client needs it.
 */
export const VERSIONS: Versions = { min: 1, max: 1 };

/** The newest version both sides speak, if there is one. */
export function commonVersion(theirs: Versions, ours: Versions = VERSIONS): number | undefined {
  const best = Math.min(ours.max, theirs.max);
  return best >= Math.max(ours.min, theirs.min) ? best : undefined;
}

/** Type byte, version byte, and message 1 with an empty payload: 32 + 48 + 16. */
const HELLO_BYTES = 2 + 96;
/** The version and the room are part of what both sides must agree on, so neither can be changed on the way. */
const prologue = (version: number, room: string): Uint8Array => utf8(`clawket-link/${version}|${room}`);

export interface Welcome {
  tx: Cipher;
  rx: Cipher;
  /** What the computer can do beyond the version. */
  caps: string[];
  /** Both sides also speak this newer version, whatever a hint outside the encryption said: connect again with it. */
  newer?: number;
}

/** The device's side of a handshake. `computer` is the public key from the invitation or the offer. */
export async function sayHello(options: {
  self: StaticKey;
  computer: Uint8Array;
  room: string;
  version?: number;
  versions?: Versions;
}): Promise<{ frame: Uint8Array; finish(answer: Uint8Array): Promise<Welcome> }> {
  const { self, computer, room, versions = VERSIONS, version = versions.max } = options;
  const hand = await initiate(self, computer, prologue(version, room), KeyPair.create(), EMPTY);

  const finish = async (answer: Uint8Array): Promise<Welcome> => {
    if (answer[0] !== FRAME.answer || answer.length > FRAME_BYTES) throw new LinkError('bad_handshake');
    const { tx, rx, payload } = await hand.finish(answer.subarray(1));
    const terms = readTerms(payload);
    if (terms.v !== version) throw new LinkError('bad_handshake');
    const best = commonVersion(terms, versions);
    return { tx, rx, caps: terms.caps, ...(best !== undefined && best > version ? { newer: best } : {}) };
  };
  return { frame: join([new Uint8Array([FRAME.hello, version]), hand.message]), finish };
}

export interface Greeting {
  /** The public key the device proved to hold. It is identified, not yet known to be there: see `Stream.confirm`. */
  device: Uint8Array;
  /** Goes back to the device. */
  frame: Uint8Array;
  tx: Cipher;
  rx: Cipher;
}

/** The computer's side. Throws `bad_version` for a version it does not speak, before any computing. */
export async function answerHello(
  hello: Uint8Array,
  options: { self: StaticKey; room: string; caps: readonly string[]; versions?: Versions },
): Promise<Greeting> {
  const { self, room, caps, versions = VERSIONS } = options;
  if (hello[0] !== FRAME.hello || hello.length < 2) throw new LinkError('bad_handshake');
  const version = hello[1]!;
  if (version < versions.min || version > versions.max) throw new LinkError('bad_version');
  if (hello.length !== HELLO_BYTES) throw new LinkError('bad_handshake');
  const hand = await respond(self, prologue(version, room), hello.subarray(2));
  const { message, tx, rx } = hand.answer(KeyPair.create(), toJson({ v: version, ...versions, caps }));
  return { device: hand.initiator, frame: join([new Uint8Array([FRAME.answer]), message]), tx, rx };
}

function readTerms(payload: Uint8Array): Versions & { v: number; caps: string[] } {
  const terms = fromJson(payload);
  if (!isObject(terms)) throw new LinkError('bad_handshake');
  const { v, min, max, caps } = terms;
  const isVersion = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) < 256;
  if (!isVersion(v) || !isVersion(min) || !isVersion(max) || v < min || v > max) throw new LinkError('bad_handshake');
  if (!Array.isArray(caps) || !caps.every((cap) => typeof cap === 'string')) throw new LinkError('bad_handshake');
  return { v, min, max, caps };
}
