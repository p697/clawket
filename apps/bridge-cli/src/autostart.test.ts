import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const account = vi.hoisted(() => ({ home: '', missing: false }));
vi.mock('node:os', async original => {
  const os = await original<typeof import('node:os')>();
  return { ...os, homedir: () => process.env.HOME!, userInfo: () => {
    if (account.missing) throw new Error('uv_os_get_passwd returned ENOENT');
    return { ...os.userInfo(), username: 'someone', homedir: account.home || process.env.HOME! };
  } };
});
import { AGENT_AUTOSTART_CAPABILITY, ensureAutostart, lingerHint, serviceHasOtherRuntimes, superviseAutostart } from './autostart.js';
import { forgetAutostart, listAutostart, pauseHermes, rememberAutostart, restoreSearchPath, resumeHermes } from './autostart-list.js';

let root: string, config: string;
const path = process.env.PATH;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'clawket-autostart-'));
  vi.stubEnv('HOME', root); account.home = ''; account.missing = false;
  config = join(root, 'codex', 'runtime.json');
  mkdirSync(join(root, 'codex'), { recursive: true }); writeFileSync(config, '{}');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); process.env.PATH = path; rmSync(root, { recursive: true, force: true }); });

it('remembers one entry per pairing without copying anything from it', () => {
  writeFileSync(config, JSON.stringify({ token: 'local-secret' }));
  rememberAutostart('codex', config); rememberAutostart('codex', config);
  expect(listAutostart()).toEqual([{ backend: 'codex', configPath: config }]);
  const files = readdirSync(join(homedir(), '.clawket', 'autostart'));
  expect(files).toHaveLength(1);
  expect(readFileSync(join(homedir(), '.clawket', 'autostart', files[0]), 'utf8')).not.toContain('local-secret');
  forgetAutostart('codex', config);
  expect(listAutostart()).toEqual([]);
});

it('ignores damaged, foreign and orphaned entries', () => {
  rememberAutostart('codex', config);
  const directory = join(root, '.clawket', 'autostart');
  writeFileSync(join(directory, 'broken.json'), '{');
  writeFileSync(join(directory, 'copied.json'), JSON.stringify({ backend: 'codex', configPath: config }));
  rememberAutostart('pi', join(root, 'gone', 'runtime.json'));
  expect(listAutostart()).toEqual([{ backend: 'codex', configPath: config }]);
  expect(readdirSync(directory).filter(name => name.startsWith('pi-'))).toEqual([]);
});

it('finds an Agent the login service could not, and never forgets an earlier location', () => {
  process.env.PATH = ['/nvm/bin', '/usr/bin'].join(delimiter); rememberAutostart('codex', config);
  process.env.PATH = '/usr/bin'; restoreSearchPath('codex', config);
  // The terminal's order counts: an old system Node must not win over the one the Agent was installed with.
  expect(process.env.PATH).toBe(['/nvm/bin', '/usr/bin'].join(delimiter));
  process.env.PATH = '/usr/bin'; rememberAutostart('codex', config); restoreSearchPath('codex', config);
  expect(process.env.PATH).toBe(['/usr/bin', '/nvm/bin'].join(delimiter));
});

const target = { backend: 'codex' as const, configPath: '/somewhere/runtime.json' };
function supervise(over: Parameters<typeof superviseAutostart>[1] = {}) {
  vi.useFakeTimers();
  const start = vi.fn(async () => {}), inspect = vi.fn(async () => ({ state: 'stopped' as const })), log = vi.fn();
  const stop = superviseAutostart(log, { list: () => [target], start, inspect, locked: () => false, updating: () => false, ...over });
  return { start, inspect, log, stop, minutes: (count: number) => vi.advanceTimersByTimeAsync(count * 60_000) };
}

it('starts a saved Agent at once after boot, and later only when it stays down', async () => {
  let locked = false;
  const run = supervise({ locked: () => locked });
  await run.minutes(0); expect(run.start).toHaveBeenCalledTimes(1);
  locked = true; await run.minutes(5);
  expect(run.start).toHaveBeenCalledTimes(1);
  // A running Agent is never asked anything, so supervision costs it nothing.
  expect(run.inspect).toHaveBeenCalledTimes(1);
  locked = false; await vi.advanceTimersByTimeAsync(30_000); expect(run.start).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30_000); expect(run.start).toHaveBeenCalledTimes(2);
  run.stop(); await run.minutes(10); expect(run.start).toHaveBeenCalledTimes(2);
});

it('leaves alone what it cannot be sure about', async () => {
  for (const over of [{ updating: () => true }, { locked: () => true }, { inspect: async () => ({ state: 'unverified' as const }) }]) {
    const run = supervise(over as never); await run.minutes(5); expect(run.start).not.toHaveBeenCalled(); run.stop();
  }
});

it('retries an Agent that cannot start ever more slowly', async () => {
  const start = vi.fn(async () => { throw new Error('not installed\nprivate detail'); });
  const run = supervise({ start });
  await run.minutes(60); const first = start.mock.calls.length;
  await run.minutes(60); const second = start.mock.calls.length - first;
  expect(first).toBeLessThanOrEqual(7); expect(second).toBeLessThanOrEqual(3); expect(second).toBeGreaterThan(0);
  expect(run.log).toHaveBeenCalledWith('Could not start the saved codex connection: not installed');
  run.stop();
});

const service = (status: object, foreground = false) => ({
  status: vi.fn(() => ({ installed: false, running: false, method: 'launchagent', capabilities: [], ...status }) as never),
  install: vi.fn(() => ({ installed: true, method: 'launchagent' }) as never), restart: vi.fn(() => ({ installed: true, method: 'launchagent' }) as never),
  foreground: () => foreground, openclaw: () => false,
});

it('registers the login service once and never touches one that runs', () => {
  rememberAutostart('codex', config);
  const absent = service({}); expect(ensureAutostart(absent)).toEqual(['Clawket now starts together with this computer.']); expect(absent.install).toHaveBeenCalledTimes(1);
  const running = service({ installed: true, running: true, capabilities: [AGENT_AUTOSTART_CAPABILITY] });
  expect(ensureAutostart(running)).toEqual([]);
  const older = service({ installed: true, running: true }); expect(ensureAutostart(older)[0]).toContain('update');
  for (const { install, restart } of [running, older]) { expect(install).not.toHaveBeenCalled(); expect(restart).not.toHaveBeenCalled(); }
  const stopped = service({ installed: true }); ensureAutostart(stopped); expect(stopped.restart).toHaveBeenCalledTimes(1); expect(stopped.install).not.toHaveBeenCalled();
});

it('does not register from a redirected home, beside a terminal bridge, or with nothing to start', () => {
  const nothing = service({}); expect(ensureAutostart(nothing)).toEqual([]);
  rememberAutostart('codex', config);
  const terminal = service({}, true); expect(ensureAutostart(terminal)).toEqual([]);
  account.home = '/another/home';
  const redirected = service({}); expect(ensureAutostart(redirected)).toEqual([]);
  for (const { install, restart } of [nothing, terminal, redirected]) { expect(install).not.toHaveBeenCalled(); expect(restart).not.toHaveBeenCalled(); }
});

it('does nothing for an account without a user record, as in some containers', () => {
  rememberAutostart('codex', config); account.missing = true;
  expect(serviceHasOtherRuntimes()).toBe(false);
  const container = service({}); expect(ensureAutostart(container)).toEqual([]); expect(container.install).not.toHaveBeenCalled();
});

it.skipIf(process.platform === 'win32')('does not bring back OpenClaw or Hermes that were stopped, only because another Agent was paired', () => {
  rememberAutostart('codex', config);
  mkdirSync(join(root, '.clawket'), { recursive: true });
  const stopped = service({ installed: true });
  writeFileSync(join(root, '.clawket', 'hermes-bridge.json'), '{}');
  expect(ensureAutostart(stopped)).toEqual([expect.stringContaining('clawket@latest start')]);
  // Pairing Hermes itself does turn it on again.
  expect(stopped.restart).not.toHaveBeenCalled(); ensureAutostart(stopped, { hermes: true }); expect(stopped.restart).toHaveBeenCalledTimes(1);
  ensureAutostart({ ...stopped, openclaw: () => true }, { hermes: true }); expect(stopped.restart).toHaveBeenCalledTimes(1);
});

it('never fails a pairing that worked', () => {
  rememberAutostart('codex', config);
  expect(ensureAutostart({ ...service({}), install: () => { throw new Error('launchctl failed'); } })).toEqual(['Pairing works, but automatic start could not be set up: launchctl failed']);
});

it.skipIf(process.platform === 'win32')('needs the service for Hermes unless it was stopped on purpose', () => {
  mkdirSync(join(root, '.clawket'), { recursive: true });
  writeFileSync(join(root, '.clawket', 'hermes-bridge.json'), '{}');
  pauseHermes(); expect(ensureAutostart(service({}))).toEqual([]);
  resumeHermes(); expect(ensureAutostart(service({}))).toHaveLength(1);
});

it('explains logout only to a systemd user without lingering', () => {
  const lingering = join(root, 'linger'); mkdirSync(lingering);
  expect(lingerHint({ installed: true, method: 'systemd-user' }, lingering)).toEqual([expect.stringContaining('sudo loginctl enable-linger')]);
  expect(lingerHint({ installed: true, method: 'launchagent' }, lingering)).toEqual([]);
  writeFileSync(join(lingering, 'someone'), '');
  expect(lingerHint({ installed: true, method: 'systemd-user' }, lingering)).toEqual([]);
});
