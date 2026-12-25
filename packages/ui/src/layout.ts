import { panes, type UiHost } from '@clawket/inbox';
import { useSyncExternalStore } from 'react';

let wide = false;
const watchers = new Set<() => void>();

/**
 * Keeps `data-layout` and `data-pointer` on the root element. They are the only answers to "how wide" and
 * "finger or mouse": styles use them and components `useWide`, never a query of their own.
 */
export function watchLayout(host: UiHost): () => void {
  const root = document.documentElement;
  const coarse = matchMedia('(pointer: coarse)');
  const measure = () => {
    root.dataset.pointer = coarse.matches ? 'coarse' : 'fine';
    const now = panes({ kind: host.kind, width: root.clientWidth, textScale: host.look.textScale }) === 2;
    root.dataset.layout = now ? 'wide' : 'narrow';
    if (now === wide) return;
    wide = now;
    watchers.forEach((watcher) => watcher());
  };
  measure();
  addEventListener('resize', measure);
  coarse.addEventListener('change', measure);
  const off = host.on((message) => {
    if (message.t === 'look') measure();
  });
  return () => {
    removeEventListener('resize', measure);
    coarse.removeEventListener('change', measure);
    off();
  };
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/** The list and a conversation stand side by side. */
export const useWide = (): boolean => useSyncExternalStore(watch, () => wide);
