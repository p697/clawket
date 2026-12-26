import type { HostState } from './host';

const WINDOW_TWO_PANES = 760;
const PHONE_TWO_PANES = 840;
/** Room a tablet needs once larger text has taken its share. */
const PHONE_READABLE = 720;

/** One pane or two. Use the usable window width after the system bars. */
export function panes(o: { kind: HostState['kind']; width: number; textScale: number }): 1 | 2 {
  if (!Number.isFinite(o.width)) return 1;
  if (o.kind !== 'phone') return o.width >= WINDOW_TWO_PANES ? 2 : 1;
  const readable = o.width / Math.max(1, o.textScale);
  return o.width >= PHONE_TWO_PANES && readable >= PHONE_READABLE ? 2 : 1;
}

/** A band across a particular view, in physical coordinates. It can change without a resize. */
export interface Division {
  width: number;
  height: number;
  axis: 'x' | 'y';
  start: number;
  end: number;
}

type Edges = { left: number; right: number; top: number; bottom: number };

/** Keep a floating panel on one page. In tabletop use the upper page, clear of the keyboard.
 * A vertical division also gives the two columns their exact usable widths, in reading order. */
export function dividedSpace(width: number, height: number, safe: Edges, band: Division | undefined, rtl: boolean, anchorX?: number) {
  if (!band || !(Math.abs(band.width - width) < 1 && Math.abs(band.height - height) < 1)) return;
  const { axis, start, end } = band;
  if (!(start < end)) return;
  if (axis === 'y') {
    if (!(start - safe.top >= 240 && height - end - safe.bottom >= 240)) return;
    return { panel: { ...safe, bottom: height - start } };
  }
  const left = start - safe.left;
  const right = width - end - safe.right;
  // A clipped division along a Split View edge is not a second pane.
  if (axis !== 'x' || !(left >= 320 && right >= 320)) return;
  const useLeft = anchorX === undefined || !Number.isFinite(anchorX) ? left >= right : anchorX <= (start + end) / 2;
  return {
    panel: useLeft ? { ...safe, right: width - start } : { ...safe, left: end },
    columns: { leading: rtl ? right : left, gap: end - start, trailing: rtl ? left : right },
  };
}
