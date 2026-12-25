import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HermesLocalBridge } from '@clawket/bridge-runtime';
import { GatewayOwners } from './gateway-owner.js';

/**
 * The runtime fixes its paths when it is loaded, so these tests work in the home
 * folder itself and delete from it. Without the setup file of this workspace, for
 * example when Vitest runs from the repository root, that is the real one.
 * `require` skips the mock of `node:os`, as the built runtime does.
 */
const { homedir: runtimeHome } = createRequire(import.meta.url)('node:os') as typeof import('node:os');
for (const home of [homedir(), runtimeHome()]) {
  if (!basename(home).startsWith('clawket-test-profile-')) throw new Error('These tests delete ~/.hermes and ~/.clawket. Run them in apps/bridge-cli, where the home folder is a disposable one.');
}

/** Stands in for the `hermes` command. The API it would serve is the stubbed `fetch` below. */
const HERMES = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const file = name => path.join(process.env.HERMES_HOME, name);
if (process.argv.includes('--replace') && fs.existsSync(file('gateway.json'))) {
  try { process.kill(JSON.parse(fs.readFileSync(file('gateway.json'), 'utf8')).pid, 'SIGTERM'); } catch {}
}
const state = JSON.stringify({ pid: process.pid, key: process.env.API_SERVER_KEY });
fs.appendFileSync(file('starts.log'), state + '\\n');
fs.writeFileSync(file('gateway.json'), state);
setInterval(() => {}, 1000);
`;

const hermes = () => join(homedir(), '.hermes'), clawket = (...names: string[]) => join(homedir(), '.clawket', ...names);
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
type Start = { pid: number; key: string };
const starts = (): Start[] => existsSync(join(hermes(), 'starts.log'))
  ? readFileSync(join(hermes(), 'starts.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const closing: Array<{ stop(): Promise<void> }> = [], others: ChildProcess[] = [], created: string[] = [];

beforeEach(() => {
  // Fails on a folder that is there already: only what a test made itself is removed after it.
  for (const path of [hermes(), clawket()]) { mkdirSync(path); created.push(path); }
  const command = join(hermes(), 'fake-hermes');
  writeFileSync(command, HERMES);
  chmodSync(command, 0o755);
  // Neither the real command nor the real API of this computer may be reached.
  vi.stubEnv('HERMES_COMMAND', command);
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const gateway = existsSync(join(hermes(), 'gateway.json')) ? json(join(hermes(), 'gateway.json')) as Start : undefined;
    if (!gateway || !alive(gateway.pid)) throw new Error('connection refused');
    return new Response('{}', { status: new Headers(init?.headers).get('authorization') === `Bearer ${gateway.key}` ? 200 : 401 });
  }));
});
afterEach(async () => {
  for (const owner of closing.splice(0)) await owner.stop();
  if (created.length) for (const { pid } of starts()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  for (const child of others.splice(0)) child.kill('SIGKILL');
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  for (const path of created.splice(0)) rmSync(path, { recursive: true, force: true });
});
async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, 'close');
  return port;
}
function desktop() {
  const owners = new GatewayOwners();
  closing.push(owners);
  return owners;
}

const shared = () => clawket('hermes-gateway-owner.json'), previous = () => clawket('desktop', 'hermes-gateway.json');
/** The CLI's Bridge. It saves its configuration only after it has started, which `pair` stands for. */
async function commandLine() {
  const port = await freePort(), token = 'invented-cli-token';
  const bridge = new HermesLocalBridge({ port, bridgeToken: token });
  closing.push(bridge);
  return { bridge, pair: () => writeFileSync(clawket('hermes-bridge.json'), JSON.stringify({ port, token })) };
}
/** Starts a gateway for the desktop app and leaves its record where versions before the shared one kept it. */
async function earlierDesktop() {
  const owners = desktop();
  await owners.endpoint('hermes', true);
  await owners.stop();
  const { startedBy: _, ...record } = json(shared());
  writeFileSync(previous(), JSON.stringify(record));
  rmSync(shared());
}
/** The two Bridges share this process here. Names another live one as the starter, as the CLI's record does. */
async function startedByAnotherProcess() {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  others.push(child);
  await once(child, 'spawn');
  const startedAt = execFileSync('ps', ['-o', 'lstart=', '-p', String(child.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } });
  writeFileSync(shared(), JSON.stringify({ ...json(shared()), startedBy: { pid: child.pid, startedAt: startedAt.trim().replace(/\s+/g, ' ') } }));
  return child;
}
/** Runs the health check of the desktop's Bridge once its wait after a lost gateway is over. */
async function checkLater(local: HermesLocalBridge, hours: number) {
  await vi.waitFor(() => expect(local.hermesChild).toBeNull(), 10_000);
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + hours * 60 * 60_000);
  try { await local.refreshHermesHealth(); } finally { now.mockRestore(); }
}

// Real processes and half-second polls: slow on a busy machine.
describe.skipIf(process.platform === 'win32')('Hermes gateway of the desktop app', { timeout: 30_000 }, () => {
  it('moves the record an earlier version kept to the shared one, once', async () => {
    await earlierDesktop();
    expect(json(previous())).toMatchObject({ pid: starts()[0].pid });
    // A new token changes the key, so replacing needs that evidence.
    writeFileSync(clawket('desktop', 'hermes-local.json'), JSON.stringify({ token: 'a'.repeat(64) }));
    await expect(desktop().endpoint('hermes', true)).resolves.toMatchObject({ token: 'a'.repeat(64) });
    expect(starts()).toHaveLength(2);
    expect(alive(starts()[0].pid)).toBe(false);
    expect(json(shared())).toMatchObject({ pid: starts()[1].pid });
    expect(existsSync(previous())).toBe(false);
  });

  it('gives that record to a Hermes Bridge paired before the update, which then replaces the gateway', async () => {
    await earlierDesktop();
    const { bridge, pair } = await commandLine();
    pair();
    await bridge.start();
    expect(bridge.getSnapshot()).toMatchObject({ hermesApiReachable: false, lastError: expect.stringContaining('rejected the configured API key') });
    await bridge.stop();

    await expect(desktop().endpoint('hermes', false)).resolves.toEqual({ url: bridge.getWsUrl(), token: 'invented-cli-token' });
    expect(existsSync(previous())).toBe(false);
    expect(json(shared())).toMatchObject({ pid: starts()[0].pid });
    expect(starts()).toHaveLength(1);
    await bridge.start();
    expect(bridge.getSnapshot().hermesApiReachable).toBe(true);
    expect(starts()).toHaveLength(2);
  });

  it('gives way to a Hermes Bridge paired later instead of replacing its gateway', async () => {
    const owners = desktop();
    const own = await owners.endpoint('hermes', true);
    const { bridge, pair } = await commandLine();
    await bridge.start();
    expect(bridge.getSnapshot().hermesApiReachable).toBe(true);
    expect(starts()).toHaveLength(2);
    pair();

    const local = Reflect.get(owners, 'local') as HermesLocalBridge;
    expect(local.getWsUrl()).toBe(own.url);
    await checkLater(local, 1);
    expect(local.getSnapshot()).toMatchObject({ running: true, hermesApiReachable: false });
    expect(starts()).toHaveLength(2);
    expect(alive(starts()[1].pid)).toBe(true);

    await expect(owners.endpoint('hermes', false)).resolves.toEqual({ url: bridge.getWsUrl(), token: 'invented-cli-token' });
    expect(local.getSnapshot().running).toBe(false);
  });

  it('leaves the gateway of a Bridge that is still being paired alone, until that process has ended', async () => {
    const owners = desktop();
    await owners.endpoint('hermes', true);
    const { bridge } = await commandLine();
    await bridge.start();
    const pairing = await startedByAnotherProcess();
    expect(existsSync(clawket('hermes-bridge.json'))).toBe(false);

    const local = Reflect.get(owners, 'local') as HermesLocalBridge;
    await checkLater(local, 1);
    expect(starts()).toHaveLength(2);
    expect(alive(starts()[1].pid)).toBe(true);
    // Nor does pressing start in a desktop app that has no Bridge of its own yet.
    await expect(desktop().endpoint('hermes', true)).rejects.toMatchObject({ code: 'unavailable' });
    expect(starts()).toHaveLength(2);

    pairing.kill('SIGKILL');
    await once(pairing, 'exit');
    await checkLater(local, 2);
    expect(local.getSnapshot().hermesApiReachable).toBe(true);
    expect(starts()).toHaveLength(3);
  });

  it('keeps its own Bridge and open conversations while the gateway takes its key', async () => {
    const owners = desktop();
    const own = await owners.endpoint('hermes', true);
    (await commandLine()).pair();
    await expect(owners.endpoint('hermes', false)).resolves.toEqual(own);
  });
});
