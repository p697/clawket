import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs, { readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { temporaryHome } from '../../test/home';
import { isAlive } from '../platform';
import { clearClaims, completeLock, isReplaced, newOwner, readOwner, releaseLock, seemsAlive, takeLock, type Owner } from './lock';

/** Larger than any process number of the three systems. */
const NOBODY = 2 ** 31 - 1;
const me = () => newOwner('service', '1.0.0');
const dead = async (): Promise<Owner> => ({ ...(await me()), pid: NOBODY });
const claims = (home: string) => readdirSync(home).filter((name) => name !== 'owner.lock');
const put = (home: string, name: string, owner: Owner | string) =>
  writeFileSync(join(home, name), typeof owner === 'string' ? owner : JSON.stringify({ v: 1, ...owner }));
const old = (path: string) => utimesSync(path, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));

const children: ReturnType<typeof spawn>[] = [];
afterEach(() => children.splice(0).forEach((child) => child.kill('SIGKILL')));

describe('the lock', () => {
  it('belongs to one owner, who alone can release it', async () => {
    const home = temporaryHome();
    const [one, two] = [await me(), await me()];
    expect(one.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(await Promise.all([takeLock(home, one), takeLock(home, two)])).toEqual([true, false]);
    expect(await readOwner(home)).toEqual(one);
    expect(JSON.parse(readFileSync(join(home, 'owner.lock'), 'utf8'))).toEqual({ v: 1, ...one });
    if (process.platform !== 'win32') expect(statSync(join(home, 'owner.lock')).mode & 0o777).toBe(0o600);
    await releaseLock(home, two);
    expect(await readOwner(home)).toEqual(one);
    await releaseLock(home, one);
    expect([await readOwner(home), readdirSync(home)]).toEqual([undefined, []]);
  });

  it('of a dead owner goes to exactly one of many, and to nobody who saw it too late', async () => {
    const home = temporaryHome();
    const gone = await dead();
    put(home, 'owner.lock', gone);
    const starters = await Promise.all(Array.from({ length: 10 }, me));
    const taken = await Promise.all(starters.map((starter) => takeLock(home, starter, gone)));
    expect(taken.filter(Boolean)).toHaveLength(1);
    const winner = starters[taken.indexOf(true)]!;
    expect(await readOwner(home)).toEqual(winner);
    expect(claims(home)).toEqual([`owner.lock.${gone.nonce}`]);
    clearClaims(home);
    // This one read the lock before all of that and only comes now.
    expect(await takeLock(home, await me(), gone)).toBe(false);
    expect([await readOwner(home), claims(home)]).toEqual([winner, []]);
  });

  it('can be taken over after a starter that died while it took over, however often that happened', async () => {
    const home = temporaryHome();
    const [gone, second, third, next] = [await dead(), await dead(), await dead(), await me()];
    put(home, 'owner.lock', gone);
    put(home, `owner.lock.${gone.nonce}`, second);
    put(home, `owner.lock.${second.nonce}`, third);
    expect(await takeLock(home, next, gone)).toBe(true);
    expect(await readOwner(home)).toEqual(next);
    // One left over from a starter that was killed, and one of a starter that is at work.
    for (const name of ['owner.lock.tmp-1', 'owner.lock.tmp-2']) put(home, name, 'x');
    old(join(home, 'owner.lock.tmp-1'));
    clearClaims(home);
    expect(claims(home)).toEqual(['owner.lock.tmp-2']);
  });

  it('is left to a starter that is taking it over', async () => {
    const home = temporaryHome();
    const [gone, busy] = [await dead(), await me()];
    put(home, 'owner.lock', gone);
    put(home, `owner.lock.${gone.nonce}`, busy);
    expect(await takeLock(home, await me(), gone)).toBe(false);
    expect(await readOwner(home)).toEqual(gone);
    // Its number belongs to another process by now.
    put(home, `owner.lock.${gone.nonce}`, { ...busy, startedAt: 'another time' });
    expect(await takeLock(home, await me(), gone)).toBe(true);
  });

  it('works the same on a file system without hard links', async () => {
    const link = fs.linkSync;
    let tried = 0;
    fs.linkSync = () => {
      tried += 1;
      throw Object.assign(new Error('not here'), { code: 'ENOTSUP' });
    };
    syncBuiltinESMExports();
    try {
      const home = temporaryHome();
      const [one, two, next] = [await dead(), await me(), await me()];
      expect([await takeLock(home, one), await takeLock(home, two)]).toEqual([true, false]);
      expect((await Promise.all([takeLock(home, two, one), takeLock(home, next, one)])).filter(Boolean)).toHaveLength(1);
      expect([[two.nonce, next.nonce].includes((await readOwner(home))!.nonce), tried]).toEqual([true, 4]);
    } finally {
      fs.linkSync = link;
      syncBuiltinESMExports();
    }
  });

  it('that is damaged has no owner, unless it is being written', async () => {
    const home = temporaryHome();
    const path = join(home, 'owner.lock');
    const damaged = ['', '{"v":1,"pid"', '[]', '{"pid":1,"nonce":"../../x"}', JSON.stringify({ ...(await me()), pid: 0 })];
    for (const text of damaged) {
      put(home, 'owner.lock', text);
      old(path);
      const owner = (await readOwner(home))!;
      expect([seemsAlive(owner), owner.nonce], text).toEqual([false, expect.stringMatching(/^[0-9a-f]{32}$/)]);
      const next = await me();
      expect([await takeLock(home, next, owner), await readOwner(home)], text).toEqual([true, next]);
      clearClaims(home);
    }
    const slow = await me();
    put(home, 'owner.lock', '');
    const reading = readOwner(home);
    setTimeout(() => put(home, 'owner.lock', slow), 200);
    expect(await reading).toEqual(slow);
  });
});

describe('an owner whose start the system did not tell in time', () => {
  const slow = (...answers: (string | undefined)[]) => fakeSystem('darwin', { programs: { '/bin/ps': () => answers.shift() } });
  const start = 'Mon Jan  5 08:00:00 2026';

  it('says it in its lock later', async () => {
    const home = temporaryHome();
    const sys = slow(undefined, undefined, start);
    const owner = await newOwner('service', '1.0.0', sys);
    await takeLock(home, owner);
    expect((await readOwner(home))!.startedAt).toBeUndefined();
    await completeLock(home, owner, sys, [0, 0, 0]);
    expect(await readOwner(home)).toEqual({ ...owner, startedAt: start });
    expect([claims(home), sys.calls.length]).toEqual([[], 3]);
    await releaseLock(home, owner);
    expect(await readOwner(home)).toBeUndefined();
  });

  it('writes nothing once the lock is not its own', async () => {
    const home = temporaryHome();
    const [owner, next] = [await newOwner('service', '1.0.0', slow()), await me()];
    await completeLock(home, owner, slow(start), [0]);
    expect(await readOwner(home)).toBeUndefined();
    await takeLock(home, next);
    await completeLock(home, owner, slow(start), [0]);
    expect(await readOwner(home)).toEqual(next);
  });
});

describe('an owner that does not answer', () => {
  it('has ended when its number belongs to a process with another start, which nobody touches', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    children.push(child);
    await once(child, 'spawn');
    const stranger: Owner = { ...(await me()), pid: child.pid!, startedAt: 'some time before' };
    expect([seemsAlive(stranger), await isReplaced(stranger)]).toEqual([true, true]);
    // The start is not known: it counts as running.
    expect(await isReplaced({ ...stranger, startedAt: undefined })).toBe(false);
    expect(await isReplaced(await me())).toBe(false);
    const home = temporaryHome();
    put(home, 'owner.lock', stranger);
    expect(await takeLock(home, await me(), stranger)).toBe(true);
    expect([isAlive(child.pid!), child.signalCode]).toEqual([true, null]);
  });
});
