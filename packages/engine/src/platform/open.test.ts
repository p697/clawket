import { describe, expect, it } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { canOpen, openFile, openUrl } from './open';

const SYSTEM32 = 'C:\\Windows\\System32';
const EXPLORER = 'C:\\Windows\\explorer.exe';
const URL = 'codex://threads/0199?from=a%20b';
const ran = (sys: ReturnType<typeof fakeSystem>) => sys.calls.map(({ program, args }) => [program, ...args]);

describe('opening a link in its app', () => {
  it('uses the program of each system, and only where the app is registered', async () => {
    const mac = fakeSystem('darwin', { env: { ELECTRON_RUN_AS_NODE: '1', LANG: 'C' }, programs: { '/usr/bin/open': '' } });
    expect([await openUrl(URL, mac), ran(mac)]).toEqual([true, [['/usr/bin/open', URL]]]);
    expect(mac.calls[0]!.options.env).toEqual({ LANG: 'C' });

    const linux = fakeSystem('linux', { programs: { 'xdg-mime': 'codex.desktop\n', 'xdg-open': '' } });
    expect([await openUrl(URL, linux), ran(linux)]).toEqual([true, [['xdg-mime', 'query', 'default', 'x-scheme-handler/codex'], ['xdg-open', URL]]]);
    const bare = fakeSystem('linux', { programs: { 'xdg-mime': '\n', 'xdg-open': '' } });
    expect([await openUrl(URL, bare), ran(bare).length]).toEqual([false, 1]);

    const programs = { [`${SYSTEM32}\\reg.exe`]: '(Default) REG_SZ "codex.exe" "%1"', [`${SYSTEM32}\\rundll32.exe`]: '' };
    const windows = fakeSystem('win32', { programs });
    expect([await openUrl(URL, windows), ran(windows)]).toEqual([true, [
      [`${SYSTEM32}\\reg.exe`, 'query', 'HKCR\\codex\\shell\\open\\command'], [`${SYSTEM32}\\rundll32.exe`, 'url.dll,FileProtocolHandler', URL],
    ]]);
    expect(await canOpen('codex', fakeSystem('win32'))).toBe(false);
  });

  it('says no where nothing opened it, and where the program is missing', async () => {
    const failing = fakeSystem('linux', { programs: { 'xdg-mime': 'codex.desktop', 'xdg-open': 3 } });
    expect([await openUrl(URL, failing), await openFile('/a', 'open', failing)]).toEqual([false, false]);
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect([await openUrl(URL, fakeSystem(platform)), await openFile('/a', 'open', fakeSystem(platform))], platform).toEqual([false, false]);
    }
  });

  it('takes nothing that could be an option, a file or a second argument', async () => {
    for (const url of ['-a Terminal', '--help', '/etc/passwd', 'file:///Applications/Calculator.app', 'FILE:///x', 'codex://a b', 'codex://a"b', '']) {
      for (const platform of ['darwin', 'linux', 'win32'] as const) {
        const sys = fakeSystem(platform, { programs: { '/usr/bin/open': '', 'xdg-open': '', 'xdg-mime': 'x' } });
        expect([await openUrl(url, sys), sys.calls], `${platform} ${url}`).toEqual([false, []]);
      }
    }
  });
});

describe('showing a file', () => {
  it('opens it or selects it in its folder', async () => {
    const run = async (platform: NodeJS.Platform, path: string) => {
      const sys = fakeSystem(platform, { programs: { '/usr/bin/open': '', 'xdg-open': '', [EXPLORER]: 1 } });
      return [await openFile(path, 'open', sys), await openFile(path, 'find', sys), ...ran(sys)];
    };
    expect(await run('darwin', '/a b/c.pdf')).toEqual([true, true, ['/usr/bin/open', '/a b/c.pdf'], ['/usr/bin/open', '-R', '/a b/c.pdf']]);
    expect(await run('linux', '/a b/c.pdf')).toEqual([true, true, ['xdg-open', '/a b/c.pdf'], ['xdg-open', '/a b']]);
    expect(await run('win32', 'C:\\a b\\c.pdf')).toEqual([true, true, [EXPLORER, '"C:\\a b\\c.pdf"'], [EXPLORER, '/select,"C:\\a b\\c.pdf"']]);
  });

  it('refuses a path that is not complete or would end its own quotes', async () => {
    const mac = fakeSystem('darwin', { programs: { '/usr/bin/open': '' } });
    const windows = fakeSystem('win32', { programs: { [EXPLORER]: '' } });
    expect([await openFile('-R', 'open', mac), await openFile('a.pdf', 'find', mac), mac.calls]).toEqual([false, false, []]);
    expect([await openFile('a.pdf', 'open', windows), await openFile('C:\\a" /root,"C:\\b', 'find', windows), windows.calls]).toEqual([false, false, []]);
  });
});
