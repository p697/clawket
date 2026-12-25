import type { Backend, Row } from './backend';
import { inTime } from './patience';

/** A list that takes longer is shown as it was and comes in later. */
const LIST_LIMIT = 4_000;
/** After this time a list that has not come is given up, so that one that hangs does not end all listing. */
const LOST_AFTER = 60_000;
/** An Agent writes the end of a reply into its history a moment after it has ended the run. */
const WRITTEN_WITHIN = 5_000;

/** The rows of one Agent. Each Agent has a lane of its own, so a slow or broken one holds nobody back. */
export class Lane {
  rows: ReadonlyMap<string, Row> = new Map();
  /** Read once, or known to be of no use for now. */
  isListed = false;
  /** Its rows are known. Until then one that is missing may exist. */
  isRead = false;
  private reading?: { began: number; done: Promise<void> };
  /** What happened here since a list was asked for. An older list does not know of it. */
  private readonly born = new Map<string, { at: number; row: Row }>();
  private readonly ended = new Map<string, number>();
  /** A conversation does not go back to the time before what happened in it here. */
  private readonly touched = new Map<string, number>();

  /** `changed`: the rows are others now. */
  constructor(
    readonly backend: Backend,
    private readonly changed: () => void,
    private readonly failed: (error: unknown) => void,
  ) {}

  /** Resolves when the list is there, or after `LIST_LIMIT`. */
  async refresh(): Promise<void> {
    if (this.backend.seat.state !== 'ready') {
      this.backend.look?.();
      this.isListed ||= this.backend.seat.state !== 'connecting';
      return;
    }
    const isOpen = this.reading && Date.now() - this.reading.began < LOST_AFTER;
    if (!isOpen) this.read();
    await inTime(LIST_LIMIT, this.reading!.done).catch(() => {});
  }

  private read(): void {
    const reading = { began: Date.now(), done: Promise.resolve() };
    this.reading = reading;
    reading.done = (async () => {
      try {
        const rows = await this.backend.list();
        if (this.reading === reading) this.take(rows, reading.began);
      } catch (error) {
        // Its rows stay as they were: a list that failed says nothing about them.
        if (this.reading === reading) this.failed(error);
      } finally {
        if (this.reading === reading) {
          this.reading = undefined;
          this.isListed = true;
        }
      }
    })();
  }

  private take(rows: Row[], began: number): void {
    const next = new Map<string, Row>();
    for (const row of rows) {
      const hasEnded = (this.ended.get(row.session) ?? 0) >= began;
      next.set(row.session, hasEnded && row.running ? { ...row, running: undefined } : row);
    }
    for (const [session, { at, row }] of this.born) {
      if (at < began) this.born.delete(session);
      else if (!next.has(session)) next.set(session, row);
    }
    this.rows = next;
    this.isRead = true;
    this.changed();
  }

  /** A conversation that was just made. */
  add(row: Row): void {
    this.born.set(row.session, { at: Date.now(), row });
    this.rows = new Map(this.rows).set(row.session, row);
  }

  /** The user wrote, or was answered. */
  touch(session: string): void {
    this.touched.set(session, Date.now());
  }

  endRun(session: string): void {
    this.ended.set(session, Date.now());
    this.touch(session);
    const row = this.rows.get(session);
    if (row?.running) this.rows = new Map(this.rows).set(session, { ...row, running: undefined });
  }

  /** Something has just happened there, and its history may not say so yet. */
  isFresh(session: string): boolean {
    return Date.now() - (this.touched.get(session) ?? 0) < WRITTEN_WITHIN;
  }

  timeOf(row: Row): number {
    return Math.max(row.at, this.touched.get(row.session) ?? 0);
  }
}
