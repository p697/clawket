import { powershell, system, type System } from './system';

/** Whether a process with this number exists. One of another user exists as well. */
export function isAlive(pid: number): boolean {
  try {
    // Signal 0 is not a signal: it only asks.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * When a process started, as the system says it and only good for comparing: a number that a new process got
 * again has another start. Undefined when the system does not tell, which proves nothing.
 */
export async function startedAt(pid: number, sys: System = system): Promise<string | undefined> {
  if (sys.platform === 'linux') {
    const boot = sys.read('/proc/sys/kernel/random/boot_id')?.trim();
    // The name in brackets can hold anything, brackets included. The start is the 20th field after it.
    const stat = sys.read(`/proc/${pid}/stat`);
    const ticks = stat?.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    return boot && ticks ? `${boot}:${ticks}` : undefined;
  }
  if (sys.platform === 'win32') {
    const said = await powershell(sys, `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Math.trunc(pid)}').CreationDate.ToUniversalTime().Ticks`);
    return /^\d+$/.exec(said?.trim() ?? '')?.[0];
  }
  const said = await sys.run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...sys.env, LC_ALL: 'C', TZ: 'UTC' } });
  return said?.trim() || undefined;
}

export interface TerminalProgram {
  pid: number;
  /** The program with its arguments. */
  command: string;
  folder: string;
}

/**
 * Programs that people run in a terminal, with the folder they run in, for an Agent that leaves no other trace
 * of being open. Undefined when the system does not tell, which is not the same as none.
 */
export async function terminalPrograms(matches: (command: string) => boolean, sys: System = system): Promise<TerminalProgram[] | undefined> {
  if (sys.platform === 'win32') return undefined;
  // Without a UTF-8 locale both programs escape every other letter of a path.
  const env = { ...sys.env, LC_ALL: sys.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' };
  const rows = await sys.run(sys.platform === 'darwin' ? '/bin/ps' : 'ps', ['-axo', 'pid=,tty=,args='], { env });
  if (rows === undefined) return undefined;
  const found = rows.split('\n').flatMap((row) => {
    const [, pid, terminal, command] = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(row) ?? [];
    return pid && command && !terminal!.startsWith('?') && matches(command) ? [{ pid: Number(pid), command }] : [];
  });
  if (found.length === 0) return [];
  const folders = sys.platform === 'darwin' ? await macFolders(found.map(({ pid }) => pid), sys, env)
    : new Map(found.map(({ pid }) => [pid, sys.readLink(`/proc/${pid}/cwd`)]));
  // One that ended meanwhile is gone from both lists.
  return found.flatMap((program) => {
    const folder = folders.get(program.pid);
    return folder ? [{ ...program, folder }] : [];
  });
}

async function macFolders(pids: number[], sys: System, env: NodeJS.ProcessEnv): Promise<Map<number, string>> {
  // Lines of `p<pid>`, `fcwd` and `n<folder>`. It fails when one of the processes has ended.
  const said = (await sys.run('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], { env, partial: true })) ?? '';
  const folders = new Map<number, string>();
  let pid = 0;
  for (const line of said.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n')) folders.set(pid, line.slice(1));
  }
  return folders;
}
