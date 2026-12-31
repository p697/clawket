import { levelOf, type Item } from '@clawket/inbox';
import { useEffect, useMemo, useState } from 'react';
import { useShared, useSources, useStore } from '../store/hooks';
import { type Row, rowOf } from '../store/merge';
import type { SourceView } from '../store/sources';
import { awayOf } from './away';

/** Until the user has stopped typing. */
const PAUSE_MS = 300;

export interface Found {
  /** Conversations a computer has found, with the words it found them by. */
  rows: readonly Row[];
  /** Computers that have not answered yet. */
  waiting: number;
  /** Computers that could not be searched, or only as far as their list goes. */
  missed: readonly string[];
  /** Asks again, after something was done with what was found. */
  again: () => void;
}

const canFind = ({ host, phase }: SourceView): boolean => phase === 'live' && host?.can.find === true;
const isPart = ({ host, more, phase }: SourceView): boolean => phase === 'live' && !host?.can.find && more;

/** Asks every computer that is there. What the list has is found without them. */
export function useFind(words: string): Found {
  const store = useStore();
  const sources = useSources();
  const access = useShared((s) => s.access);
  const [round, setRound] = useState(0);
  const again = () => setRound((count) => count + 1);
  // A computer may search the whole history. A preview permits only the two messages already on the phone.
  const permitted = sources.filter(({ id }) => !access.loading &&
    (access.full || access.rules.some((rule) => rule.source === id && rule.level === 'open' && rule.keys?.length !== 0)));
  const able = permitted.filter(canFind);
  const epochs = able.map(({ epoch }) => epoch).join(' ');
  // A fresh hello or changed rights must drop the old excerpts immediately, even before the next request.
  // Pinning refreshes the same search. Keep its rows visible until the answer arrives.
  const request = useMemo(() => ({ access, words, epochs }), [access, words, epochs]);
  type Answers = { request: typeof request; of: Readonly<Record<string, readonly Item[] | 'failed'>> };
  const [answers, setAnswers] = useState<Answers>();
  useEffect(() => {
    if (!words || !epochs) return;
    let left = false;
    const take = (id: string, result: readonly Item[] | 'failed') => {
      if (!left) setAnswers((now) => ({ request, of: { ...(now?.request === request && now.of), [id]: result } }));
    };
    const timer = setTimeout(() => {
      if (store.now().access !== access) return;
      for (const { id, epoch } of able) {
        if (!store.now().sources.some((view) => view.epoch === epoch && canFind(view))) continue;
        store.ask(id, 'find', { text: words })
          .then(({ hits }) => take(id, hits.flatMap(({ item, text }) =>
            levelOf(access, item) === 'open' ? [{ ...item, line: text }] : [])), () => take(id, 'failed'));
      }
    }, PAUSE_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [store, request, round]);
  if (!words) return { rows: [], waiting: 0, missed: [], again };
  const of = answers?.request === request ? answers.of : {};
  const rows = able.flatMap((view) => {
    const hits = of[view.id];
    if (!Array.isArray(hits)) return [];
    // An answer says how it was then. What the list has of a conversation is how it is now.
    const known = new Map(view.items.map((item) => [item.key, item]));
    return hits.filter(({ agent }) => !view.omits.has(agent)).flatMap((hit: Item) => rowOf(view, access, { ...(known.get(hit.key) ?? hit), line: hit.line }) ?? []);
  });
  const missed = [...awayOf(permitted), ...permitted.filter(isPart), ...able.filter(({ id }) => of[id] === 'failed')];
  return {
    rows: rows.filter(({ level }) => level === 'open'),
    waiting: able.filter(({ id }) => of[id] === undefined).length,
    missed: missed.flatMap(({ host }) => host?.name ?? []),
    again,
  };
}

const KEPT = 5;
const listOf = (kept = '[]'): string[] => {
  try {
    const all: unknown = JSON.parse(kept);
    return Array.isArray(all) ? all.filter((one): one is string => typeof one === 'string') : [];
  } catch {
    return [];
  }
};
/** What was searched for before, the newest first. */
export function useSearches(): { searches: readonly string[]; remember: (words: string) => void; forget: () => void } {
  const { prefs } = useStore();
  const searches = listOf(useShared((state) => state.prefs['searches']));
  const remember = (words: string) => {
    if (words) prefs.set('searches', JSON.stringify([words, ...searches.filter((one) => one !== words)].slice(0, KEPT)));
  };
  return { searches, remember, forget: () => prefs.set('searches') };
}
