// The conversation on screen. Section 13 of docs/4.0/unified-architecture.md: on a 3.x connection reading one starts
// the Agent on the computer, so there only the user's own opening reads.
import { type Access, levelOf, splitKey, type UiHost } from '@clawket/inbox';
import type { Conversations } from './conversations';
import type { Held } from './sources';
import { sourceOf } from './ids';
import type { Keep } from './keep';
import { type Row, rowOf } from './merge';

/** A source hears so often that it is still on screen. */
const EVERY = 8_000;

interface ViewingParts {
  host: UiHost;
  keep: Keep;
  conversations: Conversations;
  held(key: string): Held | undefined;
  access(): Access;
  /** Text of the user that would be out of reach without the page. */
  hasText(key: string): boolean;
  /** Calls a source that may break. */
  guard(held: Held, work: () => void): void;
  /** It could not be read, and there is nothing else to show. */
  failed(key: string): void;
  changed(key?: string): void;
}

export class Viewing {
  key?: string;
  private held?: Held;
  /** The user has opened it, not the page by itself. */
  private isOpened = false;
  /** The user has opened it, and its source has not been told. */
  private isNews = false;
  /** It is to be read, and has not been since. */
  private isWanted = false;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly parts: ViewingParts) {
    this.timer = setInterval(() => {
      if (this.isActive) this.look();
    }, EVERY);
  }

  isActive = true;

  open(key: string, by: 'user' | 'page'): void {
    const { changed, conversations } = this.parts;
    const before = this.key;
    const last = this.held;
    this.key = key;
    this.held = this.parts.held(key);
    this.isOpened = by === 'user' || (this.isOpened && before === key);
    this.isNews = by === 'user' || (this.isNews && before === key);
    this.isWanted = by === 'user' || this.held?.source.kind !== 'connection';
    if (before !== undefined && before !== key) this.part(before, last);
    changed(key);
    this.keepPlace();
    this.look();
    conversations.opened(key);
    this.read();
  }

  close(): void {
    const { held, key } = this;
    if (key === undefined) return;
    this.key = this.held = undefined;
    this.part(key, held);
    this.parts.changed();
    this.keepPlace();
  }

  /** Tells its source that it is there. */
  look(): void {
    const { key, parts: { conversations, guard, held: find } } = this;
    const held = key === undefined ? undefined : find(key);
    if (!held || this.isLocked(held) || conversations.get(key!)?.gone) return;
    const isNews = this.isNews;
    this.isNews = false;
    guard(held, () => held.source.view(splitKey(key!)!.inner, isNews));
  }

  /**
   * Shows what was kept of it, and reads it if the page may do that by itself. `hello` and `access` come back
   * here, so opening can wait for them.
   */
  read(): void {
    const { isWanted, key, parts: { access, conversations, failed, held: find } } = this;
    const held = key === undefined ? undefined : find(key);
    if (key === undefined || !held || access().loading || this.isLocked(held)) return;
    void conversations.bring(key);
    if (!held.isLive || (!isWanted && held.source.kind === 'connection')) return;
    void conversations.load(key).then(() => {
      if (this.key === key && !this.row() && conversations.hasFailed(key)) failed(key);
    });
  }

  /** A 3.x conversation may be read again only if the user has opened it. */
  mayRefresh(key: string): boolean {
    const { access, conversations, held: find } = this.parts;
    const held = key === this.key ? find(key) : undefined;
    if (!held?.isLive || held.isRemoved || access().loading || this.isLocked(held) || conversations.get(key)?.gone) return false;
    return this.isOpened || held.source.kind !== 'connection';
  }

  reread(key: string): void {
    if (this.mayRefresh(key)) void this.parts.conversations.reload(key);
  }

  /** Its source said `hello`. `hasMore`: older conversations are not in its list. */
  rise(held: Held, hasMore: boolean): void {
    const { key, parts: { conversations, hasText } } = this;
    if (key === undefined || sourceOf(key) !== held.source.id) return;
    this.held = held;
    const known = conversations.get(key)?.item;
    const isThere = held.item(key) !== undefined || hasMore || !held.host?.ready
      // It was never in a list, or nobody has looked for it yet.
      || this.isWanted || known?.archived === true || known?.parent !== undefined;
    if (isThere) {
      this.look();
      this.read();
    } else if (hasText(key)) conversations.leave(key, 'removed');
    else this.close();
  }

  wasRead(key: string): void {
    if (key === this.key) this.isWanted = false;
  }

  /** The source was removed. What the user wrote there can still be copied. */
  end(held: Held): void {
    if (this.key !== undefined && this.held === held && !this.parts.hasText(this.key)) this.close();
  }

  /** Its page outlives its row: an older one, one of a connection that is hidden, one that is gone. */
  row(): Row | undefined {
    const { held, key, parts: { access, conversations } } = this;
    const item = key === undefined ? undefined : held?.item(key) ?? conversations.get(key)?.item;
    return item && held && rowOf(held.now(), access(), item);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Its title and time are all there is of it. */
  private isLocked(held: Held): boolean {
    const item = held.item(this.key!) ?? this.parts.conversations.get(this.key!)?.item;
    return item !== undefined && levelOf(this.parts.access(), item) === 'locked';
  }

  private part(key: string, held?: Held): void {
    const { conversations, guard } = this.parts;
    if (held && !held.isRemoved && this.held !== held) guard(held, () => held.source.view());
    if (conversations.get(key)?.gone) conversations.drop([key]);
  }

  private keepPlace(): void {
    const { host, keep } = this.parts;
    const { key: _, ...ui } = host.last?.ui ?? {};
    keep.ui({ ...ui, ...(this.key !== undefined && { key: this.key }) });
  }
}
