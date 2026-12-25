import { useContext } from 'react';
import { Pictures } from './pictures';

/** Drawn on a grid of 24 with round, thin lines. `along` points along the line and turns with the language. */
const SHAPES = {
  back: { d: 'M15 5l-7 7 7 7', along: true },
} as const;

export function Icon({ name, size = 20 }: { name: keyof typeof SHAPES; size?: number }) {
  const { d, along } = SHAPES[name];
  const drawn = useContext(Pictures);
  return (
    <svg
      className={along ? 'mirrored' : undefined}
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
      {drawn && <path d={d} />}
    </svg>
  );
}
