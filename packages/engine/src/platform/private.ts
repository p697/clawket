import { chmodSync } from 'node:fs';
import { system, windowsProgram, type System } from './system';

/** The SID of the system account, whose name is translated. Backups and virus scanners run as it. */
const SYSTEM_ACCOUNT = '*S-1-5-18';

/**
 * Leaves a folder, and everything created in it later, to its user alone. False when the system refused.
 * Windows ignores file modes, so there the folder gets an access list that its files inherit. `/grant:r`
 * replaces entries of the accounts it names only, so what others were given is taken away first.
 */
export async function makePrivate(folder: string, sys: System = system): Promise<boolean> {
  if (sys.platform !== 'win32') {
    try {
      chmodSync(folder, 0o700);
      return true;
    } catch {
      return false;
    }
  }
  const { USERDOMAIN: domain, USERNAME: user } = sys.env;
  if (!user) return false;
  const account = domain ? `${domain}\\${user}` : user;
  const everything = '(OI)(CI)F';
  const icacls = windowsProgram(sys, 'icacls.exe');
  if (await sys.run(icacls, [folder, '/reset', '/Q']) === undefined) return false;
  const done = await sys.run(icacls, [
    folder, '/inheritance:r', '/grant:r', `${account}:${everything}`, `${SYSTEM_ACCOUNT}:${everything}`, '/Q',
  ]);
  return done !== undefined;
}
