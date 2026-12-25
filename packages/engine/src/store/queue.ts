import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { Refused, isSay, type Delivered, type Outgoing, type Text } from '@clawket/inbox';
import { VersionedFile, isJson, type Json, type Trouble } from './files';
import { deliveredTo, handled, NotNow, notSent, uncertain, type Id, type Receipts } from './receipts';

/** A message as it was sent, with everything its delivery needs. */
export interface Entry extends Id {
  text: string;
  at: number;
  files?: Outgoing[];
  skill?: string;
  /** Name of the other device that sent it. */
  by?: string;
  /** Nonces of the steers the Agent gave back as this text. */
  replaces?: string[];
  /** Waits for the user, and why. */
  held?: Text | true;
  /** The user was done with it while it was on its way, so a restart must not show it again. */
  forgotten?: true;
}
/** The engine's clock is the one that counts, so `add` sets the time. */
export type Message = Omit<Entry, 'at' | 'forgotten'>;
export type QueueState = 'waiting' | 'sending' | 'held';
/** What a delivery ends with. */
export type Settled = Exclude<Delivered, 'waiting'>;

interface Line {
  queue: Entry[];
  unsure: Entry[];
}

export const MOST_QUEUED = 10;
const MOST_UNSURE = 20;
/** The engine is the sender of what an Agent gave back. No device has this id. */
const ENGINE = 'engine';

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const list = (value: unknown): unknown[] | undefined => (Array.isArray(value) ? value : undefined);

/** Without a sender, a nonce or a text there is no message. Fields of a newer engine stay on it. */
function readEntry(value: unknown): Entry[] {
  if (!isJson(value)) return [];
  const [device, nonce, words] = [text(value.device), text(value.nonce), text(value.text)];
  if (device === undefined || nonce === undefined || words === undefined) return [];
  const { at, held } = value;
  return [{
    ...value,
    device,
    nonce,
    text: words,
    at: typeof at === 'number' ? at : 0,
    files: list(value.files) as Outgoing[] | undefined,
    skill: text(value.skill),
    by: text(value.by),
    replaces: list(value.replaces)?.map(String),
    held: held === undefined ? undefined : typeof held === 'string' || isSay(held) ? held : true,
    forgotten: value.forgotten === true ? true : undefined,
  }];
}
const readEntries = (value: unknown): Entry[] => (Array.isArray(value) ? value.flatMap(readEntry) : []);

const same = (id: Id) => (entry: Id) => entry.nonce === id.nonce && entry.device === id.device;

/**
 * `queue.json`: messages that wait for their turn, and those that may not have arrived. This file and the
 * receipts are two, so a crash can fall between their writes. The order here makes every such point safe: a
 * message is in the queue before its receipt says so and leaves it after its receipt is settled, and `recover`
 * finishes what was cut off. Nothing is ever sent from here without `deliver`.
 */
export class Queue {
  private readonly file: VersionedFile;
  private readonly lines = new Map<string, Line>();
  /** Nonces of the deliveries of this run, their checks included. */
  private readonly sending = new Set<string>();

  constructor(
    home: string,
    private readonly receipts: Receipts,
    private readonly now: () => number = Date.now,
  ) {
    this.file = new VersionedFile(join(home, 'queue.json'), { v: 1, min: 1 }, (data) => isJson(data.conversations));
    const data: Json = this.file.data ?? {};
    for (const [key, value] of Object.entries(isJson(data.conversations) ? data.conversations : {})) {
      if (isJson(value)) this.lines.set(key, { ...value, queue: readEntries(value.queue), unsure: readEntries(value.unsure) });
    }
    this.recover();
    receipts.whenDone = (id, receipt) => this.finish(id, deliveredTo(receipt) === 'unsure');
  }

  get troubles(): readonly Trouble[] {
    return this.file.troubles;
  }

  of(key: string): (Entry & { state: QueueState })[] {
    return this.line(key).queue.map((entry) => ({ ...entry, state: this.state(entry) }));
  }

  /** Conversations with a message that waits for its turn. */
  waiting(): string[] {
    return [...this.lines.keys()].filter((key) => this.next(key) !== undefined);
  }

  /** Messages that may not have arrived, the newest last. */
  unsure(key: string): readonly Entry[] {
    return this.line(key).unsure;
  }

  /** Every message in here, whatever becomes of it. */
  all(): readonly Entry[] {
    return [...this.lines.values()].flatMap(({ queue, unsure }) => [...queue, ...unsure]);
  }

  /** The next message to deliver. None while one is on its way. */
  next(key: string): Entry | undefined {
    const { queue } = this.line(key);
    return queue.some((entry) => this.state(entry) === 'sending') ? undefined : queue.find((entry) => this.state(entry) === 'waiting');
  }

  /** Another message that has not gone out yet stands before this one, so this one lines up behind it. */
  isBehind(key: string, nonce: string): boolean {
    for (const entry of this.line(key).queue) {
      if (entry.nonce === nonce) return false;
      if (entry.held === undefined && this.receipts.get(entry)?.state !== 'started') return true;
    }
    return false;
  }

  /** Deliveries that a restart cut off. The Agent's own records or `unsure` settle them. */
  open(): { key: string; entry: Entry }[] {
    return [...this.lines].flatMap(([key, { queue }]) =>
      queue.filter((entry) => this.isOpen(entry)).map((entry) => ({ key, entry })),
    );
  }

  /** The caller may answer `waiting` once this returns. A second call with the same nonce changes nothing. */
  add(key: string, message: Message): void {
    const line = this.line(key);
    if (line.queue.some(same(message))) return;
    if (line.queue.length >= MOST_QUEUED) throw new Refused({ say: 'error.queueFull' });
    const entry = { ...message, at: this.now() };
    this.insert(key, { ...line, queue: [...line.queue, entry] }, entry);
  }

  /** Text an Agent gave back unread. It waits for the user, in front, even where the queue is full. */
  giveBack(key: string, text: string, replaces: string[], why?: Text): Entry {
    const nonce = randomBytes(16).toString('base64url');
    const entry: Entry = { device: ENGINE, nonce, text, at: this.now(), replaces, held: why ?? true };
    const line = this.line(key);
    this.update(key, { ...line, queue: [entry, ...line.queue] });
    try {
      this.receipts.queued(entry, key);
    } catch {
      // It stays here even when the disk is full: nobody else has the text any more.
    }
    return entry;
  }

  /**
   * Sends the next message; `send` checks, calls `mark` and then the Agent, as in `Call.work`. After a refusal
   * it and all others are held, after `NotNow` none. When nobody can tell whether it arrived, it moves to `unsure` and the others
   * are held, because they were written to follow it.
   */
  async deliver(key: string, id: Id, send: (entry: Entry, mark: () => void) => Promise<Settled>): Promise<Settled> {
    const entry = this.next(key);
    if (!entry || !same(id)(entry)) throw handled();
    this.sending.add(entry.nonce);
    try {
      const { to } = await this.receipts.run<{ key: string; to: Settled }>(entry, {
        key,
        work: async (mark) => {
          const to = await send(entry, () => mark());
          // A message only leaves the queue with a settled receipt, and only a started one can be settled.
          if (this.receipts.get(entry)?.state === 'queued') mark();
          return { key, to };
        },
        answer: () => ({ key, to: 'unsure' }),
      });
      if (this.receipts.get(entry)?.state === 'closed') {
        this.drop(entry);
        if (to === 'unsure') this.hold(key);
      }
      return to;
    } catch (error) {
      // Nothing was sent: `run` answers `unsure` for everything it cannot rule out.
      if (this.receipts.get(entry)?.state === 'closed') this.drop(entry);
      else if (!(error instanceof NotNow)) this.hold(key, error instanceof Refused ? error.why : undefined, entry);
      throw error;
    } finally {
      this.sending.delete(entry.nonce);
    }
  }

  /** The outcome of an `open` delivery. */
  settle(key: string, id: Id, to: Settled): void {
    const entry = this.line(key).queue.find(same(id));
    if (entry && this.isOpen(entry)) this.receipts.settle(id, { key, to });
  }

  /** Every waiting message now needs the user. One that is on its way is not touched, unless it is `refused`. */
  hold(key: string, why?: Text, refused?: Id): void {
    const line = this.line(key);
    const waits = (entry: Entry) => this.state(entry) === 'waiting' || (refused !== undefined && same(refused)(entry));
    this.update(key, { ...line, queue: line.queue.map((entry) => (waits(entry) ? { ...entry, held: why ?? true } : entry)) });
  }

  /** One held message goes on, before the others that wait. */
  release(key: string, nonce: string): void {
    const line = this.line(key);
    const entry = this.find(key, nonce);
    const state = this.state(entry);
    if (state === 'sending') throw uncertain();
    if (state === 'waiting') return;
    const queue = line.queue.filter((other) => other !== entry);
    const at = queue.findIndex((other) => this.state(other) === 'waiting');
    queue.splice(at < 0 ? queue.length : at, 0, { ...entry, held: undefined });
    this.update(key, { ...line, queue });
  }

  /** Takes a message back, for editing. */
  unqueue(key: string, nonce: string): Entry {
    const entry = this.find(key, nonce);
    if (this.state(entry) === 'sending') throw uncertain();
    this.receipts.close(entry, key);
    this.drop(entry);
    return entry;
  }

  /** The user is done with this message, wherever it is and whichever device sent it. */
  forget(id: Id, key?: string): void {
    const known = this.all();
    // A nonce is 128 random bits: the same one from another device is the same message.
    const entry = known.find(same(id)) ?? known.find(({ nonce }) => nonce === id.nonce);
    this.receipts.close(entry ?? id, key);
    if (!entry) return;
    if (!this.sending.has(entry.nonce)) return this.drop(entry);
    // One that is on its way keeps its place until the Agent has answered, so that no other overtakes it.
    for (const [at, line] of this.lines) {
      const queue = line.queue.map((other) => (other === entry ? { ...entry, forgotten: true as const } : other));
      if (line.queue.includes(entry)) this.update(at, { ...line, queue });
    }
  }

  /** The history shows these messages, so nothing about them is unsure any more. */
  arrived(key: string, nonces: ReadonlySet<string>): void {
    const line = this.line(key);
    const unsure = line.unsure.filter(({ nonce }) => !nonces.has(nonce));
    if (unsure.length < line.unsure.length) this.update(key, { ...line, unsure });
  }

  /** A message sent directly whose outcome nobody can tell. */
  addUnsure(key: string, message: Message): void {
    const line = this.line(key);
    if (!line.unsure.some(same(message))) this.update(key, { ...line, unsure: [...line.unsure, { ...message, at: this.now() }] });
  }

  /** Nothing is written afterwards. */
  end(): void {
    this.file.end();
  }

  private state(entry: Entry): QueueState {
    if (this.sending.has(entry.nonce) || this.receipts.get(entry)?.state === 'started') return 'sending';
    return entry.held === undefined ? 'waiting' : 'held';
  }

  private isOpen(entry: Entry): boolean {
    return this.receipts.get(entry)?.state === 'started' && !this.sending.has(entry.nonce);
  }

  private line(key: string): Line {
    return this.lines.get(key) ?? { queue: [], unsure: [] };
  }

  private find(key: string, nonce: string): Entry {
    const entry = this.line(key).queue.find((other) => other.nonce === nonce);
    if (!entry) throw handled();
    return entry;
  }

  /** Queue first, receipt second: the other way round a crash leaves a receipt that promises a lost message. */
  private insert(key: string, line: Line, entry: Entry): void {
    const before = this.line(key);
    this.change(key, line);
    try {
      this.keep();
      this.receipts.queued(entry, key);
    } catch (error) {
      this.update(key, before);
      throw notSent(error);
    }
  }

  /** Its receipt is settled, so the message leaves the queue. */
  private finish(id: Id, unsure: boolean): void {
    for (const [key, line] of this.lines) {
      const entry = line.queue.find(same(id));
      if (!entry) continue;
      const queue = line.queue.filter((other) => other !== entry);
      this.update(key, !unsure ? { ...line, queue } : {
        ...line,
        queue: queue.map((other) => ({ ...other, held: other.held ?? true })),
        unsure: [...line.unsure, { ...entry, held: undefined }],
      });
    }
  }

  private drop(entry: Entry): void {
    const others = (entries: Entry[]) => entries.filter((other) => !same(entry)(other));
    for (const [key, line] of this.lines) this.change(key, { ...line, queue: others(line.queue), unsure: others(line.unsure) });
    this.keepIfPossible();
  }

  /**
   * After a start. The receipts decide, and where the two files disagree the message goes where the user sees
   * it. Nothing is sent by itself: what waited is held. Receipts are put right first, so a crash in here only
   * means that the next start does the same again.
   */
  private recover(): void {
    const found = [...this.lines];
    const queued = new Set<string>();
    for (const [key, line] of found) {
      const queue: Entry[] = [];
      const unsure = [...line.unsure];
      for (const entry of line.queue.filter(({ forgotten }) => !forgotten)) {
        const receipt = this.receipts.get(entry);
        const waits = receipt === undefined || receipt.state === 'queued';
        if (waits && entry.at >= this.receipts.since) {
          if (!receipt) this.receipts.repair(entry, 'queued', key);
          queue.push({ ...entry, held: entry.held ?? true });
          queued.add(entry.nonce);
        } else if (receipt?.state === 'started') {
          queue.push(entry);
        } else if (waits || receipt?.state === 'closed' || deliveredTo(receipt) === 'unsure') {
          // Its receipt may be lost, or the crash fell between closing it and handing the text back.
          if (waits) this.receipts.repair(entry, 'unsure', key);
          if (!unsure.some(same(entry))) unsure.push({ ...entry, held: undefined });
        }
      }
      this.change(key, { ...line, queue, unsure });
    }
    this.receipts.loseQueued((id) => !queued.has(id.nonce));
    if (found.length > 0) this.keepIfPossible();
  }

  private change(key: string, line: Line): void {
    const next = { ...line, unsure: line.unsure.slice(-MOST_UNSURE) };
    if (next.queue.length + next.unsure.length > 0) this.lines.set(key, next);
    else this.lines.delete(key);
  }

  /** For what a restart does anyway or shows again: a full disk is no reason to refuse it. */
  private update(key: string, line: Line): void {
    this.change(key, line);
    this.keepIfPossible();
  }

  private keep(): void {
    this.file.write({ conversations: Object.fromEntries(this.lines) });
  }

  private keepIfPossible(): void {
    try {
      this.keep();
    } catch {
      // `recover` puts right what the disk missed.
    }
  }
}
