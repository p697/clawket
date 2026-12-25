import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { isAlive, startedAt, terminalPrograms } from './process';
import { system } from './system';

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
/** Larger than any process number of the three systems. */
const NOBODY = 2 ** 31 - 1;

describe('the start of a process', () => {
  it('is read on every system', async () => {
    const stat = `42 (odd) name) S 1 ${Array.from({ length: 17 }, (_, n) => n).join(' ')} 987654 5 6`;
    const linux = fakeSystem('linux', { files: { '/proc/sys/kernel/random/boot_id': 'b00t\n', '/proc/42/stat': stat } });
    expect([await startedAt(42, linux), await startedAt(43, linux), linux.calls]).toEqual(['b00t:987654', undefined, []]);

    const mac = fakeSystem('darwin', { programs: { '/bin/ps': (args) => (args.includes('42') ? 'Thu Dec 24 10:00:00 2026    \n' : undefined) } });
    expect([await startedAt(42, mac), await startedAt(43, mac)]).toEqual(['Thu Dec 24 10:00:00 2026', undefined]);
    // The words of another language or time zone would look like another start.
    expect(mac.calls[0]!.options.env).toMatchObject({ LC_ALL: 'C', TZ: 'UTC' });

    const windows = (said: string) => fakeSystem('win32', { programs: { [POWERSHELL]: said } });
    expect([await startedAt(42, windows('639021234567890123\r\n')), await startedAt(43, windows('You cannot call a method on a null value.'))]).toEqual(['639021234567890123', undefined]);
    for (const platform of ['linux', 'darwin', 'win32'] as const) expect(await startedAt(42, fakeSystem(platform))).toBeUndefined();
  });

  it('is the same every time for one process and different for another, on this computer', async () => {
    const own = [await startedAt(process.pid), await startedAt(process.pid)];
    expect(own[0]).toBeTruthy();
    expect(own[1]).toBe(own[0]);
    // The starts that macOS prints have whole seconds.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      const theirs = await startedAt(child.pid!);
      expect(theirs).toBeTruthy();
      expect(theirs).not.toBe(own[0]);
      expect([isAlive(child.pid!), isAlive(process.pid)]).toEqual([true, true]);
    } finally {
      child.kill('SIGKILL');
    }
    await once(child, 'exit');
    await expect.poll(() => isAlive(child.pid!)).toBe(false);
    expect([isAlive(NOBODY), await startedAt(NOBODY)]).toEqual([false, undefined]);
  }, 60_000);
});

describe('programs in a terminal', () => {
  const ps = ['  10 ttys001  /usr/local/bin/pi --resume', '  11 ??       pi in the background', '  12 ttys002  vim', '  13 pts/3    node pi', ' oops'].join('\n');
  const isPi = (command: string) => /\bpi\b/.test(command);

  it('are found with their folders on macOS and Linux', async () => {
    const mac = fakeSystem('darwin', { programs: { '/bin/ps': ps, '/usr/sbin/lsof': 'p10\nfcwd\nn/Users/someone/\u4e2d \u6587\np99\nfcwd\nn/other\n' } });
    expect(await terminalPrograms(isPi, mac)).toEqual([{ pid: 10, command: '/usr/local/bin/pi --resume', folder: '/Users/someone/\u4e2d \u6587' }]);
    expect(mac.calls[1]!.args.at(-1)).toBe('10,13');
    const linux = fakeSystem('linux', { programs: { ps }, links: { '/proc/13/cwd': '/work' } });
    expect(await terminalPrograms(isPi, linux)).toEqual([{ pid: 13, command: 'node pi', folder: '/work' }]);
  });

  it('are unknown, not none, where the system does not tell', async () => {
    expect(await terminalPrograms(isPi, fakeSystem('win32'))).toBeUndefined();
    expect(await terminalPrograms(isPi, fakeSystem('linux'))).toBeUndefined();
    expect(await terminalPrograms(isPi, fakeSystem('darwin', { programs: { '/bin/ps': '1 ?? launchd' } }))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('are read from this computer', async () => {
    // `[]` and not undefined: `ps` takes these arguments here.
    expect(await terminalPrograms((command) => command.includes('no such program anywhere'), system)).toEqual([]);
  });
});
