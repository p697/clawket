import { fork } from 'node:child_process';
import { diagnostic } from './diagnostics';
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
export function processHost(
  onEvent: (id: string, event: unknown) => void,
  onDisconnect: (id?: string) => void,
): Host {
  let child: ReturnType<typeof fork> | undefined;
  const pending = new Map<number, (error?: string, value?: unknown) => void>();
  let seq = 0;
  let closing = false;
  let retired = false;
  let retryAt = 0;
  let cooldown = 1000;
  function launch() {
    const next = fork(new URL('./child.mjs', import.meta.url), [], {
      execArgv: [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child = next;
    retired = false;
    const current = () => child === next && !retired;
    const end = () => {
      if (!current()) return;
      retired = true;
      if (!closing) onDisconnect();
      for (const done of pending.values()) done('disconnected');
    };
    next.once('disconnect', end);
    next.on('error', end);
    // Wait for process exit, not just an IPC failure. Never start two
    // owners. Only a later inventory may open a new, empty channel.
    const exit = () => {
      if (child !== next) return;
      end();
      if (!closing) diagnostic('host_exit');
      child = undefined;
      retryAt = Date.now() + cooldown;
      cooldown = Math.min(30000, cooldown * 2);
    };
    next.once('exit', exit);
    next.once('close', exit);
    next.on(
      'message',
      (msg: { n: number; id: string; lost?: string; event?: unknown; value?: unknown; error?: string }) => {
        if (!current() || (closing && msg.n === undefined)) return;
        if (msg.lost) onDisconnect(msg.lost);
        else if (msg.event) onEvent(msg.id, msg.event);
        else pending.get(msg.n)?.(msg.error, msg.value);
      },
    );
  }
  launch();
  function rpc<T>(
    type: keyof Host,
    id = '',
    method = '',
    params: Record<string, unknown> = {},
    project?: string,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (closing && type !== 'close') return reject(Error());
      if (!child && type === 'inventory' && Date.now() >= retryAt) launch();
      if (retired || !child?.connected || pending.size >= 128) return reject(Error());
      const n = ++seq;
      const timer = setTimeout(() => pending.get(n)?.('timeout'), type === 'close' ? 15000 : 61000);
      pending.set(n, (error, value) => {
        clearTimeout(timer);
        pending.delete(n);
        if (error) reject(Object.assign(Error(), { code: error }));
        else {
          if (type === 'inventory') cooldown = 1000;
          resolve(value as T);
        }
      });
      child.send({ n, type, id, method, params, project } satisfies Job, (e) => {
        if (e) pending.get(n)?.('disconnected');
      });
    });
  }
  return {
    previous: (key, sessionId, before) => rpc('previous', key, sessionId, { before }),
    current: (id) => rpc('current', id),
    inventory: () => rpc('inventory'),
    start: (id, project) => rpc('start', id, '', {}, project),
    call: (id, method, params) => rpc('call', id, method, params),
    invite: (id) => rpc('invite', id),
    async close() {
      if (closing) return;
      closing = true;
      try {
        await rpc('close');
      } catch {
        /* Disconnection also closes child-owned services. */
      }
      if (child?.connected) child.disconnect();
    },
  };
}
