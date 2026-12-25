import { createContext } from 'react';

/** False in the first frame with words. Pictures in that frame hold it back by about 0.2 s on a phone. */
export const Pictures = createContext(false);

/** Runs `work` once everything drawn so far is on screen. Returns how to call it off. */
export function afterPaint(work: () => void): () => void {
  // The first of the two still belongs to the frame about to be painted.
  let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(work)));
  return () => cancelAnimationFrame(frame);
}
