import { useEffect, useRef } from 'react';
import { onMeasure } from './layout';
import { direction, isCalm } from './look';

/** A finger that starts this close to the edge where lines begin may pull the page away. */
const EDGE = 28;
/** Where a finger decides between pulling and scrolling. */
const BEGUN = 8;
/** What `.behind` in layout.css does to the list below, which comes back as the page leaves. */
const ASIDE = 0.24;
const DIM = 0.55;
/** Px per ms: a flick. */
const FLICK = 0.35;
/** A finger that has rested this long before it lifts does not flick. */
const RESTED_MS = 90;
const MOST_FRAMES = 90;
const OUT = 'cubic-bezier(.22,.8,.28,1)';

interface Pull {
  x: number;
  y: number;
  page: HTMLElement;
  list: HTMLElement;
  by: number;
  speed: number;
  last: { x: number; at: number };
  on?: true;
}

/** The page over the list follows a finger from the edge, and leaves or springs back when it lifts. */
export function useEdgeBack(on: boolean, back: () => void): void {
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => {
    if (!on) return;
    let pull: Pull | undefined;
    let settling: Pull | undefined;
    const place = ({ list, page }: Pull, by: number, transition = '') => {
      const share = by / page.offsetWidth;
      page.style.transition = transition;
      list.style.transition = transition;
      page.style.transform = `translateX(calc(var(--dir) * ${by}px))`;
      list.style.visibility = 'visible';
      list.style.transform = `translateX(calc(var(--dir) * ${-ASIDE * 100 * (1 - share)}%))`;
      list.style.opacity = String(DIM + (1 - DIM) * share);
    };
    const tidy = ({ list, page }: Pull) => {
      for (const { style } of [list, page]) for (const name of ['transition', 'transform', 'opacity', 'visibility']) style.removeProperty(name);
      settling = undefined;
    };
    const start = ({ touches }: TouchEvent) => {
      const [touch] = touches;
      if (settling || pull?.on || !touch) return;
      pull = undefined;
      const { clientX: x, clientY: y } = touch;
      const list = document.querySelector<HTMLElement>('.left.behind');
      const page = document.querySelector<HTMLElement>('.right:not(.leaving)');
      if (!page || !list) return;
      const frame = page.parentElement!.getBoundingClientRect();
      const along = direction() > 0 ? x - frame.left : frame.right - x;
      // A menu or a sheet lies outside of the page and is closed first.
      const isCovered = document.querySelector('.veil, .menuVeil') !== null;
      if (touches.length === 1 && along >= 0 && along <= EDGE && !isCovered) pull = { x, y, page, list, by: 0, speed: 0, last: { x, at: performance.now() } };
    };
    const move = (event: TouchEvent) => {
      const [touch] = event.touches;
      if (!pull || !touch) return;
      const by = (touch.clientX - pull.x) * direction();
      const across = Math.abs(touch.clientY - pull.y);
      if (!pull.on) {
        if (across > BEGUN && across > by) pull = undefined;
        if (!pull || by < BEGUN) return;
        pull.on = true;
        // It has slid in once, and would again after the finger lifts.
        pull.page.style.animation = 'none';
      }
      if (event.cancelable) event.preventDefault();
      const at = performance.now();
      const { last } = pull;
      if (at > last.at) pull.speed = pull.speed * 0.4 + (((touch.clientX - last.x) * direction()) / (at - last.at)) * 0.6;
      pull.last = { x: touch.clientX, at };
      pull.by = Math.max(0, by);
      place(pull, pull.by);
    };
    const end = (event: TouchEvent) => {
      const now = pull;
      pull = undefined;
      if (!now?.on) return;
      const { by, last, page } = now;
      const speed = performance.now() - last.at > RESTED_MS ? 0 : now.speed;
      const width = page.offsetWidth;
      const leaves = event.type === 'touchend' && (speed > FLICK || (by > width * 0.42 && speed > -0.2));
      const ms = isCalm() ? 0 : Math.round(Math.max(120, Math.min(280, (leaves ? width - by : by) / Math.max(Math.abs(speed), 1.1))));
      settling = now;
      place(now, leaves ? width : 0, `transform ${ms}ms ${OUT}, opacity ${ms}ms ${OUT}`);
      setTimeout(() => {
        if (settling !== now) return;
        if (!leaves) return tidy(now);
        latest.current();
        // Tidied up before the list is in front again, the page would flash back.
        let frames = 0;
        const wait = () => {
          if (settling !== now) return;
          if (now.list.classList.contains('behind') && frames++ < MOST_FRAMES) requestAnimationFrame(wait);
          else tidy(now);
        };
        wait();
      }, ms + 20);
    };
    // A gesture in the old coordinate space must not move or dismiss the newly arranged panes.
    const reset = () => {
      if (pull?.on) tidy(pull);
      if (settling) tidy(settling);
      pull = undefined;
    };
    const off = onMeasure(reset);
    document.addEventListener('touchstart', start, { passive: true });
    document.addEventListener('touchmove', move, { passive: false });
    document.addEventListener('touchend', end);
    document.addEventListener('touchcancel', end);
    return () => {
      off();
      reset();
      document.removeEventListener('touchstart', start);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', end);
    };
  }, [on]);
}
