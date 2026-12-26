import { dividedSpace, panes, type UiHost } from '@clawket/inbox';
import { useSyncExternalStore } from 'react';

let wide = false;
let compactList = false;
let current: UiHost | undefined;
export function menuPanel(x: number) {
  if (!current) return;
  const { clientWidth, clientHeight } = document.documentElement;
  const { insets, rtl } = current;
  return dividedSpace(clientWidth, clientHeight, insets, insets.division, rtl, x)?.panel;
}

const measurements = new Set<() => void>();
export function onMeasure(reposition: () => void): () => void {
  measurements.add(reposition);
  return () => void measurements.delete(reposition);
}
const watchers = new Set<() => void>();

/**
 * Keeps `data-layout` and `data-pointer` on the root element. They are the only answers to "how wide" and
 * "finger or mouse": styles use them and components `useWide`, never a query of their own.
 */
export function watchLayout(host: UiHost): () => void {
  current = host;
  const root = document.documentElement;
  const viewport = host.os === 'ios' ? window.visualViewport : null;
  const coarse = matchMedia('(pointer: coarse)');
  const measure = () => {
    root.dataset.pointer = coarse.matches ? 'coarse' : 'fine';
    const { insets, rtl } = host;
    const { left, right, division } = insets;
    // WebKit knows the final keyboard accessory height. Fold and rotation can change
    // it without a new keyboard show event. Use one occlusion, never add the two.
    const covered = viewport && viewport.scale === 1 && viewport.height > 0
      ? root.clientHeight - viewport.height : 0;
    const split = dividedSpace(root.clientWidth, root.clientHeight, insets, division, rtl);
    const occluded = insets.keyboard > 0 && covered > 1 ? covered : insets.keyboard;
    // In tabletop the floating WebKit accessory sits above the reserved band,
    // outside the keyboard frame. Keep one toolbar and its margin clear there.
    const keyboard = split && !split.columns && occluded > 0 ? Math.max(occluded, split.panel.bottom + 64) : occluded;
    root.style.setProperty('--keyboard', `${keyboard}px`);
    const width = root.clientWidth - left - right;
    const now = panes({ kind: host.kind, width, textScale: host.look.textScale }) === 2;
    const columns = now && split?.columns;
    // The side rail also appears on the cover and on a half-width window.
    const compact = host.kind === 'phone' && (left + right > 0 || width >= 600 || !!split);
    root.classList.toggle('rail', compact);
    root.classList.toggle('shortEditor', compact && keyboard > 0 && root.clientHeight - keyboard - insets.top < 500);
    root.classList.toggle('centerSheet', compact && !now && (width >= 600 || (!!split && !split.columns)));
    root.toggleAttribute('data-book', !!columns);
    if (columns) {
      root.style.setProperty('--list-width', `${columns.leading}px`);
      root.style.setProperty('--fold-gap', `${columns.gap}px`);
      root.style.setProperty('--list-start', `${rtl ? right : left}px`);
      root.style.setProperty('--list-end', `${(rtl ? left : right) + columns.trailing + columns.gap}px`);
      root.style.setProperty('--detail-start', `${(rtl ? right : left) + columns.leading + columns.gap}px`);
      root.style.setProperty('--detail-end', `${rtl ? left : right}px`);
    } else root.style.removeProperty('--list-width');
    // Portals on the body are outside #app's physical padding.
    const panel = split?.panel ?? insets;
    root.style.setProperty('--panel-start', `${rtl ? panel.right : panel.left}px`);
    root.style.setProperty('--panel-end', `${rtl ? panel.left : panel.right}px`);
    root.style.setProperty('--panel-bottom', `${Math.max(panel.bottom, keyboard)}px`);
    // A larger text size can collapse the list while the physical fold remains.
    root.classList.toggle('singlePage', !now && !!split?.columns);
    root.toggleAttribute('data-tabletop', !!split && !split.columns);
    root.dataset.layout = now ? 'wide' : 'narrow';
    measurements.forEach((reposition) => reposition());
    if (now === wide && compactList === compact) return;
    compactList = compact;
    // This is a resize of the current page, not a push or a new presentation.
    for (const el of document.querySelectorAll('.pane, .right > .conv, .sheet')) {
      for (const animation of el.getAnimations()) if (animation instanceof CSSAnimation) animation.cancel();
    }
    wide = now;
    watchers.forEach((watcher) => watcher());
  };
  measure();
  addEventListener('resize', measure);
  viewport?.addEventListener('resize', measure);
  coarse.addEventListener('change', measure);
  const off = host.on((message) => {
    if (message.t === 'look' || message.t === 'insets' || message.t === 'language') measure();
  });
  return () => {
    current = undefined;
    removeEventListener('resize', measure);
    viewport?.removeEventListener('resize', measure);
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

export const useCompactList = (): boolean => useSyncExternalStore(watch, () => compactList);
