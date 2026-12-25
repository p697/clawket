import { execFile } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { claudeEnvironment } from './environment.js';
import { ClaudeFault } from './errors.js';

type ExecutableSearch = Readonly<{
  platform?: NodeJS.Platform;
  home?: string;
  searchPath?: string;
  desktopDirectories?: readonly string[];
}>;

function desktopDirectories(platform: NodeJS.Platform, home: string): string[] {
  if (platform === 'darwin') return [join(home, 'Library', 'Application Support', 'Claude', 'claude-code')];
  if (platform === 'win32') return [join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Claude', 'claude-code')];
  return [];
}

function desktopExecutable(directory: string, platform: NodeJS.Platform): string | undefined {
  let versions: string[];
  try {
    versions = readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(entry.name))
      .map(entry => entry.name).sort((a, b) => {
        const left = a.split('.').map(Number), right = b.split('.').map(Number);
        return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
      });
  } catch { return undefined; }
  for (const version of versions) {
    // Desktop downloads its host runtime into user data. Never select the GUI,
    // SDK's packaged CLI or claude-code-vm's Linux guest executable.
    for (const folder of [join(directory, version), ...buildFolders(join(directory, version))]) {
      const candidates = platform === 'darwin'
        ? [join(folder, 'claude.app', 'Contents', 'MacOS', 'claude'), join(folder, 'claude')]
        : [join(folder, 'claude.exe')];
      for (const path of candidates) {
        try { accessSync(path, constants.X_OK); if (statSync(path).isFile()) return path; }
        catch { /* Missing or incomplete downloads are not installed runtimes. */ }
      }
    }
  }
  return undefined;
}

/**
 * Desktop 2.1.33x downloads each version into a build folder (`<version>/<build>/claude.app`) and
 * marks a checked download with `.verified`. Prefer verified builds, then the newest.
 */
function buildFolders(versionDirectory: string): string[] {
  try {
    return readdirSync(versionDirectory, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(entry.name) && !/\.app$/i.test(entry.name))
      .map(entry => {
        const path = join(versionDirectory, entry.name);
        let modified = 0;
        try { modified = statSync(path).mtimeMs; } catch { /* Ordered last. */ }
        return { path, verified: existsSync(join(path, '.verified')), modified };
      })
      .sort((a, b) => Number(b.verified) - Number(a.verified) || b.modified - a.modified)
      .map(entry => entry.path);
  } catch { return []; }
}

/** Default discovery prefers Desktop; explicit commands preserve the user's selection. */
export function resolveClaudeExecutable(command = 'claude', search: ExecutableSearch = {}): string {
  const platform = search.platform ?? process.platform;
  const home = search.home ?? homedir();
  const candidates = isAbsolute(command) || command.includes('/') || command.includes('\\') ? [command]
    : (search.searchPath ?? process.env.PATH ?? '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean).flatMap(dir => platform === 'win32'
      ? [join(dir, `${command}.exe`), join(dir, `${command}.cmd`), join(dir, command)] : [join(dir, command)]);
  let path: string | undefined;
  if (command === 'claude') {
    if (platform === 'darwin' || platform === 'win32') {
      for (const directory of search.desktopDirectories ?? desktopDirectories(platform, home)) {
        path = desktopExecutable(directory, platform);
        if (path) break;
      }
    }
    candidates.push(join(home, '.local', 'bin', platform === 'win32' ? 'claude.exe' : 'claude'));
  }
  path ??= candidates.find(candidate => existsSync(candidate));
  if (!path) throw new ClaudeFault('Open the Code tab in Claude Desktop to install its runtime, or install Claude Code CLI. Use --claude-command to select an executable.');
  const resolved = realpathSync(path);
  if (/\.cmd$/i.test(resolved)) return resolveNpmShim(dirname(resolved));
  return resolved;
}

/**
 * npm's Windows `claude.cmd` is not runnable with shell:false. Current releases'
 * bin is the native `bin/claude.exe` (copied in by postinstall);
 * older releases shipped `cli.js`.
 */
function resolveNpmShim(directory: string): string {
  const packageDirectory = join(directory, 'node_modules', '@anthropic-ai', 'claude-code');
  const native = join(packageDirectory, 'bin', 'claude.exe');
  if (existsSync(native)) {
    if (!isWindowsProgram(native)) throw new ClaudeFault('Claude Code is installed through npm, but its native program is missing (the install skipped scripts or optional packages). Reinstall it with npm install -g @anthropic-ai/claude-code@latest, then pair again.');
    return realpathSync(native);
  }
  const legacy = join(packageDirectory, 'cli.js');
  if (existsSync(legacy)) return realpathSync(legacy);
  throw new ClaudeFault('Claude Code was found as an npm command, but its program is not where npm installs it. Reinstall it with npm install -g @anthropic-ai/claude-code@latest, or select the executable with --claude-command.');
}

/** npm leaves a text placeholder at bin/claude.exe when postinstall or the platform package is skipped. */
function isWindowsProgram(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const header = Buffer.alloc(2);
    return readSync(fd, header, 0, 2, 0) === 2 && header.toString('latin1') === 'MZ';
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}
/** How to start Claude Code directly. Every caller also passes `env`; see `claudeEnvironment`. */
export function claudeCommand(executable: string, args: string[], clientVersion?: string): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const env = claudeEnvironment(clientVersion);
  return /\.[cm]?js$/i.test(executable) ? { command: process.execPath, args: [executable, ...args], env } : { command: executable, args, env };
}
export async function inspectClaudeInstallation(command = 'claude', search: ExecutableSearch = {}, clientVersion?: string): Promise<{ version: string; executable: string }> {
  const executable = resolveClaudeExecutable(command, search);
  const invocation = claudeCommand(executable, ['--version'], clientVersion);
  const version = await new Promise<string>((resolve, reject) => execFile(invocation.command, invocation.args,
    { env: invocation.env, timeout: 10000, maxBuffer: 4096, encoding: 'utf8', windowsHide: true }, (error, stdout) => error
      ? reject(new ClaudeFault('Claude Code could not start. Check Claude Desktop or the selected CLI.')) : resolve(stdout.trim())));
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\s|$)/.exec(version);
  if (!match || Number(match[1]) < 2 || Number(match[1]) === 2 && (Number(match[2]) < 1 || Number(match[2]) === 1 && Number(match[3]) < 280)) {
    const found = match ? `found ${match[1]}.${match[2]}.${match[3]}` : 'could not read its version';
    throw new ClaudeFault(`Clawket requires Claude Code 2.1.280 or newer (${found}). Update Claude Code (run claude update, or update Claude Desktop), then pair again.`);
  }
  return { version, executable };
}

export type ClaudeSignIn = 'signed-in' | 'signed-out' | 'unknown';

/**
 * The login an executable uses when Clawket starts it. Claude Desktop hands its own sign-in only to the
 * processes it starts, so a signed-in Desktop says nothing about this. Unreadable output stays `unknown`.
 */
export async function inspectClaudeSignIn(executable: string, clientVersion?: string): Promise<ClaudeSignIn> {
  const invocation = claudeCommand(executable, ['auth', 'status', '--json'], clientVersion);
  return new Promise(resolve => execFile(invocation.command, invocation.args,
    { env: invocation.env, timeout: 10000, maxBuffer: 16384, encoding: 'utf8', windowsHide: true }, (_error, stdout) => {
      // Signed-out status exits non-zero; its JSON is still the answer.
      try {
        const loggedIn = (JSON.parse(String(stdout)) as { loggedIn?: unknown } | null)?.loggedIn;
        resolve(loggedIn === true ? 'signed-in' : loggedIn === false ? 'signed-out' : 'unknown');
      } catch { resolve('unknown'); }
    }));
}

/**
 * The sign-in command to show. Every Claude Code executable for this user (Desktop's runtime or a CLI) keeps one
 * shared login under the same configuration, so `claude auth login` works whenever a terminal finds `claude`;
 * Desktop-only computers get the runtime's full path.
 */
export function claudeSignInCommand(executable: string, searchPath = process.env.PATH ?? '', platform = process.platform): string {
  const names = platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const onPath = searchPath.split(platform === 'win32' ? ';' : delimiter).filter(Boolean)
    .some(directory => names.some(name => existsSync(join(directory, name))));
  return onPath ? 'claude auth login' : `"${executable}" auth login`;
}
