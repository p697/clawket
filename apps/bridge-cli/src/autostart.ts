import { existsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { getServiceStatus, installService, isAutostartUnsupportedError, listRuntimeProcesses, readPairingConfig, restartService, type ServiceStatus } from '@clawket/bridge-core';
import { inspectAgent, readAgentConfig, type AgentStatus, type AgentTarget } from './agent-inventory.js';
import { hermesPaused, listAutostart, type AutostartTarget } from './autostart-list.js';
import { startClaudeBackground } from './claude-code-lifecycle.js';
import { startCodexBackground } from './codex-lifecycle.js';
import { startDshBackground } from './deepseek-harness-lifecycle.js';
import { ownerLockBlocksStart } from './owner-lock-probe.js';
import { startPiBackground } from './pi-lifecycle.js';
import { isUpdateRunning } from './remote-update.js';

export const AUTOSTART_NOTE = 'Clawket now starts together with this computer.';

/** Written by a running service that starts remembered Agents; older versions only know OpenClaw and Hermes. */
export const AGENT_AUTOSTART_CAPABILITY = 'agents.autostart.v1';

/** Whether the shared service has work besides OpenClaw. */
export const serviceHasOtherRuntimes = (): boolean => ownsLoginItems() && (listAutostart().length > 0 || hermesNeedsService());

/** A login item belongs to the account, not to a redirected HOME (tests, sandboxes, sudo). */
function ownsLoginItems(): boolean {
  try { return resolve(userInfo().homedir) === resolve(homedir()); }
  // A container may run under an account without a user record, and has no login items either.
  catch { return false; }
}

function hermesNeedsService(): boolean {
  // The Hermes watchdog finds its children through `ps`, which Windows does not have.
  return process.platform !== 'win32' && !hermesPaused() && existsSync(join(homedir(), '.clawket', 'hermes-bridge.json'));
}

const starters = { codex: startCodexBackground, 'claude-code': startClaudeBackground, pi: startPiBackground, 'deepseek-harness': startDshBackground };

function startAgent({ backend, configPath }: AutostartTarget): Promise<void> {
  readAgentConfig(configPath);
  return starters[backend](['run', '--config', configPath, '--supervised'], join(dirname(configPath), `${backend}.log`), undefined, undefined, undefined, true);
}

const SUPERVISE_INTERVAL_MS = 30_000;
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;

/**
 * Starts remembered Agents that are not running. A runtime counts as stopped only when no process
 * holds its owner lock and its port refuses; anything unclear is left alone. A running one is
 * recognized by the lock file alone, never by polling the Agent. After the first round it must look
 * stopped twice in a row, so a restart by another command is not raced.
 */
export function superviseAutostart(log: (line: string) => void, dependencies: {
  list?: () => AutostartTarget[];
  inspect?: (target: AgentTarget) => Promise<Pick<AgentStatus, 'state'>>;
  start?: (target: AutostartTarget) => Promise<void>;
  locked?: (path: string) => boolean;
  updating?: () => boolean;
  now?: () => number;
} = {}): () => void {
  const { list = listAutostart, inspect = inspectAgent, start = startAgent, locked = ownerLockBlocksStart, updating = isUpdateRunning, now = Date.now } = dependencies;
  const history = new Map<string, { stopped: number; failures: number; notBefore: number }>();
  let running = false, stopped = false, firstRound = true;
  const round = async () => {
    if (running || stopped || updating()) return;
    running = true;
    try {
      for (const target of list()) {
        if (stopped) return;
        const key = `${target.backend}\n${target.configPath}`;
        const entry = history.get(key) ?? { stopped: 0, failures: 0, notBefore: 0 };
        history.set(key, entry);
        if (locked(join(dirname(target.configPath), 'sessions', 'owner.lock'))) { entry.stopped = 0; entry.failures = 0; continue; }
        if (now() < entry.notBefore) continue;
        if ((await inspect({ ...target, environment: 'custom' })).state !== 'stopped') { entry.stopped = 0; continue; }
        entry.stopped++;
        if ((entry.stopped < 2 && !firstRound) || stopped || updating()) continue;
        try {
          await start(target);
          entry.stopped = 0; entry.failures = 0;
          log(`Started the saved ${target.backend} connection.`);
        } catch (error) {
          entry.notBefore = now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(entry.failures++, 5));
          log(`Could not start the saved ${target.backend} connection: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
        }
      }
      firstRound = false;
    } catch (error) {
      log(`Automatic start check failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally { running = false; }
  };
  void round();
  const timer = setInterval(() => { void round(); }, SUPERVISE_INTERVAL_MS);
  timer.unref?.();
  return () => { stopped = true; clearInterval(timer); };
}

/**
 * Registers the shared background service after a pairing, without touching one that already runs:
 * it reads the remembered Agents by itself. A service that was stopped stays stopped when starting it
 * would also bring back OpenClaw or Hermes, unless this is for Hermes. Returns the lines worth showing.
 */
export function ensureAutostart(service = {
  status: getServiceStatus, install: installService, restart: restartService, foreground: () => listRuntimeProcesses().length > 0,
  openclaw: () => Boolean(readPairingConfig() || readPairingConfig('preview')),
}, wanted: { hermes?: boolean } = {}): string[] {
  try {
    if (!serviceHasOtherRuntimes()) return [];
    const status = service.status();
    if (status.installed && status.running) {
      return [...(status.capabilities?.includes(AGENT_AUTOSTART_CAPABILITY) ? [] : ['The background service is from an older version. To start this connection together with the computer, run: npx @p697/clawket@latest update']), ...lingerHint(status)];
    }
    // A bridge in someone's terminal and the service would refuse to run beside each other.
    if (service.foreground()) return [];
    if (status.installed && (service.openclaw() || (hermesNeedsService() && !wanted.hermes))) {
      return ['The background service was stopped, so this connection comes back only after you log in to this computer again. To turn everything on now, run: npx @p697/clawket@latest start'];
    }
    const next = status.installed ? service.restart() : service.install();
    return [status.installed ? 'Restarted the background service that was stopped.' : AUTOSTART_NOTE, ...lingerHint(next)];
  } catch (error) {
    if (isAutostartUnsupportedError(error)) return ['This computer has no service manager for automatic start. After a reboot, run the clawket start command again.'];
    return [`Pairing works, but automatic start could not be set up: ${error instanceof Error ? error.message : String(error)}`];
  }
}

/** Without lingering, systemd ends every user service at logout, so a headless computer goes offline. */
export function lingerHint(status: Pick<ServiceStatus, 'method' | 'installed'>, lingerDirectory = '/var/lib/systemd/linger'): string[] {
  if (!status.installed || status.method !== 'systemd-user') return [];
  if (existsSync(join(lingerDirectory, userInfo().username))) return [];
  return ['To stay connected after you log out of this computer, run: sudo loginctl enable-linger "$USER"'];
}
