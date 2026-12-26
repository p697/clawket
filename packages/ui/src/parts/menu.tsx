import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBeside, useLayer } from '../layers';
import { menuPanel, onMeasure } from '../layout';
import { direction } from '../look';
import { type AgentLook, Faces } from './agent-picture';
import { Icon, type IconName } from './icons';

/** Where a menu opens, in the window. `end`: it grows towards the start of the line, from a button at its end. */
export interface Spot {
  x: number;
  y: number;
  end?: true;
}
export interface MenuEntry {
  name: string;
  icon?: IconName;
  agents?: readonly AgentLook[];
  /** One of several. */
  on?: boolean;
  /** Small, at the end. */
  tail?: string;
  warn?: boolean;
  act: () => void;
}

const clamp = (value: number, most: number): number => Math.max(0, Math.min(value, most));

/** `note` stands above the entries and says why none of them works. */
export function Menu({ at, label, entries, note, close }: { at: Spot; label: string; entries: readonly MenuEntry[]; note?: string; close: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: 0, top: 0, origin: '' });
  useLayer(close);
  const beside = useBeside(close);
  useLayoutEffect(() => {
    const menu = box.current!;
    const position = () => {
      const parent = menu.parentElement!;
      const panel = menuPanel(at.x);
      if (panel) {
        parent.style.setProperty('--panel-start', `${direction() < 0 ? panel.right : panel.left}px`);
        parent.style.setProperty('--panel-end', `${direction() < 0 ? panel.left : panel.right}px`);
      } else {
        parent.style.removeProperty('--panel-start');
        parent.style.removeProperty('--panel-end');
      }
      const room = parent.getBoundingClientRect();
      const { offsetHeight, offsetWidth } = menu;
      const growsLeft = (direction() < 0) !== (at.end === true);
      const [x, y] = [at.x - room.left, at.y - room.top];
      const left = clamp(growsLeft ? x - offsetWidth : x, room.width - offsetWidth);
      const top = clamp(y, room.height - offsetHeight);
      setPlace({ left, top, origin: `${x - left}px ${y - top}px` });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    const off = onMeasure(position);
    return () => { off(); observer.disconnect(); };
  }, [at]);
  useEffect(() => {
    const last = document.activeElement;
    box.current!.querySelector<HTMLElement>('button:not(:disabled), [tabindex]')?.focus({ preventScroll: true });
    return () => {
      if (last instanceof HTMLElement && last.isConnected) last.focus({ preventScroll: true });
    };
  }, []);
  const move = (event: KeyboardEvent) => {
    if (event.key === 'Escape') return;
    // The list below has keys of its own.
    event.stopPropagation();
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (event.key === 'Tab') event.preventDefault();
    if (!step) return;
    event.preventDefault();
    const all = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')];
    all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
  };
  return createPortal(
    <div
      className="menuVeil"
      {...beside}
      onContextMenu={(event) => {
        event.preventDefault();
        // Android sends it for the same long press that has opened the menu.
        if ((event.nativeEvent as PointerEvent).pointerType !== 'touch') close();
      }}
      onKeyDown={move}
    >
      <div className="menuRoom">
        <div ref={box} className="menu" role="menu" aria-label={label} style={{ left: place.left, top: place.top, transformOrigin: place.origin }}>
          {note && <p tabIndex={-1}>{note}</p>}
          {entries.map(({ act, agents, icon, name, on, tail, warn }) => (
            <button
              key={name}
              role={on === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={on}
              disabled={note !== undefined}
              onClick={() => {
                close();
                act();
              }}
            >
              {agents ? <Faces agents={agents} small /> : icon && <Icon name={icon} size={18} />}
              <span>{name}</span>
              {tail && <small className={warn ? 'low' : undefined}>{tail}</small>}
              {on && <span className="chosen"><Icon name="check" size={18} /></span>}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
