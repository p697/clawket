import { request, type IncomingHttpHeaders } from 'node:http';
import { readInfo, readEndpoint, readToken, type Info } from './owner/endpoint';
import { isReplaced, readOwner, seemsAlive, type Owner } from './owner/lock';

/** An engine that answered, and what it takes to ask it. */
export interface Reached {
  pid: number;
  port: number;
  token: string;
  info: Info;
}
export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** No answer. `written`: the request may have reached the engine, so nobody knows whether it was carried out. */
export class Lost extends Error {
  constructor(readonly written: boolean, cause?: unknown) {
    super('The engine did not answer', { cause });
  }
}

export interface Asked {
  body?: unknown;
  range?: string;
  /** Milliseconds without a sign of the engine. */
  patience: number;
}

/**
 * One request on a connection of its own: a kept one can end while a request is written to it, and then nobody
 * knows whether the engine got it.
 */
export function call({ port, token }: Pick<Reached, 'port' | 'token'>, path: string, asked: Asked): Promise<Answer> {
  return new Promise((resolve, reject) => {
    let written = false;
    const lost = (error?: unknown) => reject(new Lost(written, error));
    const text = asked.body === undefined ? undefined : JSON.stringify(asked.body);
    const sent = request({
      host: '127.0.0.1',
      port,
      path,
      method: text === undefined ? 'GET' : 'POST',
      agent: false,
      timeout: asked.patience,
      headers: {
        'x-clawket': token,
        ...(text !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }),
        ...(asked.range !== undefined && { range: asked.range }),
      },
    });
    sent.on('socket', (socket) => socket.once('connect', () => { written = true; }));
    sent.on('timeout', () => sent.destroy());
    sent.on('error', lost);
    // `destroy` without an error ends in `close` alone. After an answer this does nothing any more.
    sent.on('close', () => lost());
    sent.on('response', (answer) => {
      const parts: Buffer[] = [];
      answer.on('data', (part: Buffer) => parts.push(part));
      answer.on('error', lost);
      answer.on('end', () => {
        if (answer.complete) resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: Buffer.concat(parts) });
        else lost();
      });
    });
    sent.end(text);
  });
}

export function parse(body: Uint8Array): unknown {
  try {
    return JSON.parse(Buffer.from(body).toString('utf8'));
  } catch {
    return undefined;
  }
}

const PATIENCE = 3000;

/**
 * The engine of a folder, if it answers. The token goes only to a port that a running owner has written down,
 * and an answer counts only with the nonce of that owner.
 */
export async function reach(home: string): Promise<Reached | undefined> {
  const [owner, endpoint, token] = [await readOwner(home), readEndpoint(home), readToken(home)];
  if (!owner || !endpoint || !token || owner.nonce !== endpoint.nonce || !seemsAlive(owner)) return undefined;
  const { port } = endpoint;
  const answer = await call({ port, token }, '/v1/info', { patience: PATIENCE }).catch(() => undefined);
  const info = answer?.status === 200 ? readInfo(parse(answer.body)) : undefined;
  return info?.nonce === owner.nonce ? { pid: owner.pid, port, token, info } : undefined;
}

/** What is to be seen of the engine of a folder. Nothing at all: no lock. */
export interface Sight {
  reached?: Reached;
  /** The owner by its lock, when it does not answer. */
  owner?: Owner;
  /** Its process has ended, so the lock means nothing. */
  isGone?: boolean;
}

/** For looking again and again. A process is asked for its start once, because Windows takes seconds for it. */
export function lookout(home: string): () => Promise<Sight> {
  const replaced = new Map<string, boolean>();
  return async () => {
    const reached = await reach(home);
    if (reached) return { reached };
    const owner = await readOwner(home);
    if (!owner) return {};
    if (!seemsAlive(owner)) return { owner, isGone: true };
    if (!replaced.has(owner.nonce)) replaced.set(owner.nonce, await isReplaced(owner));
    return { owner, isGone: replaced.get(owner.nonce)! };
  };
}
