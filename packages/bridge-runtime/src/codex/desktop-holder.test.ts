import { describe, expect, it } from 'vitest';
import { descendsFrom, fileHolders, findHolderApp, nodeHolderSystem, outerAppBundle, processInfo, requestAppQuit, waitForLockRelease, type HolderSystem } from './desktop-holder.js';

const APP = '/Applications/ChatGPT.app';
const CODEX = `${APP}/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`;
const HELPER = `${APP}/Contents/Frameworks/Codex Framework.framework/Versions/158.0/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)`;
const LOCK = '/Users/me/.codex/thread-writer-locks/01a2397c-28b1-7b71-a800-6989b11c0d25.lock';

/** ChatGPT (200) → its helper (250) → its Codex child (300) holding the lock. */
function fake(overrides: Partial<{ lsof: { code: number; stdout: string }; processes: Record<number, string>; plist: Record<string, string>; quit: string; platform: NodeJS.Platform }> = {}) {
  const calls: Array<[string, readonly string[]]> = [];
  let now = 0;
  const processes: Record<number, string> = overrides.processes ?? { 300: `  250 ${CODEX}`, 250: `  200 ${HELPER}`, 200: `    1 ${APP}/Contents/MacOS/ChatGPT` };
  const plist: Record<string, string> = overrides.plist ?? { CFBundleIdentifier: 'com.openai.codex', CFBundleExecutable: 'ChatGPT', CFBundleDisplayName: 'ChatGPT' };
  const system: HolderSystem = {
    platform: overrides.platform ?? 'darwin',
    async run(file, args) {
      calls.push([file, args]);
      if (file === '/usr/sbin/lsof') return overrides.lsof ?? { code: 0, stdout: `p300\nf3\nn${LOCK}\n` };
      if (file === '/bin/ps') { const line = processes[Number(args.at(-1))]; return line ? { code: 0, stdout: `${line}\n` } : { code: 1, stdout: '' }; }
      if (file === '/usr/bin/plutil') return plist[args[1]] !== undefined ? { code: 0, stdout: `${plist[args[1]]}\n` } : { code: 1, stdout: '' };
      if (file === '/usr/bin/osascript') return { code: 0, stdout: `${overrides.quit ?? 'requested'}\n` };
      return { code: -1, stdout: '' };
    },
    async sleep(ms) { now += ms; },
  };
  return { system, calls, elapsed: () => now };
}

describe('desktop holder lookup', () => {
  it('reads lock holders per file and fails closed on output it cannot trust', async () => {
    const other = '/tmp/other.lock';
    const { system } = fake({ lsof: { code: 0, stdout: `p300\nf3\nn${LOCK}\nf4\nn${LOCK}\np301\nf5\nn${other}\nf6\nn/unrelated\n` } });
    expect(await fileHolders([LOCK, other], system)).toEqual(new Map([[LOCK, [300]], [other, [301]]]));
    expect(await fileHolders([], system)).toEqual(new Map());
    expect(await fileHolders([LOCK], fake({ lsof: { code: 1, stdout: '' } }).system)).toEqual(new Map());
    expect(await fileHolders([LOCK], fake({ lsof: { code: 2, stdout: '' } }).system)).toBeUndefined();
    expect(await fileHolders([LOCK], fake({ lsof: { code: 0, stdout: `pnope\nn${LOCK}\n` } }).system)).toBeUndefined();
    expect(await fileHolders([LOCK], fake({ lsof: { code: 0, stdout: `p1\nn${LOCK}\n` } }).system)).toBeUndefined();
  });

  it('reads a parent and an executable path that may contain spaces', async () => {
    const { system } = fake();
    expect(await processInfo(250, system)).toEqual({ ppid: 200, path: HELPER });
    expect(await processInfo(999, system)).toBeUndefined();
    expect(await processInfo(250, fake({ processes: { 250: 'garbage' } }).system)).toBeUndefined();
    expect(outerAppBundle(HELPER)).toBe(APP);
    expect(outerAppBundle('/usr/local/bin/codex')).toBeUndefined();
    expect(await descendsFrom(300, 200, system)).toBe(true);
    expect(await descendsFrom(200, 200, system)).toBe(true);
    expect(await descendsFrom(300, 999, system)).toBe(false);
    expect(await descendsFrom(300, 200, fake({ processes: { 300: `  250 ${CODEX}` } }).system)).toBe(false);
  });

  it('finds the app whose own Codex child holds the lock', async () => {
    expect(await findHolderApp(LOCK, fake().system)).toEqual({ pid: 200, name: 'ChatGPT', bundleId: 'com.openai.codex', bundlePath: APP });
    // The name falls back from the display name to the bundle name, then the folder.
    expect((await findHolderApp(LOCK, fake({ plist: { CFBundleIdentifier: 'com.openai.codex', CFBundleExecutable: 'ChatGPT', CFBundleName: 'Chat' } }).system))?.name).toBe('Chat');
    expect((await findHolderApp(LOCK, fake({ plist: { CFBundleIdentifier: 'com.openai.codex', CFBundleExecutable: 'ChatGPT' } }).system))?.name).toBe('ChatGPT');
  });

  it.each([
    ['another platform', { platform: 'linux' as const }],
    ['nobody holding it', { lsof: { code: 1, stdout: '' } }],
    ['an unreadable holder list', { lsof: { code: 2, stdout: '' } }],
    ['an unknown holder process', { processes: {} }],
    ['a holder outside any app', { processes: { 300: '    1 /opt/homebrew/bin/codex' } }],
    ['an app that is not allowed', { plist: { CFBundleIdentifier: 'com.apple.Terminal', CFBundleExecutable: 'Terminal' } }],
    ['an app without an identifier', { plist: { CFBundleExecutable: 'ChatGPT' } }],
    ['an app without a main executable', { plist: { CFBundleIdentifier: 'com.openai.codex' } }],
    ['a main executable naming another path', { plist: { CFBundleIdentifier: 'com.openai.codex', CFBundleExecutable: '../ChatGPT' } }],
    // The bundled codex run from a terminal or by this Bridge is not the app.
    ['the bundled codex started elsewhere', { processes: { 300: `  500 ${CODEX}`, 500: '    1 /opt/homebrew/bin/node' } }],
    ['a broken ancestry', { processes: { 300: `  250 ${CODEX}` } }],
    ['holders in two different apps', { lsof: { code: 0, stdout: `p300\nn${LOCK}\np301\nn${LOCK}\n` }, processes: {
      300: `  250 ${CODEX}`, 250: `  200 ${HELPER}`, 200: `    1 ${APP}/Contents/MacOS/ChatGPT`, 301: `  201 ${CODEX}`, 201: `    1 ${APP}/Contents/MacOS/ChatGPT` } }],
  ])('finds no app for %s', async (_name, overrides) => {
    expect(await findHolderApp(LOCK, fake(overrides).system)).toBeUndefined();
  });

  it('accepts several holders that belong to the same app', async () => {
    const processes = { 300: `  250 ${CODEX}`, 301: `  250 ${CODEX}`, 250: `  200 ${HELPER}`, 200: `    1 ${APP}/Contents/MacOS/ChatGPT` };
    expect((await findHolderApp(LOCK, fake({ lsof: { code: 0, stdout: `p300\nn${LOCK}\np301\nn${LOCK}\n` }, processes }).system))?.pid).toBe(200);
  });
});

describe('asking the app to quit', () => {
  const app = { pid: 200, name: 'ChatGPT', bundleId: 'com.openai.codex', bundlePath: APP };

  it('asks through AppKit by process and bundle identity, never with a signal', async () => {
    const { system, calls } = fake();
    expect(await requestAppQuit(app, system)).toBe(true);
    expect(calls).toHaveLength(1);
    const [file, args] = calls[0];
    expect(file).toBe('/usr/bin/osascript');
    expect(args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(args[3]).toContain('runningApplicationWithProcessIdentifier(200)');
    expect(args[3]).toContain('"com.openai.codex"');
    expect(args[3]).toContain('app.terminate');
  });

  it.each([
    ['the app refused', fake({ quit: 'refused' }).system, app],
    ['another app now has that process', fake({ quit: 'mismatch' }).system, app],
    ['another platform', fake({ platform: 'linux' }).system, app],
    ['an app that is not allowed', fake().system, { ...app, bundleId: 'com.apple.Terminal' }],
    ['an invalid process', fake().system, { ...app, pid: 1 }],
  ])('reports no request when %s', async (_name, system, target) => {
    expect(await requestAppQuit(target, system)).toBe(false);
  });

  it('waits for the lock to be let go, and gives up at the deadline', async () => {
    expect(await waitForLockRelease(LOCK, 1_000, fake({ lsof: { code: 1, stdout: '' } }).system)).toBe(true);
    const held = fake();
    held.system.sleep = async () => { await new Promise(resolve => setTimeout(resolve, 5)); };
    expect(await waitForLockRelease(LOCK, 20, held.system)).toBe(false);
    expect(held.calls.length).toBeGreaterThan(1);
  });

  it('runs real commands and reports their exit status', async () => {
    expect(await nodeHolderSystem.run(process.execPath, ['-e', 'process.stdout.write("ok")'], 10_000)).toEqual({ code: 0, stdout: 'ok' });
    expect((await nodeHolderSystem.run(process.execPath, ['-e', 'process.exit(3)'], 10_000)).code).toBe(3);
    expect((await nodeHolderSystem.run('/nonexistent/clawket-probe', [], 1_000)).code).toBe(-1);
    await nodeHolderSystem.sleep(1);
  });
});
