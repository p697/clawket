import type { HostState } from './host';

const WINDOW_TWO_PANES = 760;
const PHONE_TWO_PANES = 840;
/** Room a tablet needs once larger text has taken its share. */
const PHONE_READABLE = 720;

/** One pane or two. `width` is the window's, never the screen's. */
export function panes(o: { kind: HostState['kind']; width: number; textScale: number }): 1 | 2 {
  if (o.kind !== 'phone') return o.width >= WINDOW_TWO_PANES ? 2 : 1;
  const readable = o.width / Math.max(1, o.textScale);
  return o.width >= PHONE_TWO_PANES && readable >= PHONE_READABLE ? 2 : 1;
}
