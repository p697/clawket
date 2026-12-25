import { createServer, type Server } from 'node:http';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { temporaryHome } from '../../test/home';
import { engineHome } from '../home';
import { VERSION, isNewer } from '../version';
import { listen, ownerToken, readEndpoint, readToken, removeEndpoint, writeEndpoint, type Endpoint } from './endpoint';
import { announceHandover, endHandover, isPromised } from './handover';

const [ONE, TWO] = ['1'.repeat(32), '2'.repeat(32)];
const json = (home: string, name: string) => JSON.parse(readFileSync(join(home, name), 'utf8'));

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));
const server = () => {
  servers.push(createServer());
  return servers.at(-1)!;
};

describe('where the engine is', () => {
  it('is written in the form of the contract and removed only by the engine it names', () => {
    const home = temporaryHome();
    const endpoint: Endpoint = { nonce: ONE, port: 4417, api: 1, version: '1.2.3', by: 'desktop' };
    writeEndpoint(home, endpoint);
    expect(json(home, 'endpoint.json')).toEqual({ v: 1, ...endpoint });
    expect(readEndpoint(home)).toEqual(endpoint);
    removeEndpoint(home, TWO);
    expect(readEndpoint(home)).toEqual(endpoint);
    removeEndpoint(home, ONE);
    expect([readEndpoint(home), readdirSync(home)]).toEqual([undefined, []]);
  });

  it('is nowhere when the file makes no sense', () => {
    const home = temporaryHome();
    const good = { v: 1, nonce: ONE, port: 4417, api: 1, version: '1', by: 'service' };
    for (const change of [{ port: 0 }, { port: 70_000 }, { port: '4417' }, { nonce: 'x' }, { api: undefined }, { version: 1 }]) {
      writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ ...good, ...change }));
      expect(readEndpoint(home), JSON.stringify(change)).toBeUndefined();
    }
    writeFileSync(join(home, 'endpoint.json'), '{"v":');
    expect(readEndpoint(home)).toBeUndefined();
    // A newer engine may be started by something else, and may say more.
    writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ ...good, by: 'later', more: 1 }));
    expect(readEndpoint(home)).toMatchObject({ port: 4417, by: 'terminal' });
  });

  it('has one token for all runs, for its user alone', () => {
    const home = temporaryHome();
    expect(readToken(home)).toBeUndefined();
    const token = ownerToken(home);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect([ownerToken(home), readToken(home)]).toEqual([token, token]);
    if (process.platform !== 'win32') expect(statSync(join(home, 'owner.token')).mode & 0o777).toBe(0o600);
    writeFileSync(join(home, 'owner.token'), 'short');
    expect(readToken(home)).toBeUndefined();
    expect(ownerToken(home)).not.toBe(token);
  });

  it('is the first free port for this computer alone, or the one that was asked for', async () => {
    const [first, second] = [server(), server()];
    const at = await listen(first, {});
    const next = await listen(second, {});
    expect([at >= 4417, next > at, next <= 4436]).toEqual([true, true, true]);
    expect((first.address() as AddressInfo).address).toBe('127.0.0.1');
    await expect(listen(server(), { CLAWKET_ENGINE_PORT: String(at) })).rejects.toThrow('EADDRINUSE');
    expect(await listen(server(), { CLAWKET_ENGINE_PORT: '0' })).toBeGreaterThan(0);
  });

  it('is in the home folder unless the user says otherwise', () => {
    expect(engineHome({ CLAWKET_ENGINE_HOME: '/elsewhere' })).toBe('/elsewhere');
    expect(engineHome({})).toMatch(/[\\/]\.clawket[\\/]engine$/);
  });
});

describe('a handover', () => {
  it('keeps the folder for whoever asked for it, for 15 seconds', () => {
    const home = temporaryHome();
    expect(isPromised(home)).toBe(false);
    announceHandover(home, ONE, 1000);
    expect(json(home, 'handover.json')).toEqual({ v: 1, nonce: ONE, until: 16_000 });
    expect([isPromised(home, undefined, 1000), isPromised(home, TWO, 15_999)]).toEqual([true, true]);
    expect([isPromised(home, ONE, 1000), isPromised(home, undefined, 16_000)]).toEqual([false, false]);
    // The clock was set back meanwhile.
    expect(isPromised(home, undefined, 500)).toBe(false);
    endHandover(home);
    expect(isPromised(home, undefined, 1000)).toBe(false);
    writeFileSync(join(home, 'handover.json'), '{"nonce"');
    expect(isPromised(home, undefined, 1000)).toBe(false);
  });
});

describe('versions', () => {
  it('are compared by their numbers', () => {
    const pairs: [string, string, boolean][] = [
      ['1.0.1', '1.0.0', true], ['1.10.0', '1.9.9', true], ['2.0.0', '1.99.99', true], ['1.0.0', '1.0.0', false], ['1.0.0', '1.0.1', false],
      ['0.9.9', '1.0.0', false], ['1.0.0-beta', '0.1.0', false], ['1.0', '0.1.0', false], ['', '', false], ['1.0.0', '', false],
    ];
    for (const [one, other, newer] of pairs) expect(isNewer(one, other), `${one} after ${other}`).toBe(newer);
    expect(isNewer('9999.0.0', VERSION)).toBe(true);
  });
});
