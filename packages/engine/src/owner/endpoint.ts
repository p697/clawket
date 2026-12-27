import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { isNonce, readFields } from '../home';
import { codeOf, removeFile, writeWhole } from '../store/files';
import { readStarter, type Starter } from './lock';

/** Where the engine listens and what it is. `GET /v1/info` answers the same without the port. */
export interface Endpoint {
  nonce: string;
  port: number;
  api: number;
  version: string;
  by: Starter;
}
export type Info = Omit<Endpoint, 'port'>;

const ENDPOINT = 'endpoint.json';
const TOKEN = 'owner.token';
const PORTS = Array.from({ length: 20 }, (_, n) => 4417 + n);

export function readInfo(data: unknown): Info | undefined {
  const { nonce, api, version, by } = (data ?? {}) as Partial<Record<keyof Info, unknown>>;
  if (!isNonce(nonce) || typeof api !== 'number' || typeof version !== 'string') return undefined;
  return { nonce, api, version, by: readStarter(by) };
}

export function readEndpoint(home: string): Endpoint | undefined {
  const data = readFields(join(home, ENDPOINT));
  const info = readInfo(data);
  const port = data?.port;
  return info && Number.isInteger(port) && (port as number) > 0 && (port as number) < 65536 ? { ...info, port: port as number } : undefined;
}

export const writeEndpoint = (home: string, endpoint: Endpoint): void =>
  writeWhole(join(home, ENDPOINT), JSON.stringify({ v: 1, ...endpoint }));

export function removeEndpoint(home: string, nonce: string): void {
  // Nobody goes by one that stays: its nonce is not that of a lock any more.
  if (readEndpoint(home)?.nonce === nonce) removeFile(join(home, ENDPOINT));
}

/** What proves to the engine that a program runs as its user. */
export function readToken(home: string, file: 'owner.token' | 'bridge.token' = TOKEN): string | undefined {
  try {
    const token = readFileSync(join(home, file), 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

/** Created once. Only the owner of the folder calls this, so two never exist. */
export function ownerToken(home: string, file: 'owner.token' | 'bridge.token' = TOKEN): string {
  const known = readToken(home, file);
  if (known) return known;
  const token = randomBytes(32).toString('hex');
  writeWhole(join(home, file), token);
  return token;
}

const tryPort = (server: Server, port: number): Promise<number> =>
  new Promise((resolve, reject) => {
    const failed = (error: Error) => reject(error);
    server.once('error', failed);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', failed);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    });
  });

/** Listens on the first free port, for this computer only. `CLAWKET_ENGINE_PORT` allows one alone. */
export async function listen(server: Server, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const ports = env.CLAWKET_ENGINE_PORT ? [Number(env.CLAWKET_ENGINE_PORT)] : PORTS;
  let last: unknown;
  for (const port of ports) {
    try {
      return await tryPort(server, port);
    } catch (error) {
      // Windows keeps ranges of ports for itself and refuses them like a missing permission.
      if (!['EADDRINUSE', 'EACCES'].includes(codeOf(error))) throw error;
      last = error;
    }
  }
  throw last;
}
