import type { Item } from '@clawket/inbox';
import { useEffect, useState } from 'react';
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
  const [answers, setAnswers] = useState<{ words: string; of: Readonly<Record<string, readonly Item[] | 'failed'>> }>({ words: '', of: {} });
  const [round, setRound] = useState(0);
  const again = () => setRound((count) => count + 1);
  // One that comes back while the words stand there is asked then.
  const asked = sources.filter(canFind).map(({ id }) => id).join(' ');
  useEffect(() => {
    if (!words || !asked) return;
    let left = false;
    const take = (id: string, result: readonly Item[] | 'failed') => {
      if (!left) setAnswers((now) => ({ words, of: { ...(now.words === words && now.of), [id]: result } }));
    };
    const timer = setTimeout(() => {
      for (const id of asked.split(' ')) {
        store.ask(id, 'find', { text: words })
          .then(({ hits }) => take(id, hits.map(({ item, text }) => ({ ...item, line: text }))), () => take(id, 'failed'));
      }
    }, PAUSE_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [store, words, asked, round]);
  if (!words) return { rows: [], waiting: 0, missed: [], again };
  const of = answers.words === words ? answers.of : {};
  const able = sources.filter(canFind);
  const { access } = store.now();
  const rows = able.flatMap((view) => {
    const hits = of[view.id];
    if (!Array.isArray(hits)) return [];
    // An answer says how it was then. What the list has of a conversation is how it is now.
    const known = new Map(view.items.map((item) => [item.key, item]));
    return hits.flatMap((hit: Item) => rowOf(view, access, { ...(known.get(hit.key) ?? hit), line: hit.line }) ?? []);
  });
  const missed = [...awayOf(sources), ...sources.filter(isPart), ...able.filter(({ id }) => of[id] === 'failed')];
  return {
    rows: rows.filter(({ level }) => level !== 'locked'),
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
