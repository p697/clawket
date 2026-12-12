type Viewport = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>;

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
  private fills = 0;
  private lastRefresh = -Infinity;

  position(a: Viewport) {
    this.top = Math.max(0, a.scrollTop);
  }

  move(a: Viewport) {
    const previous = this.top;
    this.position(a);
    if (!a.clientHeight) return;
    if (this.top < previous && this.top <= lead) {
      this.fills = 0;
      return 'older';
    }
    if (this.top > previous && a.scrollHeight - a.clientHeight - this.top <= 2) return 'latest';
  }

  fill(a: Viewport) {
    if (!a.clientHeight || a.scrollTop > lead || this.fills >= 3) return false;
    this.fills++;
    return true;
  }

  refresh(now: number) {
    if (now - this.lastRefresh < 1500) return false;
    this.lastRefresh = now;
    return true;
  }
}

// Measure at response time so scrolling during the request is respected.
// Prefer the same visible element even if a live reply grew below it.
export function preserveReadingPosition(area: HTMLElement) {
  const top = area.getBoundingClientRect().top;
  const anchor = Array.from(area.children).find(
    (node) => node.matches('article, .steps') && node.getBoundingClientRect().bottom > top,
  );
  const before = anchor?.getBoundingClientRect().top ?? 0;
  const distance = area.scrollHeight - area.scrollTop;
  return () => {
    if (anchor?.parentElement === area) area.scrollTop += anchor.getBoundingClientRect().top - before;
    else area.scrollTop = Math.max(0, area.scrollHeight - distance);
  };
}
