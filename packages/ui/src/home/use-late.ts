import { useEffect, useState } from 'react';

/** A connection that ends often comes back within a moment, and nothing on the page moves for that. */
const LATE_MS = 1_200;

/** True once `on` has been true for a moment, and false at once. */
export function useLate(on: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLate(true), LATE_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [on]);
  return on && late;
}
