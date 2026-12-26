import { join } from 'node:path';
import { isSay, type AgentId, type Quota, type Text } from '@clawket/inbox';
import { VersionedFile, isJson, type Json, type Trouble } from './files';

/** What the engine remembers about conversations and settings. Keys are inner keys. */
export interface Saved {
  /** Nothing before this moment is the user's turn or unread. */
  since: number;
  onboarded: boolean;
  /** Seen up to this time. */
  read: Record<string, number>;
  /** The user said that the reply of this time needs no answer. */
  put: Record<string, number>;
  pins: string[];
  archived: string[];
  /** Hidden locally through this activity. New work on the original conversation brings it back. */
  removed: Record<string, number>;
  /** Why the last run failed, for Agents that do not keep it themselves. */
  failed: Record<string, { at: number; line: Text }>;
  /** Last known, shown until it is read again. */
  quota: Record<string, { at: number; now: Quota[] }>;
  /** Agents the user hid. */
  hidden: AgentId[];
}

const time = (value: unknown): value is number => Number.isFinite(value) && (value as number) >= 0;
const text = (value: unknown): value is string => typeof value === 'string';

const all = <T>(fits: (value: unknown) => value is T) => (value: unknown): T[] | undefined =>
  Array.isArray(value) ? value.filter(fits) : undefined;
const each = <T>(fits: (value: unknown) => value is T) => (value: unknown): Record<string, T> | undefined =>
  isJson(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, T] => fits(entry[1]))) : undefined;

/** One bad entry costs itself, one bad field its own content, never the rest of the file. */
const READ: { [Field in keyof Saved]: (value: unknown) => Saved[Field] | undefined } = {
  since: (value) => (time(value) ? value : undefined),
  onboarded: (value) => (typeof value === 'boolean' ? value : undefined),
  read: each(time),
  put: each(time),
  pins: all(text),
  archived: all(text),
  removed: each(time),
  failed: each((value): value is Saved['failed'][string] => isJson(value) && time(value.at) && (text(value.line) || isSay(value.line))),
  quota: each((value): value is Saved['quota'][string] => isJson(value) && time(value.at) && Array.isArray(value.now)),
  hidden: all(text),
};

const fresh = (): Saved => ({
  since: 0, onboarded: false, read: {}, put: {}, pins: [], archived: [], removed: {}, failed: {}, quota: {}, hidden: [],
});

function parse(data: Json): Saved {
  const saved = fresh();
  const take = <Field extends keyof Saved>(field: Field): void => {
    saved[field] = READ[field](data[field]) ?? saved[field];
  };
  (Object.keys(READ) as (keyof Saved)[]).forEach(take);
  return saved;
}

const SOON = 150;

/**
 * `state.json`. Changes are gathered for a moment before they are written: losing the last one costs a read
 * mark, never a message. Messages are in the queue and the receipts.
 */
export class State {
  private readonly file: VersionedFile;
  private saved: Saved;
  private timer: NodeJS.Timeout | undefined;

  constructor(home: string) {
    this.file = new VersionedFile(join(home, 'state.json'), { v: 2, min: 1 }, () => true);
    this.saved = parse(this.file.data ?? {});
  }

  get troubles(): readonly Trouble[] {
    return this.file.troubles;
  }

  get now(): Readonly<Saved> {
    return this.saved;
  }

  set(change: Partial<Saved>): void {
    this.saved = { ...this.saved, ...change };
    this.timer ??= setTimeout(() => this.flush(), SOON);
  }

  /** The conversation has gone on, so the failure is over. */
  forgive(key: string): void {
    if (!this.saved.failed[key]) return;
    const { [key]: _, ...failed } = this.saved.failed;
    this.set({ failed });
  }

  /** Writes what was gathered. Nothing is written afterwards. */
  end(): void {
    this.flush();
    this.file.end();
  }

  private flush(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      this.file.write({ ...this.saved });
    } catch {
      // Reported in `troubles`, kept in memory and written with the next change.
    }
  }
}
