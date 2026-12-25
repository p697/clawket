import { describe, expect, it } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { computerName, nearName } from './name';

const SCUTIL = '/usr/sbin/scutil';

describe('the name of the computer', () => {
  it('is the one its user gave it, on every system', async () => {
    const mac = fakeSystem('darwin', { hostname: 'mini.local', programs: { [SCUTIL]: ([, what]) => (what === 'ComputerName' ? '\u5c0f\u732b\u7684 Mac\n' : 'Mini') } });
    const linux = fakeSystem('linux', { hostname: 'box', programs: { hostnamectl: 'The Box\n' } });
    const windows = fakeSystem('win32', { hostname: 'desk', env: { COMPUTERNAME: 'DESK-7' } });
    expect([await computerName(mac), await computerName(linux), await computerName(windows)]).toEqual(['\u5c0f\u732b\u7684 Mac', 'The Box', 'DESK-7']);
    expect(windows.calls).toEqual([]);
  });

  it('falls back to the network name, and to nothing', async () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(await computerName(fakeSystem(platform, { hostname: 'box.local' }))).toBe('box');
      expect(await computerName(fakeSystem(platform))).toBeUndefined();
    }
    // No pretty name is set: the program answers with an empty line.
    expect(await computerName(fakeSystem('linux', { hostname: 'box', programs: { hostnamectl: '\n' } }))).toBe('box');
  });

  it('is one short line', async () => {
    const name = `a\u0007b\r\n  c${'\u732b'.repeat(200)}`;
    const shown = await computerName(fakeSystem('win32', { env: { COMPUTERNAME: name } }));
    expect([shown!.startsWith('a b c\u732b'), Array.from(shown!).length]).toEqual([true, 96]);
  });
});

describe('the name on the local network', () => {
  it('is offered only where something answers for it', async () => {
    expect(await nearName(fakeSystem('darwin', { programs: { [SCUTIL]: 'Mini-2\n' } }))).toBe('Mini-2.local');
    expect(await nearName(fakeSystem('win32', { hostname: 'desk', env: { COMPUTERNAME: 'DESK' } }))).toBeUndefined();
    const linux = (answer?: string) => fakeSystem('linux', { hostname: 'Box.lan', programs: answer === undefined ? {} : { 'avahi-resolve': answer } });
    expect(await nearName(linux('box.local\t192.168.1.4\n'))).toBe('Box.local');
    // Avahi is not installed, or is and gets no answer.
    expect([await nearName(linux()), await nearName(linux(''))]).toEqual([undefined, undefined]);
  });

  it('is never one that is no host name', async () => {
    for (const name of ['', 'a b', '-n', 'a.b', 'x'.repeat(64)]) {
      expect(await nearName(fakeSystem('darwin', { programs: { [SCUTIL]: name } })), name).toBeUndefined();
    }
    const linux = fakeSystem('linux', { hostname: '--help', programs: { 'avahi-resolve': '--help.local' } });
    expect([await nearName(linux), linux.calls]).toEqual([undefined, []]);
  });
});
