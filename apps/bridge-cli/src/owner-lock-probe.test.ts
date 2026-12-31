import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ownerLockBlocksStart } from './owner-lock-probe.js';

let root: string, path: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'clawket-lock-probe-')); path = join(root, 'owner.lock'); });
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

it('frees a missing or dead owner and respects a live or unreadable one', () => {
  expect(ownerLockBlocksStart(path)).toBe(false);
  writeFileSync(path, String(spawnSync(process.execPath, ['-e', '']).pid)); expect(ownerLockBlocksStart(path)).toBe(false);
  for (const text of [String(process.pid), JSON.stringify({ pid: process.pid, nonce: 'n' }), 'damaged']) {
    writeFileSync(path, text); expect(ownerLockBlocksStart(path)).toBe(true);
  }
});

it.skipIf(process.platform === 'win32')('does not take another program for the owner after a reboot', () => {
  writeFileSync(path, JSON.stringify({ pid: process.pid, nonce: 'n', startedAt: 'before the reboot' }));
  expect(ownerLockBlocksStart(path)).toBe(false);
  writeFileSync(path, String(process.pid)); writeFileSync(path + '.start', JSON.stringify({ pid: process.pid, startedAt: 'before the reboot' }));
  expect(ownerLockBlocksStart(path)).toBe(false);
  // The number may now belong to a program of another user, which cannot be signalled.
  vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('not permitted'), { code: 'EPERM' }); });
  expect(ownerLockBlocksStart(path)).toBe(false);
  rmSync(path + '.start'); expect(ownerLockBlocksStart(path)).toBe(true);
});
