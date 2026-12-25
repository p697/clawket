import { join } from 'node:path';
import { Refused, type Delivered, type Fate } from '@clawket/inbox';
import { VersionedFile, isJson, type Json, type Trouble } from './files';

/** One command: a nonce belongs to the device that made it. */
export interface Id {
  device: string;
  nonce: string;
}

/**
 * What is known about a command. `done` without `result` is a command that nobody can tell the outcome of and
 * that has no answer for it, so a repeat is refused with `error.uncertain`.
 */
export interface Receipt {
  state: 'queued' | 'started' | 'done' | 'closed';
  at: number;
  /** Of a `done` one: when it went to the Agent. */
  since?: number;
  key?: string;
  result?: unknown;
}

export interface Call<T> {
  key?: string;
  /**
   * Checks first, then `mark()`, then the Agent. `mark` puts the receipt on the disk and throws if it cannot;
   * called again it adds the key of a conversation that exists by now. An error before it is told as a refusal.
   * After it a `Refused` proves that nothing reached the Agent, `error.uncertain` excepted; any other error proves
   * nothing.
   */
  work(mark: (key?: string) => void): Promise<T>;
  /** For `send` and `create`: their answer while the message waits, and when nobody can tell. */
  answer?(to: 'waiting' | 'unsure', key?: string): T;
  /**
   * What the Agent's own records say about a command whose receipt does not: its result, or undefined when they
   * would show it and do not. Rejects when they cannot tell, also because the Agent is not there.
   */
  proof?(key?: string): Promise<T | undefined>;
}

const DAY = 24 * 60 * 60 * 1000;
/** A page repeats a command by itself only this long. */
const REPEATED = 10 * 60 * 1000;
export const MOST_RECEIPTS = 2000;

const STATES = ['queued', 'started', 'done', 'closed'] as const;
const DELIVERED = ['sent', 'steered', 'official', 'waiting', 'unsure'] as const;

export const uncertain = (): Refused => new Refused({ say: 'error.uncertain' });
export const handled = (): Refused => new Refused({ say: 'error.handled' });

/** Something came up between the choice of a message and its last check. It waits on, and nothing is held. */
export class NotNow extends Error {}

/** Whatever went wrong, it did so before anything was sent. */
export function notSent(cause: unknown): Refused {
  if (cause instanceof Refused) return cause;
  const refused = new Refused({ say: 'error.other' });
  refused.cause = cause;
  return refused;
}

/** True when the Agent provably never received the command. */
const provesNothingSent = (error: unknown): error is Refused =>
  error instanceof Refused && error.why.say !== 'error.uncertain';

export function deliveredTo(receipt: Receipt | undefined): Delivered | undefined {
  const to = isJson(receipt?.result) ? receipt.result.to : undefined;
  return DELIVERED.find((known) => known === to);
}

/** A state only a newer engine knows is no proof of anything, so it reads as `started`. */
function readReceipt(value: unknown, now: number): Receipt {
  const raw = isJson(value) ? value : {};
  return {
    ...raw,
    state: STATES.find((known) => known === raw.state) ?? 'started',
    at: Number.isFinite(raw.at) ? (raw.at as number) : now,
    key: typeof raw.key === 'string' ? raw.key : undefined,
  };
}

const settled = (receipt: Receipt): boolean => receipt.state === 'done' || receipt.state === 'closed';

/**
 * `receipts.json`: which commands were received and how far they came, so that none runs twice. Every method
 * that says more than before is on the disk when it returns.
 */
export class Receipts {
  private readonly file: VersionedFile;
  private readonly devices = new Map<string, Map<string, Receipt>>();
  private readonly running = new Map<string, Promise<unknown>>();
  /**
   * A receipt from before this time may be missing or behind: the file is new, was damaged, or came from its
   * copy. Written down, because the loss outlives the start that noticed it.
   */
  readonly since: number;
  /** Receipts were lost at `since`. Not so in a folder that never had any: nothing was sent from there. */
  private readonly hasLost: boolean;
  /** The queue lets go of a message whichever way its receipt was settled. */
  whenDone?: (id: Id, receipt: Receipt) => void;

  constructor(
    home: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = new VersionedFile(join(home, 'receipts.json'), { v: 1, min: 1 }, (data) => isJson(data.devices));
    const data: Json = this.file.data ?? {};
    for (const [device, nonces] of Object.entries(isJson(data.devices) ? data.devices : {})) {
      const known = Object.entries(isJson(nonces) ? nonces : {});
      this.devices.set(device, new Map(known.map(([nonce, value]) => [nonce, readReceipt(value, now())])));
    }
    const isWhole = this.file.from === 'file';
    this.since = isWhole && Number.isFinite(data.since) ? (data.since as number) : now();
    this.hasLost = isWhole ? data.lost === true : this.file.from === 'backup' || this.troubles.some(({ what }) => what === 'broken');
    if (!isWhole) this.keepIfPossible();
  }

  get troubles(): readonly Trouble[] {
    return this.file.troubles;
  }

  get({ device, nonce }: Id): Receipt | undefined {
    return this.devices.get(device)?.get(nonce);
  }

  fate(id: Id): Fate {
    const receipt = this.get(id);
    // It is still being checked whether it can go out.
    if (!receipt) return { state: this.isRunning(id) ? 'started' : 'unknown' };
    const to = receipt.state === 'queued' ? 'waiting' : receipt.state === 'done' ? deliveredTo(receipt) : undefined;
    return { state: receipt.state, ...(receipt.key && { key: receipt.key }), ...(to && { to }) };
  }

  /** Commands of an earlier run whose outcome only the Agent's own records can tell. */
  open(): { id: Id; key?: string }[] {
    return [...this.devices].flatMap(([device, nonces]) =>
      [...nonces]
        .filter(([nonce, receipt]) => receipt.state === 'started' && !this.isRunning({ device, nonce }))
        .map(([nonce, { key }]) => ({ id: { device, nonce }, ...(key && { key }) })),
    );
  }

  /** Of the last minutes, the oldest first. */
  recent(): Id[] {
    const from = this.now() - REPEATED;
    return [...this.devices]
      .flatMap(([device, nonces]) => [...nonces].flatMap(([nonce, { since = 0 }]) => (since > from ? [{ id: { device, nonce }, since }] : [])))
      .sort((a, b) => a.since - b.since)
      .map(({ id }) => id);
  }

  isRunning(id: Id): boolean {
    return this.running.has(name(id));
  }

  /** Runs a command at most once. A repeat gets the answer of the first. */
  async once<T>(id: Id, call: Call<T>): Promise<T> {
    const running = this.running.get(name(id));
    if (running) return running as Promise<T>;
    const receipt = this.get(id);
    if (!receipt) {
      const isFirst = !this.hasLost || this.now() - this.since > REPEATED;
      return isFirst ? this.run(id, call) : this.alone(id, () => this.unknown(id, call));
    }
    if (receipt.state === 'closed') throw handled();
    if (receipt.state === 'queued') {
      if (!call.answer) throw uncertain();
      return call.answer('waiting', receipt.key);
    }
    if (receipt.state === 'done') {
      if (receipt.result === undefined) throw uncertain();
      return receipt.result as T;
    }
    return this.alone(id, async () => {
      const proven = await call.proof?.(receipt.key).catch(() => undefined);
      return proven === undefined ? this.lost(id, call) : (this.settle(id, proven), proven);
    });
  }

  /** The first run, or a delivery from the queue. A refused one leaves the receipt there was before. */
  run<T>(id: Id, call: Call<T>): Promise<T> {
    return this.alone(id, () => this.perform(id, call));
  }

  private alone<T>(id: Id, work: () => Promise<T>): Promise<T> {
    const running = work().finally(() => {
      // A message can go into the queue and out again before its own `send` has returned.
      if (this.running.get(name(id)) === running) this.running.delete(name(id));
    });
    this.running.set(name(id), running);
    return running;
  }

  private async perform<T>(id: Id, call: Call<T>): Promise<T> {
    const before = this.get(id);
    let marked = false;
    const mark = (key = this.get(id)?.key ?? call.key): void => {
      const started: Receipt = { state: 'started', at: this.now(), key };
      if (!marked) {
        // Whoever asks: only a message that is new or waits can go out.
        if ((this.get(id)?.state ?? 'queued') !== 'queued') throw handled();
        this.put(id, started);
        marked = true;
      } else if (this.get(id)?.state === 'started') {
        // The Agent has been reached, so from here on nothing may look like a refusal.
        this.change(id, started);
        this.keepIfPossible();
      }
    };
    try {
      const result = await call.work(mark);
      this.settle(id, result);
      return result;
    } catch (error) {
      if (!marked) throw error instanceof NotNow ? error : notSent(error);
      if (!provesNothingSent(error)) return this.lost(id, call);
      this.restore(id, before);
      throw error;
    }
  }

  /** Its receipt may be among the lost ones, so only the Agent can tell whether this is a repeat. */
  private async unknown<T>(id: Id, call: Call<T>): Promise<T> {
    const told = await call.proof?.(call.key).then((result) => ({ result }), () => undefined);
    if (told && told.result === undefined) return this.perform(id, call);
    // Only a receipt can be settled, and `fate` and the next repeat have to get the same answer.
    if (!this.get(id)) this.change(id, { state: 'started', at: this.now(), key: call.key });
    if (told?.result === undefined) return this.lost(id, call);
    this.settle(id, told.result);
    return told.result;
  }

  private lost<T>(id: Id, call: Call<T>): T {
    const answer = call.answer?.('unsure', this.get(id)?.key ?? call.key);
    this.settle(id, answer);
    if (answer === undefined) throw uncertain();
    return answer;
  }

  /** The message is in the queue. Its delivery starts a new receipt under the same nonce. */
  queued(id: Id, key: string): void {
    this.put(id, { state: 'queued', at: this.now(), key });
  }

  /**
   * The outcome is known, or known to be unknowable. Only a `started` receipt can be settled: a message that
   * went into the queue instead is not done, and one that was closed meanwhile stays closed. The Agent has the
   * message by now, so a disk that is full must not turn this into a refusal.
   */
  settle(id: Id, result: unknown): void {
    const receipt = this.get(id);
    if (receipt?.state !== 'started') return;
    const key = isJson(result) && typeof result.key === 'string' ? result.key : receipt.key;
    const done: Receipt = { state: 'done', at: this.now(), since: receipt.at, key, result };
    this.change(id, done);
    this.keepIfPossible();
    this.whenDone?.(id, done);
  }

  /** Never runs again, whatever was known before, also when it was never received. */
  close(id: Id, key?: string): void {
    this.put(id, { state: 'closed', at: this.now(), key: this.get(id)?.key ?? key });
  }

  /**
   * For `Queue.recover`. `queued`: the crash fell between the queue and the receipt. `unsure`: the receipt is
   * lost, so nobody knows whether the message was sent.
   */
  repair(id: Id, to: 'queued' | 'unsure', key: string): void {
    this.change(id, to === 'queued' ? { state: 'queued', at: this.now(), key } : this.unsure(key));
    this.keepIfPossible();
  }

  /** A receipt that promises a message the queue has lost. The page that sent it still has the text. */
  loseQueued(lost: (id: Id) => boolean): void {
    const promised = [...this.devices].flatMap(([device, nonces]) =>
      [...nonces].filter(([, { state }]) => state === 'queued').map(([nonce, { key }]) => ({ id: { device, nonce }, key })),
    );
    const gone = promised.filter(({ id }) => lost(id));
    for (const { id, key } of gone) this.change(id, this.unsure(key));
    if (gone.length > 0) this.keepIfPossible();
  }

  private unsure(key?: string): Receipt {
    return { state: 'done', at: this.now(), key, result: { key, to: 'unsure' } };
  }

  private restore(id: Id, before: Receipt | undefined): void {
    if (this.get(id)?.state !== 'started') return;
    this.change(id, before);
    this.keepIfPossible();
  }

  /** Nothing can be marked afterwards, so no Agent gets a command that the next engine would not know of. */
  end(): void {
    this.file.end();
  }

  /** In memory only once it is on the disk, so nothing acts on a receipt that a crash would take back. */
  private put(id: Id, receipt: Receipt): void {
    const before = this.get(id);
    if (!before) this.makeRoom(id.device);
    this.change(id, receipt);
    try {
      this.keep();
    } catch (error) {
      this.change(id, before);
      throw notSent(error);
    }
  }

  private change({ device, nonce }: Id, receipt: Receipt | undefined): void {
    const nonces = this.devices.get(device) ?? new Map<string, Receipt>();
    this.devices.set(device, nonces);
    if (receipt) nonces.set(nonce, receipt);
    else nonces.delete(nonce);
  }

  private makeRoom(device: string): void {
    const nonces = this.devices.get(device);
    if (!nonces || nonces.size < MOST_RECEIPTS) return;
    const oldest = [...nonces].filter(([, receipt]) => settled(receipt)).sort(([, a], [, b]) => a.at - b.at)[0];
    if (!oldest) throw new Refused({ say: 'error.queueFull' });
    nonces.delete(oldest[0]);
  }

  /** One that is still open is kept however old it is: without it a queued message could run twice. */
  private keep(): void {
    const old = this.now() - DAY;
    for (const [device, nonces] of this.devices) {
      for (const [nonce, receipt] of nonces) if (settled(receipt) && receipt.at < old) nonces.delete(nonce);
      if (nonces.size === 0) this.devices.delete(device);
    }
    const devices = Object.fromEntries([...this.devices].map(([device, nonces]) => [device, Object.fromEntries(nonces)]));
    this.file.write({ since: this.since, lost: this.hasLost, devices });
  }

  private keepIfPossible(): void {
    try {
      this.keep();
    } catch {
      // The disk still says `started`: after a restart the outcome is asked for, never assumed.
    }
  }
}

const name = ({ device, nonce }: Id): string => `${nonce} ${device}`;
