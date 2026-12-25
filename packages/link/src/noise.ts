import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { EMPTY, join, utf8, view } from './bytes';
import { askKey, type KeyPair, type StaticKey } from './dh';
import { LinkError } from './errors';

/**
 * Noise_IK_25519_ChaChaPoly_SHA256, revision 34, checked against the published vectors.
 *
 *   <- s
 *   -> e, es, s, ss
 *   <- e, ee, se
 *
 * The name is exactly 32 bytes, so it is the first chaining key and hash as it stands. The
 * fresh keys come in as parameters; only hello.ts makes them, one for each handshake.
 */
const NAME = utf8('Noise_IK_25519_ChaChaPoly_SHA256');
const KEY = 32;
const TAG = 16;

/** One direction of a channel: a key, and a counter that is the nonce and never repeats. */
export class Cipher {
  readonly #key: Uint8Array;
  #count = 0;

  constructor(key: Uint8Array) {
    this.#key = key;
  }

  #nonce(): Uint8Array {
    // A repeated nonce gives away both messages, so a counter that cannot count on stops.
    if (this.#count >= Number.MAX_SAFE_INTEGER) throw new LinkError('bad_frame');
    const nonce = new Uint8Array(12);
    view(nonce).setUint32(4, this.#count >>> 0, true);
    view(nonce).setUint32(8, Math.floor(this.#count / 2 ** 32), true);
    return nonce;
  }

  seal(plain: Uint8Array, data: Uint8Array = EMPTY): Uint8Array {
    const nonce = this.#nonce();
    this.#count += 1;
    return chacha20poly1305(this.#key, nonce, data).encrypt(plain);
  }

  /** Throws and stays where it was when `sealed` is not the next message of this direction. */
  open(sealed: Uint8Array, data: Uint8Array = EMPTY): Uint8Array {
    let plain: Uint8Array;
    try {
      plain = chacha20poly1305(this.#key, this.#nonce(), data).decrypt(sealed);
    } catch {
      throw new LinkError('bad_frame');
    }
    this.#count += 1;
    return plain;
  }
}

class Symmetric {
  #chain = NAME;
  #hash = NAME;
  #cipher?: Cipher;

  constructor(prologue: Uint8Array, responder: Uint8Array) {
    this.mixHash(prologue);
    this.mixHash(responder);
  }

  mixHash(data: Uint8Array): void {
    this.#hash = sha256(join([this.#hash, data]));
  }

  mixKey(secret: Uint8Array): void {
    const keys = hkdf(sha256, secret, this.#chain, EMPTY, 2 * KEY);
    this.#chain = keys.slice(0, KEY);
    this.#cipher = new Cipher(keys.slice(KEY));
  }

  seal(plain: Uint8Array): Uint8Array {
    const sealed = this.#keyed().seal(plain, this.#hash);
    this.mixHash(sealed);
    return sealed;
  }

  open(sealed: Uint8Array): Uint8Array {
    let plain: Uint8Array;
    try {
      plain = this.#keyed().open(sealed, this.#hash);
    } catch {
      throw new LinkError('bad_handshake');
    }
    this.mixHash(sealed);
    return plain;
  }

  /** In IK a key exists before anything is sealed. Without one this must fail, never pass text through. */
  #keyed(): Cipher {
    if (!this.#cipher) throw new LinkError('bad_handshake');
    return this.#cipher;
  }

  split(): { first: Cipher; second: Cipher; hash: Uint8Array } {
    const keys = hkdf(sha256, EMPTY, this.#chain, EMPTY, 2 * KEY);
    return { first: new Cipher(keys.slice(0, KEY)), second: new Cipher(keys.slice(KEY)), hash: this.#hash };
  }
}

export interface Keys {
  readonly tx: Cipher;
  readonly rx: Cipher;
  /** The same on both sides only when both saw the same handshake. */
  readonly hash: Uint8Array;
}

/** The device's side. `finish` works once: what is left of a handshake is never used again. */
export async function initiate(
  self: StaticKey,
  responder: Uint8Array,
  prologue: Uint8Array,
  fresh: KeyPair,
  payload: Uint8Array,
): Promise<{ message: Uint8Array; finish(answer: Uint8Array): Promise<Keys & { payload: Uint8Array }> }> {
  const state = new Symmetric(prologue, responder);
  state.mixHash(fresh.pub);
  state.mixKey(fresh.shared(responder)); // es
  const sealedSelf = state.seal(self.pub);
  state.mixKey(await askKey(self, responder)); // ss
  const message = join([fresh.pub, sealedSelf, state.seal(payload)]);
  let finished = false;

  const finish = async (answer: Uint8Array) => {
    if (finished || answer.length < KEY + TAG) throw new LinkError('bad_handshake');
    finished = true;
    const theirs = new Uint8Array(answer.subarray(0, KEY));
    state.mixHash(theirs);
    state.mixKey(fresh.shared(theirs)); // ee
    state.mixKey(await askKey(self, theirs)); // se
    const opened = state.open(answer.subarray(KEY));
    const { first, second, hash } = state.split();
    return { payload: opened, tx: first, rx: second, hash };
  };
  return { message, finish };
}

/**
 * The computer's side. `initiator` is proven to have made this message, but the message may be a
 * replay: only the first frame that opens with `rx` proves that its sender is there now.
 */
export async function respond(
  self: StaticKey,
  prologue: Uint8Array,
  message: Uint8Array,
): Promise<{
  initiator: Uint8Array;
  payload: Uint8Array;
  answer(fresh: KeyPair, payload: Uint8Array): Keys & { message: Uint8Array };
}> {
  if (message.length < KEY + (KEY + TAG) + TAG) throw new LinkError('bad_handshake');
  const state = new Symmetric(prologue, self.pub);
  const theirs = new Uint8Array(message.subarray(0, KEY));
  state.mixHash(theirs);
  state.mixKey(await askKey(self, theirs)); // es
  const initiator = state.open(message.subarray(KEY, KEY + KEY + TAG));
  state.mixKey(await askKey(self, initiator)); // ss
  const payload = state.open(message.subarray(KEY + KEY + TAG));
  let answered = false;

  const answer = (fresh: KeyPair, reply: Uint8Array) => {
    if (answered) throw new LinkError('bad_handshake');
    answered = true;
    state.mixHash(fresh.pub);
    state.mixKey(fresh.shared(theirs)); // ee
    state.mixKey(fresh.shared(initiator)); // se
    const sealed = state.seal(reply);
    const { first, second, hash } = state.split();
    return { message: join([fresh.pub, sealed]), tx: second, rx: first, hash };
  };
  return { initiator, payload, answer };
}
