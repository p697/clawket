import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { AGENT_BACKENDS, type AgentBackend, type AgentTarget } from './agent-inventory.js';

/**
 * Agents the shared background service brings back after a reboot or a crash. One file per saved
 * pairing, written when a background runtime is up and removed by an explicit stop or reset, so the
 * service never revives what the user turned off.
 */
const directory = () => join(homedir(), '.clawket', 'autostart');
const scopePath = (target: Pick<AgentTarget, 'backend' | 'configPath'>) =>
  join(directory(), `${target.backend}-${createHash('sha256').update(target.configPath).digest('hex').slice(0, 24)}.json`);
export type AutostartTarget = Pick<AgentTarget, 'backend' | 'configPath'>;

export function rememberAutostart(backend: AgentBackend, configPath: string): void {
  try {
    const path = scopePath({ backend, configPath: resolve(configPath) });
    mkdirSync(directory(), { recursive: true, mode: 0o700 });
    const searchPath = mergedSearchPath(process.env.PATH, savedSearchPath(path));
    writeFileSync(`${path}.${process.pid}`, JSON.stringify({ backend, configPath: resolve(configPath), searchPath }), { mode: 0o600 });
    renameSync(`${path}.${process.pid}`, path);
  } catch (error) {
    // The runtime itself is up; only its next automatic start is lost.
    console.error(`Could not register automatic start: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * A login service starts with a bare PATH, where an Agent installed through nvm or Homebrew cannot be
 * found. Bring back the one from the terminal that paired it.
 */
export function restoreSearchPath(backend: AgentBackend, configPath: string): void {
  // The terminal's order comes first, or an old system Node would win over the one that Agent needs.
  process.env.PATH = mergedSearchPath(savedSearchPath(scopePath({ backend, configPath: resolve(configPath) })), process.env.PATH);
}

function savedSearchPath(path: string): string {
  try {
    const { searchPath } = JSON.parse(readFileSync(path, 'utf8')) as { searchPath?: unknown };
    return typeof searchPath === 'string' ? searchPath : '';
  } catch { return ''; }
}

function mergedSearchPath(first = '', then = ''): string {
  const entries = [...first.split(delimiter), ...then.split(delimiter)].filter(Boolean);
  return [...new Set(entries)].slice(0, 128).join(delimiter);
}

export function forgetAutostart(backend: AgentBackend, configPath: string): void {
  rmSync(scopePath({ backend, configPath: resolve(configPath) }), { force: true });
}

export function listAutostart(): AutostartTarget[] {
  if (!existsSync(directory())) return [];
  const targets: AutostartTarget[] = [];
  for (const name of readdirSync(directory()).filter(entry => entry.endsWith('.json')).slice(0, 32)) {
    try {
      const path = join(directory(), name);
      if (!lstatSync(path).isFile()) continue;
      const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<AutostartTarget>;
      if (!AGENT_BACKENDS.includes(value.backend as AgentBackend) || typeof value.configPath !== 'string' || !isAbsolute(value.configPath)) continue;
      const target = { backend: value.backend as AgentBackend, configPath: value.configPath };
      if (scopePath(target) !== path) continue;
      // A pairing that was deleted by hand has nothing left to start.
      if (existsSync(target.configPath)) targets.push(target); else rmSync(path, { force: true });
    } catch { /* An unreadable entry must not stop the others. */ }
  }
  return targets;
}

/** `clawket stop --backend hermes` must hold while the shared service keeps running for the others. */
const hermesPausePath = () => join(directory(), 'hermes.paused');
export const hermesPaused = (): boolean => existsSync(hermesPausePath());
export const resumeHermes = (): void => rmSync(hermesPausePath(), { force: true });
export function pauseHermes(): void {
  mkdirSync(directory(), { recursive: true, mode: 0o700 });
  writeFileSync(hermesPausePath(), '', { mode: 0o600 });
}
