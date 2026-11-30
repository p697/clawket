import type { ChildProcess } from 'node:child_process';

/**
 * A detached Agent child (Codex, Claude Code, Pi) reports why its startup failed to the
 * launching terminal before it exits, so the person pairing sees the actual reason, such
 * as an outdated Codex, instead of only "exited during startup". The text is the error the
 * child also writes to its own log; it never contains pairing codes or tokens.
 */
const MAX_FAILURE_TEXT = 600;

export function startupFailureText(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const text = message.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, MAX_FAILURE_TEXT) : undefined;
}

/**
 * Child side, only in the detached `--foreground` child the launcher spawned with IPC:
 * waits (at most a second) until the message has been handed to the channel, so the
 * exit that follows cannot drop it.
 */
export async function reportStartupFailure(ipcPrefix: string, args: readonly string[], error: unknown, waitMs = 1000): Promise<void> {
  const text = startupFailureText(error);
  if (!text || !args.includes('--foreground') || !process.send || !process.connected) return;
  await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, waitMs); timer.unref?.();
    const done = () => { clearTimeout(timer); resolve(); };
    try { process.send!({ type: `${ipcPrefix}.failed`, text }, done); } catch { done(); }
  });
}

/**
 * Parent side: remembers a reported failure and settles on `close`, which follows the
 * IPC disconnect, so a failure sent just before exit is never lost to the `exit` race.
 */
export function watchStartupExit(child: ChildProcess, ipcPrefix: string, agent: string, finish: (error: Error) => void): void {
  let failure: string | undefined;
  child.on('message', (message: any) => {
    if (message?.type === `${ipcPrefix}.failed` && typeof message.text === 'string') failure = startupFailureText(message.text);
  });
  child.once('close', () => finish(new Error(failure
    ? `${failure}\nDetails: clawket ${ipcPrefix} logs`
    : `${agent} Bridge exited during startup. Inspect clawket ${ipcPrefix} logs.`)));
}
