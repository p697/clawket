// What components read of the store. Each hook draws its component again only when its own part has changed.
import { type Route, splitScoped } from '@clawket/inbox';
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Shown } from './conversations';
import type { Counts, Row } from './merge';
import type { SourceView } from './sources';
import type { SeatRow, State } from './state';
import type { Store } from './store';

export const StoreContext = createContext<Store | undefined>(undefined);

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('No store');
  return store;
}

/** `select` returns a part of the state, never a new object. */
export function useShared<T>(select: (state: State) => T): T {
  const { now, watch } = useStore();
  const read = () => select(now());
  return useSyncExternalStore(watch, read, read);
}

export const useItems = (): readonly Row[] => useShared(({ rows }) => rows);
export const useCounts = (): Counts => useShared(({ counts }) => counts);
export const useSources = (): readonly SourceView[] => useShared(({ sources }) => sources);
/** Every Agent of every source. */
export const useSeats = (): readonly SeatRow[] => useShared(({ seats }) => seats);
/** The source of a conversation, or of any scoped id. */
export const useSource = (key: string): SourceView | undefined =>
  useShared(({ sources }) => sources.find(({ id }) => id === splitScoped(key)?.source));
export const useConv = (key: string): Shown | undefined => useShared(({ convs }) => convs[key]);

const LOCKED: Route = { how: 'no', why: { say: 'error.locked' } };
/** Where a message to a conversation goes. Absent until it has been read. */
export const useRoute = (key: string): Route | undefined => useShared(({ convs, opened, rows }) => {
  const row = opened?.key === key ? opened : rows.find((one) => one.key === key);
  return row && row.level !== 'open' ? LOCKED : convs[key]?.route;
});
/** Whether a conversation takes a message now. */
export const useCanWrite = (key: string): boolean => (useRoute(key)?.how ?? 'no') !== 'no';
