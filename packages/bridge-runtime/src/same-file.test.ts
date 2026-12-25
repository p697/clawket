import { mkdtempSync, lstatSync, renameSync, rmSync, writeFileSync, type BigIntStats } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { isSameFile } from './same-file.js';

it('tells apart two numbers of Windows that are one plain number', () => {
  const file = (ino: bigint) => ({ ino, dev: 1n }) as BigIntStats;
  const [first, second] = [0x01ab000000012344n, 0x01ab000000012345n];
  expect(Number(first)).toBe(Number(second));
  expect(isSameFile(file(first), file(second))).toBe(false);
  expect(isSameFile(file(first), file(first))).toBe(true);
});

it('knows a file again, and not the one that took its place', () => {
  const folder = mkdtempSync(join(tmpdir(), 'same-file-'));
  try {
    const path = join(folder, 'lock'), look = () => lstatSync(path, { bigint: true });
    writeFileSync(path, 'one');
    const first = look();
    writeFileSync(path, 'two');
    expect(isSameFile(first, look())).toBe(true);
    writeFileSync(`${path}.new`, 'one'); renameSync(`${path}.new`, path);
    expect(isSameFile(first, look())).toBe(false);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
