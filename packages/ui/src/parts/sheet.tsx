import { createContext, useContext, type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n/t';
import { useBeside, useLayer } from '../layers';
import { onMeasure, useWide } from '../layout';
import { isCalm } from '../look';
import { Icon } from './icons';

/** Length of `--norm`. */
const LEAVING_MS = 200;

export const DetailPane = createContext(false);
/** A sheet that was pulled down so far closes, and one that was thrown. */
const FAR = 110;
const FAST = 0.5;

/** Comes up from below on a phone, and stands in the middle of a window. `children` gets what closes it. */
export function Sheet({ title, close, children }: { title: string; close: () => void; children: (leave: () => void) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const drag = useRef<{ y: number; at: number; by: number }>(undefined);
  const name = useId();
  const wide = useWide();
  const detail = useContext(DetailPane);
  const leave = () => {
    if (timer.current !== undefined) return;
    setLeaving(true);
    timer.current = setTimeout(close, isCalm() ? 0 : LEAVING_MS);
  };
  useLayer(leave);
  const beside = useBeside(leave);
  useEffect(() => {
    // Whatever opened it, or what a menu has given the focus back to by now.
    const last = document.activeElement;
    (box.current!.querySelector('input') ?? box.current!).focus({ preventScroll: true });
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
      if (last instanceof HTMLElement && last.isConnected) last.focus({ preventScroll: true });
    };
  }, []);
  const keepInside = (event: KeyboardEvent) => {
    if (event.key === 'Escape') return;
    event.stopPropagation();
    if (event.key !== 'Tab') return;
    const all = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea, a[href]')];
    const [first, last] = [all[0], all.at(-1)];
    const now = document.activeElement;
    if (event.shiftKey ? now === first || now === box.current : now === last) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  };
  const pull = (by: number | undefined, transition: string) => {
    Object.assign(box.current!.style, { transition, ...(by !== undefined && { animation: 'none' }), transform: by ? `translateY(${by}px)` : '' });
  };
  useEffect(() => onMeasure(() => {
    if (drag.current) {
      drag.current = undefined;
      pull(0, 'none');
    }
  }), []);
  const start = (event: PointerEvent) => {
    if (wide || document.documentElement.classList.contains('centerSheet') || (event.target as Element).closest('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { y: event.clientY, at: Date.now(), by: 0 };
  };
  const move = ({ clientY }: PointerEvent) => {
    if (!drag.current) return;
    drag.current.by = Math.max(0, clientY - drag.current.y);
    pull(drag.current.by, 'none');
  };
  const end = () => {
    const done = drag.current;
    drag.current = undefined;
    if (!done) return;
    if (done.by > FAR || (done.by > 24 && done.by / (Date.now() - done.at) > FAST)) {
      box.current!.style.transition = '';
      leave();
    } else pull(0, 'transform var(--norm) var(--out)');
  };
  return createPortal(
    <div className={['veil', leaving && 'out', detail && 'detail'].filter(Boolean).join(' ')} {...beside} onKeyDown={keepInside}>
      <div ref={box} className="sheet" role="dialog" aria-modal="true" aria-labelledby={name} tabIndex={-1}>
        <header onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={() => { drag.current = undefined; pull(0, 'none'); }}>
          <h2 id={name}>{title}</h2>
          <button className="ib" aria-label={t('parts.close')} onClick={leave}><Icon name="x" /></button>
        </header>
        {children(leave)}
      </div>
    </div>,
    document.body,
  );
}
