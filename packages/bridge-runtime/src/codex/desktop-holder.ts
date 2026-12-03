import { execFile } from 'node:child_process';
import { posix } from 'node:path';

// App bundles, executables and Info.plist files are macOS paths on every host the tests run on.
const { basename, join } = posix;

/**
 * Desktop apps whose own Codex child may hold a conversation and which a phone
 * may ask to quit so it can continue that conversation (owner decision
 * 2026-12-03). `com.openai.codex` is the ChatGPT app that bundles Codex.
 */
export const QUITTABLE_HOLDER_BUNDLES: ReadonlySet<string> = new Set(['com.openai.codex']);

/** The running desktop app whose Codex child holds a conversation. */
export interface HolderApp { pid: number; name: string; bundleId: string; bundlePath: string }

/** Process and command access, injectable for tests. */
export interface HolderSystem {
  platform: NodeJS.Platform;
  run(file: string, args: readonly string[], timeoutMs: number): Promise<{ code: number; stdout: string }>;
  sleep(ms: number): Promise<void>;
}

export const nodeHolderSystem: HolderSystem = {
  platform: process.platform,
  run: (file, args, timeoutMs) => new Promise(resolve => {
    execFile(file, [...args], { timeout: timeoutMs, maxBuffer: 256 * 1024, windowsHide: true }, (error, stdout) => {
      // A nonzero exit carries its status; a spawn failure or timeout has none.
      const status = (error as { code?: unknown } | null)?.code;
      resolve({ code: !error ? 0 : typeof status === 'number' ? status : -1, stdout: String(stdout ?? '') });
    });
  }),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
};

const LOOKUP_TIMEOUT_MS = 3_000, QUIT_TIMEOUT_MS = 10_000, MAX_ANCESTORS = 8;

/**
 * Which processes hold each of these files open (`lsof -F pn`). Files nobody
 * holds are absent. Undefined when lsof could not answer: exit status 1 also
 * means that none of the files is open.
 */
export async function fileHolders(paths: readonly string[], system: HolderSystem): Promise<Map<string, number[]> | undefined> {
  if (!paths.length) return new Map();
  const { code, stdout } = await system.run('/usr/sbin/lsof', ['-F', 'pn', '--', ...paths], LOOKUP_TIMEOUT_MS);
  if (code !== 0 && code !== 1) return undefined;
  const holders = new Map<string, number[]>(), wanted = new Set(paths);
  let pid: number | undefined;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1));
      if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
    } else if (line.startsWith('n') && pid !== undefined && wanted.has(line.slice(1))) {
      const list = holders.get(line.slice(1)) ?? [];
      if (!list.includes(pid)) list.push(pid);
      holders.set(line.slice(1), list);
    }
  }
  return holders;
}

/** A process's parent and executable path (macOS `ps`); paths may contain spaces. */
export async function processInfo(pid: number, system: HolderSystem): Promise<{ ppid: number; path: string } | undefined> {
  const { code, stdout } = await system.run('/bin/ps', ['-o', 'ppid=,comm=', '-p', String(pid)], LOOKUP_TIMEOUT_MS);
  const match = code === 0 ? /^\s*(\d+)\s+(\/.*\S)\s*$/.exec(stdout.split('\n')[0] ?? '') : null;
  return match ? { ppid: Number(match[1]), path: match[2] } : undefined;
}

/** The outermost `.app` bundle containing an executable path. */
export function outerAppBundle(path: string): string | undefined {
  const end = path.indexOf('.app/');
  return end > 0 ? path.slice(0, end + 4) : undefined;
}

async function plistString(bundle: string, key: string, system: HolderSystem): Promise<string | undefined> {
  const { code, stdout } = await system.run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(bundle, 'Contents', 'Info.plist')], LOOKUP_TIMEOUT_MS);
  const value = stdout.trim();
  return code === 0 && value && !value.includes('\n') ? value : undefined;
}

/** Whether `pid` is `ancestor` or one of its descendants, within a bounded walk. */
export async function descendsFrom(pid: number, ancestor: number, system: HolderSystem): Promise<boolean> {
  for (let depth = 0, current = pid; depth <= MAX_ANCESTORS && current > 1; depth++) {
    if (current === ancestor) return true;
    const info = await processInfo(current, system);
    if (!info) return false;
    current = info.ppid;
  }
  return false;
}

/**
 * The desktop app that holds a conversation's writer lock, when that app may
 * be asked to quit: every holder runs an executable inside an allowed app
 * bundle, and that bundle's own main executable is the holder's ancestor. A
 * terminal or this Bridge running the bundled `codex` is therefore never
 * mistaken for the app. macOS only; undefined whenever anything is unclear.
 */
export async function findHolderApp(lockPath: string, system: HolderSystem = nodeHolderSystem): Promise<HolderApp | undefined> {
  if (system.platform !== 'darwin') return undefined;
  const pids = (await fileHolders([lockPath], system))?.get(lockPath);
  if (!pids?.length) return undefined;
  let found: HolderApp | undefined;
  for (const pid of pids) {
    const app = await holderAppOf(pid, system);
    if (!app || (found && found.pid !== app.pid)) return undefined;
    found = app;
  }
  return found;
}

async function holderAppOf(pid: number, system: HolderSystem): Promise<HolderApp | undefined> {
  const holder = await processInfo(pid, system);
  const bundlePath = holder && outerAppBundle(holder.path);
  if (!holder || !bundlePath) return undefined;
  const bundleId = await plistString(bundlePath, 'CFBundleIdentifier', system);
  if (!bundleId || !QUITTABLE_HOLDER_BUNDLES.has(bundleId)) return undefined;
  const executable = await plistString(bundlePath, 'CFBundleExecutable', system);
  if (!executable || executable.includes('/')) return undefined;
  const main = join(bundlePath, 'Contents', 'MacOS', executable);
  for (let depth = 0, current = holder.ppid; depth < MAX_ANCESTORS && current > 1; depth++) {
    const info = await processInfo(current, system);
    if (!info) return undefined;
    if (info.path === main) {
      const name = await plistString(bundlePath, 'CFBundleDisplayName', system) ?? await plistString(bundlePath, 'CFBundleName', system) ?? basename(bundlePath, '.app');
      return { pid: current, name: name.slice(0, 64), bundleId, bundlePath };
    }
    current = info.ppid;
  }
  return undefined;
}

/**
 * Asks the running app to quit as its own Quit command would (AppKit
 * `terminate`): never a signal, a force quit or a kill. True when the app
 * accepted the request; it may still keep running, for example to ask a question.
 */
export async function requestAppQuit(app: HolderApp, system: HolderSystem = nodeHolderSystem): Promise<boolean> {
  if (system.platform !== 'darwin' || !Number.isSafeInteger(app.pid) || app.pid <= 1 || !QUITTABLE_HOLDER_BUNDLES.has(app.bundleId)) return false;
  const script = `ObjC.import('AppKit'); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${app.pid});`
    + ` app.isNil() || app.bundleIdentifier.js !== ${JSON.stringify(app.bundleId)} ? 'mismatch' : app.terminate ? 'requested' : 'refused'`;
  const { code, stdout } = await system.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], QUIT_TIMEOUT_MS);
  return code === 0 && stdout.trim() === 'requested';
}

/** Waits until nobody holds the lock file; false once the deadline passes. */
export async function waitForLockRelease(lockPath: string, timeoutMs: number, system: HolderSystem = nodeHolderSystem): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const holders = await fileHolders([lockPath], system);
    if (holders && !holders.has(lockPath)) return true;
    if (Date.now() >= deadline) return false;
    await system.sleep(250);
  }
}
