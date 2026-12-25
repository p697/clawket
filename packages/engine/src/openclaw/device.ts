import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { VersionedFile, type Json } from '../store/files';

/** Ed25519, as the Gateway identifies a device: by the raw 32 bytes at the end of the exported key. */
const RAW = 32;

function privateKey({ key }: Json): KeyObject | undefined {
  try {
    return typeof key === 'string' ? createPrivateKey(key) : undefined;
  } catch {
    return undefined;
  }
}

/** Who the engine is to the Gateway: a device of its own, which the user can allow or remove there. */
export interface Device {
  id: string;
  publicKey: string;
  sign(text: string): string;
}

/** Made once and kept in `folder`. Throws when it cannot be kept, because each new one would ask to be allowed again. */
export function deviceIn(folder: string): Device {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = new VersionedFile(join(folder, 'device.json'), { v: 1, min: 1 }, (data) => privateKey(data) !== undefined);
  let key = file.data && privateKey(file.data);
  if (!key) {
    key = generateKeyPairSync('ed25519').privateKey;
    file.write({ key: key.export({ type: 'pkcs8', format: 'pem' }) as string });
  }
  const secret = key;
  const raw = createPublicKey(secret).export({ type: 'spki', format: 'der' }).subarray(-RAW);
  return {
    id: createHash('sha256').update(raw).digest('hex'),
    publicKey: raw.toString('base64url'),
    sign: (text) => sign(null, Buffer.from(text), secret).toString('base64url'),
  };
}
