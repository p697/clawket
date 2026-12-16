import type { HistoryMessage } from './model';

type Viewport = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight' | 'clientWidth'>;

const lead = 160;
const nearBottom = 65;

export function following(a: Viewport) {
  return a.scrollHeight - a.clientHeight - a.scrollTop < nearBottom;
}

// Measure on screen, but use layout inside the timeline. A newly sent
// bubble may still be moving or scaling when the quote is tapped.
export function quoteTop(button: HTMLButtonElement, area: HTMLElement) {
  let top = area.getBoundingClientRect().top - area.scrollTop;
  for (let node: Element | null = button; node instanceof HTMLElement && node !== area; node = node.offsetParent)
    top += node.offsetTop;
  return top;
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

  placeQuote(area: HTMLElement, button: HTMLButtonElement, top: number) {
    const start = area.getBoundingClientRect().top;
    const end = start + area.clientHeight - button.offsetHeight;
    area.scrollTop += quoteTop(button, area) - Math.max(start, Math.min(top, end));
    this.position(area);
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
export type ReadingPosition = {
  top: number;
  transcript?: string;
  row?: string;
  offset?: number;
  end?: ReadEnd;
};

// While reading older messages, remember where the conversation ended
// the last time we were following it. Keep no text or attachment payloads.
type ReadEnd = { key: string; epoch: number; transcript?: string };
const lineKey = (m: HistoryMessage) =>
  m.role === 'user' && m.idempotencyKey ? 'sent:' + m.idempotencyKey : m.role + ':' + m.id;
const replyAt = (m: HistoryMessage, index: number, folded: ReadonlySet<number>) =>
  m.role === 'assistant' && !m.boundary && !folded.has(index) && !!(m.text.trim() || m.attachments?.length);

export function rememberEnd(
  rows: HistoryMessage[],
  folded: ReadonlySet<number>,
  epoch: number,
  transcript?: string,
): ReadEnd | undefined {
  const last = rows.findLast((m, i) => m.role === 'user' || replyAt(m, i, folded));
  if (!last || (last.temporaryId && !(last.role === 'user' && last.idempotencyKey))) return;
  return { key: lineKey(last), epoch, transcript };
}

// Only a visible reply after a known line is new. A replaced window, the
// first load, and earlier pages have no such evidence. Use the same folded
// rows as the timeline so the phone's work record rules apply here too.
export function hasNewReply(
  end: ReadEnd | undefined,
  rows: HistoryMessage[],
  folded: ReadonlySet<number>,
  epoch: number,
  transcript?: string,
) {
  if (!end || end.epoch !== epoch || end.transcript !== transcript) return false;
  let reply = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = rows[i];
    if (lineKey(m) === end.key) return reply;
    if (replyAt(m, i, folded)) reply = true;
  }
  return false;
}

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
