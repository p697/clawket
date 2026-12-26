// What the shell keeps for the next start of the page. Only the shell knows where: the page has no storage of its own.
import { type Conv, type Draft, type Echo, type Host, type Item, type Kept, type KeptConv, mayCross, type Me, type Pic, type ToHost, type UiHost } from '@clawket/inbox';
import { rest } from './merge';

const PACE = 700;
/** The shell promises a draft within 300 ms. */
const DRAFT_PACE = 300;
/** A line of the list changes every second while an Agent works. */
const LIST_PACE = 4_000;
const ROWS = 60;
/** Of one conversation, in bytes. */
const ROOM = 120 * 1024;
const bytes = new TextEncoder();

export interface Keep {
  list(source: string, list: { host: Host; me: Me; items: readonly Item[]; asOf: number } | undefined): void;
  conv(key: string, kept: { conv: Conv; cut?: true; seen: number } | undefined): void;
  /** `isNow`: its text is nowhere else. */
  draft(key: string, draft?: Draft, isNow?: boolean): void;
  /** Written at once: a message is on its way only after it is kept. */
  outbox(echoes: readonly Echo[], adding: boolean): boolean;
  ui(ui: Kept['ui']): void;
  pref(name: string, value?: string): void;
  /** Whether a draft written here has not been handed over yet. */
  isWriting(key: string): boolean;
  /** Writes at once what is due under one name, or everything: the page may end at any moment from here on. */
  flush(name?: `conv/${string}`): void;
}

/** The newest turns that fit. */
function fit(conv: Conv): { conv: Conv; cut?: true } {
  let from = conv.turns.length;
  for (let room = ROOM; from > 0; from -= 1) {
    room -= bytes.encode(JSON.stringify(conv.turns[from - 1])).length;
    if (room < 0) break;
  }
  const { asOf, key, queued, turns, unsure } = conv;
  return {
    // What was said and done, and what waits. Whether it works, asks or takes a message only its source can tell.
    conv: { key, asOf, item: rest(conv.item), turns: turns.slice(from), asks: [], queued, unsure, route: { how: 'no', why: { say: 'error.offline' } } },
    ...((from > 0 || conv.cursor !== undefined) && { cut: true }),
  };
}

/** Small pictures are the first thing to go where drafts or messages are too large for one message to the shell. */
const slim = <T extends { pics?: Pic[] }>(all: readonly T[]): T[] =>
  all.map((one) => ({ ...one, ...(one.pics && { pics: one.pics.map(({ thumb: _, ...pic }) => pic) }) }));

// Leave room for the run id and for status, receipt and conversation keys added after enqueueing.
const reserve = ' '.repeat(8 * 1024);
const fits = (message: ToHost, adding = false) => mayCross(JSON.stringify(message) + (adding ? reserve : reserve.slice(0, 128)));

export function createKeep(host: UiHost): Keep {
  const due = new Map<string, { timer: ReturnType<typeof setTimeout>; write: () => void }>();
  // A browser may be a borrowed one. It keeps nothing of a conversation, drafts included.
  const isBrowser = host.kind === 'web';
  const later = (name: string, pace: number, message: () => ToHost) => {
    if (isBrowser) return;
    const had = due.get(name);
    const write = () => {
      due.delete(name);
      host.send(message());
    };
    // The newest value goes out when the first one was due.
    if (had) had.write = write;
    else due.set(name, { write, timer: setTimeout(() => due.get(name)?.write(), pace) });
  };
  const now = (name: string, message: ToHost) => {
    clearTimeout(due.get(name)?.timer);
    due.delete(name);
    if (!isBrowser) host.send(message);
  };
  return {
    list(source, list) {
      if (!list) return now(`list/${source}`, { t: 'keep/list', source });
      later(`list/${source}`, LIST_PACE, () => ({ t: 'keep/list', source, list: { ...list, items: newest(list.items) } }));
    },
    conv(key, kept) {
      if (!kept) return now(`conv/${key}`, { t: 'keep/conv', key });
      later(`conv/${key}`, PACE, () => {
        const { conv, cut = kept.cut } = fit(kept.conv);
        const written: KeptConv = { key, conv, at: Date.now(), seen: kept.seen, ...(cut && { cut }) };
        return { t: 'keep/conv', key, conv: written };
      });
    },
    draft(key, draft, isNow) {
      const name = `draft/${key}`;
      const message = (): ToHost => {
        const next: ToHost = { t: 'keep/draft', key, ...(draft && { draft }) };
        return draft && !fits(next) ? { ...next, draft: slim([draft])[0] } : next;
      };
      // Sent or deleted: it must not be there again after a restart.
      if (!draft || isNow) now(name, message());
      else later(name, DRAFT_PACE, message);
    },
    outbox(echoes, adding) {
      if (isBrowser) return true;
      const next: ToHost = { t: 'keep/outbox', outbox: [...echoes] };
      if (!fits(next, adding)) {
        next.outbox = slim(echoes);
        if (adding && !fits(next, true)) return false;
      }
      now('outbox', next);
      return true;
    },
    ui: (ui) => later('ui', PACE, () => ({ t: 'keep/ui', ui })),
    pref: (name, value) => host.send({ t: 'keep/pref', name, ...(value !== undefined && { value }) }),
    isWriting: (key) => due.has(`draft/${key}`),
    flush(only) {
      for (const [name, { timer, write }] of [...due]) {
        if (only !== undefined && name !== only) continue;
        clearTimeout(timer);
        write();
      }
    },
  };
}

/** What a first look at the list shows. */
const newest = (items: readonly Item[]): Item[] => [...items]
  .sort((a, b) => Number(b.mine || b.pinned || !!b.main) - Number(a.mine || a.pinned || !!a.main) || b.at - a.at)
  .slice(0, ROWS);
