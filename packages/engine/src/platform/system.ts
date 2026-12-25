import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import { homedir, hostname, networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { win32 } from 'node:path';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

export interface RunOptions {
  /** Milliseconds until the program is ended and counts as failed. */
  timeout?: number;
  env?: NodeJS.ProcessEnv;
  /** What it printed is of use even if it fails or never ends. The caller knows how to tell. */
  partial?: true;
  /** A session of its own: an interactive shell must not reach for the terminal the engine runs in. */
  apart?: true;
  /** The arguments are quoted already, for a Windows program that reads its command line itself. */
  verbatim?: true;
}

/** What the modules of this folder know about the computer. Tests pass one of their own. */
export interface System {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly hostname: string;
  networks(): NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** A file of the system, or undefined. */
  read(path: string): string | undefined;
  readLink(path: string): string | undefined;
  /** What the program printed. Undefined when it is missing, fails, prints too much or takes too long. */
  run(program: string, args: readonly string[], options?: RunOptions): Promise<string | undefined>;
  /**
   * Starts something that is the user's from then on. It may turn into the app it opens, so it is never ended
   * and shares nothing with the engine. Its exit code, 0 if it still runs after a moment, or undefined when it
   * could not be started.
   */
  launch(program: string, args: readonly string[], options?: Pick<RunOptions, 'env' | 'verbatim'>): Promise<number | undefined>;
}

const TIMEOUT = 3000;
const MOST = 8 * 1024 * 1024;
/** What a program printed before it ended has been read by then. */
const LAST_WORDS = 500;

const quietly = <T>(work: () => T): T | undefined => {
  try {
    return work();
  } catch {
    return undefined;
  }
};

/** Runs a program with a list of arguments, never through a shell. It is ended when its time is over. */
function run(program: string, args: readonly string[], options: RunOptions = {}): Promise<string | undefined> {
  return new Promise((resolve) => {
    let child: ChildProcessByStdio<null, Readable, null>;
    try {
      child = spawn(program, args, {
        env: options.env ?? process.env,
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: options.apart ?? false,
        windowsHide: true,
        windowsVerbatimArguments: options.verbatim ?? false,
      });
    } catch {
      // An argument that no program can take, such as one with a zero byte.
      resolve(undefined);
      return;
    }
    const parts: Buffer[] = [];
    let size = 0;
    const finish = (ok: boolean): void => {
      clearTimeout(timer);
      resolve(ok || options.partial ? Buffer.concat(parts).toString('utf8') : undefined);
    };
    const end = (): void => {
      // Whatever it started may hold the pipe open for as long as it likes.
      child.stdout.destroy();
      quietly(() => (options.apart && child.pid ? process.kill(-child.pid, 'SIGKILL') : child.kill('SIGKILL')));
      child.unref();
      finish(false);
    };
    // An interactive shell ignores SIGTERM.
    const timer = setTimeout(end, options.timeout ?? TIMEOUT);
    child.stdout.on('data', (part: Buffer) => {
      size += part.length;
      if (size > MOST) end();
      else parts.push(part);
    });
    child.once('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.once('close', (code) => finish(code === 0));
    // Something it left behind, such as an agent that a shell starts, can hold the pipe open for good.
    child.once('exit', (code) => void sleep(LAST_WORDS, undefined, { ref: false }).then(() => {
      child.stdout.destroy();
      finish(code === 0);
    }));
  });
}

function launch(program: string, args: readonly string[], options: Pick<RunOptions, 'env' | 'verbatim'> = {}): Promise<number | undefined> {
  return new Promise((resolve) => {
    const child = quietly(() => spawn(program, args, {
      env: options.env ?? process.env,
      stdio: 'ignore',
      detached: process.platform !== 'win32',
      windowsHide: true,
      windowsVerbatimArguments: options.verbatim ?? false,
    }));
    if (!child) return resolve(undefined);
    const timer = setTimeout(() => resolve(0), TIMEOUT);
    const finish = (code: number | undefined): void => {
      clearTimeout(timer);
      resolve(code);
    };
    child.once('error', () => finish(undefined));
    child.once('exit', (code) => finish(code ?? undefined));
    child.unref();
  });
}

export const system: System = {
  get platform() {
    return process.platform;
  },
  get env() {
    return process.env;
  },
  get home() {
    return homedir();
  },
  get hostname() {
    return quietly(hostname) ?? '';
  },
  networks: () => quietly(networkInterfaces) ?? {},
  read: (path) => quietly(() => readFileSync(path, 'utf8')),
  readLink: (path) => quietly(() => readlinkSync(path)),
  run,
  launch,
};

/** Windows looks for a program in the current folder first, so its own ones are named in full. */
export const windowsProgram = (sys: System, name: string): string =>
  win32.join(sys.env.SystemRoot ?? sys.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', name);

/** A cold start takes seconds, so those who ask keep the answer. */
export const powershell = (sys: System, command: string): Promise<string | undefined> =>
  sys.run(
    windowsProgram(sys, 'WindowsPowerShell\\v1.0\\powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', command],
    { timeout: 10_000 },
  );
