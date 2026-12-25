import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { temporaryHome } from '../../test/home';
import { isAlive } from './process';
import { system, windowsProgram } from './system';

const node = (script: string, options = {}) => system.run(process.execPath, ['-e', script], { timeout: 10_000, ...options });

describe('running a program', () => {
  it('gives what it printed, and nothing when it fails or is missing', async () => {
    expect(await node('console.log("caf\\u00e9")')).toBe('caf\u00e9\n');
    expect(await node('console.log(1); process.exit(3)')).toBeUndefined();
    expect(await node('console.log(1); process.exit(3)', { partial: true })).toBe('1\n');
    expect(await system.run(process.execPath, ['a\0b'])).toBeUndefined();
    for (const partial of [undefined, true] as const) expect(await system.run('/nowhere/no-such-program', [], { partial })).toBeUndefined();
  });

  it('passes every argument as it is, never through a shell', async () => {
    const odd = ['a b', '$HOME', '`id`', '"', "'", ';', '%PATH%', '&&', '*'];
    const said = await system.run(process.execPath, ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...odd], { timeout: 10_000 });
    expect(JSON.parse(said!)).toEqual(odd);
  });

  it('gives it no input to wait for', async () => {
    expect(await node('process.stdin.on("end", () => console.log("closed")).resume()')).toBe('closed\n');
  });

  it('ends one that takes too long or prints too much', async () => {
    const start = Date.now();
    const said = await node('console.log(process.pid); process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)', { timeout: 1500, partial: true });
    expect(Date.now() - start).toBeLessThan(9000);
    const pid = Number(said);
    expect(pid).toBeGreaterThan(0);
    await expect.poll(() => isAlive(pid), { timeout: 5000 }).toBe(false);
    expect(await node('const block = "x".repeat(1 << 20); for (let n = 0; n < 20; n += 1) process.stdout.write(block)')).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('does not wait for what the program left behind, and ends its whole session when time is over', async () => {
    const leave = "const { spawn } = require('node:child_process'); const c = spawn('/bin/sleep', ['15'], { stdio: ['ignore', 'inherit', 'ignore'] }); c.unref(); console.log(c.pid)";
    const start = Date.now();
    expect(isAlive(Number(await node(leave)))).toBe(true);
    expect(Date.now() - start).toBeLessThan(9000);
    const pid = Number(await node(`${leave}; setInterval(() => {}, 1000)`, { timeout: 2500, partial: true, apart: true }));
    expect(pid).toBeGreaterThan(0);
    await expect.poll(() => isAlive(pid), { timeout: 5000 }).toBe(false);
  });
});

describe('launching something for the user', () => {
  it('gives its exit code, and nothing when it is missing', async () => {
    const launch = (code: number) => system.launch(process.execPath, ['-e', `process.exit(${code})`]);
    expect([await launch(0), await launch(4), await system.launch('/nowhere/no-such-program', []), await system.launch(process.execPath, ['a\0b'])]).toEqual([0, 4, undefined, undefined]);
  });

  it('leaves one that goes on running alone', async () => {
    const note = join(temporaryHome(), 'pid');
    const script = `require('node:fs').writeFileSync(${JSON.stringify(note)}, String(process.pid)); setTimeout(() => {}, 15_000)`;
    expect(await system.launch(process.execPath, ['-e', script])).toBe(0);
    const pid = Number(readFileSync(note, 'utf8'));
    expect(isAlive(pid)).toBe(true);
    process.kill(pid);
  });
});

describe('the computer itself', () => {
  it('answers without a program, and undefined for a file that is not there', () => {
    expect([system.platform, typeof system.hostname, typeof system.networks()]).toEqual([process.platform, 'string', 'object']);
    expect([system.read('/nowhere/at/all'), system.readLink('/nowhere/at/all')]).toEqual([undefined, undefined]);
  });

  it('names programs of Windows in full, wherever Windows is', () => {
    expect(windowsProgram(fakeSystem('win32', { env: { SystemRoot: 'D:\\Win' } }), 'reg.exe')).toBe('D:\\Win\\System32\\reg.exe');
    expect(windowsProgram(fakeSystem('win32'), 'reg.exe')).toBe('C:\\Windows\\System32\\reg.exe');
  });

  it.runIf(process.platform === 'win32')('finds the programs of this Windows', () => {
    for (const name of ['reg.exe', 'icacls.exe', 'ROUTE.EXE', 'rundll32.exe']) {
      expect(existsSync(windowsProgram(system, name)), name).toBe(true);
    }
  });
});
