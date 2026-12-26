import type { ChatMessage } from '@clawket/agent-protocol';
import { spoken } from '@clawket/inbox';
import type { Backend, Page } from './backend';
import { inTime, NoAnswer } from './patience';

/** A conversation and who has it. */
export interface Source {
  key: string;
  session: string;
  backend: Backend;
}
interface Kept extends Page {
  mark: string;
  size: number;
}

/** In characters, which is about what they take of the memory. */
const MOST = { all: 32e6, one: 6e6, count: 80 };
/** An inexact mark says that a page is current only after it has stood this long. */
const STOOD = 4_000;
/** How long nothing has happened in a conversation that is read ahead of time. */
const SETTLED = 8_000;
/** One that changes all the time, is too large or could not be read is tried again after this time. */
const AGAIN = 45_000;
const REST = 100;
/** Reading that takes longer is given up, so that one call that hangs neither ends all reading nor is waited for by everybody. */
const LOST_AFTER = { quiet: 6_000, else: 30_000 };
/** A page can begin in the middle of a turn. It is completed up to the prompt with at most this many more. */
const MOST_OLDER = 5;
/** The output of a step is shown only when it failed. A short one can name the conversation it started. */
const LONGEST_OUTPUT = 2_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

const weigh = (value: unknown): number => {
  if (typeof value === 'string') return value.length;
  if (typeof value !== 'object' || value === null) return 8;
  return Object.values(value).reduce((sum: number, inner) => sum + weigh(inner), 32);
};

function light(message: ChatMessage): ChatMessage {
  const { tool } = message;
  if (!tool?.output || tool.status === 'error' || weigh(tool.output) <= LONGEST_OUTPUT) return message;
  return { ...message, tool: { ...tool, output: undefined } };
}

const beginsWithPrompt = ({ messages }: Page): boolean => {
  const first = messages.find(({ role }) => role !== 'system');
  return first?.role === 'user' && spoken(first.text) !== '';
};

/**
 * The newest page of each conversation, kept while its mark stays the same, and read before anyone asks for it. How
 * a conversation stands is never kept here.
 */
export class Pages {
  private readonly kept = new Map<string, Kept>();
  private readonly reading = new Map<string, { token: object; page: Promise<Page>; quiet?: true }>();
  /** Since when a mark is as it is. */
  private readonly marks = new Map<string, { mark: string; since: number }>();
  /** The mark of the last page that was current. */
  private readonly settled = new Map<string, string>();
  private readonly tried = new Map<string, number>();
  private size = 0;
  private isRunning = false;
  private isStopped = false;

  /** `isBusy`: someone waits for the engine, so reading ahead makes way. */
  constructor(private readonly isBusy: () => boolean) {}

  /** The newest page. `anew`: not from here, although the mark is the same. `quiet`: nobody has opened it. */
  async latest(source: Source, { anew, quiet }: { anew?: boolean; quiet?: true } = {}): Promise<Page> {
    if (anew) return this.read(source);
    const kept = this.current(source);
    if (kept) return kept;
    const reading = this.reading.get(source.key);
    if (!reading) return this.read(source, quiet);
    // What is read ahead is given up early. Whoever opens the conversation reads it then.
    return reading.quiet && !quiet ? reading.page.catch(() => this.latest(source)) : reading.page;
  }

  /** Nothing has happened since it was read, whether the page was small enough to be kept or not. */
  isSettled({ backend, key, session }: Source): boolean {
    const mark = backend.stamp(session)?.mark;
    return mark !== undefined && this.settled.get(key) === mark;
  }

  /** An older page, from its cursor on. */
  async older({ backend, session }: Source, cursor: string): Promise<Page> {
    return complete(backend, session, await backend.page(session, { cursor }));
  }

  current(source: Source): Page | undefined {
    const kept = this.kept.get(source.key);
    if (!kept) return undefined;
    this.drop(source.key);
    if (source.backend.stamp(source.session)?.mark !== kept.mark) return undefined;
    // Last in the order in which they are let go.
    this.keep(source.key, kept);
    return kept;
  }

  /** A late read of the previous history must not repopulate the cache. */
  forget(key: string): void {
    this.drop(key);
    for (const known of [this.settled, this.reading, this.marks, this.tried]) known.delete(key);
  }

  private read(source: Source, quiet?: true): Promise<Page> {
    const { backend, key, session } = source;
    const token = {};
    const reading = (async () => {
      const before = this.look(source);
      const page = await inTime(quiet ? LOST_AFTER.quiet : LOST_AFTER.else, newest(backend, session, quiet));
      if (this.reading.get(key)?.token !== token) return page;
      const after = this.look(source);
      const isCurrent = before && after && before.mark === after.mark && (after.exact || after.stands >= STOOD);
      this.drop(key);
      this.settled.delete(key);
      if (isCurrent && !page.incomplete && !this.isStopped) {
        this.settled.set(key, after.mark);
        this.add(key, page, after.mark, quiet);
      }
      return page;
    })();
    this.reading.set(key, { token, page: reading, quiet });
    const done = () => {
      if (this.reading.get(key)?.page === reading) this.reading.delete(key);
    };
    reading.then(done, done);
    return reading;
  }

  private look({ backend, key, session }: Source): { mark: string; exact?: true; stands: number } | undefined {
    const stamp = backend.stamp(session);
    if (!stamp) {
      this.marks.delete(key);
      return undefined;
    }
    let known = this.marks.get(key);
    if (known?.mark !== stamp.mark) this.marks.set(key, (known = { mark: stamp.mark, since: Date.now() }));
    return { ...stamp, stands: Date.now() - known.since };
  }

  private add(key: string, { cursor, messages }: Page, mark: string, quiet?: true): void {
    const page = { messages: messages.map(light), ...(cursor ? { cursor } : {}) };
    const size = weigh(page.messages);
    if (size > MOST.one || (quiet && this.size + size > MOST.all)) return;
    this.keep(key, { ...page, mark, size });
    for (const other of this.kept.keys()) {
      if ((this.size <= MOST.all && this.kept.size <= MOST.count) || other === key) break;
      this.drop(other);
    }
  }

  private keep(key: string, kept: Kept): void {
    this.kept.set(key, kept);
    this.size += kept.size;
  }

  drop(key: string): void {
    this.size -= this.kept.get(key)?.size ?? 0;
    this.kept.delete(key);
  }

  /** Reads what is missing, one at a time, and rests four times as long: a fifth of one core at most. */
  async ahead(wanted: readonly Source[]): Promise<void> {
    if (this.isRunning || this.isStopped) return;
    this.isRunning = true;
    try {
      const keys = new Set(wanted.map(({ key }) => key));
      if (this.size > MOST.all * 0.7) for (const key of [...this.kept.keys()]) if (!keys.has(key)) this.drop(key);
      for (const known of [this.tried, this.marks]) for (const key of [...known.keys()]) if (!keys.has(key)) known.delete(key);
      const silent = new Set<Backend>();
      for (const source of wanted) {
        const now = this.look(source);
        const isDue = now && !silent.has(source.backend) && now.stands >= SETTLED && this.kept.get(source.key)?.mark !== now.mark
          && !this.reading.has(source.key) && Date.now() - (this.tried.get(source.key) ?? 0) >= AGAIN;
        if (!isDue) continue;
        while (this.isBusy() && !this.isStopped) await pause(200);
        if (this.isStopped) return;
        this.tried.set(source.key, Date.now());
        const began = performance.now();
        try {
          await this.read(source, true);
        } catch (error) {
          // Whoever opens it reads it then. An Agent that does not answer now would not answer for the others either.
          if (error instanceof NoAnswer) {
            silent.add(source.backend);
            continue;
          }
        }
        await pause(Math.max(REST, (performance.now() - began) * 4));
      }
    } finally {
      this.isRunning = false;
    }
  }

  stop(): void {
    this.isStopped = true;
    this.kept.clear();
    this.size = 0;
  }
}

const newest = async (backend: Backend, session: string, quiet?: true): Promise<Page> =>
  complete(backend, session, await backend.page(session, quiet ? { quiet } : {}), quiet);

async function complete(backend: Backend, session: string, page: Page, quiet?: true): Promise<Page> {
  let whole = page;
  for (let more = 0; more < MOST_OLDER && whole.cursor && !beginsWithPrompt(whole); more += 1) {
    const older = await backend.page(session, { cursor: whole.cursor, ...(quiet ? { quiet } : {}) });
    whole = {
      messages: [...older.messages, ...whole.messages],
      ...(older.cursor ? { cursor: older.cursor } : {}),
      ...(older.incomplete || whole.incomplete ? { incomplete: true } : {}),
    };
  }
  return whole;
}
