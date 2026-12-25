import { createCipheriv } from 'node:crypto';
import { expect, test } from 'vitest';
import { toBase64Url } from '../src/bytes';
import { NOTICE_CHARS } from '../src/limits';
import { seal, unseal, type PushKey, type SealUse } from '../src/seal';
import { bytes, codeFrom, hex, toHex, vectors, zeros } from './kit';

interface Vector {
  use: SealUse;
  kid: string;
  key: string;
  nonce: string;
  json: string;
  sealed: string;
}
const list = vectors<Vector[]>('seal');
const USES: SealUse[] = ['down', 'up', 'back'];
const fromText = (sealed: string) => new Uint8Array(Buffer.from(sealed, 'base64url'));

test('the shared vectors open, and another implementation seals them the same', () => {
  expect(new Set(list.map(({ use }) => use))).toEqual(new Set(USES));
  for (const { use, kid, key, nonce, json, sealed } of list) {
    expect(unseal({ key: hex(key), kid }, use, fromText(sealed))).toEqual(JSON.parse(json));
    const plain = bytes(json);
    const cipher = createCipheriv('chacha20-poly1305', hex(key), hex(nonce), { authTagLength: 16 });
    cipher.setAAD(bytes(`clawket-push/1|${use}|${kid}`), { plaintextLength: Math.ceil(plain.length / 256) * 256 });
    const body = Buffer.concat([cipher.update(plain), cipher.update(Buffer.alloc((256 - (plain.length % 256)) % 256, ' ')), cipher.final()]);
    expect(Buffer.concat([hex(nonce), body, cipher.getAuthTag()]).toString('base64url')).toBe(sealed);
  }
  console.info(`verified ${list.length} sealed vectors`);
});

const push: PushKey = { key: new Uint8Array(32).fill(9), kid: toBase64Url(new Uint8Array(8).fill(1)) };

test('what is sealed opens only with the same key, id and use', async () => {
  const value = { do: 'once', text: '好 🐱' };
  const sealed = seal(push, 'up', value);
  expect(unseal(push, 'up', sealed)).toEqual(value);
  const others: [PushKey, SealUse][] = [
    [push, 'down'], [push, 'back'], [{ ...push, key: new Uint8Array(32).fill(8) }, 'up'], [{ ...push, kid: toBase64Url(new Uint8Array(8).fill(2)) }, 'up'],
  ];
  for (const [key, use] of others) expect(await codeFrom(() => unseal(key, use, sealed))).toBe('bad_seal');
  for (let at = 0; at < sealed.length; at += 1) {
    const changed = sealed.slice();
    changed[at]! ^= 1;
    expect(await codeFrom(() => unseal(push, 'up', changed))).toBe('bad_seal');
  }
  for (const cut of [zeros(0), sealed.slice(0, 27), sealed.slice(0, 28), sealed.slice(0, -1)]) expect(await codeFrom(() => unseal(push, 'up', cut))).toBe('bad_seal');
});

test('two seals of the same thing differ, and their length says nothing', () => {
  const [one, two] = [seal(push, 'up', { do: 'once' }), seal(push, 'up', { do: 'deny', text: 'x'.repeat(200) })];
  expect(one).toHaveLength(12 + 256 + 16);
  expect(two).toHaveLength(one.length);
  expect(new Set(Array.from({ length: 100 }, () => toHex(seal(push, 'up', { do: 'once' }).subarray(0, 12)))).size).toBe(100);
  expect(seal(push, 'down', { text: 'x'.repeat(300) })).toHaveLength(12 + 512 + 16);
});

test('a notification of 2,816 bytes is the largest the relay takes', () => {
  const size = (json: number) => toBase64Url(seal(push, 'down', { t: 'x'.repeat(json - '{"t":""}'.length) })).length;
  expect([size(2_816) <= NOTICE_CHARS, size(2_817) <= NOTICE_CHARS]).toEqual([true, false]);
});

test('a key or id of the wrong size is refused', async () => {
  for (const bad of [{ ...push, key: zeros(31) }, { ...push, kid: '' }, { ...push, kid: 'AAAA' }, { ...push, kid: 'AQEBAQEBAQF' }, { ...push, kid: 'AQEB|QEBAQE' }]) {
    expect(await codeFrom(() => seal(bad, 'up', {}))).toBe('bad_key');
    expect(await codeFrom(() => unseal(bad, 'up', zeros(300)))).toBe('bad_key');
  }
});
