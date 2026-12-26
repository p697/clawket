import { type MouseEvent, type PointerEvent, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

/** Something that lies above the page and can be closed. `view`: a page of its own, else a menu or a sheet. */
interface Layer {
  view?: 'conv' | 'find' | 'new';
  close(): void;
}

/** The newest last. */
let layers: readonly Layer[] = [];
const watchers = new Set<() => void>();
function change(next: readonly Layer[]): void {
  layers = next;
  watchers.forEach((watcher) => watcher());
}
function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/** While `on`, the way back leads through `close`: the system's back, and Escape. */
export function useLayer(close: () => void, { view, on = true }: { view?: Layer['view']; on?: boolean } = {}): void {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    if (!on) return;
    const layer: Layer = { view, close: () => latest.current() };
    // A page may gain a Back action under an existing sheet when a tablet narrows.
    const modal = view && layers.findIndex((item) => !item.view);
    change(typeof modal === 'number' && modal >= 0
      ? [...layers.slice(0, modal), layer, ...layers.slice(modal)] : [...layers, layer]);
    return () => change(layers.filter((one) => one !== layer));
  }, [on, view]);
}

export const useLayers = (): readonly Layer[] => useSyncExternalStore(watch, () => layers);

/** Goes one step back. False when nothing lies above the page. */
export function closeTop(): boolean {
  const top = layers.at(-1);
  top?.close();
  return top !== undefined;
}

/**
 * For the ground around a menu or a sheet: a tap there closes it. Only when the finger lifts, or Android would hand
 * the tap on to what lies below, and only if it came down there, so that selecting text may end outside.
 */
export function useBeside(close: () => void) {
  const isBeside = useRef(false);
  const own = ({ currentTarget, target }: MouseEvent) => target === currentTarget;
  return {
    onPointerDown: (event: PointerEvent) => void (isBeside.current = own(event)),
    onClick: (event: MouseEvent) => {
      if (isBeside.current && own(event)) close();
    },
  };
}
