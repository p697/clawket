import { mkdirSync } from 'node:fs';
import { SilentEngine, PATIENCE } from './client';
import { delay, engineHome } from './home';
import { call, lookout, parse, type Reached } from './loopback';
import { ownerToken, removeEndpoint, writeEndpoint, type Info } from './owner/endpoint';
import { announceHandover, endHandover, isPromised } from './owner/handover';
import { clearClaims, completeLock, newOwner, releaseLock, takeLock, type Owner, type Starter } from './owner/lock';
import { inTime } from './patience';
import { makePrivate } from './platform';
import { Queue } from './store/queue';
import type { Trouble } from './store/files';
import { Receipts } from './store/receipts';
import { State } from './store/state';
import { API, VERSION, isNewer } from './version';

/** What the owner of the folder hands to the part that talks to clients and Agents. */
export interface Opened {
  home: string;
  info: Info;
  token: string;
  state: State;
  receipts: Receipts;
  queue: Queue;
  /** What `Host` and `clawket doctor` have to report about the folder. */
  troubles(): Trouble[];
  /** For the command `retire`. Undefined: refused, because only a strictly newer engine may wait for this one. */
  retire(version: string, when: 'idle' | 'now'): { turns: number } | undefined;
}

export interface Served {
  port: number;
  /** Turns that run, and messages that are about to start one. */
  turns(): number;
  /** Ends running turns, as an interruption by the user does. `close` waits for it. */
  interrupt(): Promise<void>;
  /**
   * From the call on every new command is refused with `offline` and no waiting message goes out. Resolves when the answers under way are out,
   * that to `retire` included, and nothing listens any more. Answers that take longer than a few seconds are cut off: their receipts say
   * `started`, so nothing is sent twice.
   */
  close(): Promise<void>;
}

export interface EngineOptions {
  home?: string;
  by: Starter;
  version?: string;
  /** Nonce of the engine that this starter has asked to leave. */
  after?: string;
  /** Called once this process owns the folder. It listens before it resolves. */
  serve(opened: Opened): Promise<Served>;
}

export interface Engine {
  readonly info: Info;
  /** Ends running turns and lets go of the folder. */
  stop(): Promise<void>;
  /** Settles when the engine has let go, also after `retire`. The process has nothing left to do then. */
  readonly ended: Promise<void>;
}

const LOOK_AGAIN = 100;
const ASK_AGAIN = 2000;
const ANSWER = 5000;
/** `Served.close` limits its own steps and is faster than this. A starter waits for longer. */
const END = 10_000;

/**
 * Makes this process the engine of its folder. Undefined when there is one already that is as new. An older one
 * is asked to leave and replaced once nothing runs in it, which can take hours. Throws `SilentEngine` when the
 * owner runs and does not answer.
 */
export async function startEngine(options: EngineOptions): Promise<Engine | undefined> {
  const home = options.home ?? engineHome();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const me = await newOwner(options.by, options.version ?? VERSION);
  try {
    return (await own(home, me, options.after)) ? await open(home, me, options.serve) : undefined;
  } catch (error) {
    await releaseLock(home, me);
    throw error;
  }
}

/** True once `me` holds the lock, false when another engine will do. */
async function own(home: string, me: Owner, after: string | undefined): Promise<boolean> {
  const look = lookout(home);
  let asked = after;
  let patience = { with: '', until: 0 };
  for (;;) {
    const { reached, owner, isGone } = await look();
    const runs = reached?.info.nonce ?? (isGone ? undefined : owner?.nonce);
    if (patience.with !== (runs ?? 'nobody')) patience = { with: runs ?? 'nobody', until: Date.now() + PATIENCE };
    if (reached && runs !== after && !isNewer(me.version, reached.info.version)) return false;
    if (reached && isNewer(me.version, reached.info.version)) {
      // Also when its answer is lost: it may have heard the question and leave.
      asked = runs;
      const leaves = await askToLeave(reached, me.version);
      // It answers, so there is no hurry: its turns may take hours.
      patience.until = Date.now() + PATIENCE;
      await delay(leaves ? LOOK_AGAIN : ASK_AGAIN);
      continue;
    }
    if (!runs && !isPromised(home, asked) && (await takeLock(home, me, owner))) {
      // Another engine may have come, left and promised its place since the look above.
      if (!isPromised(home, asked)) return true;
      await releaseLock(home, me);
    }
    if (Date.now() > patience.until) throw new SilentEngine(isGone ? undefined : owner);
    await delay(LOOK_AGAIN);
  }
}

/** True when the older engine leaves now. False while something runs in it. */
async function askToLeave(reached: Reached, version: string): Promise<boolean> {
  const answer = await call(reached, '/v1/ask', { body: { c: 'retire', p: { version, when: 'idle' } }, patience: ANSWER }).catch(() => undefined);
  const said = answer?.status === 200 ? (parse(answer.body) as { turns?: unknown } | undefined) : undefined;
  return said?.turns === 0;
}

async function open(home: string, me: Owner, serve: EngineOptions['serve']): Promise<Engine> {
  const { nonce, by, version } = me;
  const info: Info = { nonce, api: API, version, by };
  let served: Served | undefined;
  let leaving: Promise<void> | undefined;
  let settle = () => {};
  const ended = new Promise<void>((resolve) => { settle = resolve; });

  clearClaims(home);
  endHandover(home);
  const isPrivate = await makePrivate(home);
  const state = new State(home);
  const receipts = new Receipts(home);
  const queue = new Queue(home, receipts);
  const troubles = (): Trouble[] => [
    ...state.troubles, ...receipts.troubles, ...queue.troubles, ...(isPrivate ? [] : [{ file: '.', what: 'exposed' as const }]),
  ];

  /** Nothing is written after the lock is gone: the next engine has read the files by then. */
  const letGo = async (): Promise<void> => {
    for (const file of [state, queue, receipts]) file.end();
    removeEndpoint(home, nonce);
    await releaseLock(home, me);
    settle();
  };
  const leave = (from: Served, how: { interrupt: boolean; handover: boolean }): Promise<void> => {
    leaving ??= (async () => {
      // At once, so that nothing starts between the question whether something runs and here.
      const closed = from.close();
      if (how.interrupt) from.interrupt().catch(() => {});
      await inTime(END, closed).catch(() => {});
      if (how.handover) promise(home, nonce);
      await letGo();
    })();
    return leaving;
  };
  const retire: Opened['retire'] = (asker, when) => {
    if (!served || (when === 'idle' && !isNewer(asker, version))) return undefined;
    const turns = served.turns();
    if (when === 'now' || turns === 0) void leave(served, { interrupt: turns > 0, handover: true });
    return { turns };
  };

  let started: Served;
  try {
    started = await serve({ home, info, token: ownerToken(home), state, receipts, queue, troubles, retire });
  } catch (error) {
    await letGo();
    throw error;
  }
  served = started;
  const stop = () => leave(started, { interrupt: true, handover: false });
  try {
    writeEndpoint(home, { ...info, port: started.port });
  } catch (error) {
    await stop();
    throw error;
  }
  if (me.startedAt === undefined) void completeLock(home, me);
  return { info, ended, stop };
}

function promise(home: string, nonce: string): void {
  try {
    announceHandover(home, nonce);
  } catch {
    // Without it an older starter may come first, and the newer one asks that to leave.
  }
}
