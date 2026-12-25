import { sha256 } from '@noble/hashes/sha2.js';
import { toBase64Url, utf8 } from './bytes';

/** SHA-256 of bytes, or of text as UTF-8. Source ids are made from it. */
export const digest = (value: Uint8Array | string): Uint8Array => sha256(typeof value === 'string' ? utf8(value) : value);

/** `relay`: the id of the 3.x gateway or Hermes bridge. `direct`: the Bridge's own random token. */
export type PairingKind = 'relay' | 'direct';

/**
 * Names a saved 3.x pairing without giving its id or token away, so a phone can see that a linked
 * computer covers a connection it already has. The computer and the phone compute it separately.
 *
 * Undefined where none may exist: `local-model` is never covered, the secret of a direct OpenClaw
 * connection was chosen by a person and could be guessed from its hash, and an empty value would
 * make unrelated connections look the same.
 */
export function pairingFingerprint(backend: string, kind: PairingKind, value: string): string | undefined {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(backend) || value === '') return undefined;
  if (backend === 'local-model' || (backend === 'openclaw' && kind === 'direct')) return undefined;
  return toBase64Url(digest(`clawket-replaces/1\n${backend}\n${kind}\n${value}`).subarray(0, 16));
}
