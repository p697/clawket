import type { Draft, Pic, UiHost } from '@clawket/inbox';
import type { Keep } from './keep';

/** The key of the page for a new conversation, which has none yet. */
export const NEW = 'new';
const isEmpty = ({ pics, text }: Draft): boolean => !text && !pics?.length;

/** Recovery or a later edit may keep a share, but only while all of it is still in this message. */
function withShares(draft: Draft, before?: Draft): Draft {
  const known = [...(draft.shares ?? []), ...(before?.shares ?? [])];
  if (!known.length) return draft;
  const { shares: _, ...plain } = draft;
  const kept = known.filter(({ text, pics }) => (text.trim() || pics.length) && draft.text.includes(text.trim())
    && pics.every((id) => draft.pics?.some((pic) => pic.id === id)));
  const shares = [...new Map(kept.map((one) => [one.id, one])).values()];
  return shares.length ? { ...plain, shares } : plain;
}

/** Texts nobody has sent. One goes away only when the user sends or deletes it, never with a source. */
export class Drafts {
  private all: Readonly<Record<string, Draft>>;

  constructor(private readonly keep: Keep, host: UiHost, private readonly changed: (all: Readonly<Record<string, Draft>>) => void) {
    this.all = host.last?.drafts ?? {};
  }

  now = (): Readonly<Record<string, Draft>> => this.all;

  set(key: string, draft?: Draft, isNow = false): void {
    const next = draft && !isEmpty(draft) ? withShares(draft, this.all[key]) : undefined;
    if (!next && !this.all[key]) return;
    this.put(key, next);
    this.keep.draft(key, next, isNow);
  }

  /** Written in another window. What is being written here is newer. */
  hear(key: string, draft?: Draft): void {
    if (!this.keep.isWriting(key)) this.put(key, draft);
  }

  /** A text comes back to the composer, or from outside. It never takes the place of what is written there. */
  add(key: string, { pics = [], text, shares }: Draft): void {
    const had = this.all[key];
    if (!had) return this.set(key, { text, ...(shares && { shares }), ...(pics.length && { pics }) }, true);
    const isThere = !text || had.text === text || had.text.startsWith(`${text}\n\n`);
    const both = [...(had.pics ?? []), ...pics.filter(({ id }) => !had.pics?.some((pic) => pic.id === id))];
    this.set(key, { ...(shares && { shares }), text: isThere ? had.text : [text, had.text].filter(Boolean).join('\n\n'), ...(both.length && { pics: both }) }, true);
  }

  /** An acknowledgement belongs to just the message sent from this draft. */
  shares(key: string, text: string, pics: Pic[]) {
    const draft = this.all[key];
    if (!draft?.shares?.length || draft.text.trim() !== text.trim()) return {};
    const { shares } = withShares({ text, pics }, draft);
    return shares ? { shares } : {};
  }

  private put(key: string, draft?: Draft): void {
    const { [key]: _, ...others } = this.all;
    this.all = draft && !isEmpty(draft) ? { ...others, [key]: draft } : others;
    this.changed(this.all);
  }
}
