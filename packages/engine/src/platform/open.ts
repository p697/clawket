import { dirname, isAbsolute, win32 } from 'node:path';
import { system, windowsProgram, type System } from './system';

const schemeOf = (url: string): string | undefined => /^([a-z][a-z0-9+.-]*):[^\s"]+$/i.exec(url)?.[1]?.toLowerCase();

/** Whether an app is registered for links of this kind. macOS says so only when one is opened. */
export async function canOpen(scheme: string, sys: System = system): Promise<boolean> {
  if (sys.platform === 'darwin') return true;
  if (sys.platform === 'win32') return (await sys.run(windowsProgram(sys, 'reg.exe'), ['query', `HKCR\\${scheme}\\shell\\open\\command`])) !== undefined;
  return Boolean((await sys.run('xdg-mime', ['query', 'default', `x-scheme-handler/${scheme}`]))?.trim());
}

/** Opens a link in the app that is registered for it. False when none took it. */
export async function openUrl(url: string, sys: System = system): Promise<boolean> {
  const scheme = schemeOf(url);
  // `file:` would run programs, and this is for links of apps and web pages.
  if (!scheme || scheme === 'file' || !(await canOpen(scheme, sys))) return false;
  if (sys.platform === 'win32') return (await sys.launch(windowsProgram(sys, 'rundll32.exe'), ['url.dll,FileProtocolHandler', url])) === 0;
  return openWith(sys, [url]);
}

/**
 * `open`: in the app the user opens such files with. `find`: selected in its folder. The caller decides which
 * files may be opened at all: opening a program runs it.
 */
export async function openFile(path: string, how: 'open' | 'find', sys: System = system): Promise<boolean> {
  if (sys.platform !== 'win32') {
    if (!isAbsolute(path)) return false;
    if (how === 'open') return openWith(sys, [path]);
    return openWith(sys, sys.platform === 'darwin' ? ['-R', path] : [dirname(path)]);
  }
  if (!win32.isAbsolute(path) || path.includes('"')) return false;
  // Explorer reads its command line itself, and ends with 1 when all went well.
  const explorer = win32.join(sys.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe');
  const args = [how === 'find' ? `/select,"${path}"` : `"${path}"`];
  return (await sys.launch(explorer, args, { verbatim: true })) !== undefined;
}

const openWith = async (sys: System, args: string[]): Promise<boolean> => {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = sys.env;
  return (await sys.launch(sys.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', args, { env })) === 0;
};
