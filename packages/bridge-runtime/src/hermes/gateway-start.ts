import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OwnerLock, OwnerLockError } from '../session-owner.js';
import {
  isGatewayStarterAlive,
  proveClawketHermesGateway,
  recordClawketHermesGateway,
  spawnHermesGateway,
  type HermesGatewayScope,
} from './gateway-process.js';
import { inspectHermesApi, probeHermesApi } from './http-server.js';
import { resolveHermesCommand } from './installation.js';
import { HERMES_BOOT_TIMEOUT_MS, HERMES_GATEWAY_OWNER_PATH, delay, normalizeHttpBase } from './internal.js';

const POLL_MS = 500;

/** Records a gateway that was just spawned, then waits until its API accepts the key it was given. */
export async function awaitHermesGateway(input: {
  scope: HermesGatewayScope;
  child: ChildProcess;
  apiKey: string;
  /** The process could not start or has exited. */
  ended: () => boolean;
  /** The caller no longer wants the result. */
  cancelled?: () => boolean;
  log: (line: string) => void;
}): Promise<'ready' | 'stopped' | 'timeout'> {
  const { scope, child, apiKey, ended, cancelled = () => false, log } = input;
  // Ownership evidence outlives this process: the gateway keeps running after stop.
  if (child.pid !== undefined && !await recordClawketHermesGateway(scope, child.pid, undefined, process.pid)) {
    log('could not record this Hermes gateway as Clawket-started; a later API key change will need --restart-hermes');
  }
  const startMs = Date.now();
  while (Date.now() - startMs < HERMES_BOOT_TIMEOUT_MS) {
    if (ended() || cancelled()) return 'stopped';
    const ready = await probeHermesApi(scope.apiBaseUrl, apiKey);
    if (cancelled()) return 'stopped';
    if (ready) return 'ready';
    await delay(POLL_MS);
  }
  return 'timeout';
}

export type HermesGatewayOutcome =
  | { ready: true }
  /**
   * - `bridge`: a Hermes Bridge is configured, and only that Bridge starts the gateway.
   * - `unauthorized`: a running gateway rejects the key and has to stay.
   * - `missing`: there is no Hermes command.
   * - `refused`: Hermes ended before its API answered, for example because a gateway without the API runs already.
   * - `timeout`: a gateway was started, by this call or another, and its API did not answer in time.
   */
  | { ready: false; reason: 'bridge' | 'unauthorized' | 'missing' | 'refused' | 'timeout' };

/**
 * Makes sure that one Hermes gateway serves its API for this key. Processes that
 * call it together start one gateway: the first takes a lock beside the owner
 * record, the others wait for its result.
 *
 * It starts Hermes without `--replace`, so Hermes itself refuses beside a
 * gateway that runs without the API. It replaces only a gateway that rejects the
 * key, that the owner record proves Clawket started, and whose starter is gone:
 * two live starters with different keys would replace each other forever. A
 * caller therefore tries the keys of the other saved Clawket identities first.
 * Without readable process start times (Windows) nothing is ever replaced.
 *
 * It never retries; the caller spaces its calls. An unusable lock directory
 * throws `OwnerLockError`.
 */
export async function ensureHermesGateway(input: {
  apiBaseUrl: string;
  hermesHomePath: string;
  apiKey: string;
  command?: string;
  /** Another record than the one every Clawket process of this user shares. For tests. */
  ownerPath?: string;
  log?: (line: string) => void;
}): Promise<HermesGatewayOutcome> {
  const { apiKey, command = resolveHermesCommand(), log = () => undefined } = input;
  const scope: HermesGatewayScope = {
    ownerPath: input.ownerPath ?? HERMES_GATEWAY_OWNER_PATH,
    apiBaseUrl: normalizeHttpBase(input.apiBaseUrl),
    hermesHomePath: input.hermesHomePath,
  };
  const waitingSince = Date.now();
  for (;;) {
    const settled = await settledWithoutStart(scope, apiKey);
    if (settled) return settled;
    const lock = takeStartLock(scope);
    if (lock) {
      try {
        // Whoever had the lock before may have finished since the last look.
        return await settledWithoutStart(scope, apiKey) ?? await startLocked(scope, { apiKey, command, log });
      } finally { lock.close(); }
    }
    if (Date.now() - waitingSince >= HERMES_BOOT_TIMEOUT_MS) return { ready: false, reason: 'timeout' };
    await delay(POLL_MS);
  }
}

/** The answer when no gateway has to be started, or none may be. */
async function settledWithoutStart(scope: HermesGatewayScope, apiKey: string): Promise<HermesGatewayOutcome | undefined> {
  const api = await inspectHermesApi(scope.apiBaseUrl, apiKey);
  if (api === 'ready') return { ready: true };
  if (existsSync(join(dirname(scope.ownerPath), 'hermes-bridge.json'))) {
    return { ready: false, reason: api === 'unauthorized' ? 'unauthorized' : 'bridge' };
  }
  return undefined;
}

/** Undefined while another caller is starting the gateway. */
function takeStartLock(scope: HermesGatewayScope): OwnerLock | undefined {
  try { return new OwnerLock(join(dirname(scope.ownerPath), 'hermes-gateway-start')); }
  catch (error) {
    if (error instanceof OwnerLockError && error.contended) return undefined;
    throw error;
  }
}

async function startLocked(
  scope: HermesGatewayScope,
  { apiKey, command, log }: { apiKey: string; command: string; log: (line: string) => void },
): Promise<HermesGatewayOutcome> {
  const since = Date.now();
  let owner = await proveClawketHermesGateway(scope);
  let api = await inspectHermesApi(scope.apiBaseUrl, apiKey);
  // A Clawket gateway that does not answer is still starting, or hangs: neither is a reason for a second one.
  while (owner.owned && api === 'unreachable') {
    if (Date.now() - since >= HERMES_BOOT_TIMEOUT_MS) return { ready: false, reason: 'timeout' };
    await delay(POLL_MS);
    owner = await proveClawketHermesGateway(scope);
    api = await inspectHermesApi(scope.apiBaseUrl, apiKey);
  }
  if (api === 'ready') return { ready: true };
  const replace = api === 'unauthorized';
  if (replace && (!owner.owned || await isGatewayStarterAlive(owner))) return { ready: false, reason: 'unauthorized' };

  log(replace ? 'replacing a Clawket-started Hermes gateway that rejected the current API key' : `starting hermes gateway via ${command}`);
  const child = spawnHermesGateway({ command, apiBaseUrl: scope.apiBaseUrl, apiKey, hermesHomePath: scope.hermesHomePath, replace, log });
  // The gateway outlives this process, so it must not keep it running either.
  child.unref();
  let ended: 'missing' | 'refused' | undefined;
  child.once('error', (error: NodeJS.ErrnoException) => { ended ??= error.code === 'ENOENT' ? 'missing' : 'refused'; });
  child.once('exit', () => { ended ??= 'refused'; });
  const outcome = await awaitHermesGateway({ scope, child, apiKey, ended: () => ended !== undefined, log });
  if (outcome === 'timeout') return { ready: false, reason: 'timeout' };
  // A Bridge does not take the lock. When it was faster, its gateway is the one that runs.
  if (outcome === 'ready' || await probeHermesApi(scope.apiBaseUrl, apiKey)) return { ready: true };
  return { ready: false, reason: ended ?? 'refused' };
}
