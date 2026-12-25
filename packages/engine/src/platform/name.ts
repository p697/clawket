import { system, type System } from './system';

const LONGEST = 96;

/** One line without control characters, so that a name cannot disturb what shows it. */
const clean = (name: string | undefined): string | undefined =>
  Array.from((name ?? '').normalize('NFC').replace(/\p{Cc}/gu, ' ').replace(/\s+/gu, ' ').trim())
    .slice(0, LONGEST)
    .join('') || undefined;

/** The name the user gave this computer, else its network name. */
export async function computerName(sys: System = system): Promise<string | undefined> {
  const given =
    sys.platform === 'darwin' ? await sys.run('/usr/sbin/scutil', ['--get', 'ComputerName'])
    : sys.platform === 'win32' ? sys.env.COMPUTERNAME
    : await sys.run('hostnamectl', ['--pretty']);
  return clean(given) ?? clean(sys.hostname.replace(/\.local$/i, ''));
}

/** A name other devices on the same network can resolve. Only where something answers for it. */
export async function nearName(sys: System = system): Promise<string | undefined> {
  const label = (name: string | undefined) => (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(name ?? '') ? `${name}.local` : undefined);
  if (sys.platform === 'darwin') return label((await sys.run('/usr/sbin/scutil', ['--get', 'LocalHostName']))?.trim());
  if (sys.platform === 'win32') return undefined;
  const name = label(sys.hostname.split('.')[0]);
  // It prints the name with its address, and exits with 0 when nobody answered.
  const answer = name && (await sys.run('avahi-resolve', ['-4', '-n', name]));
  return answer?.toLowerCase().startsWith(name!.toLowerCase()) ? name : undefined;
}
