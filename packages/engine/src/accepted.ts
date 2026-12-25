import type { Img, Turn } from '@clawket/inbox';
import type { Message } from './store/queue';

/** A message on its way, before the Agent has it. */
interface Parcel {
  device: string;
  by?: string;
  nonce: string;
  text: string;
  at: number;
  files?: Img[];
}
interface Note {
  nonce: string;
  to: 'sent' | 'steered' | 'official';
  /** When it went to the Agent, which can be long after it was written. */
  since: number;
  /** As long as it may have to be shown here: until the history has it, or its run is over. */
  parcel?: Parcel;
  runId?: string;
  /** User rows that were in the history before, so none of them can be this message. Absent: it was not read. */
  before?: ReadonlySet<string>;
  /** Id of the row that is this message. */
  row?: string;
  /** The Agent has not answered yet. */
  isOpen?: true;
  /** Its run is over. The history may still show it. */
  over?: true;
  /** Since when nothing has run in the conversation. */
  idleSince?: number;
}

const MOST = 50;
/** Two clocks can differ a little, although both are of this computer. */
const SKEW = 2_000;
/** An app takes the next message of its queue a moment after it has ended a turn. */
const IDLE_FOR = 15_000;

/**
 * Which user row is which message. The source says so, never the page, and nobody compares texts: the first new
 * user row after the acceptance is the message, in the order of acceptance.
 */
export class Accepted {
  private readonly notes = new Map<string, Note[]>();
  /** The user rows of the newest page, as it was read last. */
  private readonly rows = new Map<string, ReadonlySet<string>>();

  /** Called before the Agent gets the message. `accepted` and `refused` say what it answered. */
  expect(key: string, parcel: Parcel, to: Note['to'], runId?: string): { accepted(runId?: string): void; refused(): void } {
    const note: Note = {
      nonce: parcel.nonce, to, since: Date.now(), ...(to === 'sent' ? {} : { parcel }), runId, before: this.rows.get(key), isOpen: true,
    };
    this.notes.set(key, [...(this.notes.get(key) ?? []), note].slice(-MOST));
    return {
      accepted: (answered = runId) => {
        note.runId = answered;
        delete note.isOpen;
      },
      refused: () => {
        this.notes.set(key, (this.notes.get(key) ?? []).filter((other) => other !== note));
      },
    };
  }

  /** One of an engine that has ended. Its row may be in the history without anybody having seen it there. */
  recall(key: string, nonce: string, to: Note['to'], since: number): void {
    this.notes.set(key, [...(this.notes.get(key) ?? []), { nonce, to, since, over: true as const }].slice(-MOST));
  }

  /** The steers of a run that no history has shown, for the text the Agent gives back. They will never appear. */
  giveBack(key: string, runId: string): string[] {
    const notes = this.notes.get(key) ?? [];
    const back = notes.filter((note) => note.to === 'steered' && note.runId === runId && !note.row);
    this.notes.set(key, notes.filter((note) => !back.includes(note)));
    return back.map(({ nonce }) => nonce);
  }

  /** The history does not show all of them yet. */
  isWaiting(key: string): boolean {
    return (this.notes.get(key) ?? []).some(({ over, row }) => !row && !over);
  }

  endRun(key: string, runId: string): void {
    for (const note of this.notes.get(key) ?? []) {
      if (note.runId !== runId) continue;
      note.over = true;
      delete note.parcel;
    }
  }

  /**
   * Puts the nonces on the rows of the newest page and adds a row for each message that has none yet. `idle`:
   * nothing ran there when the page was read. `lost`: accepted by the app that holds the conversation, but it is
   * at rest and does not show them.
   */
  mark(key: string, page: Turn[], idle: boolean): { turns: Turn[]; lost: Message[] } {
    const rows = page.flatMap(({ me, id }) => (me && !me.from ? [{ id, at: me.at, nonce: me.nonce }] : []));
    this.rows.set(key, new Set(rows.map(({ id }) => id)));
    const notes = this.notes.get(key)?.filter(({ isOpen }) => !isOpen);
    if (!notes) return { turns: page, lost: [] };

    const taken = new Set(rows.filter(({ nonce }) => nonce).map(({ id }) => id));
    for (const note of notes) {
      note.row = rows.find(({ nonce }) => nonce === note.nonce)?.id ?? note.row;
      if (note.row) taken.add(note.row);
    }
    for (const note of notes.filter(({ row }) => !row)) {
      const isNew = ({ at, id }: { at?: number; id: string }) =>
        !note.before?.has(id) && (at === undefined ? note.before !== undefined : at >= note.since - SKEW);
      note.row = rows.find((row) => !taken.has(row.id) && isNew(row))?.id;
      if (note.row) taken.add(note.row);
    }
    // Only the nonce of these is still needed: a page that starts again looks for it.
    for (const note of notes.filter(({ row }) => row)) {
      delete note.parcel;
      delete note.before;
    }

    const nonces = new Map(notes.flatMap(({ nonce, row }) => (row ? [[row, nonce] as const] : [])));
    const turns = page.map((turn): Turn => {
      const nonce = nonces.get(turn.id);
      return nonce && turn.me && !turn.me.nonce ? { ...turn, me: { ...turn.me, nonce } } : turn;
    });
    const missing = notes.filter(({ row }) => !row);
    // One that never appears must not take the place of a later message.
    const given = new Set(missing.filter((note) => this.isGivenUp(note, idle)));
    if (given.size > 0) this.notes.set(key, this.notes.get(key)!.filter((note) => !given.has(note)));
    const lost = [...given].flatMap(({ parcel, to }): Message[] => {
      if (!parcel || to !== 'official') return [];
      const { by, device, nonce, text } = parcel;
      return [{ device, nonce, text, ...(by ? { by } : {}) }];
    });
    const waiting = missing.flatMap((note): Turn[] => {
      const { parcel, to } = note;
      if (!parcel || to === 'sent' || given.has(note)) return [];
      const { at, files, nonce, text } = parcel;
      return [{ id: `wait-${nonce}`, me: { text, at, nonce, wait: to, ...(files ? { files } : {}) }, reply: [] }];
    });
    return { turns: [...turns, ...waiting], lost };
  }

  private isGivenUp(note: Note, idle: boolean): boolean {
    note.idleSince = idle ? note.idleSince ?? Date.now() : undefined;
    return note.idleSince !== undefined && Date.now() - note.idleSince >= IDLE_FOR;
  }
}
