import type { Match } from './matches';
import type { Turn } from '@clawket/inbox';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

/** Small groups reduce work when a long conversation is flung a page at a time. */
interface Chunk {
  id: string;
  turns: Turn[];
  from: number;
  letters: number;
}

function chunksOf(turns: Turn[], previous: Set<string>): Chunk[] {
  const chunks: Chunk[] = [];
  const windowed = turns.length >= 40;
  let part: Chunk | undefined;
  for (const [from, turn] of turns.entries()) {
    const letters = (turn.me?.text.length ?? 0) + turn.reply.reduce((n, said) => n + said.text.length, 0);
    if (!part || (windowed && (previous.has(turn.id) || part.turns.length >= 6 || part.letters + letters > 6000))) {
      part = { id: turn.id, turns: [], from, letters: 0 };
      chunks.push(part);
    }
    part.turns.push(turn);
    part.letters += letters;
  }
  return chunks;
}

function intersects(chunk: HTMLElement, selection: Selection | null): boolean {
  if (chunk.contains(document.activeElement) || chunk.querySelector('[aria-expanded=true]')) return true;
  if ([...chunk.querySelectorAll('video')].some((el) => !el.paused)) return true;
  if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
  return selection.getRangeAt(0).intersectsNode(chunk);
}

export function useTurnWindow(turns: Turn[]) {
  // A page of older turns can contain any number. Keep the same group boundaries for the turns already drawn.
  const previous = useRef(new Set<string>());
  const chunks = useMemo(() => chunksOf(turns, previous.current), [turns]);
  useLayoutEffect(() => {
    previous.current = new Set(chunks.map((chunk) => chunk.id));
  }, [chunks]);
  const heights = useRef(new Map<string, number>());
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const size = useRef('');
  const width = useRef(390);
  const target = useRef<{ id: string; hit?: Match }>(undefined);
  const firstNeeded = chunks.length - 2;
  const show = (index: number) => index >= firstNeeded || seen.has(chunks[index].id);
  const estimate = (chunk: Chunk) =>
    heights.current.get(chunk.id) ?? Math.round(chunk.turns.length * 132 + chunk.letters * 260 / width.current);
  const aim = (id: string, hit?: Match) => {
    const chunk = chunks.find((one) => one.turns.some((turn) => turn.id === id));
    if (!chunk) return;
    target.current = { id, hit };
    setSeen((was) => new Set(was).add(chunk.id));
  };

  /** Measure only the groups with content. A spacer has the exact height of what it replaces. */
  const update = (scroller: HTMLElement) => {
    if (chunks.length < 2) return;
    const rect = scroller.getBoundingClientRect();
    const root = document.documentElement;
    const sizing = [rect.width, root.lang, root.style.getPropertyValue('--chat-scale'), root.style.getPropertyValue('--text-scale')].join('/');
    if (sizing !== size.current) {
      size.current = sizing;
      width.current = Math.min(740, Math.max(240, rect.width));
      heights.current.clear();
    }
    const next = new Set<string>();
    const selection = getSelection();
    const groups = scroller.querySelectorAll<HTMLElement>('.turnGroup');
    const nearest: { id: string; distance: number; n: number }[] = [];
    groups.forEach((group, index) => {
      const chunk = chunks[index];
      if (!chunk) return;
      const { top, bottom, height } = group.getBoundingClientRect();
      if (group.childElementCount) heights.current.set(chunk.id, height);
      if (index >= firstNeeded) return;
      if (intersects(group, selection)) next.add(chunk.id);
      else {
        const distance = Math.max(rect.top - bottom, top - rect.bottom, 0);
        if (distance < rect.height * 3) nearest.push({ id: chunk.id, distance, n: chunk.turns.length });
      }
    });
    let room = 60;
    for (const { id, n, distance } of nearest.sort((a, b) => a.distance - b.distance)) {
      if (distance && room < n) break;
      next.add(id);
      room -= n;
    }
    if (seen.size !== next.size || [...seen].some((key) => !next.has(key))) setSeen(next);
  };
  return { chunks, show, estimate, update, aim, target };
}
