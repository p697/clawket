import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HERMES_GATEWAY_OWNER_PATH, extractHostname, extractPort, isRecord } from './internal.js';

const GATEWAY_RUN_COMMAND = /\bgateway\s+run\b/;
// `ps -o lstart` under LC_ALL=C/TZ=UTC, e.g. "Wed Oct  1 01:39:23 2026".
const PS_IDENTITY_LINE = /^\s*([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s+(\S.*?)\s*$/;

type HermesProcessIdentity = { startedAt: string; command: string };
type InspectHermesProcess = (pid: number) => Promise<HermesProcessIdentity | null>;

/**
 * Evidence that Clawket started one gateway process. It names the process
 * by PID plus OS start time, so a reused PID never inherits ownership, and
 * holds no credential.
 */
type HermesGatewayOwnerRecord = {
  version: 1;
  pid: number;
  startedAt: string;
  apiBaseUrl: string;
  hermesHomePath: string;
  /** The Clawket process that started it. Bridges up to 3.1.24 neither write nor read this. */
  startedBy?: GatewayStarter;
};
type GatewayStarter = { pid: number; startedAt: string };

export type HermesGatewayScope = {
  ownerPath: string;
  apiBaseUrl: string;
  hermesHomePath: string;
};

export type HermesGatewayOwnership =
  | { owned: true; pid: number; startedBy?: GatewayStarter }
  | { owned: false; reason: 'no_record' | 'invalid_record' | 'other_scope' | 'process_changed' };

/**
 * Starts a Clawket-managed gateway. `replace` lets Hermes retire this HERMES_HOME's
 * previous gateway itself; without it Hermes ends when one is running.
 */
export function spawnHermesGateway(input: {
  command: string;
  apiBaseUrl: string;
  apiKey: string;
  hermesHomePath: string;
  replace: boolean;
  log: (line: string) => void;
}): ChildProcess {
  // Hermes gateway stdout/stderr may contain prompts, assistant replies,
  // tool invocations, and other session data. Clawket must not persist
  // that content to its log files, so by default we route the child's
  // stdio to /dev/null via `stdio: 'ignore'`. Diagnostic metadata
  // (startup, health probe, exit code) is emitted via the bridge's own
  // logger and is unaffected. For local debugging, opt in with
  // `CLAWKET_HERMES_VERBOSE=1`; verbose output may contain sensitive data
  // and must not be shared.
  const verbose = process.env.CLAWKET_HERMES_VERBOSE === '1';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HERMES_HOME: input.hermesHomePath,
    API_SERVER_ENABLED: 'true',
    API_SERVER_KEY: input.apiKey,
    API_SERVER_HOST: extractHostname(input.apiBaseUrl),
    API_SERVER_PORT: String(extractPort(input.apiBaseUrl)),
  };
  // Strip the bridge token before inheriting env into hermes gateway.
  // Hermes does not need it, and we keep its blast radius minimal.
  delete env.CLAWKET_HERMES_BRIDGE_TOKEN;
  const child = spawn(input.command, ['gateway', 'run', ...(input.replace ? ['--replace'] : [])], {
    env,
    stdio: verbose ? 'pipe' : 'ignore',
  });
  if (verbose) {
    input.log(
      'CLAWKET_HERMES_VERBOSE=1: forwarding hermes gateway stdio to bridge logs. ' +
        'Output may contain prompts, responses, and other session data; do not share these logs.',
    );
    child.stdout?.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) input.log(`[hermes] ${text}`);
    });
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) input.log(`[hermes] ${text}`);
    });
  }
  return child;
}

/** Reads a live process's OS start time and command line; null when it is gone or cannot be inspected. */
export async function inspectHermesProcess(pid: number): Promise<HermesProcessIdentity | null> {
  const match = PS_IDENTITY_LINE.exec(await readProcess(pid, ['lstart=', 'args=']));
  return match ? { startedAt: match[1].replace(/\s+/g, ' '), command: match[2] } : null;
}

/** Whether this Hermes home already has a live gateway, by the PID record Hermes itself keeps there. */
export async function isHermesGatewayRunning(hermesHomePath: string): Promise<boolean> {
  try {
    const record: unknown = JSON.parse(await readFile(join(hermesHomePath, 'gateway.pid'), 'utf8'));
    const pid = isRecord(record) ? record.pid : record;
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}

/** One line of `ps` about a process; empty when it is gone or cannot be inspected. */
function readProcess(pid: number, columns: string[]): Promise<string> {
  if (process.platform === 'win32' || !Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve('');
  return new Promise((resolve) => {
    execFile('ps', ['-ww', ...columns.flatMap((column) => ['-o', column]), '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
      timeout: 3_000,
      windowsHide: true,
    }, (error, stdout) => {
      resolve(error ? '' : stdout.split('\n').find((candidate) => candidate.trim()) ?? '');
    });
  });
}

/** Records a gateway this process just spawned. Returns false when its identity cannot be read or saved. */
export async function recordClawketHermesGateway(
  scope: HermesGatewayScope,
  pid: number,
  inspect: InspectHermesProcess = inspectHermesProcess,
  starterPid?: number,
): Promise<boolean> {
  const [identity, starter] = await Promise.all([inspect(pid), starterPid === undefined ? null : inspect(starterPid)]);
  if (!identity || !GATEWAY_RUN_COMMAND.test(identity.command)) return false;
  const record: HermesGatewayOwnerRecord = {
    version: 1,
    pid,
    startedAt: identity.startedAt,
    apiBaseUrl: scope.apiBaseUrl,
    hermesHomePath: scope.hermesHomePath,
    ...(starterPid !== undefined && starter ? { startedBy: { pid: starterPid, startedAt: starter.startedAt } } : {}),
  };
  return writeOwnerRecord(scope.ownerPath, record);
}

async function writeOwnerRecord(ownerPath: string, record: HermesGatewayOwnerRecord): Promise<boolean> {
  const temporaryPath = `${ownerPath}.${process.pid}.tmp`;
  try {
    await mkdir(dirname(ownerPath), { recursive: true, mode: 0o700 });
    await writeFile(temporaryPath, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temporaryPath, ownerPath);
    return true;
  } catch {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    return false;
  }
}

/**
 * Proves that the recorded gateway for this API and Hermes home is still the
 * exact process Clawket started. A user-started gateway, a replaced gateway or
 * a reused PID is never Clawket-owned.
 */
export async function proveClawketHermesGateway(
  scope: HermesGatewayScope,
  inspect: InspectHermesProcess = inspectHermesProcess,
): Promise<HermesGatewayOwnership> {
  const record = await loadOwnerRecord(scope.ownerPath);
  if (typeof record === 'string') return { owned: false, reason: record };
  if (record.apiBaseUrl !== scope.apiBaseUrl || record.hermesHomePath !== scope.hermesHomePath) {
    return { owned: false, reason: 'other_scope' };
  }
  if (!await isRecordedGatewayAlive(record, inspect)) return { owned: false, reason: 'process_changed' };
  return { owned: true, pid: record.pid, ...(record.startedBy ? { startedBy: record.startedBy } : {}) };
}

/** Whether another process that started this gateway still runs, and so expects its own key to work. */
export async function isGatewayStarterAlive({ pid, startedBy }: { pid: number; startedBy?: GatewayStarter }): Promise<boolean> {
  if (!startedBy) return hasLiveParent(pid);
  if (startedBy.pid === process.pid) return false;
  return (await inspectHermesProcess(startedBy.pid))?.startedAt === startedBy.startedAt;
}

/**
 * For a record that names no starter. A process keeps the parent that started it
 * until that parent ends, then moves to init or to the user's systemd. Any other
 * parent, and one that cannot be read, may be a Bridge that still uses the gateway.
 */
async function hasLiveParent(pid: number): Promise<boolean> {
  const parent = Number(await readProcess(pid, ['ppid=']));
  if (parent === process.pid || parent === 1) return false;
  return !/(^|\/)systemd( |$)/.test(await readProcess(parent, ['args=']));
}

/** Whether another live process started the gateway that now runs for this API and Hermes home. */
export async function isHermesGatewayInUse(scope: HermesGatewayScope): Promise<boolean> {
  const ownership = await proveClawketHermesGateway(scope);
  return ownership.owned && isGatewayStarterAlive(ownership);
}

/**
 * Reads a record only one Clawket program knew, once: moves it to the shared
 * path when it names a live gateway and the shared record does not, then
 * removes it. `sharedPath` differs from the default in tests only.
 */
export async function adoptHermesGatewayRecord(previousPath: string, sharedPath = HERMES_GATEWAY_OWNER_PATH): Promise<void> {
  const previous = await loadOwnerRecord(previousPath);
  if (previous === 'no_record') return;
  if (typeof previous !== 'string' && await isRecordedGatewayAlive(previous)) {
    const shared = await loadOwnerRecord(sharedPath);
    const taken = typeof shared !== 'string' && await isRecordedGatewayAlive(shared);
    if (!taken && !await writeOwnerRecord(sharedPath, previous)) return;
  }
  await rm(previousPath, { force: true }).catch(() => undefined);
}

async function isRecordedGatewayAlive(
  record: HermesGatewayOwnerRecord,
  inspect: InspectHermesProcess = inspectHermesProcess,
): Promise<boolean> {
  const identity = await inspect(record.pid);
  return !!identity && identity.startedAt === record.startedAt && GATEWAY_RUN_COMMAND.test(identity.command);
}

async function loadOwnerRecord(ownerPath: string): Promise<HermesGatewayOwnerRecord | 'no_record' | 'invalid_record'> {
  try {
    return readOwnerRecord(JSON.parse(await readFile(ownerPath, 'utf8'))) ?? 'invalid_record';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no_record' : 'invalid_record';
  }
}

function readOwnerRecord(value: unknown): HermesGatewayOwnerRecord | null {
  if (!isRecord(value) || value.version !== 1) return null;
  const { pid, startedAt, apiBaseUrl, hermesHomePath } = value;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return null;
  if (typeof startedAt !== 'string' || !startedAt || typeof apiBaseUrl !== 'string' || !apiBaseUrl
    || typeof hermesHomePath !== 'string' || !hermesHomePath) return null;
  const startedBy = isRecord(value.startedBy) && typeof value.startedBy.pid === 'number' && typeof value.startedBy.startedAt === 'string'
    ? { pid: value.startedBy.pid, startedAt: value.startedBy.startedAt } : undefined;
  return { version: 1, pid, startedAt, apiBaseUrl, hermesHomePath, ...(startedBy ? { startedBy } : {}) };
}
