import { execFileSync } from 'node:child_process';
import { chmodSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeSystem } from '../../test/fake-system';
import { temporaryHome } from '../../test/home';
import { makePrivate } from './private';

const ICACLS = 'C:\\Windows\\System32\\icacls.exe';

describe('a private folder', () => {
  it('gives its access list on Windows to the user and the system alone', async () => {
    const sys = fakeSystem('win32', { env: { USERDOMAIN: 'DESK', USERNAME: 'some one' }, programs: { [ICACLS]: '' } });
    expect(await makePrivate('C:\\x\\engine', sys)).toBe(true);
    expect(sys.calls.map(({ program, args }) => [program, ...args])).toEqual([
      [ICACLS, 'C:\\x\\engine', '/reset', '/Q'],
      [ICACLS, 'C:\\x\\engine', '/inheritance:r', '/grant:r', 'DESK\\some one:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '/Q'],
    ]);
  });

  it('says when it could not be made', async () => {
    expect(await makePrivate('C:\\x', fakeSystem('win32', { env: { USERNAME: 'a' } }))).toBe(false);
    // Without a user, the list would lock everybody out.
    const nobody = fakeSystem('win32', { programs: { [ICACLS]: '' } });
    expect([await makePrivate('C:\\x', nobody), nobody.calls]).toEqual([false, []]);
    expect(await makePrivate(join(temporaryHome(), 'gone'), fakeSystem('linux'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('is closed to others here', async () => {
    const home = temporaryHome();
    chmodSync(home, 0o755);
    expect([await makePrivate(home), statSync(home).mode & 0o777]).toEqual([true, 0o700]);
  });

  it.runIf(process.platform === 'win32')('passes its access list on to files on this Windows', async () => {
    const home = temporaryHome();
    // Everyone may read it before.
    execFileSync('icacls.exe', [home, '/grant', '*S-1-1-0:(OI)(CI)R', '/Q']);
    expect(await makePrivate(home)).toBe(true);
    writeFileSync(join(home, 'owner.token'), 'x');
    const list = execFileSync('icacls.exe', [join(home, 'owner.token')], { encoding: 'utf8' });
    const entries = list.split(/\r?\n/).filter((line) => line.includes(':('));
    expect(entries, list).toHaveLength(2);
    expect(entries.every((line) => line.includes('(I)(F)'))).toBe(true);
  });
});
