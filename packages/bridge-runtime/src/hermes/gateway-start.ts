import type { ChildProcess } from 'node:child_process';
import { recordClawketHermesGateway, type HermesGatewayScope } from './gateway-process.js';
import { probeHermesApi } from './http-server.js';
import { HERMES_BOOT_TIMEOUT_MS, delay } from './internal.js';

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
  if (child.pid !== undefined && !await recordClawketHermesGateway(scope, child.pid)) {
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
