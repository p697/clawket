import { x25519 } from '@noble/curves/ed25519.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { LinkError, codeOf } from './errors';

export { fromBase64Url, toBase64Url } from './bytes';

/**
 * A device's or computer's own long-term key, as the handshake sees it. The secret may be held
 * elsewhere: a page asks its shell for the result and never has the key itself.
 */
export interface StaticKey {
  readonly pub: Uint8Array;
  dh(pub: Uint8Array): Promise<Uint8Array>;
}

/** An X25519 key pair. The secret is no visible property, so printing a pair does not show it. */
export class KeyPair implements StaticKey {
  readonly pub: Uint8Array;
  readonly #secret: Uint8Array;

  constructor(secret: Uint8Array) {
    if (secret.length !== 32) throw new LinkError('bad_key');
    this.#secret = new Uint8Array(secret);
    this.pub = x25519.getPublicKey(this.#secret);
  }

  /** Throws `no_key` where the platform has no secure random source. */
  static create(): KeyPair {
    let secret: Uint8Array;
    try {
      secret = randomBytes(32);
    } catch {
      throw new LinkError('no_key');
    }
    return new KeyPair(secret);
  }

  /** For the place that stores it, and nothing else. */
  secret(): Uint8Array {
    return new Uint8Array(this.#secret);
  }

  /** The shared secret with `pub`. Throws `bad_key` for a low-order point. */
  shared(pub: Uint8Array): Uint8Array {
    let secret: Uint8Array;
    try {
      secret = x25519.getSharedSecret(this.#secret, pub);
    } catch {
      throw new LinkError('bad_key');
    }
    return usable(secret);
  }

  async dh(pub: Uint8Array): Promise<Uint8Array> {
    return this.shared(pub);
  }
}

/** Asks a key that may live elsewhere and checks the answer like one of our own. */
export async function askKey(key: StaticKey, pub: Uint8Array): Promise<Uint8Array> {
  let secret: Uint8Array;
  try {
    secret = await key.dh(new Uint8Array(pub));
  } catch (error) {
    throw new LinkError(codeOf(error, 'no_key'));
  }
  return usable(secret);
}

/**
 * A low-order point makes every secret come out as zero, which both sides and any listener then
 * know. Refusing zero covers every encoding of such a point.
 */
function usable(secret: Uint8Array): Uint8Array {
  if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new LinkError('bad_key');
  let any = 0;
  for (const byte of secret) any |= byte;
  if (any === 0) throw new LinkError('bad_key');
  return secret;
}
