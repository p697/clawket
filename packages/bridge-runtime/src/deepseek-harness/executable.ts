import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { DshFault } from './errors.js';

/** Symbolic configuration: resolved again on every start so a desktop update is picked up. */
export const DSH_AUTOMATIC_COMMAND = 'dsh';
const DESKTOP_RELATIVE_CLI = ['Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'];
const DESKTOP_RELATIVE_NODE = ['Contents', 'Resources', 'runtime', 'bin', 'node'];
/** The oldest release whose ACP profile, log v4 and lease behaviour were measured. */
export const DSH_MIN_VERSION = '0.2.2';

export interface DshInstallation { executable: string; source: 'desktop' | 'cli' | 'custom'; version: string; helperNode?: string }

function runnable(path: string): boolean {
  try { return statSync(path).isFile() && (accessSync(path, constants.X_OK), true); } catch { return false; }
}

/** Desktop app bundles, newest install location first. macOS only; Windows ships a different layout. */
export function desktopCandidates(home = homedir(), platform: string = process.platform): string[] {
  if (platform !== 'darwin') return [];
  return ['/Applications/DeepSeek Harness.app', join(home, 'Applications', 'DeepSeek Harness.app')];
}

export function findOnPath(command: string, path = process.env.PATH ?? ''): string | undefined {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, command);
    if (runnable(candidate)) return candidate;
  }
  // Background services often start with a minimal PATH.
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local', 'bin')]) {
    const candidate = join(dir, command);
    if (runnable(candidate)) return candidate;
  }
  return undefined;
}

/** Desktop first, as with Claude: its runtime matches the desktop's own data format. */
export function resolveDshExecutable(command = DSH_AUTOMATIC_COMMAND, options: { home?: string; platform?: string; path?: string } = {}): Omit<DshInstallation, 'version'> {
  if (command !== DSH_AUTOMATIC_COMMAND) {
    const explicit = isAbsolute(command) ? command : findOnPath(command, options.path);
    if (!explicit || !runnable(explicit)) throw new DshFault(`DeepSeek Harness command not found: ${command}`);
    return { executable: explicit, source: 'custom', ...helper(explicit) };
  }
  for (const app of desktopCandidates(options.home, options.platform)) {
    const cli = join(app, ...DESKTOP_RELATIVE_CLI);
    if (runnable(cli)) {
      const node = join(app, ...DESKTOP_RELATIVE_NODE);
      return { executable: cli, source: 'desktop', ...(existsSync(node) ? { helperNode: node } : {}) };
    }
  }
  const cli = findOnPath(command, options.path);
  if (cli) return { executable: cli, source: 'cli', ...helper(cli) };
  throw new DshFault('DeepSeek Harness was not found. Install the DeepSeek Harness desktop app or run: npm install -g @deepseek-ai/dsh');
}

function helper(executable: string): { helperNode?: string } {
  for (const dir of [dirname(executable), (() => { try { return dirname(realpathSync(executable)); } catch { return ''; } })()]) {
    if (dir && runnable(join(dir, 'node'))) return { helperNode: join(dir, 'node') };
  }
  return {};
}

export function compareVersions(left: string, right: string): number {
  const parse = (value: string) => value.split('-')[0].split('.').map(part => Number.parseInt(part, 10) || 0);
  const a = parse(left), b = parse(right);
  for (let index = 0; index < 3; index++) if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) - (b[index] ?? 0);
  return 0;
}

export async function inspectDshInstallation(command = DSH_AUTOMATIC_COMMAND): Promise<DshInstallation> {
  const resolved = resolveDshExecutable(command);
  const env = { ...process.env, PATH: [dirname(resolved.executable), process.env.PATH ?? ''].join(delimiter) };
  const version = await new Promise<string>((resolve, reject) => execFile(resolved.executable, ['--version'],
    { env, cwd: homedir(), timeout: 30_000, encoding: 'utf8' }, (error, stdout) => {
      const value = stdout.trim().split('\n').pop()?.trim() ?? '';
      if (error || !/^\d+\.\d+\.\d+/.test(value)) reject(new DshFault('DeepSeek Harness did not start. Open the desktop app once, or reinstall the CLI.'));
      else resolve(value);
    }));
  if (compareVersions(version, DSH_MIN_VERSION) < 0) throw new DshFault(`DeepSeek Harness ${version} is too old. Update to ${DSH_MIN_VERSION} or later.`);
  return { ...resolved, version };
}
