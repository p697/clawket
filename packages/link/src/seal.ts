import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { fromBase64Url, fromJson, join, toJson, utf8 } from './bytes';
import { LinkError } from './errors';

/**
 * Notifications and lock-screen actions. They pass Apple, Google and the room, outside any
 * channel, sealed with a key that only the phone and the computer have.
 */
export interface PushKey {
  /** 32 bytes, one for each link and registration. */
  key: Uint8Array;
  /** 8 random bytes in base64url. It names the key in the open and is part of what is sealed. */
  kid: string;
}

/** `down` a notification to the phone, `up` an action from it, `back` the answer to that action. */
export type SealUse = 'down' | 'up' | 'back';

const NONCE = 12;
const TAG = 16;
/** Lengths are multiples of this, so the size of an action does not tell which button it was. */
const BLOCK = 256;

const purpose = (use: SealUse, kid: string): Uint8Array => utf8(`clawket-push/1|${use}|${kid}`);
const isUsable = ({ key, kid }: PushKey): boolean => key.length === 32 && fromBase64Url(kid)?.length === 8;

/** `nonce 12 | ChaCha20-Poly1305(JSON, padded with spaces)`, the layout CryptoKit calls combined. */
export function seal(push: PushKey, use: SealUse, value: object): Uint8Array {
  if (!isUsable(push)) throw new LinkError('bad_key');
  const json = toJson(value);
  const plain = new Uint8Array(Math.ceil(json.length / BLOCK) * BLOCK).fill(0x20);
  plain.set(json);
  let nonce: Uint8Array;
  try {
    nonce = randomBytes(NONCE);
  } catch {
    throw new LinkError('no_key');
  }
  return join([nonce, chacha20poly1305(push.key, nonce, purpose(use, push.kid)).encrypt(plain)]);
}

/** Throws `bad_seal` for another key, another use, or anything changed on the way. */
export function unseal(push: PushKey, use: SealUse, sealed: Uint8Array): unknown {
  if (!isUsable(push)) throw new LinkError('bad_key');
  if (sealed.length < NONCE + TAG) throw new LinkError('bad_seal');
  try {
    const nonce = sealed.subarray(0, NONCE);
    return fromJson(chacha20poly1305(push.key, nonce, purpose(use, push.kid)).decrypt(sealed.subarray(NONCE)));
  } catch {
    throw new LinkError('bad_seal');
  }
}
