import type { Turn, UiHost } from '@clawket/inbox';
import { useLayoutEffect, useRef, useState } from 'react';
import { onMeasure } from '../layout';
import { clearMatch, pointToMatch } from './point';
import { useTurnWindow } from './use-turn-window';

interface Reading {
  turn?: string;
  group?: string;
  child: number;
  offset: number;
  at: number;
}

const LINES = '.bubble, .words > *, .after, .note';
const topOf = (el: Element) => el.getBoundingClientRect().top;

/** One writer of the scroll position. We hold a line rather than a percentage of a changing history. */
export function useAnchor(host: UiHost, turns: Turn[], onRead: () => void) {
  const window = useTurnWindow(turns);
  useLayoutEffect(() => clearMatch, []);
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const hand = useRef(false);
  const follow = useRef(true);
  const viewportHeight = useRef(0);
  const keepEndUntil = useRef(0);
  const held = useRef<Reading>(undefined);
  const [far, setFar] = useState(false);
  const inView = useRef<() => void>(() => {});
  const settle = useRef<() => void>(() => {});

  const latest = () => {
    follow.current = true;
    held.current = undefined;
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
    inView.current();
  };
  const visible = () => {
    const list = box.current;
    if (!list) return;
    viewportHeight.current = list.clientHeight;
    const gap = list.scrollHeight - viewportHeight.current - list.scrollTop;
    // During a keyboard transition WebKit can restore the old scroll offset
    // even after the resize has settled. Only defend an already pinned end.
    if (gap >= 12 && follow.current && performance.now() < keepEndUntil.current) {
      list.scrollTop = list.scrollHeight;
      return;
    }
    follow.current = gap < 12;
    setFar(gap > 82);
    if (follow.current) {
      held.current = undefined;
      if (!hand.current) onRead();
    } else {
      const top = topOf(list);
      const line = top + Math.min(92, list.clientHeight / 3);
      const group = [...list.querySelectorAll<HTMLElement>('.turnGroup')].find((el) => el.getBoundingClientRect().bottom > line);
      const turn = group && [...group.children].find((el) => el.getBoundingClientRect().bottom > line);
      const labels = turn ? [...turn.querySelectorAll(LINES)] : [];
      const child = labels.findIndex((el) => el.getBoundingClientRect().bottom > line);
      const anchor = labels[child] ?? turn ?? group;
      held.current = anchor && {
        turn: turn?.getAttribute('data-turn') ?? undefined, group: group?.dataset.group,
        child, offset: topOf(anchor) - top, at: list.scrollTop,
      };
    }
    window.update(list);
  };
  const fit = () => {
    const list = box.current;
    if (!list || hand.current) return;
    const goal = window.target.current;
    const was = held.current;
    if (goal) {
      const turn = [...list.querySelectorAll<HTMLElement>('.turn')].find((el) => el.dataset.turn === goal.id);
      keepEndUntil.current = 0;
      window.target.current = undefined;
      if (turn) {
        const line = pointToMatch(turn, goal.hit);
        list.scrollTop += (line ?? topOf(turn)) - topOf(list) - 32;
        turn.focus({ preventScroll: true });
      }
    } else if (follow.current) {
      list.scrollTop = list.scrollHeight;
    } else if (was && Math.abs(was.at - list.scrollTop) < 1) {
      const anchor = was.turn === undefined
        ? [...list.querySelectorAll<HTMLElement>('.turnGroup')].find((el) => el.dataset.group === was.group)
        : [...list.querySelectorAll<HTMLElement>('.turn')].find((el) => el.dataset.turn === was.turn);
      if (anchor) {
        const label = was.child >= 0 && anchor.querySelectorAll(LINES)[was.child];
        const delta = topOf(label || anchor) - topOf(list) - was.offset;
        if (Math.abs(delta) >= .5) list.scrollTop += delta;
      }
    }
    visible();
  };
  useLayoutEffect(() => {
    inView.current = visible;
    settle.current = fit;
    fit();
  });
  useLayoutEffect(() => {
    const list = box.current!;
    const observer = new ResizeObserver(() => settle.current());
    observer.observe(list);
    observer.observe(inner.current!);
    const release = () => { keepEndUntil.current = 0; };
    const start = () => { release(); hand.current = true; };
    const off = host.os === 'ios' ? onMeasure(() => {
      if (follow.current && !hand.current && host.insets.keyboard > 0) {
        keepEndUntil.current = performance.now() + 500;
      } else release();
    }) : undefined;
    const end = () => {
      hand.current = false;
      settle.current();
    };
    const change = () => {
      // WebKit can deliver a scroll before ResizeObserver as the keyboard rises.
      // Resolve the old reading position before interpreting the new gap.
      if (!hand.current && list.clientHeight !== viewportHeight.current) settle.current();
      else inView.current();
    };
    list.addEventListener('wheel', release, { passive: true });
    list.addEventListener('keydown', release);
    list.addEventListener('scroll', change, { passive: true });
    list.addEventListener('touchstart', start, { passive: true });
    list.addEventListener('touchend', end);
    list.addEventListener('touchcancel', end);
    return () => {
      observer.disconnect();
      off?.();
      list.removeEventListener('wheel', release);
      list.removeEventListener('keydown', release);
      list.removeEventListener('scroll', change);
      list.removeEventListener('touchstart', start);
      list.removeEventListener('touchend', end);
      list.removeEventListener('touchcancel', end);
    };
  }, [host]);
  useLayoutEffect(() => {
    // Android gives us the final inset at the beginning of the movement. Lay out once and slide into place.
    let before = host.insets.keyboard;
    let moves: Animation[] = [];
    const off = host.on((message) => {
      if (message.t !== 'insets') return;
      const change = message.insets.keyboard - before;
      before = message.insets.keyboard;
      const list = box.current;
      if (host.os !== 'android' || !list || !change || host.look.reduceMotion) return;
      moves.forEach((move) => move.cancel());
      const targets = [...list.parentElement!.querySelectorAll<HTMLElement>('.composer, .latest')];
      if (follow.current && !hand.current && inner.current) targets.push(inner.current);
      moves = targets.map((el) => el.animate(
        [{ transform: `translateY(${change}px)` }, { transform: 'none' }],
        { duration: change > 0 ? 250 : 220, easing: 'cubic-bezier(.2,0,0,1)' },
      ));
    });
    return () => {
      off();
      moves.forEach((move) => move.cancel());
    };
  }, [host]);
  return { box, inner, window, far, latest };
}
