import { type RefObject, useLayoutEffect, useRef } from 'react';
import { isCalm } from '../look';

const OUT = 'cubic-bezier(.22,.8,.28,1)';
/** Rows that slide away at once. More would be a mess. */
const MOST = 3;
/** This far outside the list a row still counts as seen. */
const NEAR = 100;

/**
 * A row that leaves the list slides towards the start of the line, the ones below close the gap, and a new one
 * fades in. `scope` is what the user chose: another choice is another list, and nothing moves.
 */
export function useShuffle(box: RefObject<HTMLElement | null>, scope: string, keys: string): void {
  const last = useRef({ scope, at: new Map<string, { row: HTMLElement; y: number }>() });
  useLayoutEffect(() => {
    const list = box.current;
    if (!list) return;
    const top = list.getBoundingClientRect().top - list.scrollTop;
    const now = new Map<string, { row: HTMLElement; y: number }>();
    for (const row of list.querySelectorAll<HTMLElement>('.rowBox[data-id]')) now.set(row.dataset.id!, { row, y: row.getBoundingClientRect().top - top });
    const { at: before, scope: was } = last.current;
    last.current = { scope, at: now };
    if (was !== scope || isCalm() || !before.size) return;
    const isSeen = (y: number) => y > list.scrollTop - NEAR && y < list.scrollTop + list.clientHeight + NEAR;
    for (const [key, { row, y }] of now) {
      const from = before.get(key)?.y;
      if (from === undefined) {
        if (isSeen(y)) row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
      } else if (Math.abs(from - y) > 1 && (isSeen(y) || isSeen(from))) {
        row.animate([{ transform: `translateY(${from - y}px)` }, { transform: 'none' }], { duration: 240, easing: OUT });
      }
    }
    const left = [...before].filter(([key, { y }]) => !now.has(key) && isSeen(y)).slice(0, MOST);
    for (const [, { row, y }] of left) {
      const ghost = row.cloneNode(true) as HTMLElement;
      ghost.classList.add('gone');
      ghost.inert = true;
      ghost.setAttribute('aria-hidden', 'true');
      ghost.removeAttribute('data-id');
      for (const inner of ghost.querySelectorAll('[data-key]')) inner.removeAttribute('data-key');
      ghost.style.top = `${y}px`;
      list.append(ghost);
      const away = [{ opacity: 1 }, { transform: 'translateX(calc(var(--dir) * -36%))', opacity: 0 }];
      const leave = ghost.animate(away, { duration: 220, easing: OUT, fill: 'forwards' });
      leave.onfinish = leave.oncancel = () => ghost.remove();
    }
  }, [box, scope, keys]);
}
