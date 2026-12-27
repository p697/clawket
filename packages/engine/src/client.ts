/**
 * The one way to the engine of this computer, for the desktop app, the CLI and the Bridges. It knows no Agent,
 * so a program that only asks for the state starts as fast as before.
 */
import type { LinkAgent, LinkOffer, LinkJoined, LinkJoin, LinkFailure } from '@clawket/agent-protocol';
import { Refused, isSay, unknownOutcome, type Bytes, type Command, type Params, type Result, type SourceEvent } from '@clawket/inbox';
import { readFailure } from '@clawket/link';
import WebSocket from 'ws';
import { delay, engineHome } from './home';
import { Lost, call, lookout, parse, reach, type Answer, type Asked, type Reached } from './loopback';
import { readToken, type Info } from './owner/endpoint';
import { endHandover, isPromised } from './owner/handover';
import type { Owner } from './owner/lock';
import { isAlive } from './platform/process';
import { isJson } from './store/files';
import { isNewer, VERSION } from './version';

export { answerBytes, type ByteAnswer } from './byte-answer';
export { engineHome } from './home';
export type { Info } from './owner/endpoint';
export type { Owner, Starter } from './owner/lock';
export { VERSION } from './version';
export { gatewayOrigin } from './target';

/** An engine that runs or was started, and does not answer. Nobody ends it by himself: it may be at work. */
export class SilentEngine extends Error {
  constructor(readonly owner?: Owner) {
    super(owner ? `The Clawket engine (process ${owner.pid}) does not answer` : 'The Clawket engine did not start');
    this.name = 'SilentEngine';
  }
}

export interface Client {
  /** The engine this client is attached to, or was last. */
  readonly info: Info;
  /** As `Source.ask`. Never repeats what may have reached the engine. */
  ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>>;
  /** As `Source.bytes`. */
  bytes(ref: string, part?: { at: number; n: number } | 'small'): Promise<Bytes>;
  /** As `Source.view`. Files are all the engine reads for it, so it need not know who opened the conversation. */
  view(key?: string): void;
  front(on: boolean): void;
  /**
   * Opens the stream, which lasts until the listener leaves or the client is closed. The next listener gets a
   * stream of its own, with `up` and `hello`. There is one at a time, as there is one `view`: a second window
   * attaches a client of its own. When the engine ends or makes room for a newer one, the listener gets `down`,
   * and once an engine is there again `up` and `hello`. A client never starts one by itself.
   */
  on(event: (e: SourceEvent) => void): () => void;
  close(): void;
}

/** An engine is given this long to come up, and a silent one to answer. */
export const PATIENCE = 20_000;
const LOOK_AGAIN = 100;
/** A command may take as long as the Agent it asks. */
const ANSWERS_IN = 120_000;
/** A long conversation with its small pictures is one event. */
const LARGEST_EVENT = 256 * 1024 * 1024;

/** Undefined when no engine runs. Waits for one that is coming up. Throws `SilentEngine`. */
export async function attach(home: string = engineHome()): Promise<Client | undefined> {
  const reached = await find(home);
  return reached && new Attached(home, reached);
}

async function find(home: string, isStarting = false): Promise<Reached | undefined> {
  const look = lookout(home);
  const end = Date.now() + PATIENCE;
  for (;;) {
    const { reached, owner, isGone } = await look();
    if (reached) return reached;
    const runs = owner !== undefined && !isGone;
    if (!runs && !isStarting && !isPromised(home)) return undefined;
    if (Date.now() > end) throw new SilentEngine(runs ? owner : undefined);
    await delay(LOOK_AGAIN);
  }
}

export interface StartIfNeeded {
  home?: string;
  /** Starts the caller's engine as a process of its own. It decides itself whether it is needed. */
  start(): void | Promise<void>;
  /** Of the engine that `start` starts. */
  version: string;
}

/**
 * Attaches, and starts an engine where none runs. An older one is used as it is; the newer one is started
 * beside it, takes over when nothing runs any more, and the client moves along.
 */
export async function attachOrStart({ home = engineHome(), start, version }: StartIfNeeded): Promise<Client> {
  const running = await find(home);
  if (running) {
    if (isNewer(version, running.info.version)) void Promise.resolve().then(start).catch(() => {});
    return new Attached(home, running);
  }
  await start();
  return new Attached(home, (await find(home, true))!);
}

/** What one listener hears, over as many connections as that takes. */
interface Stream {
  emit(event: SourceEvent): void;
  socket?: WebSocket;
  isUp: boolean;
  wait: number;
}

class Attached implements Client {
  private stream: Stream | undefined;
  private isClosed = false;
  private viewed: { key?: string } | undefined;
  private isFront: boolean | undefined;

  constructor(
    private readonly home: string,
    private reached: Reached,
  ) {}

  get info(): Info {
    return this.reached.info;
  }

  async ask<C extends Command>(name: C, params: Params<C>): Promise<Result<C>> {
    const answer = await this.request('/v1/ask', { body: { c: name, p: params }, patience: ANSWERS_IN });
    if (answer === 'unknown') return unknownOutcome(name);
    if (answer.status === 200) return (parse(answer.body) as Result<C> | undefined) ?? unknownOutcome(name);
    // Everything but 400 is answered before the command is looked at, or is a failure in the middle of it.
    if (answer.status >= 500) return unknownOutcome(name);
    const failure = readBody(answer);
    if (answer.status === 400 && failure.code === 'failed') return unknownOutcome(name);
    throw new Refused(isSay(failure.error) ? failure.error : { say: SAID[failure.code] ?? 'error.other' });
  }

  async bytes(ref: string, part?: { at: number; n: number } | 'small'): Promise<Bytes> {
    const range = typeof part === 'object' ? `bytes=${part.at}-${part.at + part.n - 1}` : undefined;
    const query = new URLSearchParams({ ref, ...(part === 'small' && { small: '1' }) });
    const answer = await this.request(`/v1/bytes?${query}`, { range, patience: ANSWERS_IN });
    if (answer === 'unknown') throw new Refused({ say: 'file.failed' });
    if (answer.status !== 200 && answer.status !== 206) {
      const { error } = readBody(answer);
      throw new Refused(isSay(error) ? error : { say: 'file.failed' });
    }
    const { 'content-type': mime, 'content-range': of, 'content-disposition': disposition } = answer.headers;
    const size = Number(/\/(\d+)$/.exec(of ?? '')?.[1] ?? answer.body.length);
    const name = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '')?.[1];
    return { data: answer.body, size, ...(mime !== undefined && { mime }), ...(name !== undefined && { name: decode(name) }) };
  }

  view(key?: string): void {
    this.viewed = key === undefined ? {} : { key };
    this.tell({ t: 'view', ...this.viewed });
  }

  front(on: boolean): void {
    this.isFront = on;
    this.tell({ t: 'front', on });
  }

  on(event: (e: SourceEvent) => void): () => void {
    if (this.stream) throw new Error('A client has one listener at a time');
    if (this.isClosed) return () => {};
    const stream: Stream = { emit: event, isUp: false, wait: LOOK_AGAIN };
    this.stream = stream;
    this.listen(stream);
    return () => this.end(stream);
  }

  close(): void {
    this.isClosed = true;
    this.end(this.stream);
  }

  private end(stream: Stream | undefined): void {
    if (!stream || this.stream !== stream) return;
    this.stream = undefined;
    stream.socket?.terminate();
  }

  /**
   * Repeats only what was provably not carried out, once, after a look at who the engine is now: nothing took
   * the connection, or whoever did does not know the token.
   */
  private async request(path: string, asked: Asked): Promise<Answer | 'unknown'> {
    for (let again = true; !this.isClosed; again = false) {
      try {
        // Another program may listen on the port of an engine that has ended.
        const answer = isAlive(this.reached.pid) ? await call(this.reached, path, asked) : undefined;
        if (answer && answer.status !== 401) return answer;
      } catch (error) {
        if (!(error instanceof Lost) || error.written) return 'unknown';
      }
      const reached = again ? await reach(this.home) : undefined;
      if (!reached) break;
      this.reached = reached;
    }
    throw new Refused({ say: 'error.offline' });
  }

  private tell(message: unknown): void {
    const socket = this.stream?.socket;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  private listen(stream: Stream): void {
    const { pid, port, token } = this.reached;
    // A listener may come long after the last one, and another program may have the port by then.
    if (!isAlive(pid)) return void this.lookAgain(stream);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/events`, {
      headers: { 'x-clawket': token }, handshakeTimeout: 3000, maxPayload: LARGEST_EVENT, perMessageDeflate: false,
    });
    stream.socket = socket;
    socket.on('open', () => {
      if (this.stream !== stream) return;
      stream.isUp = true;
      stream.wait = LOOK_AGAIN;
      stream.emit({ t: 'up', way: 'here' });
      if (this.isFront !== undefined) this.front(this.isFront);
      if (this.viewed) this.view(this.viewed.key);
    });
    socket.on('message', (data) => {
      const event = parse(data as Buffer);
      // An event of a newer engine goes through: whoever does not know it leaves it out.
      if (isJson(event) && typeof event.t === 'string' && this.stream === stream) stream.emit(event as SourceEvent);
    });
    // `close` always follows.
    socket.on('error', () => {});
    socket.on('close', () => void this.lookAgain(stream));
  }

  private async lookAgain(stream: Stream): Promise<void> {
    if (stream.isUp && this.stream === stream) stream.emit({ t: 'down', why: 'starting' });
    stream.isUp = false;
    // The files cost nothing to read, but an engine that was stopped may stay away for days.
    for (; this.stream === stream; stream.wait = Math.min(stream.wait * 1.2, 2000)) {
      await delay(stream.wait);
      const reached = await reach(this.home).catch(() => undefined);
      if (!reached || this.stream !== stream) continue;
      this.reached = reached;
      return this.listen(stream);
    }
  }
}

/** For an engine that gives a code without a phrase. */
const SAID: Partial<Record<string, string>> = { unsupported: 'error.unsupported', offline: 'error.offline' };

function readBody({ body }: Answer): { code: string; error?: unknown } {
  try {
    return readFailure(body);
  } catch {
    return { code: '' };
  }
}

function decode(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export { archiveEngine, engineMode, setEngineMode } from './control';

/** An explicit stop. Do not follow a handover or retry against another program, even with a valid token. */
export async function stopManagedEngine(home = engineHome(), restart = false): Promise<{ turns: number; after?: string }> {
  const look = lookout(home);
  const { reached, owner, isGone } = await look();
  if (!reached) {
    if (owner && !isGone) throw new Error('Clawket engine is not answering. No process was stopped.');
    return { turns: 0 };
  }
  if (reached.info.by === 'desktop') throw new Error('The desktop app owns this engine. Quit it there first.');
  if (!isAlive(reached.pid)) throw new Error('The Clawket engine changed. Try again.');
  const answer = await call(reached, '/v1/ask', { body: { c: 'retire', p: { version: VERSION, when: 'now' } }, patience: 5_000 });
  const result = answer.status === 200 ? parse(answer.body) : undefined;
  if (!isJson(result) || typeof result.turns !== 'number') throw new Error('The engine did not confirm the stop.');
  const after = reached.info.nonce;
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    const current = await look();
    if ((!current.owner && !current.reached) || current.isGone) {
      if (!restart) endHandover(home);
      return { turns: result.turns, after };
    }
    if ((current.owner?.nonce ?? current.reached?.info.nonce) !== after) throw new Error('Another Clawket engine started. It was left running.');
    await delay(80);
  }
  throw new Error('Clawket engine is still shutting down.');
}

/** Sent only by the authenticated local Bridge. A phone supplies none of this. */
export interface Pairing {
  agent: LinkAgent;
  fp: string;
  project?: string;
  write: boolean;
  approve?: boolean;
  endpoint?: string;
  /** Complete list of old, Bridge-owned keys and their materialized native sessions. */
  moves?: { key: string; nativeId: string }[];
}

export async function bridgeLink(pairing: Pairing, phone?: LinkJoin, home = engineHome()): Promise<LinkOffer | LinkJoined> {
  const unavailable: LinkFailure = { ok: false, reason: 'not_ready' };
  // Never truncate an index to fit the local Bridge endpoint.
  if (Buffer.byteLength(JSON.stringify({ pairing, phone })) > 8192) return { ok: false, reason: 'limited' };
  const reached = await reach(home);
  const token = readToken(home, 'bridge.token');
  if (!reached || !token || !isAlive(reached.pid)) return unavailable;
  const path = phone ? '/internal/link/join' : '/internal/link/offer';
  const answer = await call({ port: reached.port, token }, path, { body: { pairing, phone }, patience: 8_000 });
  return answer.status === 200 ? parse(answer.body) as LinkOffer | LinkJoined : unavailable;
}
