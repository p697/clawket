import { agentFace, type Conv, type Host, type Item, itemKey, type Source, splitKey, type Text } from '@clawket/inbox';
import { useSyncExternalStore } from 'react';

/** A row of the list, and where it came from. */
export interface Row {
  /** `itemKey` of its source and its own key. */
  key: string;
  source: Source;
  host: Host;
  item: Item;
  /** Product name. */
  agentName: Text;
}
interface State {
  /** Every source said what it has. */
  ready: boolean;
  rows: Row[];
  convs: Readonly<Record<string, Conv>>;
}
export interface Store {
  now(): State;
  watch(watcher: () => void): () => void;
  /** The conversation on screen from now on, or none. Reads it; no other one is ever read. */
  show(row?: Row): void;
}

/** One list over all sources. */
export function createStore(sources: readonly Source[]): Store {
  const held = new Map<string, { source: Source; host: Host; items: Map<string, Item> }>();
  const watchers = new Set<() => void>();
  let shown: string | undefined;
  let state: State = { ready: sources.length === 0, rows: [], convs: {} };

  const change = (part: Partial<State>) => {
    state = { ...state, ...part };
    watchers.forEach((watcher) => watcher());
  };
  const list = () => change({
    ready: sources.every(({ id }) => held.get(id)?.host.ready),
    rows: [...held.values()]
      .flatMap(({ source, host, items }) => [...items.values()].map((item) => ({
        key: itemKey(source.id, item.key), source, host, item,
        agentName: host.agents.find(({ id }) => id === item.agent)?.name ?? agentFace(item.agent).name,
      })))
      .sort((a, b) => b.item.at - a.item.at),
  });
  const read = async (source: Source, key: string) => {
    try {
      const conv = await source.ask('conv', { key });
      change({ convs: { ...state.convs, [itemKey(source.id, key)]: conv } });
    } catch {
      // The page keeps what it has, and `touch` or opening it again reads once more.
    }
  };

  for (const source of sources) {
    const amend = (key: string, part: Partial<Conv>) => {
      const full = itemKey(source.id, key);
      const conv = state.convs[full];
      if (conv) change({ convs: { ...state.convs, [full]: { ...conv, ...part } } });
    };
    source.on((event) => {
      const own = held.get(source.id);
      if (event.t === 'hello') {
        held.set(source.id, { source, host: event.host, items: new Map(event.items.map((item) => [item.key, item])) });
        list();
      } else if (event.t === 'item' && own) {
        own.items.set(event.item.key, event.item);
        list();
      } else if (event.t === 'conv') {
        change({ convs: { ...state.convs, [itemKey(source.id, event.conv.key)]: event.conv } });
      } else if (event.t === 'live') {
        amend(event.key, { live: event.live });
      } else if (event.t === 'touch' && shown === itemKey(source.id, event.key)) {
        void read(source, event.key);
      }
    });
    source.start();
  }
  return {
    now: () => state,
    watch(watcher) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    show(row) {
      shown = row?.key;
      if (row) void read(row.source, splitKey(row.key)!.inner);
    },
  };
}

export const useStore = (store: Store): State => useSyncExternalStore(store.watch, store.now);
