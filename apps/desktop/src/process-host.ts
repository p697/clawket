import { fork } from 'node:child_process';
import type { Host } from './model';

export type Job = {
  n: number;
  type: keyof Host;
  id: string;
  project?: string;
  method: string;
  params: Record<string, unknown>;
};

// Only this child and the Agent shims it launches may inherit Node mode.
export function processHost(onEvent: (id: string, event: unknown) => void): Host {
  const child = fork(new URL('./child.mjs', import.meta.url), [], {
    execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const pending = new Map<number, (error?: string, value?: unknown) => void>();
  let seq = 0;
  let stopped = false;
  function end() {
    stopped = true;
    for (const done of pending.values()) done('disconnected');
  }
  child.once('disconnect', end);
  child.once('error', end);
  child.once('exit', end);
  child.on('message', (msg: { n: number; id: string; event?: unknown; value?: unknown; error?: string }) => {
    if (msg.event) onEvent(msg.id, msg.event);
    else pending.get(msg.n)?.(msg.error, msg.value);
  });
  function rpc<T>(
    type: keyof Host,
    id = '',
    method = '',
    params: Record<string, unknown> = {},
    project?: string,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (stopped || !child.connected || pending.size >= 128) return reject(Error());
      const n = ++seq;
      const timer = setTimeout(() => pending.get(n)?.('timeout'), type === 'close' ? 15000 : 61000);
      pending.set(n, (error, value) => {
        clearTimeout(timer);
        pending.delete(n);
        if (error) reject(Object.assign(Error(), { code: error }));
        else resolve(value as T);
      });
      child.send({ n, type, id, method, params, project } satisfies Job, (e) => {
        if (e) pending.get(n)?.('disconnected');
      });
    });
  }
  return {
    inventory: () => rpc('inventory'),
    start: (id, project) => rpc('start', id, '', {}, project),
    call: (id, method, params) => rpc('call', id, method, params),
    invite: (id) => rpc('invite', id),
    async close() {
      try {
        await rpc('close');
      } catch {
        /* Disconnection also closes child-owned services. */
      }
      if (child.connected) child.disconnect();
    },
  };
}
