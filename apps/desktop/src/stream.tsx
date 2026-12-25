import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { streamMarkdown } from '../../mobile/src/chat/streamMarkdown';
import {
  createStreamTextPacer,
  emitStrideForLength,
  MAX_BACKLOG_CHARS,
  SMOOTHED_STREAM_TEXT_TICK_MS,
  visibleStreamText,
} from '../../mobile/src/chat/streamTextPacer';
import { sameWords } from '@clawket/inbox';
import type { HistoryMessage } from './model';
import { Prose } from './elements';

/** Only raw text crosses from the live bubble to its saved replacement. */
export type StreamSeed = { text: string; open: boolean };

/** How much the newest row of the history has of the reply that is being written. Only one of the two shows it. */
export function savedPart(row: HistoryMessage | undefined, streaming: string): 'all' | 'beginning' | undefined {
  if (row?.role !== 'assistant' || !sameWords(row.text, streaming)) return undefined;
  if (row.text.trim().length >= streaming.trim().length) return 'all';
  return row.attachments?.length ? undefined : 'beginning';
}

const preference = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const reduced = () => !!preference?.matches;
function listen(changed: () => void) {
  preference?.addEventListener('change', changed);
  return () => preference?.removeEventListener('change', changed);
}

// Keep the native tail's quarter-second rhythm. Rebind ranges only when
// Markdown changes the DOM, never three full text walks on every frame.
const FADE_MS = 250;
const STEPS = ['ck-fresh-1', 'ck-fresh-2', 'ck-fresh-3'] as const;
type Fresh = { start: number; end: number; at: number; range: Range };
const painters = new Set<Fresh[]>();
let frame = 0;
function paint(now: number) {
  const buckets: Range[][] = STEPS.map(() => []);
  for (const spans of painters) {
    while (spans.length && now - spans[0].at >= FADE_MS) spans.shift();
    if (!spans.length) painters.delete(spans);
    for (const span of spans) {
      const step = Math.max(0, Math.floor(((now - span.at) / FADE_MS) * STEPS.length));
      buckets[step].push(span.range);
    }
  }
  STEPS.forEach((name, i) => {
    if (buckets[i].length) CSS.highlights.set(name, new Highlight(...buckets[i]));
    else CSS.highlights.delete(name);
  });
  frame = painters.size ? requestAnimationFrame(paint) : 0;
}

/** Each appended span uses rendered character offsets, never Markdown offsets. */
function bindTail(el: HTMLElement, spans: Fresh[]) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let index = 0;
  for (
    let node = walker.nextNode() as Text | null;
    node && index < spans.length;
    node = walker.nextNode() as Text | null
  ) {
    const end = offset + node.length;
    while (index < spans.length) {
      const span = spans[index];
      if (span.start >= offset && span.start < end) span.range.setStart(node, span.start - offset);
      if (span.end > end) break;
      span.range.setEnd(node, span.end - offset);
      index++;
    }
    offset = end;
  }
}

/**
 * A reply arriving in chunks flows into its saved bubble without replaying
 * the words already shown. The pacer keeps its state across incoming snapshots.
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
  const still = useSyncExternalStore(listen, reduced, reduced);
  const [state] = useState(() => {
    const from = visibleStreamText(text, !still && seed.current.open ? seed.current.text : undefined);
    return {
      pacer: createStreamTextPacer({ initialText: from }),
      published: from,
      known: from ? undefined : '',
      fresh: [] as Fresh[],
      last: -Infinity,
      delay: 0,
      frame: 0,
    };
  });
  const [paced, show] = useState(state.published);
  // A replacement can arrive after reconnect. Never flash the old answer.
  const shown = visibleStreamText(text, still ? undefined : paced);
  const animating = live || shown !== text;
  const next = text[shown.length];
  const markdown = useMemo(() => streamMarkdown(shown, animating, next), [shown, animating, next]);

  useLayoutEffect(() => {
    if (still) {
      cancelAnimationFrame(state.frame);
      state.frame = 0;
      state.pacer = createStreamTextPacer({ initialText: text });
      state.published = text;
      seed.current = { text, open: false };
      show(text);
      return;
    }
    const { pacer } = state;
    // Start the last snapshot as an append so a newly mounted final bubble
    // catches up from the previous bubble's prefix, then release the buffer.
    pacer.setTarget(text, true);
    if (!live) pacer.setTarget(text, false);
    state.delay = SMOOTHED_STREAM_TEXT_TICK_MS * emitStrideForLength(text.length);
    if (state.frame) return;
    const step = (now: number) => {
      const value = pacer.tick(now);
      const done = pacer.isSettled();
      if (done || now - state.last >= state.delay || !value.startsWith(state.published)) {
        if (state.published !== value) {
          state.last = now;
          state.published = value;
          show(value);
        }
        seed.current = { text: value, open: !done };
      }
      // A paused stream may be holding only an unfinished word. Wait for its
      // next snapshot without polling an idle renderer.
      state.frame = pacer.canAdvance() || value !== state.published ? requestAnimationFrame(step) : 0;
    };
    state.frame = requestAnimationFrame(step);
  }, [text, live, still, state, seed]);
  useLayoutEffect(
    () => () => {
      cancelAnimationFrame(state.frame);
      state.frame = 0;
    },
    [state],
  );

  useLayoutEffect(() => {
    const el = host.current;
    if (!el || typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined')
      return;
    const next = el.textContent || '';
    const { fresh, known } = state;
    state.known = next;
    if (
      still ||
      known === undefined ||
      !next.startsWith(known) ||
      next.length - known.length > MAX_BACKLOG_CHARS
    ) {
      fresh.length = 0;
      return;
    }
    if (next.length > known.length)
      fresh.push({
        start: known.length,
        end: next.length,
        at: performance.now(),
        range: document.createRange(),
      });
    if (!fresh.length) return;
    bindTail(el, fresh);
    painters.add(fresh);
    if (!frame) frame = requestAnimationFrame(paint);
    return () => void painters.delete(fresh);
  }, [markdown, still, state]);

  return (
    <div className="bubble" dir="auto" ref={host} hidden={!markdown.trim()} data-live={animating || undefined}>
      <Prose text={markdown} />
    </div>
  );
}
