import type { ChildProcess } from 'node:child_process';

/** Only an engine this desktop owned can need recovery. Handover and explicit stop exit cleanly. */
export function engineProcess(launch: () => ChildProcess, allowed: () => boolean) {
  let child: ChildProcess | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let crashes = 0;
  let closed = false;
  function start() {
    if (child || closed || !allowed()) return;
    clearTimeout(timer);
    const next = launch();
    const started = Date.now();
    child = next;
    let owned = false;
    next.on('message', message => { if (message === 'owner') owned = true; });
    next.once('error', () => {
      // A failed spawn has no exit event. Other IPC errors do not imply a dead process.
      if (child === next && !next.pid) child = undefined;
    });
    next.once('exit', (code, signal) => {
      if (child !== next) return;
      child = undefined;
      if (!owned || closed || code === 0 || signal === 'SIGTERM' || signal === 'SIGINT' || !allowed()) return;
      if (Date.now() - started >= 60_000) crashes = 0;
      const delay = [350, 1500, 5000][crashes++];
      if (delay !== undefined) timer = setTimeout(() => {
        try { start(); } catch { /* A future explicit attach can try again. */ }
      }, delay);
    });
  }
  return {
    start,
    connected: () => !!child?.connected,
    close() {
      closed = true;
      clearTimeout(timer);
      if (child?.connected) child.disconnect();
    },
  };
}
