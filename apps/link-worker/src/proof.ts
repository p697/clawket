import { fromBase64Url, readObject, sha256, toBase64Url, utf8 } from './text';

/** What a computer has to sign before the room is its own. */
interface Challenge {
  /** The host the computer dialled. A challenge that another relay passes on is signed for that relay's host. */
  host: string;
  room: string;
  nonce: string;
}

/**
 * Whether `text` proves that its sender holds the key this room is named after. The name is the
 * key's own hash, so nobody can take a room that belongs to somebody else.
 */
export async function provesRoom({ host, room, nonce }: Challenge, text: string): Promise<boolean> {
  const proof = readObject(text);
  if (proof?.t !== 'proof' || typeof proof.key !== 'string' || typeof proof.sig !== 'string') return false;
  const key = fromBase64Url(proof.key);
  const signature = fromBase64Url(proof.sig);
  if (key?.length !== 32 || signature?.length !== 64) return false;
  if (toBase64Url((await sha256(key)).subarray(0, 16)) !== room) return false;
  try {
    const verifier = await crypto.subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, verifier, signature, utf8(`clawket-room/1|${host}|${room}|${nonce}`));
  } catch {
    // 32 bytes that are no point of the curve.
    return false;
  }
}
