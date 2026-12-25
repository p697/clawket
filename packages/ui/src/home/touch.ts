import { type MouseEvent, type PointerEvent, useRef, useState } from 'react';
import { direction } from '../look';
import type { Spot } from '../parts/menu';

/** Until a press is a long one. */
const HELD_MS = 480;
/** How far a finger may wander before it is no press any more, and before it has begun to swipe. */
const STILL = 8;
const BEGUN = 10;
/** Past its button a row still follows a little. */
const SLACK = 30;

interface Gesture {
  x: number;
  y: number;
  from: number;
  swipes?: true;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * What a finger, a pen or a mouse does with a row: a tap opens it, a swipe towards the start of the line uncovers
 * the button behind its end, a long press or a right click opens its menu. `room`: how wide that button is, 0
 * without one. `pulled` counts along the line, so it is never positive.
 */
export function useTouch({ room, open, menu, held }: { room: () => number; open: () => void; menu: (at: Spot) => void; held: () => void }) {
  const [pulled, setPulled] = useState(0);
  const [isDragged, setDragged] = useState(false);
  const gesture = useRef<Gesture>(undefined);
  /** The click that ends a swipe or a long press opens nothing. */
  const isOver = useRef(false);

  const drop = () => {
    clearTimeout(gesture.current?.timer);
    gesture.current = undefined;
  };
  const lift = () => {
    drop();
    setDragged(false);
    // That click comes at once or never, and the next one is meant.
    setTimeout(() => void (isOver.current = false), 50);
  };
  return {
    pulled, isDragged,
    release: () => setPulled(0),
    handlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        isOver.current = false;
        if (!event.isPrimary || event.button !== 0) return;
        const { clientX: x, clientY: y } = event;
        const start: Gesture = { x, y, from: pulled };
        if (event.pointerType !== 'mouse') {
          start.timer = setTimeout(() => {
            isOver.current = true;
            gesture.current = undefined;
            held();
            menu({ x, y });
          }, HELD_MS);
        }
        gesture.current = start;
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const now = gesture.current;
        if (!now) return;
        const along = (event.clientX - now.x) * direction();
        const across = Math.abs(event.clientY - now.y);
        if (Math.abs(along) + across > STILL) clearTimeout(now.timer);
        const width = room();
        if (!width) return;
        if (!now.swipes && Math.abs(along) > BEGUN && Math.abs(along) > across * 1.4) {
          now.swipes = true;
          setDragged(true);
          isOver.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        if (now.swipes) setPulled(Math.max(-width - SLACK, Math.min(0, now.from + along)));
      },
      onPointerUp() {
        const width = room();
        if (gesture.current?.swipes) setPulled((now) => (now < -width / 2 ? -width : 0));
        lift();
      },
      onPointerCancel() {
        if (gesture.current?.swipes) setPulled(0);
        lift();
      },
      onClick() {
        if (isOver.current) isOver.current = false;
        else if (pulled) setPulled(0);
        else open();
      },
      onContextMenu(event: MouseEvent<HTMLElement>) {
        event.preventDefault();
        if (isOver.current) return;
        drop();
        // Android sends it for a long press, and may send a click after it.
        isOver.current = (event.nativeEvent as globalThis.PointerEvent).pointerType === 'touch';
        menu({ x: event.clientX, y: event.clientY });
      },
    },
  };
}
