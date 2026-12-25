// What components draw, and the one way to change it.
import type { Access, Draft, Echo, Seat, SourceEvent, Text } from '@clawket/inbox';
import type { Convs } from './conversations';
import type { Counts, Row } from './merge';
import type { SourceView } from './sources';

/** An Agent of one source. `id` is scoped. */
export interface SeatRow {
  id: string;
  seat: Seat;
  source: SourceView;
}
/** A device that asks for more. */
export type PairAsk = Omit<Extract<SourceEvent, { t: 'pair' }>, 't'> & { source: string };

export interface State {
  /** No source is still reading its list. */
  ready: boolean;
  /** Without the 3.x connections a linked computer stands in for. */
  sources: readonly SourceView[];
  rows: readonly Row[];
  counts: Counts;
  seats: readonly SeatRow[];
  /** Key of the conversation on screen. */
  openKey?: string;
  /** Its row, also where the list has none. Absent until its source has named it. */
  opened?: Row;
  convs: Convs;
  /** Why a conversation could not be read. */
  errors: Readonly<Record<string, Text>>;
  /** Messages no conversation shows yet, by its key, or under `new`. */
  echoes: Readonly<Record<string, readonly Echo[]>>;
  drafts: Readonly<Record<string, Draft>>;
  prefs: Readonly<Record<string, string>>;
  access: Access;
  toast?: Text;
  pairs: readonly PairAsk[];
}

export class Shared {
  private readonly watchers = new Set<() => void>();
  private depth = 0;
  private isChanged = false;
  private isListChanged = false;

  /** `relist` works out the list again. It runs once before what belongs together is drawn. */
  constructor(private state: State, private readonly relist: () => Partial<State>) {}

  now = (): State => this.state;

  watch = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => void this.watchers.delete(watcher);
  };

  /** What belongs together is drawn together. */
  batch(work: () => void): void {
    this.depth += 1;
    try {
      work();
    } finally {
      try {
        if (this.depth === 1 && this.isListChanged) this.renew();
      } finally {
        // Whatever went wrong, or nothing would ever be drawn again.
        this.depth -= 1;
        if (this.depth === 0 && this.isChanged) {
          this.isChanged = false;
          for (const watcher of [...this.watchers]) watcher();
        }
      }
    }
  }

  /** `isList`: the list may be another one now. */
  change(part: Partial<State>, isList = false): void {
    this.batch(() => {
      this.state = { ...this.state, ...part };
      this.isChanged = true;
      this.isListChanged ||= isList;
    });
  }

  listChanged(): void {
    this.batch(() => void (this.isListChanged = true));
  }

  private renew(): void {
    let list: Partial<State>;
    try {
      list = this.relist();
    } finally {
      this.isListChanged = false;
    }
    this.change(list);
  }
}
