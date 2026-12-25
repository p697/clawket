import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { temporaryHome } from '../../test/home';
import { proxyFor, userEnvironment } from './env';
import { system, type System } from './system';

const REG = 'C:\\Windows\\System32\\reg.exe';
const HOST = 'link.clawket.ai';

const answer = (env: Record<string, string>) =>
  `Last login: today\n<<<\0${Object.entries(env).map(([name, value]) => `${name}=${value}\0`).join('')}>>>\nbye\n`;

describe('the environment of the user', () => {
  it.skipIf(process.platform === 'win32')('takes programs and settings from the login shell, asked once', async () => {
    const sys = fakeSystem('darwin', {
      env: { SHELL: '/bin/fish', PATH: '/usr/bin:/bin', HOME: '/home/someone', ELECTRON_RUN_AS_NODE: '1', OWN: 'mine' },
      programs: { '/bin/fish': answer({ PATH: '/opt/homebrew/bin:/usr/bin:relative', CODEX_HOME: '/work/a=b', OWN: 'theirs', PWD: '/x', SHLVL: '2', LINES: 'one\ntwo' }) },
    });
    const env = await userEnvironment(sys);
    expect(env).toEqual({
      SHELL: '/bin/fish', HOME: '/home/someone', OWN: 'mine', CODEX_HOME: '/work/a=b', LINES: 'one\ntwo',
      PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/local/bin:/home/someone/.local/bin:/home/someone/.npm-global/bin:/home/someone/.volta/bin:/home/someone/.bun/bin',
    });
    expect(await userEnvironment(sys)).toBe(env);
    expect(sys.calls).toHaveLength(1);
    expect(sys.calls[0]!.options).toMatchObject({ timeout: 3000, apart: true });
    expect(sys.calls[0]!.options.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE');
  });

  it.skipIf(process.platform === 'win32')('knows the usual folders when the shell does not answer', async () => {
    for (const said of ['', '<<<\0PATH=/half', undefined]) {
      const sys = fakeSystem('linux', { env: { SHELL: '/bin/bash', PATH: '/usr/bin' }, programs: said === undefined ? {} : { '/bin/bash': said } });
      expect((await userEnvironment(sys)).PATH, String(said)).toMatch(/^\/usr\/bin:\/opt\/homebrew\/bin:.*:\/home\/someone\/\.bun\/bin$/);
    }
  });

  it('asks a shell that was too slow again, but not at once', async () => {
    vi.useFakeTimers();
    try {
      const said = [undefined, answer({ PATH: '/later' }), answer({ PATH: '/never' })];
      const sys = fakeSystem('linux', { env: { SHELL: '/bin/bash' }, programs: { '/bin/bash': () => said[sys.calls.length - 1] } });
      const path = async () => (await userEnvironment(sys)).PATH!.split(':')[0];
      expect([await path(), await path(), sys.calls.length]).toEqual(['/opt/homebrew/bin', '/opt/homebrew/bin', 1]);
      vi.advanceTimersByTime(60_000);
      expect(await Promise.all([path(), path()])).toEqual(['/later', '/later']);
      vi.advanceTimersByTime(600_000);
      expect([await path(), sys.calls.length]).toEqual(['/later', 2]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is that of the process on Windows', async () => {
    const sys = fakeSystem('win32', { env: { Path: 'C:\\a;C:\\b', ELECTRON_RUN_AS_NODE: '1' } });
    expect([await userEnvironment(sys), sys.calls]).toEqual([{ Path: 'C:\\a;C:\\b' }, []]);
  });

  it.skipIf(process.platform === 'win32')('is read from a real shell, noise and a program it leaves behind included', async () => {
    const home = temporaryHome();
    const shell = join(home, 'shell');
    writeFileSync(shell, '#!/bin/sh\necho "welcome <<<"\nsleep 15 &\nexport FROM_SHELL="yes it is"\nshift\neval "$1"\n');
    chmodSync(shell, 0o700);
    const start = Date.now();
    // A busy computer may need longer than the engine would wait.
    const run: System['run'] = (program, args, options) => system.run(program, args, { ...options, timeout: 12_000 });
    const env = await userEnvironment({ ...system, platform: process.platform, home, hostname: '', env: { PATH: '/usr/bin:/bin', SHELL: shell }, run });
    expect([env.FROM_SHELL, Date.now() - start < 14_000]).toEqual(['yes it is', true]);
  });
});

describe('the proxy', () => {
  const mac = (lines: string) => fakeSystem('darwin', { programs: { '/usr/sbin/scutil': `<dictionary> {\n${lines}\n}\n` } });
  const on = '  HTTPSEnable : 1\n  HTTPSPort : 7890\n  HTTPSProxy : 127.0.0.1\n  SOCKSEnable : 1';
  const windows = (values: Record<string, string>) =>
    fakeSystem('win32', { programs: { [REG]: `\r\nHKEY_CURRENT_USER\\Software\r\n${Object.entries(values).map(([name, value]) => `    ${name}    ${value}`).join('\r\n')}\r\n` } });

  it('comes from the engine\'s variable, then the usual ones, then the system', async () => {
    const everything = { CLAWKET_ENGINE_PROXY: 'http://one:1', HTTPS_PROXY: 'http://two:2', ALL_PROXY: 'http://three:3' };
    const { CLAWKET_ENGINE_PROXY: _, ...usual } = everything;
    expect(await proxyFor(HOST, fakeSystem('linux', { env: everything }))).toBe('http://one:1');
    expect(await proxyFor(HOST, fakeSystem('linux', { env: usual }))).toBe('http://two:2');
    expect(await proxyFor(HOST, fakeSystem('linux', { env: { all_proxy: 'three:3' } }))).toBe('http://three:3');
    // Only the user's terminal has it, and the engine was started by the system.
    const shell = fakeSystem('darwin', { env: { SHELL: '/bin/zsh' }, programs: { '/bin/zsh': answer({ https_proxy: 'http://four:4' }) } });
    expect(await proxyFor(HOST, shell)).toBe('http://four:4');
    expect(await proxyFor(HOST, fakeSystem('linux', { env: { HTTPS_PROXY: 'socks5h://five:5', all_proxy: 'http://six:6' } }))).toBe('http://six:6');
    expect(await proxyFor(HOST, mac(on))).toBe('http://127.0.0.1:7890');
    expect(await proxyFor(HOST, windows({ ProxyEnable: 'REG_DWORD    0x1', ProxyServer: 'REG_SZ    10.0.0.2:8080' }))).toBe('http://10.0.0.2:8080');
    expect(await proxyFor(HOST, windows({ ProxyEnable: 'REG_DWORD    0x1', ProxyServer: 'REG_SZ    http=a:1;https=b:2' }))).toBe('http://b:2');
  });

  it('is none where it is switched off, missing or not one for HTTPS', async () => {
    const none = [
      fakeSystem('linux'), fakeSystem('darwin'), fakeSystem('win32'), mac('  HTTPSEnable : 0\n  HTTPSProxy : 127.0.0.1'), mac('  HTTPEnable : 1\n  HTTPProxy : a'),
      windows({ ProxyEnable: 'REG_DWORD    0x0', ProxyServer: 'REG_SZ    a:1' }), windows({ ProxyEnable: 'REG_DWORD    0x1', ProxyServer: 'REG_SZ    http=a:1' }),
      fakeSystem('linux', { env: { HTTPS_PROXY: 'socks5://127.0.0.1:7891' } }), fakeSystem('linux', { env: { HTTPS_PROXY: 'http://' } }),
    ];
    for (const [n, sys] of none.entries()) expect(await proxyFor(HOST, sys), `case ${n}`).toBeUndefined();
  });

  it('is left out for the hosts the user excepted', async () => {
    const list = (...hosts: string[]) => mac(`${on}\n  ExceptionsList : <array> {\n${hosts.map((host, n) => `    ${n} : ${host}`).join('\n')}\n  }`);
    expect(await proxyFor(HOST, list('localhost', '*.clawket.ai'))).toBeUndefined();
    expect(await proxyFor(HOST, list('192.168.0.0/16', '*.example.com', 'awket.ai'))).toBe('http://127.0.0.1:7890');
    expect(await proxyFor(HOST, fakeSystem('linux', { env: { HTTPS_PROXY: 'http://a:1', NO_PROXY: 'localhost, .Clawket.ai' } }))).toBeUndefined();
    expect(await proxyFor(HOST, fakeSystem('linux', { env: { HTTPS_PROXY: 'http://a:1', no_proxy: '*' } }))).toBeUndefined();
    expect(await proxyFor(HOST, windows({ ProxyEnable: 'REG_DWORD    0x1', ProxyServer: 'REG_SZ    a:1', ProxyOverride: 'REG_SZ    <local>;link.clawket.ai' }))).toBeUndefined();
  });
});
