import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createStreamTextPacer, type StreamTextPacer } from '../../mobile/src/chat/streamTextPacer';
import { Prose } from './elements';

/**
 * What the live reply last showed. The saved reply that replaces it keeps
 * draining from there instead of jumping to its full text.
 */
export type StreamSeed = { text: string; open: boolean };

const reduced = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// Newly shown words fade in over three steps, painted with the CSS Custom
// Highlight API so the rendered Markdown and its selection stay untouched.
const FADE_MS = 260;
const STEPS = ['ck-fresh-1', 'ck-fresh-2', 'ck-fresh-3'] as const;
type Fresh = { start: number; end: number; at: number };
const painters = new Set<(now: number) => Range[][]>();
let frame = 0;
function paint(now: number) {
  const buckets: Range[][] = STEPS.map(() => []);
  for (const painter of painters) painter(now).forEach((ranges, i) => buckets[i].push(...ranges));
  STEPS.forEach((name, i) => {
    if (buckets[i].length) CSS.highlights.set(name, new Highlight(...buckets[i]));
    else CSS.highlights.delete(name);
  });
  frame = painters.size ? requestAnimationFrame(paint) : 0;
}
function schedule() {
  if (!frame && typeof CSS !== 'undefined' && 'highlights' in CSS) frame = requestAnimationFrame(paint);
}

/** Map character offsets of the element's text to one range per fresh span. */
function rangesFor(el: HTMLElement, spans: Fresh[]): Range[] {
  const out: Range[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let index = 0;
  let open: Range | undefined;
  for (
    let node = walker.nextNode() as Text | null;
    node && index < spans.length;
    node = walker.nextNode() as Text | null
  ) {
    const length = node.data.length;
    while (index < spans.length) {
      const { start, end } = spans[index];
      if (!open && start < offset + length) {
        open = document.createRange();
        open.setStart(node, Math.max(0, start - offset));
      }
      if (open && end <= offset + length) {
        open.setEnd(node, Math.max(0, end - offset));
        out.push(open);
        open = undefined;
        index++;
        continue;
      }
      break;
    }
    offset += length;
  }
  return out;
}

/**
 * A reply bubble whose Markdown is revealed at the arrival rate, word by word,
 * with the mobile pacer. `live` ends the stream; the text then drains at
 * catch-up speed. Reduced motion shows text as it arrives.
 */
export function PacedBubble({
  text,
  live,
  seed,
}: {
  text: string;
  live: boolean;
  seed: RefObject<StreamSeed>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<{ pacer: StreamTextPacer; known: number; fresh: Fresh[] } | undefined>(undefined);
  if (!state.current) {
    // A reply already under way when the chat opens starts where it is.
    const from =
      seed.current.open && text.startsWith(seed.current.text)
        ? seed.current.text
        : live && text.length > 120
          ? text
          : '';
    state.current = {
      pacer: createStreamTextPacer({ initialText: from }),
      known: from ? -1 : 0,
      fresh: [],
    };
  }
  const { pacer } = state.current;
  const still = reduced();
  pacer.setTarget(text, !still);
  if (!live || still) pacer.setTarget(text, false);
  const [shown, show] = useState(() => (still ? text : pacer.tick(performance.now())));

  useEffect(() => {
    if (still) {
      show(text);
      return;
    }
    let next = 0;
    const step = (now: number) => {
      const value = pacer.tick(now);
      show(value);
      seed.current.text = value;
      seed.current.open = !pacer.isSettled();
      if (!pacer.isSettled()) next = requestAnimationFrame(step);
    };
    next = requestAnimationFrame(step);
    return () => cancelAnimationFrame(next);
  }, [text, live, still, pacer, seed]);

  const painter = useRef<(now: number) => Range[][]>(undefined);
  painter.current ??= (now: number) => {
    const s = state.current!;
    s.fresh = s.fresh.filter((f) => now - f.at < FADE_MS);
    const el = host.current;
    if (!s.fresh.length || !el) {
      painters.delete(painter.current!);
      return [];
    }
    return STEPS.map((_, i) =>
      rangesFor(
        el,
        s.fresh.filter(
          (f) => Math.min(STEPS.length - 1, Math.floor(((now - f.at) / FADE_MS) * STEPS.length)) === i,
        ),
      ),
    );
  };
  useLayoutEffect(() => {
    const el = host.current;
    const s = state.current;
    if (!el || !s || still) return;
    const length = el.textContent?.length ?? 0;
    if (s.known >= 0 && length > s.known) {
      s.fresh.push({ start: s.known, end: length, at: performance.now() });
      painters.add(painter.current!);
      schedule();
    }
    s.known = length;
  }, [shown, still]);
  useEffect(() => () => void painters.delete(painter.current!), []);

  // The pacer holds back the last few characters; no empty bubble meanwhile.
  return (
    <div className="bubble" dir="auto" ref={host} hidden={!shown.trim()} data-live={live || shown !== text || undefined}>
      <Prose text={shown} />
    </div>
  );
}
