import { useContext } from 'react';
import { Pictures } from './pictures';

/** Drawn on a grid of 24 with round, thin lines. `along` points along the line and turns with the language. */
const SHAPES = {
  chat: { d: 'M20.5 11.5a8.5 7.5 0 01-11.6 7L4 20l1.3-4A8.5 7.5 0 1120.5 11.5zM8.5 10.5h7m-7 3h4' },
  folder: { d: 'M3 7V5.5a1 1 0 011-1h5l2 2h9a1 1 0 011 1V18a1 1 0 01-1 1H4a1 1 0 01-1-1V7zm0 2h18' },
  filter: { d: 'M3 7h4m4 0h10M7 7a2 2 0 104 0 2 2 0 10-4 0M3 17h10m4 0h4m-8 0a2 2 0 104 0 2 2 0 10-4 0' },
  mic: { d: 'M9 6a3 3 0 016 0v5a3 3 0 01-6 0zM5 10v1a7 7 0 0014 0v-1M12 18v3M9 21h6' },
  sliders: { d: 'M4 7h4M12 7h8M4 17h8M16 17h4M8 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0' },
  picture: { d: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 17l5-5 4 4 4-5 5 6M15 8h.4' },
  outline: { d: 'M4 6h.5M9 6h11M4 12h.5M9 12h11M4 18h.5M9 18h11' },
  document: { d: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h4' },
  play: { d: 'M7 4l12 8-12 8z' },
  quote: { d: 'M10 5C5 7 4 10 4 14v4h6v-6H6M20 5c-5 2-6 5-6 9v4h6v-6h-4' },
  forward: { d: 'M13 4l8 7-8 7v-4c-5 0-8 2-10 6 0-7 3-11 10-12z' },
  share: { d: 'M9 9H5v12h14V9h-4M12 14V3M8 7l4-4 4 4' },
  more: { d: 'M5 12h.5M12 12h.5M19 12h.5' },
  copy: { d: 'M9 9h11v11H9zM15 6V4H4v11h2' },
  send: { d: 'M12 20V4M5 11l7-7 7 7' },
  stop: { d: 'M6 5.8h12v12H6z' },
  down: { d: 'M12 4v16M5 13l7 7 7-7' },
  fold: { d: 'M7 10l5 5 5-5' },
  next: { d: 'M9 5l7 7-7 7', along: true },
  wait: { d: 'M12 4a8 8 0 100 16 8 8 0 000-16M12 8v4l3 2' },
  back: { d: 'M15 5l-7 7 7 7', along: true },
  open: { d: 'M13.5 4.5h6v6M19.5 4.5l-8 8M18 14v3.5a2 2 0 01-2 2H6.5a2 2 0 01-2-2V8a2 2 0 012-2H10', along: true },
  plus: { d: 'M12 5v14M5 12h14' },
  x: { d: 'M6.5 6.5l11 11M17.5 6.5l-11 11' },
  check: { d: 'M5 12.5l4.5 4.5L19 7.5' },
  search: { d: 'M10.8 4.3a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM19.7 19.7l-4.2-4.2' },
  devices: {
    d: 'M4.5 5.5h11a1.5 1.5 0 011.5 1.5v2M3 7a1.5 1.5 0 011.5-1.5M3 7v7.5h9M6.5 18.5H12M16 11.5h4a1.2 1.2 0 011.2 1.2v5.6'
      + 'a1.2 1.2 0 01-1.2 1.2h-4a1.2 1.2 0 01-1.2-1.2v-5.6a1.2 1.2 0 011.2-1.2z',
  },
  pin: { d: 'M9 4.5h6l-.8 5.8 2.8 3.2H7l2.8-3.2zM12 13.5v6' },
  edit: { d: 'M5 19l.8-3.8L16 5a1.7 1.7 0 012.4 0l.6.6a1.7 1.7 0 010 2.4L8.8 18.2zM14 7l3 3' },
  again: { d: 'M19.5 11.5a7.5 7.5 0 10-2.2 5.8M19.5 6v5.5H14' },
  done: { d: 'M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17zM8.3 12.3l2.6 2.6 4.8-5.3' },
  archive: { d: 'M4.5 5h15v3.5h-15zM6 8.5V18a1.5 1.5 0 001.5 1.5h9A1.5 1.5 0 0018 18V8.5M10 12.5h4' },
  lock: { d: 'M7.5 10.5h9A1.5 1.5 0 0118 12v6a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 016 18v-6a1.5 1.5 0 011.5-1.5zM8.7 10.5V7.8a3.3 3.3 0 016.6 0v2.7' },
  star: { d: 'M12 4.5l2.3 4.7 5.2.7-3.8 3.6.9 5.1-4.6-2.4-4.6 2.4.9-5.1-3.8-3.6 5.2-.7z' },
} as const satisfies Record<string, { d: string; along?: true }>;
export type IconName = keyof typeof SHAPES;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const shape: { d: string; along?: true } = SHAPES[name];
  const drawn = useContext(Pictures);
  return (
    <svg
      className={shape.along ? 'mirrored' : undefined}
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {drawn && <path d={shape.d} />}
    </svg>
  );
}
