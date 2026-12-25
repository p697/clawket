import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HermesLocalBridge } from '@clawket/bridge-runtime';
import { GatewayOwners } from './gateway-owner.js';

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
const closing: Array<{ stop(): Promise<void> }> = [];

beforeEach(() => {
  mkdirSync(hermes(), { recursive: true });
  mkdirSync(clawket(), { recursive: true });
  const command = join(homedir(), 'fake-hermes');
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
  for (const { pid } of starts()) if (alive(pid)) process.kill(pid, 'SIGKILL');
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  for (const path of [hermes(), clawket()]) rmSync(path, { recursive: true, force: true });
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

// Real processes and half-second polls: slow on a busy machine.
describe.skipIf(process.platform === 'win32')('Hermes gateway of the desktop app', { timeout: 30_000 }, () => {
  it('moves the record an earlier version kept to the shared one, once', async () => {
    const first = desktop();
    await first.endpoint('hermes', true);
    await first.stop();
    const shared = clawket('hermes-gateway-owner.json'), previous = clawket('desktop', 'hermes-gateway.json');
    expect(existsSync(previous)).toBe(false);
    expect(json(shared)).toMatchObject({ pid: starts()[0].pid });

    // As the earlier version left it. A new token changes the key, so replacing needs that evidence.
    renameSync(shared, previous);
    writeFileSync(clawket('desktop', 'hermes-local.json'), JSON.stringify({ token: 'a'.repeat(64) }));
    const second = desktop();
    await expect(second.endpoint('hermes', true)).resolves.toMatchObject({ token: 'a'.repeat(64) });
    expect(starts()).toHaveLength(2);
    expect(alive(starts()[0].pid)).toBe(false);
    expect(json(shared)).toMatchObject({ pid: starts()[1].pid });
    expect(existsSync(previous)).toBe(false);
  });

  it('gives way to a Hermes Bridge paired later instead of replacing its gateway', async () => {
    const owners = desktop();
    const own = await owners.endpoint('hermes', true);
    const port = await freePort();
    const cli = new HermesLocalBridge({ port, bridgeToken: 'invented-cli-token' });
    closing.push(cli);
    writeFileSync(clawket('hermes-bridge.json'), JSON.stringify({ port, token: 'invented-cli-token' }));
    // A gateway that both can use stays with the desktop's Bridge and its open conversations.
    await expect(owners.endpoint('hermes', false)).resolves.toEqual(own);

    await cli.start();
    expect(cli.getSnapshot().hermesApiReachable).toBe(true);
    expect(starts()).toHaveLength(2);

    const local = Reflect.get(owners, 'local') as HermesLocalBridge;
    await vi.waitFor(() => expect(local.hermesChild).toBeNull(), 10_000);
    const later = Date.now() + 60 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await local.refreshHermesHealth();
    expect(local.getSnapshot()).toMatchObject({ running: true, hermesApiReachable: false });
    expect(starts()).toHaveLength(2);
    expect(alive(starts()[1].pid)).toBe(true);

    await expect(owners.endpoint('hermes', false)).resolves.toEqual({ url: cli.getWsUrl(), token: 'invented-cli-token' });
    expect(local.getSnapshot().running).toBe(false);
  });
});
