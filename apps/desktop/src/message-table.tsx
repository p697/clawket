import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export const tableLayout = 'clawket:table-layout';

// Leave a strip of the previous page visible so readers can follow a row.
// A wide first column must always be able to scroll out of the way.
export function tableWindow(width: number, content: number, first: number, left: number) {
  const excess = content - width;
  const pinned = first <= width / 3 && excess > 1 ? first : 0;
  return {
    pinned,
    previous: excess > 1 && left > 0.5,
    next: excess > 1 && left < excess - 0.5,
    step: Math.round((width - pinned) * 0.85),
  };
}

const empty = { ...tableWindow(0, 0, 0, 0), columns: 0 };

// Prefer a whole column beside the row name. A single oversized cell
// still needs ordinary page steps, in both directions.
export function tablePage(starts: number[], position: number, direction: 1 | -1, step: number, end: number) {
  const limit = position + direction * step;
  if (direction > 0 && limit >= end) return end;
  if (direction < 0 && limit <= 0) return 0;
  const between = starts.filter(x => direction * (x - position) > 1 && direction * (limit - x) >= 0);
  return (direction > 0 ? between.at(-1) : between[0]) ?? limit;
}

export function MessageTable({ children }: { children?: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const starts = useRef<number[]>([]);
  const [view, setView] = useState(empty);
  useLayoutEffect(() => {
    const area = frame.current!;
    const table = area.querySelector('table')!;
    const first = table.tHead?.rows[0]?.cells[0];
    function measure() {
      if (!area.clientWidth) return;
      const shown = tableWindow(area.clientWidth, area.scrollWidth, first?.offsetWidth ?? 0, area.scrollLeft);
      const columns = table.tHead?.rows[0]?.cells.length ?? 0;
      setView(old => old.next === shown.next && old.previous === shown.previous &&
        old.pinned === shown.pinned && old.step === shown.step && old.columns === columns
        ? old : { ...shown, columns });
    }
    function layout() {
      const width = area.clientWidth;
      if (!width) return;
      const { pinned } = tableWindow(width, table.offsetWidth, first?.offsetWidth ?? 0, area.scrollLeft);
      const left = table.getBoundingClientRect().left + pinned;
      const cells = table.tHead?.rows[0]?.cells;
      starts.current = Array.from(cells ?? []).slice(1).map(cell => Math.round(cell.getBoundingClientRect().left - left));
      // A little trailing space lets the last page start on a column
      // boundary too. Never leave a large blank after an oversized cell.
      const end = table.offsetWidth - width;
      const aligned = end > 1 && starts.current.find(x => x >= end);
      if (aligned && aligned - end <= (width - pinned) / 4)
        area.style.setProperty('--table-end', aligned + width + 'px');
      else area.style.removeProperty('--table-end');
      measure();
    }
    layout();
    const observe = new ResizeObserver(layout);
    observe.observe(area);
    observe.observe(table);
    if (first) observe.observe(first);
    area.addEventListener('scroll', measure);
    return () => {
      observe.disconnect();
      area.removeEventListener('scroll', measure);
    };
  }, []);
  const wide = view.previous || view.next;
  const previous = useRef(false);
  useLayoutEffect(() => {
    if (previous.current === wide) return;
    previous.current = wide;
    // Controls can add a line after the pane itself has finished resizing.
    // Let the owning timeline decide whether to keep following the end.
    frame.current?.dispatchEvent(new Event(tableLayout, { bubbles: true }));
  }, [wide]);
  function move(direction: 1 | -1) {
    const area = frame.current!;
    area.scrollTo({
      left: tablePage(starts.current, area.scrollLeft, direction, view.step, area.scrollWidth - area.clientWidth),
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }
  return (
    <div className="messageTable">
      {wide && (
        <div className="tableBar">
          {/* Presentation only. The stream measures textContent as the Agent writes. */}
          <span aria-hidden="true" data-label={view.columns + ' 列'} />
          <button type="button" aria-label="查看左侧列" disabled={!view.previous} onClick={() => move(-1)}>
            <ChevronLeft />
          </button>
          <button type="button" aria-label="查看右侧列" disabled={!view.next} onClick={() => move(1)}>
            <ChevronRight />
          </button>
        </div>
      )}
      <div
        ref={frame}
        className="table"
        role={wide ? 'region' : undefined}
        aria-label={wide ? `表格，${view.columns} 列，可以左右滚动` : undefined}
        tabIndex={wide ? 0 : undefined}
        data-pinned={view.pinned || undefined}
        data-offset={view.previous || undefined}
      >
        <table>{children}</table>
      </div>
    </div>
  );
}
