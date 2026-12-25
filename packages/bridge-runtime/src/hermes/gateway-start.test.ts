import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proveClawketHermesGateway, recordClawketHermesGateway } from './gateway-process.js';
import { ensureHermesGateway } from './gateway-start.js';
import { cleanupTempDirectories, createTempDirectory } from './test-helpers.js';

/**
 * Stands in for the `hermes` command. Like Hermes it refuses beside a gateway
 * of the same HERMES_HOME unless told to replace it, and answers its own key only.
 */
const HERMES = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const home = process.env.HERMES_HOME, file = name => path.join(home, name);
fs.appendFileSync(file('starts.log'), JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }) + '\\n');
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const old = fs.existsSync(file('gateway.pid')) ? Number(fs.readFileSync(file('gateway.pid'), 'utf8')) : 0;
if (old && alive(old)) {
  if (!process.argv.includes('--replace')) process.exit(1);
  process.kill(old, 'SIGTERM');
}
fs.writeFileSync(file('gateway.pid'), String(process.pid));
setInterval(() => {}, 1000);
const serve = () => http.createServer((request, response) => {
  response.statusCode = request.headers.authorization === 'Bearer ' + process.env.API_SERVER_KEY ? 200 : 401;
  response.end('{}');
}).on('error', () => setTimeout(serve, 50)).listen(Number(process.env.API_SERVER_PORT), '127.0.0.1');
if (!fs.existsSync(file('without-api'))) setTimeout(serve, 300);
`;

const others: ChildProcess[] = [], homes: string[] = [];
const starts = (home: string): Array<{ pid: number; args: string[] }> => existsSync(join(home, 'starts.log'))
  ? readFileSync(join(home, 'starts.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  for (const child of others.splice(0)) child.kill('SIGKILL');
  for (const { pid } of homes.splice(0).flatMap(starts)) if (alive(pid)) process.kill(pid, 'SIGKILL');
  await cleanupTempDirectories();
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, 'close');
  return port;
}

async function fixture() {
  const root = await createTempDirectory();
  const hermesHomePath = join(root, 'hermes'), command = join(root, 'hermes-command');
  mkdirSync(hermesHomePath);
  mkdirSync(join(root, 'clawket'));
  homes.push(hermesHomePath);
  writeFileSync(command, HERMES);
  chmodSync(command, 0o755);
  const scope = { apiBaseUrl: `http://127.0.0.1:${await freePort()}`, hermesHomePath, ownerPath: join(root, 'clawket', 'hermes-gateway-owner.json') };
  const start = (apiKey: string, more: { command?: string } = {}) => ensureHermesGateway({ ...scope, apiKey, command, ...more });
  const spawnFor = async (apiKey: string, file: string, args: string[]) => {
    const child = spawn(file, args, { stdio: 'ignore',
      env: { ...process.env, HERMES_HOME: hermesHomePath, API_SERVER_KEY: apiKey, API_SERVER_PORT: new URL(scope.apiBaseUrl).port } });
    others.push(child);
    await vi.waitFor(() => expect(existsSync(join(hermesHomePath, 'gateway.pid'))).toBe(true), 10_000);
    return child as ChildProcess & { pid: number };
  };
  /** A gateway somebody else started. */
  const run = (apiKey: string) => spawnFor(apiKey, command, ['gateway', 'run']);
  /** A live process that has a gateway as its child, as a Bridge does. */
  const runAsChild = (apiKey: string) => spawnFor(apiKey, process.execPath, ['-e',
    `require('node:child_process').spawn(${JSON.stringify(command)}, ['gateway', 'run'], { stdio: 'ignore' }); setInterval(() => {}, 1000)`]);
  const answers = (apiKey: string) => vi.waitFor(async () => {
    const response = await fetch(`${scope.apiBaseUrl}/v1/models`, { headers: { authorization: `Bearer ${apiKey}` } });
    expect(response.status).toBe(200);
  }, 10_000);
  return { root, scope, start, run, runAsChild, answers, home: hermesHomePath, bridgeConfig: join(root, 'clawket', 'hermes-bridge.json') };
}

/** A live process that is no gateway, in place of another Clawket process. */
async function anotherProcess(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  others.push(child);
  await once(child, 'spawn');
  return child.pid!;
}

// Real processes and half-second polls: slow on a busy machine.
describe.skipIf(process.platform === 'win32')('ensureHermesGateway', { timeout: 30_000 }, () => {
  it('starts one gateway for two callers, records it and leaves it to later ones', async () => {
    const { scope, start, home } = await fixture();
    await expect(Promise.all([start('key'), start('key')])).resolves.toEqual([{ ready: true }, { ready: true }]);
    await expect(start('key')).resolves.toEqual({ ready: true });
    expect(starts(home)).toEqual([{ pid: expect.any(Number), args: ['gateway', 'run'] }]);
    await expect(proveClawketHermesGateway(scope)).resolves.toMatchObject({ owned: true, pid: starts(home)[0].pid, startedBy: { pid: process.pid } });
  });

  it('waits while another process is starting it', async () => {
    const { root, start, home } = await fixture();
    const lock = join(root, 'clawket', 'hermes-gateway-start');
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner.lock'), JSON.stringify({ pid: await anotherProcess(), nonce: 'other' }));
    const pending = start('key');
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(starts(home)).toEqual([]);
    rmSync(join(lock, 'owner.lock'));
    await expect(pending).resolves.toEqual({ ready: true });
    expect(starts(home)).toHaveLength(1);
  });

  it('waits for a Clawket gateway that does not answer yet, and never starts a second one', async () => {
    const { scope, start, run, home } = await fixture();
    const gateway = await run('key');
    await expect(recordClawketHermesGateway(scope, gateway.pid)).resolves.toBe(true);
    await expect(start('key')).resolves.toEqual({ ready: true });
    expect(starts(home)).toHaveLength(1);
  });

  it('reports a Clawket gateway that never answers instead of replacing it', async () => {
    const { scope, start, run, home } = await fixture();
    writeFileSync(join(home, 'without-api'), '');
    const gateway = await run('key');
    await expect(recordClawketHermesGateway(scope, gateway.pid)).resolves.toBe(true);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now += 11_000);
    await expect(start('key')).resolves.toEqual({ ready: false, reason: 'timeout' });
    expect(starts(home)).toHaveLength(1);
    expect(alive(gateway.pid)).toBe(true);
  });

  it.each(['rejects the key', 'runs without the API'])('never replaces a gateway it cannot prove Clawket started: it %s', async state => {
    const { start, run, answers, home } = await fixture();
    if (state === 'runs without the API') writeFileSync(join(home, 'without-api'), '');
    const gateway = await run('its own key');
    if (state === 'rejects the key') await answers('its own key');
    await expect(start('key')).resolves.toEqual({ ready: false, reason: state === 'rejects the key' ? 'unauthorized' : 'refused' });
    expect(starts(home).flatMap(row => row.args)).not.toContain('--replace');
    expect(alive(gateway.pid)).toBe(true);
  });

  it('replaces its own gateway that rejects the key once nobody uses the old key', async () => {
    const { scope, start, run, answers, home } = await fixture();
    const starter = await anotherProcess(), gateway = await run('old key');
    await answers('old key');
    await expect(recordClawketHermesGateway(scope, gateway.pid, undefined, starter)).resolves.toBe(true);
    await expect(start('key')).resolves.toEqual({ ready: false, reason: 'unauthorized' });
    expect(starts(home)).toHaveLength(1);

    const process = others.find(child => child.pid === starter)!;
    process.kill('SIGKILL');
    await once(process, 'exit');
    await expect(start('key')).resolves.toEqual({ ready: true });
    expect(starts(home).map(row => row.args)).toEqual([['gateway', 'run'], ['gateway', 'run', '--replace']]);
    await vi.waitFor(() => expect(alive(gateway.pid)).toBe(false), 10_000);
    await expect(proveClawketHermesGateway(scope)).resolves.toMatchObject({ owned: true, pid: starts(home)[1].pid });
  });

  it('takes the parent of a gateway for its starter when the record names none, as Bridges up to 3.1.24 left it', async () => {
    const { scope, start, runAsChild, answers, home } = await fixture();
    const bridge = await runAsChild('old key'), [gateway] = starts(home);
    await answers('old key');
    await expect(recordClawketHermesGateway(scope, gateway.pid)).resolves.toBe(true);
    await expect(proveClawketHermesGateway(scope)).resolves.toEqual({ owned: true, pid: gateway.pid });
    await expect(start('key')).resolves.toEqual({ ready: false, reason: 'unauthorized' });
    expect(starts(home)).toHaveLength(1);
    expect(alive(gateway.pid)).toBe(true);

    bridge.kill('SIGKILL');
    await once(bridge, 'exit');
    await expect(start('key')).resolves.toEqual({ ready: true });
    expect(starts(home).map(row => row.args)).toEqual([['gateway', 'run'], ['gateway', 'run', '--replace']]);
  });

  it('never replaces on Windows, where a process cannot be proven', async () => {
    const { scope, start, run, answers, home } = await fixture();
    const gateway = await run('old key');
    await answers('old key');
    await expect(recordClawketHermesGateway(scope, gateway.pid)).resolves.toBe(true);
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    await expect(start('key')).resolves.toEqual({ ready: false, reason: 'unauthorized' });
    expect(starts(home)).toHaveLength(1);
    expect(alive(gateway.pid)).toBe(true);
  });

  it('leaves starting to a configured Hermes Bridge and uses the gateway that Bridge runs', async () => {
    const { start, run, answers, home, bridgeConfig } = await fixture();
    writeFileSync(bridgeConfig, '{}');
    await expect(start('key')).resolves.toEqual({ ready: false, reason: 'bridge' });
    expect(starts(home)).toEqual([]);
    await run('key');
    await answers('key');
    await expect(start('key')).resolves.toEqual({ ready: true });
    await expect(start('another key')).resolves.toEqual({ ready: false, reason: 'unauthorized' });
    expect(starts(home)).toHaveLength(1);
  });

  it('says that there is no Hermes command and lets the next caller try at once', async () => {
    const { root, start } = await fixture();
    await expect(start('key', { command: join(root, 'missing') })).resolves.toEqual({ ready: false, reason: 'missing' });
    await expect(start('key')).resolves.toEqual({ ready: true });
  });
});
