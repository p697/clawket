// What the shell shows and keeps of the list: the badge, the notifications that are over, the rows of the next start.
import { kindOf, type UiHost } from '@clawket/inbox';
import { sourceOf } from './ids';
import type { Keep } from './keep';
import type { Counts, Row } from './merge';
import { announced, type SourceView, STAYS_DOWN } from './sources';

export class Report {
  private badge?: number;
  /** Rows a notification may be about. */
  private news = new Set<string>();
  private readonly listed = new Map<string, SourceView>();

  constructor(private readonly host: UiHost, private readonly keep: Keep) {}

  tell(rows: readonly Row[], { mine }: Counts, sources: readonly SourceView[]): void {
    // Rows from the last time do not know what a notification has said since, so they never take a badge down. Nor
    // does a page that waits for its first source.
    const isKnown = sources.length > 0
      ? sources.every(({ wasLive, why }) => wasLive || (why !== undefined && STAYS_DOWN.includes(why)))
      : announced(this.host).length === 0;
    if (mine !== this.badge && (isKnown || (this.badge !== undefined && mine > this.badge))) {
      this.badge = mine;
      this.host.send({ t: 'badge', n: mine });
    }
    const live = new Set(sources.flatMap(({ id, phase }) => (phase === 'live' ? [id] : [])));
    const isLive = (key: string) => live.has(sourceOf(key)!);
    const news = new Set(rows.flatMap(({ item }) => (kindOf(item) ? [item.key] : [])));
    const over = [...this.news].filter((key) => !news.has(key) && isLive(key));
    if (over.length) this.host.send({ t: 'notices/clear', keys: over });
    // One of a source that is away may still be news when it comes back.
    this.news = new Set([...news, ...[...this.news].filter((key) => !isLive(key))]);
    for (const view of sources) {
      const { asOf, id, items, me, phase, whole: host } = view;
      if (phase !== 'live' || !host?.ready || !me || this.listed.get(id) === view) continue;
      this.listed.set(id, view);
      this.keep.list(id, { host, me, items: [...items], asOf });
    }
  }

  /** The source was removed. */
  forget(source: string): void {
    this.listed.delete(source);
    this.keep.list(source, undefined);
  }
}
