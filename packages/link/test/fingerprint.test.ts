import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { digest, pairingFingerprint, type PairingKind } from '../src/fingerprint';
import { toHex, vectors } from './kit';

const list = vectors<{ agent: string; kind: PairingKind; value: string; fp: string | null; why?: string }[]>('replaces');

test('phone and computer compute the fingerprints of the shared vectors', () => {
  const made = list.filter(({ fp }) => fp !== null);
  for (const { agent, kind, value, fp, why } of list) {
    expect(pairingFingerprint(agent, kind, value), why ?? agent).toBe(fp ?? undefined);
    if (fp === null) continue;
    const hash = createHash('sha256').update(`clawket-replaces/1\n${agent}\n${kind}\n${value}`).digest();
    expect(hash.subarray(0, 16).toString('base64url')).toBe(fp);
  }
  expect(made.length).toBeGreaterThan(5);
  expect(made.length).toBeLessThan(list.length);
  expect(new Set(made.map(({ fp }) => fp)).size).toBe(made.length);
  console.info(`verified ${made.length} fingerprints and ${list.length - made.length} pairings that have none`);
});

test('a digest reads text as UTF-8', () => {
  expect(toHex(digest('连接-1'))).toBe(createHash('sha256').update('连接-1').digest('hex'));
  expect(toHex(digest(new Uint8Array([1, 2])))).toBe(createHash('sha256').update(Buffer.from([1, 2])).digest('hex'));
});
