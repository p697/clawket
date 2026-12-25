import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OwnerLockError, SessionOwnerLock, requestSession, sessionOwner } from './engine.js';
import { processStartedAt } from './process-start.js';
import { sessionWanted } from './session-owner.js';

const ID = '0199aaaa-0000-7000-8000-000000000001';
/** Only macOS and Linux report a start time without starting a slow helper. */
const readsStartTimes = process.platform === 'darwin' || process.platform === 'linux';
let root: string;
const children: ChildProcess[] = [];
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'clawket-session-owner-')); });
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(children.splice(0).map(child => child.exitCode !== null || child.signalCode !== null ? undefined
    : new Promise(resolve => { child.once('exit', resolve); child.kill(); })));
  rmSync(root, { recursive: true, force: true });
});
const directory = (id = ID) => join(root, createHash('sha256').update(id).digest('hex'));
const lockPath = (id = ID) => join(directory(id), 'owner.lock');
const write = (content: unknown, name = 'owner.lock', id = ID) => {
  mkdirSync(directory(id), { recursive: true });
  writeFileSync(join(directory(id), name), typeof content === 'string' ? content : JSON.stringify(content));
};
const take = (native = false, id = ID) => new SessionOwnerLock('codex', id, { root, native });
const problem = (attempt: () => unknown) => {
  try { attempt(); } catch (error) { return error instanceof OwnerLockError ? [error.problem, error.contended] : error; }
  return 'acquired';
};
function otherProcess(): number {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  children.push(child);
  return child.pid!;
}
/** Never a live process; a number that just ended could already belong to a new one. */
const GONE = 2 ** 31 - 1;

describe('one owner per native conversation', () => {
  it('uses the directory and file format of the Claude Code lock of released Bridges', () => {
    const lock = new SessionOwnerLock('claude-code', ID);
    const path = join(homedir(), '.clawket', 'claude-code', 'session-owners', createHash('sha256').update(ID).digest('hex'), 'owner.lock');
    const text = readFileSync(path, 'utf8'), stat = statSync(path), owner = JSON.parse(text);
    // Everything a 3.1 Bridge checks before it respects the lock: one plain small file with a positive PID that is alive.
    expect(stat.nlink).toBe(1); expect(stat.size).toBeLessThanOrEqual(1024);
    expect(owner).toEqual({ pid: process.pid, nonce: expect.any(String), ...(readsStartTimes ? { startedAt: processStartedAt(process.pid) } : {}) });
    lock.close();
    expect(readdirSync(join(path, '..'))).toEqual([]);
  });

  it('honours a lock written by a 3.1 Bridge that is running, and replaces it once that Bridge is gone', () => {
    const pid = otherProcess();
    write({ pid, nonce: 'from-3.1' });
    expect(problem(take)).toEqual(['held', true]);
    expect(sessionOwner('codex', ID, root)).toEqual({ pid, native: false });
    expect(JSON.parse(readFileSync(lockPath(), 'utf8'))).toEqual({ pid, nonce: 'from-3.1' });
    write({ pid: GONE, nonce: 'from-3.1' });
    expect(sessionOwner('codex', ID, root)).toBeUndefined();
    const lock = take();
    expect(sessionOwner('codex', ID, root)).toEqual({ pid: process.pid, native: false });
    lock.close();
    expect(readdirSync(directory())).toEqual([]);
  });

  it('tells a reused process number from the owner by its start time', () => {
    const pid = otherProcess(), startedAt = processStartedAt(pid);
    expect(typeof startedAt).toBe(readsStartTimes ? 'string' : 'undefined');
    write({ pid, nonce: 'live', startedAt: startedAt ?? 'unknown here' });
    expect(problem(take)).toEqual(['held', true]);
    write({ pid, nonce: 'earlier', startedAt: 'Thu Jan 1 00:00:00 1970' });
    // Where start times cannot be read, a live number stays an owner.
    if (!readsStartTimes) { expect(problem(take)).toEqual(['held', true]); return; }
    expect(sessionOwner('codex', ID, root)).toBeUndefined();
    take().close();
  });

  it('separates another process at work from files that cannot be used', () => {
    const old = new Date(Date.now() - 60_000);
    write('{broken');
    expect(problem(take)).toEqual(['malformed', true]);
    utimesSync(lockPath(), old, old);
    expect(problem(take)).toEqual(['malformed', false]);
    expect(readFileSync(lockPath(), 'utf8')).toBe('{broken');
    write({ pid: GONE, nonce: 'gone' });
    write({ pid: otherProcess(), nonce: 'recovering' }, 'owner-recovery.lock');
    expect(problem(take)).toEqual(['recovering', true]);
    write({ pid: GONE, nonce: 'recovering' }, 'owner-recovery.lock');
    expect(problem(take)).toEqual(['recovering', false]);
  });

  // Windows has no such directory permission, and root may write everywhere.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('does not take a directory it may not write to for another process at work', () => {
    write({ pid: GONE, nonce: 'gone' });
    chmodSync(directory(), 0o500);
    try { expect(problem(take)).toEqual(['recovering', false]); }
    finally { chmodSync(directory(), 0o700); }
    take().close();
  });

  it('counts a process it may not check as running', () => {
    write({ pid: 123456789, nonce: 'other-user' });
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }); });
    expect(problem(take)).toEqual(['unverified', true]);
    expect(sessionOwner('codex', ID, root)).toEqual({ pid: 123456789, native: false });
  });

  it('lets a record that only names the owner pass to the next owner, but never over a real lock', () => {
    const pid = otherProcess();
    write({ pid, nonce: 'named', native: true });
    expect(problem(take)).toEqual(['held', true]);
    const named = take(true);
    expect(sessionOwner('codex', ID, root)).toEqual({ pid: process.pid, native: true });
    const later = take(true), content = readFileSync(lockPath(), 'utf8');
    named.close();
    expect(readFileSync(lockPath(), 'utf8')).toBe(content);
    later.close();
    write({ pid, nonce: 'real' });
    expect(problem(() => take(true))).toEqual(['held', true]);
  });

  /** Runs `work` in several real processes at once; it sees `id => SessionOwnerLock` as `take`. */
  async function contend(work: string, input: unknown): Promise<{ pid: number; result: any }[]> {
    const script = join(root, 'contender.mjs');
    await build({ stdin: { contents: `
      import { mkdirSync, rmdirSync } from 'node:fs';
      import { SessionOwnerLock } from ${JSON.stringify(fileURLToPath(new URL('./session-owner.ts', import.meta.url)))};
      const root = ${JSON.stringify(root)}, take = id => new SessionOwnerLock('codex', id, { root });
      process.on('message', ({ input, startAt }) => { while (Date.now() < startAt); process.send((${work})(input)); });
      process.send('ready');`, resolveDir: root }, outfile: script, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
    const contenders = Array.from({ length: 4 }, () => spawn(process.execPath, [script], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
    children.push(...contenders);
    const next = (child: ChildProcess) => new Promise<any>((resolve, reject) => {
      child.once('message', resolve); child.once('exit', code => reject(new Error(`Contender ended with ${code}`)));
    });
    await Promise.all(contenders.map(next));
    const answers = contenders.map(next), startAt = Date.now() + 200;
    for (const child of contenders) child.send({ input, startAt });
    return (await Promise.all(answers)).map((result, index) => ({ pid: contenders[index].pid!, result }));
  }

  it('gives each conversation to exactly one of several processes that want it at the same moment', async () => {
    // Every second conversation starts with the lock of a Bridge that is gone.
    const rounds = Array.from({ length: 40 }, (_, round) => `conversation-${round}`);
    rounds.forEach((id, round) => { if (round % 2) write({ pid: GONE, nonce: 'gone' }, 'owner.lock', id); });
    const contenders = await contend(`rounds => {
      const start = Date.now();
      return rounds.map((id, round) => {
        while (Date.now() < start + round * 20);
        try { take(id); return true; } catch { return false; }
      });
    }`, rounds);
    expect(rounds.map((_, round) => contenders.filter(({ result }) => result[round]).length)).toEqual(rounds.map(() => 1));
    rounds.forEach((id, round) => expect(sessionOwner('codex', id, root)?.pid).toBe(contenders.find(({ result }) => result[round])!.pid));
  }, 20_000);

  // Windows may refuse to create a name that is just being deleted, which makes thousands of hand-overs a second no fair test there.
  it.skipIf(process.platform === 'win32')('never lets two processes in while they take and release one conversation, and names every refusal as contention', async () => {
    const contenders = await contend(`id => {
      const seen = { entered: 0, together: 0, other: [] };
      for (const end = Date.now() + 1500; Date.now() < end;) {
        let lock;
        try { lock = take(id); } catch (error) { if (!error.contended) seen.other.push(String(error)); continue; }
        try { mkdirSync(root + '/inside'); seen.entered++; rmdirSync(root + '/inside'); } catch { seen.together++; }
        lock.close();
      }
      return seen;
    }`, ID);
    expect(contenders.map(({ result }) => ({ together: result.together, other: result.other }))).toEqual(contenders.map(() => ({ together: 0, other: [] })));
    const entered = contenders.map(({ result }) => result.entered);
    console.log(`Four processes held one conversation in turn ${entered.reduce((sum, count) => sum + count)} times`);
    expect(entered.reduce((sum, count) => sum + count)).toBeGreaterThan(10);
  }, 20_000);
});

describe('asking another Clawket process for a conversation', () => {
  it('stands until it is withdrawn, replaced or its process is gone', () => {
    expect(sessionWanted('codex', ID, root)).toBe(false);
    const withdraw = requestSession('codex', ID, root);
    expect(sessionWanted('codex', ID, root)).toBe(true);
    expect(sessionWanted('codex', 'another conversation', root)).toBe(false);
    const withdrawLater = requestSession('codex', ID, root);
    withdraw();
    expect(sessionWanted('codex', ID, root)).toBe(true);
    withdrawLater();
    expect(readdirSync(directory())).toEqual([]);
    write({ pid: GONE, nonce: 'gone' }, 'want');
    expect(sessionWanted('codex', ID, root)).toBe(false);
    write('{broken', 'want');
    expect(sessionWanted('codex', ID, root)).toBe(false);
  });

  it('takes nothing from the owner', () => {
    const lock = take(), content = readFileSync(lockPath(), 'utf8');
    requestSession('codex', ID, root);
    expect(readFileSync(lockPath(), 'utf8')).toBe(content);
    expect(problem(take)).toEqual(['held', true]);
    lock.close();
  });
});
