import { gzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { gunzip } from '../src/gunzip';
import { codeFrom, zeros } from './kit';

test('unpacks what gzip packed, up to exactly the limit', async () => {
  const plain = Buffer.from(Array.from({ length: 300_000 }, (_, index) => (index * index) % 253));
  const packed = gzipSync(plain);
  expect(Buffer.compare(await gunzip(packed, plain.length), plain)).toBe(0);
  expect(await codeFrom(() => gunzip(packed, plain.length - 1))).toBe('too_large');
  expect(await gunzip(gzipSync(''), 0)).toHaveLength(0);
});

test('a bomb stops at the limit instead of filling the memory', async () => {
  const size = 1024 ** 3;
  const block = zeros(16 * 1024 ** 2);
  // Gzip members in a row are one stream: a gigabyte in about one megabyte.
  const bomb = Buffer.concat(Array<Buffer>(size / block.length).fill(gzipSync(block)));
  const before = process.memoryUsage();
  let highest = 0;
  const watch = setInterval(() => {
    const now = process.memoryUsage();
    highest = Math.max(highest, now.arrayBuffers - before.arrayBuffers);
  }, 1);
  expect(await codeFrom(() => gunzip(bomb, 8 * 1024 ** 2))).toBe('too_large');
  clearInterval(watch);
  expect(highest).toBeLessThan(64 * 1024 ** 2);
  console.info(`stopped a ${bomb.length} byte pack of ${size} bytes; at most ${Math.round(highest / 1024 ** 2)} MB were held`);
});

test('damaged and cut packs fail with a code', async () => {
  const packed = gzipSync('something worth packing, something worth packing');
  const changed = Buffer.from(packed);
  changed[packed.length - 6]! ^= 1;
  let checked = 0;
  for (const bad of [changed, zeros(0), zeros(30), ...Array.from({ length: packed.length - 1 }, (_, size) => packed.subarray(0, size + 1))]) {
    expect(await codeFrom(() => gunzip(bad, 1000))).toBe('bad_message');
    checked += 1;
  }
  console.info(`verified ${checked} damaged packs`);
});
