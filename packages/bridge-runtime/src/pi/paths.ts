import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export function piPath(value: string, project: string): string {
  return resolve(project, value === '~' ? homedir() : value.startsWith('~/') ? join(homedir(), value.slice(2)) : value);
}

/** `sessionDir` of the first settings file that names one. */
function configuredSessionDirectory(files: string[]): string | undefined {
  for (const file of files) {
    try {
      if (!existsSync(file) || statSync(file).size > 1024 * 1024) continue;
      const settings = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (typeof settings.sessionDir === 'string' && settings.sessionDir) return settings.sessionDir;
    } catch { /* Pi owns settings diagnostics; history discovery must not rewrite settings. */ }
  }
  return undefined;
}

/** Match stable Pi's CLI > environment > project/global settings precedence without opening a native session. */
export function nativePiDirectory(project: string, agentDirectory: string, override?: string, env = process.env): string {
  const value = (override ?? env.PI_CODING_AGENT_SESSION_DIR)
    || configuredSessionDirectory([join(project, '.pi/settings.json'), join(agentDirectory, 'settings.json')]);
  return value ? piPath(value, project) : join(agentDirectory, 'sessions', `--${project.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`);
}

/**
 * Where the native sessions of all projects are. A directory that only one
 * project's settings name, or one relative to each project, is not among them.
 */
export function nativePiRoots(agentDirectory: string, env = process.env): string[] {
  const value = env.PI_CODING_AGENT_SESSION_DIR || configuredSessionDirectory([join(agentDirectory, 'settings.json')]);
  const everyProject = value && (value === '~' || value.startsWith('~/') || isAbsolute(value));
  return [join(agentDirectory, 'sessions'), ...(everyProject ? [piPath(value, homedir())] : [])];
}
