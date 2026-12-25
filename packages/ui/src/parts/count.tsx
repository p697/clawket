import { useRef } from 'react';

/** A number that rolls up when there are more and down when there are fewer. */
export function Count({ n, text = String(n) }: { n: number; text?: string }) {
  const last = useRef({ n, way: '' });
  if (last.current.n !== n) last.current = { n, way: n > last.current.n ? ' up' : ' down' };
  return <span key={n} className={`count${last.current.way}`}>{text}</span>;
}
