import type { Draft, Pic, UiHost } from '@clawket/inbox';
import type { Keep } from './keep';

/** The key of the page for a new conversation, which has none yet. */
export const NEW = 'new';
const isEmpty = ({ pics, text }: Draft): boolean => !text && !pics?.length;

/** Texts nobody has sent. One goes away only when the user sends or deletes it, never with a source. */
export class Drafts {
  private all: Readonly<Record<string, Draft>>;

  constructor(private readonly keep: Keep, host: UiHost, private readonly changed: (all: Readonly<Record<string, Draft>>) => void) {
    this.all = host.last?.drafts ?? {};
  }

  now = (): Readonly<Record<string, Draft>> => this.all;

  set(key: string, draft?: Draft, isNow = false): void {
    const next = draft && !isEmpty(draft) ? draft : undefined;
    if (!next && !this.all[key]) return;
    this.put(key, next);
    this.keep.draft(key, next, isNow);
  }

  /** Written in another window. What is being written here is newer. */
  hear(key: string, draft?: Draft): void {
    if (!this.keep.isWriting(key)) this.put(key, draft);
  }

  /** A text comes back to the composer, or from outside. It never takes the place of what is written there. */
  add(key: string, { pics = [], text }: Draft): void {
    const had = this.all[key];
    if (!had) return this.set(key, { text, ...(pics.length && { pics }) }, true);
    const isThere = !text || had.text === text || had.text.startsWith(`${text}\n\n`);
    const both = [...(had.pics ?? []), ...pics.filter(({ id }) => !had.pics?.some((pic) => pic.id === id))];
    this.set(key, { text: isThere ? had.text : [text, had.text].filter(Boolean).join('\n\n'), ...(both.length && { pics: both }) }, true);
  }

  private put(key: string, draft?: Draft): void {
    const { [key]: _, ...others } = this.all;
    this.all = draft && !isEmpty(draft) ? { ...others, [key]: draft } : others;
    this.changed(this.all);
  }
}
