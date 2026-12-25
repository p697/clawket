import type { ChildProcess } from 'node:child_process';
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceEvent } from '@clawket/inbox';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Said } from '../test/engine';
import { names, temporaryHome } from '../test/home';
import { hurried } from '../test/hurried';
import { buildScript, ended, start } from '../test/script';
import { fake } from '../test/serve';
import { attach, attachOrStart, type Client } from './client';
import { announceHandover } from './owner/handover';
import { newOwner, readOwner } from './owner/lock';
import { isAlive, system } from './platform';
import { startEngine, type Opened } from './start';

const programs = mkdtempSync(join(tmpdir(), 'clawket-engine-programs-'));
let [script, takeover, idle] = ['', '', ''];
beforeAll(async () => {
  [script, takeover, idle] = await Promise.all([buildScript('engine', programs), buildScript('takeover', programs), buildScript('idle', programs)]);
});
afterAll(() => rmSync(programs, { recursive: true, force: true }));

interface Run {
  child: ChildProcess;
  said: Said[];
  /** What it says first: whether it became the owner. */
  first: Promise<Said>;
  wants(t: Said['t']): Promise<Said>;
}
/** An engine in a process of its own. */
function run(wish: { home: string; version?: string; by?: string; after?: string; turns?: number }): Run {
  const child = start(script, [JSON.stringify({ version: '1.0.0', ...wish })]);
  const said: Said[] = [];
  const waiting: [(said: Said) => boolean, (said: Said) => void][] = [];
  child.on('message', (message: Said) => {
    said.push(message);
    for (const [fits, resolve] of waiting) if (fits(message)) resolve(message);
  });
  const wants = (fits: (message: Said) => boolean) =>
    new Promise<Said>((resolve) => {
      const known = said.find(fits);
      if (known) resolve(known);
      else waiting.push([fits, resolve]);
    });
  return { child, said, first: wants(() => true), wants: (t) => wants((message) => message.t === t) };
}
const nonceOf = async (one: Run) => ((await one.first) as { nonce: string }).nonce;
const isSlow = process.platform === 'win32';
/** Larger than any process number of the three systems. */
const NOBODY = 2 ** 31 - 1;
const soon = (ms: number) => new Promise<'nothing yet'>((resolve) => setTimeout(resolve, ms, 'nothing yet'));

const clients: Client[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.close()));
const client = async (home: string) => {
  clients.push((await attach(home))!);
  return clients.at(-1)!;
};

describe('one engine for a folder', () => {
  it('comes out of ten starters at once, also over the lock of one that was killed', async () => {
    const home = temporaryHome();
    for (let round = 1; round <= 3; round += 1) {
      const starters = Array.from({ length: 10 }, () => run({ home }));
      const said = await Promise.all(starters.map(({ first }) => first));
      expect(said.map(({ t }) => t).sort(), `round ${round}`).toEqual([...Array(9).fill('none'), 'owner']);
      const owner = starters[said.findIndex(({ t }) => t === 'owner')]!;
      const attached = await client(home);
      expect([attached.info.nonce, (await readOwner(home))!.pid]).toEqual([await nonceOf(owner), owner.child.pid]);
      expect(names(home).filter((name) => name.startsWith('owner.lock'))).toEqual(['owner.lock']);
      owner.child.kill('SIGKILL');
      await ended(owner.child);
    }
    console.log('Started 30 engines in 3 rounds: one owner in each, two of them after a kill');
  }, isSlow ? 300_000 : 60_000);

  it('can be started again wherever a starter or a leaving engine was killed', async () => {
    const kills: number[] = [];
    // A free folder, and one with the lock of an engine that was killed, which takes every step of the first
    // and more. Windows starts processes too slowly for both.
    for (const isLocked of isSlow ? [true] : [false, true]) {
      for (let count = 1; ; count += 1) {
        const home = temporaryHome();
        if (isLocked) writeFileSync(join(home, 'owner.lock'), JSON.stringify({ v: 1, ...(await newOwner('service', '1.0.0')), pid: NOBODY }));
        const end = await ended(start(takeover, [home, String(count)]));
        const promised = join(home, 'handover.json');
        const after = existsSync(promised) ? JSON.parse(readFileSync(promised, 'utf8')).nonce : undefined;
        const next = await startEngine({ home, by: 'service', version: '1.0.0', after, serve: fake().serve });
        expect((await client(home)).info.nonce, `after a kill at change ${count}`).toBe(next!.info.nonce);
        await next!.stop();
        expect(names(home).filter((name) => /^(?:owner\.lock(?:\.[0-9a-f]{32})?|endpoint\.json|handover\.json)$/.test(name))).toEqual([]);
        if (end === 0) {
          kills.push(count - 1);
          break;
        }
      }
    }
    console.log(`Killed an engine before each of ${kills.join(' and ')} changes to its folder`);
    expect(Math.min(...kills)).toBeGreaterThan(8);
  }, isSlow ? 400_000 : 120_000);

  it('is told from another program that got its process number, and never signals that', async () => {
    const home = temporaryHome();
    const stranger = start(idle, []);
    await new Promise((resolve) => stranger.once('spawn', resolve));
    writeFileSync(join(home, 'owner.lock'), JSON.stringify({ v: 1, ...(await newOwner('service', '9.0.0')), pid: stranger.pid, startedAt: 'long ago' }));
    const next = run({ home });
    expect((await next.first).t).toBe('owner');
    expect([isAlive(stranger.pid!), stranger.exitCode, stranger.signalCode]).toEqual([true, null, null]);
  });

  it('is never taken from an owner that runs and stays silent', async () => {
    const home = temporaryHome();
    const owner = await newOwner('desktop', '0.1.0');
    writeFileSync(join(home, 'owner.lock'), JSON.stringify({ v: 1, ...owner }));
    const start = Date.now();
    const starting = () => startEngine({ home, by: 'service', version: '9.0.0', serve: fake().serve }).catch((why: unknown) => why);
    const [error, took] = await hurried(async () => [await starting(), Date.now() - start]);
    expect(error).toMatchObject({ name: 'SilentEngine', owner: { nonce: owner.nonce, by: 'desktop' } });
    expect(took).toBeGreaterThanOrEqual(20_000);
    expect(await readOwner(home)).toEqual(owner);
  });

  it('is closed to others, and says what is wrong with its folder', async () => {
    const home = join(temporaryHome(), 'not', 'there', 'yet');
    let opened: Opened | undefined;
    const played = fake();
    const engine = (await startEngine({ home, by: 'service', serve: (all) => { opened = all; return played.serve(all); } }))!;
    expect(opened!.troubles()).toEqual([]);
    if (process.platform !== 'win32') expect(statSync(home).mode & 0o777).toBe(0o700);
    await engine.stop();
    writeFileSync(join(home, 'queue.json'), 'damaged');
    const next = (await startEngine({ home, by: 'service', serve: (all) => { opened = all; return played.serve(all); } }))!;
    expect(opened!.troubles()).toEqual([{ file: 'queue.json', what: 'broken', kept: expect.stringMatching(/^queue\.json\.broken-\d+$/) }]);
    await next.stop();
  });

  it('comes up while a virus scanner holds every file it wants to remove', async () => {
    const home = temporaryHome();
    writeFileSync(join(home, 'owner.lock'), JSON.stringify({ v: 1, ...(await newOwner('service', '1.0.0')), pid: NOBODY }));
    announceHandover(home, '1'.repeat(32), Date.now() - 60_000);
    const remove = fs.rmSync;
    let held = 0;
    fs.rmSync = () => {
      held += 1;
      throw Object.assign(new Error('held'), { code: 'EBUSY' });
    };
    syncBuiltinESMExports();
    try {
      const engine = (await startEngine({ home, by: 'service', serve: fake().serve }))!;
      expect([(await client(home)).info.nonce, held > 2]).toEqual([engine.info.nonce, true]);
      fs.rmSync = remove;
      syncBuiltinESMExports();
      await engine.stop();
      expect(await readOwner(home)).toBeUndefined();
    } finally {
      fs.rmSync = remove;
      syncBuiltinESMExports();
    }
  });

  it('says its own start as soon as the system tells it', async () => {
    const home = temporaryHome();
    // Linux reads it from a file, the others ask a program.
    const silent = [vi.spyOn(system, 'run').mockResolvedValueOnce(undefined), vi.spyOn(system, 'read').mockReturnValueOnce(undefined)];
    try {
      let first: string | undefined = 'not looked at';
      const played = fake();
      const engine = (await startEngine({ home, by: 'service', serve: async (all) => { first = (await readOwner(home))!.startedAt; return played.serve(all); } }))!;
      expect(first).toBeUndefined();
      const { startedAt } = await newOwner('service', '1.0.0');
      await vi.waitFor(async () => expect((await readOwner(home))!.startedAt).toBe(startedAt), 15_000);
      expect([typeof startedAt, (await readOwner(home))!.nonce]).toEqual(['string', engine.info.nonce]);
      await engine.stop();
    } finally {
      silent.forEach((spy) => spy.mockRestore());
    }
  });

  it('is nobody again when it cannot listen, and writes nothing any more', async () => {
    const home = temporaryHome();
    let opened: Opened | undefined;
    const serve = (all: Opened) => { opened = all; return Promise.reject(new Error('no port')); };
    await expect(startEngine({ home, by: 'service', serve })).rejects.toThrow('no port');
    expect([await readOwner(home), await attach(home)]).toEqual([undefined, undefined]);
    // By now the folder may be another engine's.
    const files = names(home);
    expect(() => opened!.queue.add('codex:a', { device: 'here', nonce: 'nonce-of-a-message', text: 'hi' })).toThrow('error.other');
    expect(names(home)).toEqual(files);
  });
});

describe('a newer engine', () => {
  it('replaces an idle older one, which has written everything and touches nothing afterwards', async () => {
    const home = temporaryHome();
    const old = run({ home });
    await old.first;
    expect(await (await client(home)).ask('send', { key: 'codex:a', text: 'hi', nonce: 'nonce-of-a-message' })).toEqual({ to: 'sent' });
    const next = run({ home, version: '1.0.1', by: 'desktop' });
    const nonce = await nonceOf(next);
    expect(old.said.map(({ t }) => t)).toEqual(['owner', 'ended']);
    expect(await ended(old.child)).toBe(0);
    const after = await client(home);
    expect(after.info).toEqual({ nonce, api: 1, version: '1.0.1', by: 'desktop' });
    // The receipt came along: the same message is not sent again.
    expect(JSON.parse(readFileSync(join(home, 'receipts.json'), 'utf8')).devices.here).toHaveProperty('nonce-of-a-message');
    expect(names(home)).not.toContain('handover.json');
  });

  it('waits as long as something runs in the older one, which goes on working', async () => {
    const home = temporaryHome();
    const old = run({ home, turns: 2 });
    await old.first;
    const attached = await client(home);
    const next = run({ home, version: '1.1.0' });
    expect(await Promise.race([next.first, soon(3000)])).toBe('nothing yet');
    expect(await attached.ask('send', { key: 'codex:a', text: 'hi', nonce: 'nonce-of-a-message' })).toEqual({ to: 'sent' });
    old.child.send({ turns: 0 });
    expect((await next.first).t).toBe('owner');
    expect(old.said.at(-1)).toEqual({ t: 'ended' });
  });

  it('is the only one that may ask: an equal and an older one stay away', async () => {
    const home = temporaryHome();
    const owner = run({ home, version: '1.1.0', by: 'desktop' });
    await owner.first;
    expect((await Promise.all([run({ home, version: '1.1.0' }).first, run({ home, version: '1.0.9' }).first])).map(({ t }) => t)).toEqual(['none', 'none']);
    const attached = await client(home);
    await expect(attached.ask('retire', { version: '1.1.0', when: 'idle' })).rejects.toThrow('error.unsupported');
    expect([owner.said.length, isAlive(owner.child.pid!)]).toEqual([1, true]);
  });

  it('comes at once with an update, which ends the running turns and says how many', async () => {
    const home = temporaryHome();
    const old = run({ home, turns: 3 });
    const nonce = await nonceOf(old);
    const attached = await client(home);
    // Started before the old engine has left, and of the same version, as for a restart.
    const [answer, next] = [attached.ask('retire', { version: '1.0.0', when: 'now' }), run({ home, after: nonce })];
    expect(await answer).toEqual({ turns: 3 });
    await old.wants('ended');
    expect((await next.first).t).toBe('owner');
  });
});

describe('during a handover', () => {
  it('an older starter waits for the promised one, and leaves the folder to it', async () => {
    const home = temporaryHome();
    const left = '1'.repeat(32);
    announceHandover(home, left);
    const older = run({ home, version: '0.9.0' });
    expect(await Promise.race([older.first, soon(1500)])).toBe('nothing yet');
    announceHandover(home, left);
    const next = run({ home, version: '1.0.0', after: left });
    expect([(await next.first).t, (await older.first).t]).toEqual(['owner', 'none']);
  });

  it('an older starter goes on when the promised one never comes', async () => {
    const home = temporaryHome();
    announceHandover(home, '1'.repeat(32), Date.now() - 13_500);
    const start = Date.now();
    const older = run({ home, version: '0.9.0' });
    expect((await older.first).t).toBe('owner');
    expect(Date.now() - start).toBeGreaterThan(1000);
  });

  it('a client moves along, is told of the gap and gets a new `hello`', async () => {
    const home = temporaryHome();
    const runs: Run[] = [];
    const startOf = (version: string) => () => { runs.push(run({ home, version })); };
    const first = await attachOrStart({ home, version: '1.0.0', start: startOf('1.0.0') });
    clients.push(first);
    const events: SourceEvent[] = [];
    first.on((event) => events.push(event));
    await vi.waitFor(() => expect(events.map(({ t }) => t)).toEqual(['up', 'hello']));
    const second = await attachOrStart({ home, version: '1.0.1', start: startOf('1.0.1') });
    clients.push(second);
    // Attached at once, to the engine there is.
    expect([second.info.version, runs.length]).toEqual(['1.0.0', 2]);
    await vi.waitFor(() => expect(events.map(({ t }) => t)).toEqual(['up', 'hello', 'down', 'up', 'hello']), 15_000);
    expect(events.at(-1)).toMatchObject({ host: { version: '1.0.1' } });
    expect(first.info.version).toBe('1.0.1');
    for (const one of [first, second]) expect(await one.ask('send', { key: 'codex:a', text: 'hi', nonce: 'nonce-of-a-message' })).toEqual({ to: 'sent' });
    expect(second.info.version).toBe('1.0.1');
  });
});
