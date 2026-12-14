type Viewport = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight' | 'clientWidth'>;

const lead = 160;
const nearBottom = 65;

export function following(a: Viewport) {
  return a.scrollHeight - a.clientHeight - a.scrollTop < nearBottom;
}

// One instance per mounted conversation. Programmatic positioning never counts
// as a trip back to the live edge. A short page of collapsed steps can require
// more than one read, but an empty or broken backend must not drain its archive.
export class TimelineScroll {
  private top = 0;
  private width = 0;
  private height = 0;
  private fills = 0;
  private lastRefresh = -Infinity;

  atPosition(a: Viewport) {
    return this.top === Math.max(0, a.scrollTop);
  }

  get canFill() {
    return this.fills < 3;
  }

  resized(a: Viewport) {
    return this.width !== a.clientWidth || this.height !== a.clientHeight;
  }

  position(a: Viewport) {
    this.width = a.clientWidth;
    this.height = a.clientHeight;
    this.top = Math.max(0, a.scrollTop);
  }

  move(a: Viewport) {
    const previous = this.top;
    this.position(a);
    if (!a.clientHeight) return;
    // Browser clamping after content shrinks can move scrollTop up into
    // the preload zone while we're still at the very last message.
    if (a.scrollHeight - a.clientHeight - this.top <= 2) {
      if (this.top > previous) return 'latest';
      return;
    }
    if (this.top < previous && this.top <= lead) {
      this.fills = 0;
      return 'older';
    }
  }

  fill(a: Viewport) {
    if (!a.clientHeight || a.scrollTop > lead || !this.canFill) return false;
    this.fills++;
    return true;
  }

  refresh(now: number) {
    if (now - this.lastRefresh < 1500) return false;
    this.lastRefresh = now;
    return true;
  }
}

// Volatile only. Preserve one visible row across a chat switch, not an
// entire transcript. A pixel offset alone jumps to the wrong page after
// a prepend, a resize or another device replying in the meantime.
export type ReadingPosition = { top: number; transcript?: string; row?: string; offset?: number };
type Rows = { id: string }[];
export function rememberRow(area: HTMLElement, rows: Rows, transcript?: string): ReadingPosition {
  const top = area.getBoundingClientRect().top;
  const node = Array.from(area.querySelectorAll<HTMLElement>('[data-at]')).find(
    (item) => item.getBoundingClientRect().bottom > top,
  );
  return {
    top: area.scrollTop,
    transcript,
    row: node ? rows[Number(node.dataset.at)]?.id : undefined,
    offset: node ? node.getBoundingClientRect().top - top : undefined,
  };
}

export function returnToRow(area: HTMLElement, mark: ReadingPosition, rows: Rows, canReadEarlier: boolean) {
  const at = mark.row ? rows.findIndex((row) => row.id === mark.row) : -1;
  const el = at >= 0 ? area.querySelector<HTMLElement>('[data-at="' + at + '"]') : null;
  if (el) {
    area.scrollTop += el.getBoundingClientRect().top - area.getBoundingClientRect().top - (mark.offset ?? 0);
    return true;
  }
  if (mark.row && canReadEarlier) {
    area.scrollTop = 0;
    return false;
  }
  area.scrollTop = mark.top;
  return true;
}

// Measure at response time so scrolling during the request is respected.
// Prefer the same visible element even if a live reply grew below it.
export function preserveReadingPosition(area: HTMLElement) {
  const top = area.getBoundingClientRect().top;
  const anchor = Array.from(area.children).find(
    (node) => node.matches('article, .workReceipt, .sysEvent') && node.getBoundingClientRect().bottom > top,
  );
  const before = anchor?.getBoundingClientRect().top ?? 0;
  const distance = area.scrollHeight - area.scrollTop;
  return () => {
    if (anchor?.parentElement === area) area.scrollTop += anchor.getBoundingClientRect().top - before;
    else area.scrollTop = Math.max(0, area.scrollHeight - distance);
  };
}
